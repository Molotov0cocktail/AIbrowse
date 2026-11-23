import { describe, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import {
  buildClientScript,
  createClientGuideState,
  createDisabledClientSubtitleGuard,
  patchUnique,
} from './client-script';

it('字幕关闭的私有port不读取DOM/media原型、不放大其它原请求', () => {
  const port = runInNewContext(`(${createDisabledClientSubtitleGuard.toString()})()`) as ReturnType<
    typeof createDisabledClientSubtitleGuard
  >;
  expect(port.start()).toBe(false);
  expect(port.hasOwner()).toBe(false);
  expect(port.currentOwner()).toBe(false);
  const context = {},
    clone = {};
  expect(port.inherit(context, clone)).toBe(clone);
  expect(port.componentFor({}, context)).toBe(context);
  expect(port.prepareRoot(context, () => 'root-fallback')).toBe('root-fallback');
  expect(port.prepareParent({}, {}, () => 'fallback')).toBe('fallback');
  expect(() => port.markup()).toThrow('字幕翻译未启用');
  port.flushGenerated();
  port.dispose();
  port.dispose();
});

describe('原引导私有状态', () => {
  const create = () =>
    runInNewContext(`(${createClientGuideState.toString()})()`) as ReturnType<
      typeof createClientGuideState
    >;
  it('新文档读取持久关闭；同文档刷新读取false也不抹掉原true', async () => {
    const current = () => true;
    const first = create();
    expect(first.read()).toBe(false);
    expect(await first.load(async () => true, current)).toBe(true);
    expect(first.read()).toBe(true);
    expect(await first.load(async () => false, current)).toBe(true);
    expect(first.read()).toBe(true);
    const next = create();
    await next.load(async () => true, current);
    expect(next.read()).toBe(true);
  });
  it('存储读写失败仍即时关闭且promise拒绝被处理', async () => {
    const state = create();
    expect(
      await state.load(
        async () => {
          throw Error('failed');
        },
        () => true,
      ),
    ).toBe(true);
    expect(
      state.dismiss(
        async () => {
          throw Error('failed');
        },
        () => true,
      ),
    ).toBe(true);
    expect(state.read()).toBe(true);
    await Promise.resolve();
    expect(
      state.dismiss(
        () => {
          throw Error('sync');
        },
        () => true,
      ),
    ).toBe(true);
  });
  it('旧文档不发请求，read晚到不改变状态；关闭后的旧false也不覆盖本页true', async () => {
    const state = create();
    const io = vi.fn(async () => true);
    expect(await state.load(io, () => false)).toBe(false);
    expect(state.dismiss(io, () => false)).toBe(false);
    expect(io).not.toHaveBeenCalled();
    let resolve!: (value: boolean) => void;
    let current = true;
    const pending = state.load(
      () =>
        new Promise<boolean>((done) => {
          resolve = done;
        }),
      () => current,
    );
    current = false;
    resolve(true);
    expect(await pending).toBe(false);
    expect(state.read()).toBe(false);
    const second = state.load(
      () =>
        new Promise<boolean>((done) => {
          resolve = done;
        }),
      () => true,
    );
    state.dismiss(
      async () => false,
      () => true,
    );
    resolve(false);
    await second;
    expect(state.read()).toBe(true);
  });
});
describe('固定原模块窄接点', () => {
  it('仅改唯一精确接点并保留前后字节', () =>
    expect(patchUnique('/*license*/ BEFORE //tail', 'BEFORE', 'AFTER')).toBe(
      '/*license*/ AFTER //tail',
    ));
  it('接点消失或重复安全拒绝', () => {
    expect(() => patchUnique('none', 'needle', 'next')).toThrow();
    expect(() => patchUnique('needle needle', 'needle', 'next')).toThrow();
  });
  it('未经固定摘要校验不得构造执行脚本', () => {
    expect(() =>
      buildClientScript({
        'content_main.js': 'export{nor as runContentMain};',
        'manifest.json': '{}',
        'default_config.content.json': '{}',
      }),
    ).toThrow('资产身份不符');
  });
});
