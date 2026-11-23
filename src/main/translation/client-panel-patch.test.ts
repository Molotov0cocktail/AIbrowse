import { describe, expect, it, vi } from 'vitest';
import { CLIENT_PANEL_PATCHES, createClientPanelActions } from './client-panel-patch';
import { createClientTrustedInput } from './client-interaction-patch';
import { patchUnique } from './client-script';

describe('原content侧栏私有意图', () => {
  it('引导dismiss仅同一次真实事件提交，退役/失败/合成不能更新', () => {
    let active = true;
    let dismissed = false;
    const event = {};
    const save = vi.fn(() => {
      dismissed = true;
      return true;
    });
    const host = {
      query: vi.fn(),
      set: vi.fn(),
      dismissGuide: save,
      readGuideDismissed: () => dismissed,
    };
    const panel = createClientPanelActions(
      { isActive: () => active },
      (value) => value === event,
      host,
    );
    expect(panel.isGuideDismissed()).toBe(false);
    expect(panel.dismissGuide({ isTrusted: true })).toBe(false);
    expect(panel.dismissGuide(event)).toBe(true);
    expect(panel.isGuideDismissed()).toBe(true);
    expect(panel.dismissGuide(event)).toBe(false);
    expect(panel.capture(event)).toBeNull();
    expect(save).toHaveBeenCalledOnce();
    active = false;
    expect(panel.isGuideDismissed()).toBe(false);
    expect(panel.dismissGuide(event)).toBe(false);
    const denied = createClientPanelActions({ isActive: () => true }, () => true, {
      ...host,
      dismissGuide: () => false,
    });
    expect(denied.dismissGuide({})).toBe(false);
    const throwing = createClientPanelActions({ isActive: () => true }, () => true, {
      ...host,
      dismissGuide: () => {
        throw Error('host');
      },
    });
    expect(throwing.dismissGuide({})).toBe(false);
  });
  it('合成事件、伪品牌和代理均不授意图', () => {
    const life = { isActive: () => true };
    const host = { query: vi.fn(), set: vi.fn() };
    const panel = createClientPanelActions(life, createClientTrustedInput(life), host);
    for (const event of [
      new Event('click'),
      { isTrusted: true },
      Object.create(Event.prototype),
      new Proxy(new Event('click'), {}),
    ])
      expect(panel.capture(event)).toBeNull();
    expect(host.set).not.toHaveBeenCalled();
  });
  it('同一真实事件只捕获一次，意图只能提交一次', async () => {
    const event = {};
    const host = { query: vi.fn(async () => false), set: vi.fn(async () => true) };
    const panel = createClientPanelActions({ isActive: () => true }, (e) => e === event, host);
    const commit = panel.capture(event)!;
    expect(panel.capture(event)).toBeNull();
    expect(await commit(true)).toBe(true);
    expect(await commit(false)).toBe(false);
    expect(host.set.mock.calls).toEqual([[true]]);
  });
  it('查询期间退役，旧意图无法提交', async () => {
    let active = true;
    let resolve!: (value: boolean) => void;
    const host = {
      query: () =>
        new Promise<boolean>((r) => {
          resolve = r;
        }),
      set: vi.fn(async () => true),
    };
    const panel = createClientPanelActions({ isActive: () => active }, () => true, host);
    expect(panel.isActive()).toBe(true);
    const commit = panel.capture({})!;
    const pending = panel.query();
    active = false;
    expect(panel.isActive()).toBe(false);
    resolve(true);
    expect(await pending).toBe(false);
    expect(await commit(true)).toBe(false);
    expect(host.set).not.toHaveBeenCalled();
    expect(panel.capture({})).toBeNull();
  });
  it('提交期间退役或宿主失败均不能回成功且不能重试同意图', async () => {
    let active = true;
    let resolve!: (value: boolean) => void;
    const panel = createClientPanelActions({ isActive: () => active }, () => true, {
      query: async () => false,
      set: () =>
        new Promise<boolean>((r) => {
          resolve = r;
        }),
    });
    const commit = panel.capture({})!;
    const pending = commit(false);
    active = false;
    resolve(true);
    expect(await pending).toBe(false);
    expect(await commit(false)).toBe(false);
    const failed = createClientPanelActions({ isActive: () => true }, () => true, {
      query: async () => {
        throw Error('失败');
      },
      set: async () => {
        throw Error('失败');
      },
    });
    expect(await failed.query()).toBe(false);
    const once = failed.capture({})!;
    expect(await once(true)).toBe(false);
    expect(await once(true)).toBe(false);
  });
  it('入口设置与打开共用事件单次消费并拒绝异步退役', async () => {
    let active = true;
    let resolve!: (value: boolean) => void;
    const event = {};
    const saveEntry = vi.fn(
      () =>
        new Promise<boolean>((r) => {
          resolve = r;
        }),
    );
    const panel = createClientPanelActions({ isActive: () => active }, (e) => e === event, {
      query: async () => false,
      set: async () => true,
      saveEntry,
    });
    const commit = panel.captureEntry(event)!;
    expect(panel.captureEntry(event)).toBeNull();
    expect(panel.capture(event)).toBeNull();
    const pending = commit('hover');
    active = false;
    resolve(true);
    expect(await pending).toBe(false);
    expect(await commit('hidden')).toBe(false);
    expect(saveEntry).toHaveBeenCalledTimes(1);
  });
  it('缺失或重复原接点拒绝装载', () => {
    for (const patch of CLIENT_PANEL_PATCHES) {
      expect(patchUnique(patch.before, patch.before, patch.after)).toBe(patch.after);
      expect(() => patchUnique('', patch.before, patch.after)).toThrow();
      expect(() => patchUnique(patch.before.repeat(2), patch.before, patch.after)).toThrow();
    }
  });
});
