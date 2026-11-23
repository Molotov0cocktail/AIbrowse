import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import type { UserDocumentBinding } from '../translation/document-leases';
import { SubtitlePlaybackClock } from './subtitle-playback-clock';

const id = '10000000-0000-4000-8000-000000000000';
const tabId = '20000000-0000-4000-8000-000000000000';
const current = () => true;

function documentHandle() {
  const controller = new AbortController();
  const execute = vi.fn<(_world: number, items: readonly { code: string }[]) => Promise<unknown>>();
  const wc = Object.assign(new EventEmitter(), { executeJavaScriptInIsolatedWorld: execute });
  const release = vi.fn(() => controller.abort());
  const binding = {
    identity: { tabId },
    webContents: wc,
    signal: controller.signal,
    isCurrent: () => !controller.signal.aborted,
    release,
  } as unknown as UserDocumentBinding;
  const observe = vi.fn((requested) => (requested === tabId ? binding : null));
  return { wc, execute, release, controller, clock: new SubtitlePlaybackClock(observe) };
}

it('仅允许当前应用文档读取时钟，主框架页内导航也立即退役', async () => {
  const { clock, execute, wc, release } = documentHandle();
  execute.mockResolvedValue(2.2);
  expect(await clock.start(id, 'other-tab', 'ui', current)).toEqual({
    ok: false,
    code: 'unavailable',
  });
  expect(await clock.start(id, tabId, 'ui', current)).toEqual({ ok: true, seconds: 2.2 });
  expect(await clock.read(id, 'other-ui', current)).toEqual({ ok: false, code: 'expired' });
  expect(clock.cancel(id, 'other-ui')).toBe(false);
  expect(execute).toHaveBeenCalledTimes(1);
  wc.emit('did-navigate-in-page', {}, '', false);
  expect(await clock.read(id, 'ui', current)).toEqual({ ok: true, seconds: 2.2 });
  expect(execute).toHaveBeenCalledTimes(2);
  wc.emit('did-navigate-in-page', {}, '', true);
  expect(await clock.read(id, 'ui', current)).toEqual({ ok: false, code: 'expired' });
  expect(release).toHaveBeenCalledOnce();
  expect(wc.listenerCount('did-navigate-in-page')).toBe(0);
});

it('切换标签后丢弃晚到时钟，物理请求结算前禁止另开时钟', async () => {
  const { clock, execute, release } = documentHandle();
  let complete!: (seconds: number) => void;
  execute.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const old = clock.start(id, tabId, 'ui', current);
  await Promise.resolve();
  expect(execute).toHaveBeenCalledOnce();
  clock.updateActiveTab('other-tab');
  clock.updateActiveTab(tabId);
  expect(await old).toEqual({ ok: false, code: 'expired' });
  expect(await clock.start(id, tabId, 'ui', current)).toEqual({ ok: false, code: 'busy' });
  complete(9);
  await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
  expect(await clock.read(id, 'ui', current)).toEqual({ ok: false, code: 'expired' });
  expect(execute).toHaveBeenCalledOnce();
});

it('原生返回形状或媒体时间无效时清理会话', async () => {
  for (const bad of [null, { currentTime: 4 }, -1, Number.POSITIVE_INFINITY]) {
    const { clock, execute, release } = documentHandle();
    execute.mockResolvedValue(bad);
    expect(await clock.start(id, tabId, 'ui', current)).toEqual({ ok: false, code: 'unavailable' });
    expect(release).toHaveBeenCalledOnce();
  }
});

it('旧播放器仍连接而页面改为另一可见播放器时，隔离脚本不再返回旧时间', async () => {
  const { clock, execute } = documentHandle();
  function player(currentTime: number) {
    return {
      readyState: 4,
      currentTime,
      duration: 60,
      currentSrc: 'fixture:' + currentTime,
      isConnected: true,
      display: 'block',
      checkVisibility: () => true,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: 300,
        bottom: 100,
        width: 300,
        height: 100,
      }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
  }
  const previous = player(2);
  const players = [previous];
  const page = {
    document: { querySelectorAll: () => players },
    window: { setTimeout: () => 5, clearTimeout: vi.fn() },
    innerWidth: 640,
    innerHeight: 480,
    getComputedStyle: ({ display }: { display: string }) => ({
      display,
      visibility: 'visible',
      opacity: '1',
    }),
    HTMLMediaElement: { HAVE_METADATA: 1 },
  };
  execute.mockImplementation(
    async (_world, [script]) => runInNewContext(script.code, page) as unknown,
  );
  expect(await clock.start(id, tabId, 'ui', current)).toEqual({ ok: true, seconds: 2 });
  previous.display = 'none';
  players.push(player(9));
  expect(await clock.read(id, 'ui', current)).toEqual({ ok: false, code: 'expired' });
});
