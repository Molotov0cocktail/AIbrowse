import { describe, expect, it } from 'vitest';
import { createClientTrustedInput, CLIENT_INTERACTION_PATCHES } from './client-interaction-patch';
import { patchUnique } from './client-script';

describe('原交互真实输入边界', () => {
  it('实际派发的合成事件及伪造品牌均不授操作权限', () => {
    const allow = createClientTrustedInput({ isActive: () => true });
    const target = new EventTarget();
    let accepted = 0;
    target.addEventListener('keydown', (event) => {
      if (allow(event)) accepted++;
    });
    target.dispatchEvent(new Event('keydown'));
    expect(accepted).toBe(0);
    for (const value of [
      null,
      {},
      { isTrusted: true },
      Object.create(Event.prototype),
      new Proxy(new Event('keydown'), {}),
      new Event('mousedown'),
      new Event('mouseup'),
    ])
      expect(allow(value)).toBe(false);
    const fabricated = Object.create(Event.prototype) as Event;
    Object.defineProperty(fabricated, 'isTrusted', { get: () => true });
    expect(allow(fabricated)).toBe(false);
  });
  it('永久生命周期失效后旧闭包拒绝且不读取敌手字段', () => {
    let active = true;
    const allow = createClientTrustedInput({ isActive: () => active });
    active = false;
    expect(allow(new Event('keydown'))).toBe(false);
    expect(
      allow({
        get isTrusted() {
          throw Error('不应调用');
        },
      }),
    ).toBe(false);
  });
  it('每个接点只匹配一次，缺失或重复不能静默装载', () => {
    for (const patch of CLIENT_INTERACTION_PATCHES) {
      expect(patchUnique(patch.before, patch.before, patch.after)).toBe(patch.after);
      expect(() => patchUnique(patch.before.repeat(2), patch.before, patch.after)).toThrow();
      expect(() => patchUnique('', patch.before, patch.after)).toThrow();
    }
  });
});
