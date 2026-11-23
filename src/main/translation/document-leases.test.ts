import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebContents, WebFrameMain } from 'electron';
import { DocumentLeases, type UserDocumentBinding } from './document-leases';

function fixture() {
  const sender = {} as WebContents;
  const frame = {} as WebFrameMain;
  let generation = 1;
  let current = true;
  let released = 0;
  const aborts = new Set<AbortController>();
  const leases = new DocumentLeases({
    observeUserDocument: (tabId) => {
      if (tabId !== 'user' || !current) return null;
      const captured = generation;
      const abort = new AbortController();
      aborts.add(abort);
      let done = false;
      const binding: UserDocumentBinding = {
        identity: {
          tabId,
          webContentsId: 1,
          generation: captured,
          navigationSerial: captured,
          loadSerial: captured,
        },
        webContents: sender,
        mainFrame: frame,
        signal: abort.signal,
        isCurrent: () => current && captured === generation && !abort.signal.aborted,
        release: () => {
          if (done) return;
          done = true;
          released++;
          aborts.delete(abort);
          abort.abort();
        },
      };
      return binding;
    },
  });
  const nonce = 'a'.repeat(32);
  const prepare = () => leases.prepare('user')!;
  const acquire = () => {
    const challenge = prepare();
    return leases.acquire(challenge.id, nonce, sender, frame)!;
  };
  const navigate = () => {
    generation++;
    for (const abort of aborts) abort.abort();
  };
  return {
    sender,
    frame,
    leases,
    nonce,
    prepare,
    acquire,
    navigate,
    stale: () => {
      current = false;
    },
    released: () => released,
  };
}
afterEach(() => vi.useRealTimers());
describe('固定文档两阶段challenge租约', () => {
  it('仅main准备能授权；tabId不是challenge；错误sender/frame/nonce消费失败challenge', () => {
    const f = fixture();
    expect(f.leases.prepare('task')).toBeNull();
    expect(f.leases.acquire('user', f.nonce, f.sender, f.frame)).toBeNull();
    for (const [sender, frame, nonce] of [
      [{} as WebContents, f.frame, f.nonce],
      [f.sender, {} as WebFrameMain, f.nonce],
      [f.sender, f.frame, ''],
    ] as const) {
      const challenge = f.prepare();
      expect(f.leases.acquire(challenge.id, nonce, sender, frame)).toBeNull();
      expect(challenge.signal.aborted).toBe(true);
      expect(f.leases.acquire(challenge.id, f.nonce, f.sender, f.frame)).toBeNull();
    }
  });
  it('challenge单次消费；显式新授权可用同文档nonce，旧授权永不恢复', () => {
    const f = fixture();
    const challenge = f.prepare();
    const lease = f.leases.acquire(challenge.id, f.nonce, f.sender, f.frame)!;
    expect(lease.signal).toBe(challenge.signal);
    expect(lease.signal.aborted).toBe(false);
    expect(f.released()).toBe(0);
    expect(f.leases.acquire(challenge.id, f.nonce, f.sender, f.frame)).toBeNull();
    expect(f.leases.validate(lease.id, f.nonce, f.sender, f.frame)).toBe(lease);
    expect(f.leases.validate(lease.id, 'b'.repeat(32), f.sender, f.frame)).toBeNull();
    expect(f.leases.validate(lease.id, f.nonce, f.sender, {} as WebFrameMain)).toBeNull();
    f.leases.revoke(lease.id);
    f.leases.revoke(lease.id);
    expect(f.released()).toBe(1);
    const next = f.acquire();
    expect(next.id).not.toBe(lease.id);
    f.leases.dispose();
  });
  it('同nativeframe跨65文档及同文档65次授权不耗尽历史nonce配额', () => {
    const f = fixture();
    const ids = new Set<string>();
    for (let i = 0; i < 65; i++) {
      const old = f.prepare();
      f.navigate();
      expect(f.leases.acquire(old.id, f.nonce, f.sender, f.frame)).toBeNull();
      const lease = f.acquire();
      expect(lease).not.toBeNull();
      ids.add(lease.id);
      f.leases.revoke(lease.id);
    }
    for (let i = 0; i < 65; i++) {
      const lease = f.acquire();
      expect(lease).not.toBeNull();
      ids.add(lease.id);
      f.leases.revoke(lease.id);
    }
    expect(ids.size).toBe(130);
    f.leases.dispose();
  });
  it('10秒过期与pending取消幂等清理，转active清timer不清binding', () => {
    vi.useFakeTimers();
    const f = fixture();
    const expired = f.prepare();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(10000);
    expect(expired.signal.aborted).toBe(true);
    expect(f.released()).toBe(1);
    expect(f.leases.acquire(expired.id, f.nonce, f.sender, f.frame)).toBeNull();
    const cancelled = f.prepare();
    f.leases.revoke(cancelled.id);
    f.leases.revoke(cancelled.id);
    expect(cancelled.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    const lease = f.acquire();
    expect(vi.getTimerCount()).toBe(0);
    expect(lease.signal.aborted).toBe(false);
    f.leases.dispose();
    expect(f.released()).toBe(3);
  });
  it('同步deadline阻止延迟timer窗口，64 pending/active总预算有界', () => {
    vi.useFakeTimers();
    const f = fixture();
    const expired = f.prepare();
    const spy = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 10001);
    expect(f.leases.acquire(expired.id, f.nonce, f.sender, f.frame)).toBeNull();
    spy.mockRestore();
    for (let i = 0; i < 64; i++) expect(f.prepare()).not.toBeNull();
    expect(f.leases.prepare('user')).toBeNull();
    f.leases.disable();
    expect(vi.getTimerCount()).toBe(0);
    f.leases.enable();
    for (let i = 0; i < 64; i++) expect(f.acquire()).not.toBeNull();
    expect(f.leases.prepare('user')).toBeNull();
    f.leases.dispose();
  });
  it('导航/失败/关闭撤销pending和active；晚回调与停用退出拒绝', () => {
    const f = fixture();
    const pending = f.prepare();
    const active = f.acquire();
    f.navigate();
    expect(pending.signal.aborted).toBe(true);
    expect(active.signal.aborted).toBe(true);
    expect(f.leases.acquire(pending.id, f.nonce, f.sender, f.frame)).toBeNull();
    expect(f.leases.validate(active.id, f.nonce, f.sender, f.frame)).toBeNull();
    const stale = f.prepare();
    f.stale();
    expect(f.leases.acquire(stale.id, f.nonce, f.sender, f.frame)).toBeNull();
    f.leases.disable();
    expect(f.leases.prepare('user')).toBeNull();
    f.leases.dispose();
    f.leases.enable();
    expect(f.leases.prepare('user')).toBeNull();
  });
});
