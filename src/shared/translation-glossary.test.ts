import { expect, it } from 'vitest';
import { parseTranslationTermReferences as parse } from './translation-glossary';

it('闭合引用接受上限、克隆并冻结，不接受值与领域', () => {
  const input = [{ glossaryId: 'default', entryIndex: 9999 }];
  const result = parse(input);
  expect(result).toEqual(input);
  expect(result).not.toBe(input);
  expect(Object.isFrozen(result?.[0])).toBe(true);
  expect(parse([{ ...input[0], value: 'bad' }])).toBeNull();
  expect(parse([...input, ...input])).toBeNull();
  expect(
    parse(Array.from({ length: 129 }, (_, entryIndex) => ({ glossaryId: 'default', entryIndex }))),
  ).toBeNull();
});
it('拒绝原型、访问器、稀疏数组和非法索引且不调用getter', () => {
  let accessed = false;
  const getter = {
    get glossaryId() {
      accessed = true;
      return 'default';
    },
    entryIndex: 0,
  };
  for (const value of [
    null,
    {},
    [getter],
    new Array(1),
    [{ glossaryId: 'other', entryIndex: 0 }],
    [{ glossaryId: 'default', entryIndex: -1 }],
    [{ glossaryId: 'default', entryIndex: 10000 }],
    [{ glossaryId: 'default', entryIndex: 0.5 }],
    [Object.assign(Object.create({}), { glossaryId: 'default', entryIndex: 0 })],
  ])
    expect(parse(value)).toBeNull();
  expect(accessed).toBe(false);
});
