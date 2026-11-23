import { expect, it, vi } from 'vitest';
import { installByokInput } from './ui-byok-input';
import { BYOK_BUTTON, BYOK_ROUTE } from './ui-byok';
function fixture() {
  const listeners = new Map<string, (event: Event) => void>();
  class Button {
    id = BYOK_BUTTON;
    type = 'button';
    disabled = false;
    isConnected = true;
  }
  const button = new Button();
  class InputEvent {
    trusted = true;
    node: unknown = button;
    phase = 1;
    constructor(type: string) {
      void type;
      Object.defineProperty(this, 'isTrusted', {
        get() {
          return this.trusted;
        },
      });
    }
    get target() {
      return this.node;
    }
    get eventPhase() {
      return this.phase;
    }
    preventDefault() {}
    stopImmediatePropagation() {}
  }
  const window = {
    Event: InputEvent,
    HTMLButtonElement: Button,
    location: { href: BYOK_ROUTE },
    document: { getElementById: () => button },
    addEventListener: (type: string, fn: (event: Event) => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  };
  const open = vi.fn(async () => true);
  const dispose = installByokInput(window as unknown as Window & typeof globalThis, open);
  const event = new InputEvent('click');
  const click = () => listeners.get('click')?.(event as unknown as Event);
  return { window, button, event, click, open, dispose };
}
it('真实指定点击在capture同步消费一次，不能重放', () => {
  const f = fixture();
  f.click();
  expect(f.open).toHaveBeenCalledOnce();
  f.click();
  expect(f.open).toHaveBeenCalledOnce();
});
it.each(['synthetic', 'route', 'target', 'phase', 'disabled', 'detached', 'disposed'] as const)(
  '拒绝伪造及失效输入：%s',
  (mode) => {
    const f = fixture();
    if (mode === 'synthetic') f.event.trusted = false;
    if (mode === 'route') f.window.location.href += '/extra';
    if (mode === 'target') f.event.node = {};
    if (mode === 'phase') f.event.phase = 0;
    if (mode === 'disabled') f.button.disabled = true;
    if (mode === 'detached') f.button.isConnected = false;
    if (mode === 'disposed') f.dispose();
    f.click();
    expect(f.open).not.toHaveBeenCalled();
  },
);
