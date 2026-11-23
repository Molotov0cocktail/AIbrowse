import { EventEmitter } from 'node:events';
import type { BrowserWindow, WebContentsView } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { TranslationPanelDock } from './panel-dock';

function fixture() {
  const renderer = new EventEmitter();
  let visible = true,
    size = [1000, 800];
  const owner = Object.assign(new EventEmitter(), {
    webContents: renderer,
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    isDestroyed: () => false,
    isVisible: () => visible,
    isMinimized: () => false,
    getContentSize: () => size,
  });
  const onState = vi.fn();
  const dock = new TranslationPanelDock({ owner: owner as unknown as BrowserWindow, onState });
  const view = () => {
    let dead = false;
    const wc = Object.assign(new EventEmitter(), {
      isDestroyed: () => dead,
      close: vi.fn(() => {
        dead = true;
        wc.emit('destroyed');
      }),
    });
    return Object.assign({
      webContents: wc,
      setBounds: vi.fn(),
      setVisible: vi.fn(),
    }) as unknown as WebContentsView;
  };
  return {
    dock,
    owner,
    onState,
    view,
    hide: () => {
      visible = false;
      owner.emit('hide');
    },
    resize: () => {
      size = [500, 400];
      owner.emit('resize');
    },
  };
}
describe('原侧栏View独占停靠', () => {
  it('清理或状态消费者抛错不会漏掉自有view关闭', () => {
    const f = fixture(),
      view = f.view();
    f.onState.mockImplementation(() => {
      throw Error('通知失败');
    });
    const close = vi.fn(() => {
      throw Error('注销失败');
    });
    const token = f.dock.open(view, close);
    f.owner.contentView.removeChildView.mockImplementation(() => {
      throw Error('已移除');
    });
    expect(f.dock.close({ token })).toBe(true);
    expect(view.webContents.close).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(f.dock.state().token).toBeNull();
    f.dock.dispose();
  });
  it('首次隐藏，合法矩形才显示；替换只关旧实例，旧token不控制新实例', () => {
    const f = fixture(),
      first = f.view(),
      second = f.view(),
      closed = vi.fn();
    const old = f.dock.open(first, closed);
    expect(first.setVisible).toHaveBeenCalledWith(false);
    expect(
      f.dock.setBounds({ token: old, bounds: { x: 600, y: 100, width: 400, height: 700 } }),
    ).toBe(true);
    expect(first.setVisible).toHaveBeenLastCalledWith(true);
    const next = f.dock.open(second, vi.fn());
    expect(closed).toHaveBeenCalledOnce();
    expect(first.webContents.close).toHaveBeenCalledOnce();
    expect(f.dock.close({ token: old })).toBe(false);
    expect(f.dock.setBounds({ token: old, bounds: { x: 0, y: 0, width: 10, height: 10 } })).toBe(
      false,
    );
    expect(f.dock.state().token).toBe(next);
    f.dock.dispose();
    expect(second.webContents.close).toHaveBeenCalledOnce();
    f.dock.dispose();
  });
  it('零大小隐藏；非法/越界/隐藏窗口不显示，resize越界立即隐藏', () => {
    const f = fixture(),
      view = f.view(),
      token = f.dock.open(view, vi.fn());
    const put = (bounds: unknown) => f.dock.setBounds({ token, bounds });
    expect(put({ x: 600, y: 0, width: 400, height: 800 })).toBe(true);
    f.resize();
    expect(view.setVisible).toHaveBeenLastCalledWith(false);
    for (const bounds of [
      { x: -1, y: 0, width: 10, height: 10 },
      { x: 0, y: 0, width: NaN, height: 10 },
      { x: 499, y: 0, width: 10, height: 10 },
      { x: 0, y: 0, width: 10, height: 10, url: 'x' },
    ])
      expect(put(bounds)).toBe(false);
    expect(put({ x: 0, y: 0, width: 0, height: 0 })).toBe(true);
    expect(view.setVisible).toHaveBeenLastCalledWith(false);
    f.hide();
    expect(put({ x: 0, y: 0, width: 10, height: 10 })).toBe(false);
    f.dock.dispose();
  });
  it('主UI故障和窗口关闭只清一次自有资源，序列递增且移除监听', () => {
    const f = fixture(),
      view = f.view(),
      close = vi.fn();
    f.dock.open(view, close);
    const sequence = f.dock.state().sequence;
    f.owner.webContents.emit('render-process-gone');
    f.owner.emit('closed');
    expect(close).toHaveBeenCalledOnce();
    expect(view.webContents.close).toHaveBeenCalledOnce();
    expect(f.dock.state()).toEqual({ token: null, sequence: sequence + 1 });
    expect(f.owner.listenerCount('resize')).toBe(0);
    expect(f.dock.close()).toBe(false);
  });
});
