import { describe, expect, it } from 'vitest';
import { parseClientLocaleTree, selectClientLocales } from './client-locales';

describe('固定原客户端语言资产', () => {
  it('保留原嵌套字典及文字并阻止后续修改', () => {
    const original = {
      en: { hello: 'Hello', nested: { title: 'Title' } },
      'zh-CN': { hello: '你好' },
    };
    const parsed = parseClientLocaleTree(original);
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(original));
    original.en.hello = 'modified';
    expect(parsed.en).toMatchObject({ hello: 'Hello' });
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.en)).toBe(true);
  });
  it('伪造资产及非对象字典不接受', () => {
    expect(() => selectClientLocales(Buffer.from('{}'), 'en')).toThrow('身份不符');
    for (const value of [
      null,
      [],
      'hello',
      { en: true },
      { en: 12 },
      { en: ['text'] },
      { en: 'x'.repeat(16385) },
    ])
      expect(() => parseClientLocaleTree(value)).toThrow();
  });
  it('危险键访问器及超深结构失败且不触发getter', () => {
    expect(() => parseClientLocaleTree(JSON.parse('{"en":{"__proto__":{}}}'))).toThrow();
    expect(() =>
      parseClientLocaleTree({
        get en() {
          throw Error('不应读取');
        },
      }),
    ).toThrow('访问器');
    let nested: unknown = 'text';
    for (let i = 0; i < 18; i++) nested = { child: nested };
    expect(() => parseClientLocaleTree(nested)).toThrow('越界');
  });
});
