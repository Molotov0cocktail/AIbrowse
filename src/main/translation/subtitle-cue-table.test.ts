import { describe, expect, it, vi } from 'vitest';
import { matchesSubtitleSourceItems, parseSubtitleSourceCues } from './subtitle-cue-table';

const source = () => [
  { id: 'cue_a', start: 3, end: 6, text: 'A: Ada counted 17 stars. ' },
  { id: 'cue_b', start: 4, end: 5.5, text: 'B: I can see them too.' },
  { id: 'cue_c', start: 6, end: 6, text: '{0}' },
];
const items = () => source().map(({ start, end, text }) => ({ start, end, text }));

it('保留重叠、零时长、顺序、大小写与空白，复制后原数组变更不能改写源表', () => {
  const input = source();
  const parsed = parseSubtitleSourceCues(input)!;
  expect(parsed).toEqual(input);
  input[0].end = 4;
  input[0].text = 'changed';
  input.reverse();
  expect(parsed).toEqual(source());
  expect(Object.isFrozen(parsed)).toBe(true);
  expect(parsed.every(Object.isFrozen)).toBe(true);
});

describe('不完整/敌手源表整次拒绝', () => {
  it.each(
    [
      [],
      [source()[0], source()[0]],
      [source()[1], source()[0]],
      [{ ...source()[0], start: -1 }],
      [{ ...source()[0], end: 2 }],
      [{ ...source()[0], end: Infinity }],
      [{ ...source()[0], start: NaN }],
      [{ ...source()[0], end: Number.MAX_VALUE }],
      [{ ...source()[0], text: '' }],
      [{ ...source()[0], text: 'x'.repeat(8193) }],
      [{ ...source()[0], id: 'unsafe/id' }],
      [{ ...source()[0], translated: 'forged' }],
      new Array(1),
      Object.assign(source(), { extra: 'forged' }),
    ].map((value) => [value]),
  )('非法输入 #%#', (value) => expect(parseSubtitleSourceCues(value)).toBeNull());
  it('字段和数组访问器不执行；继承字段/敌手proxy不穿透边界', () => {
    const getter = vi.fn(() => 'secret');
    const field = Object.defineProperty(source()[0], 'text', { get: getter, enumerable: true });
    const array = Object.defineProperty([], '0', { get: getter, enumerable: true });
    expect(parseSubtitleSourceCues([field])).toBeNull();
    expect(parseSubtitleSourceCues(array)).toBeNull();
    expect(parseSubtitleSourceCues([Object.create(source()[0])])).toBeNull();
    expect(
      parseSubtitleSourceCues(
        new Proxy([], {
          getPrototypeOf: () => {
            throw Error();
          },
        }),
      ),
    ).toBeNull();
    expect(getter).not.toHaveBeenCalled();
  });
  it('恰好总预算接受，多一个字符拒绝；总cue数量有界', () => {
    const input = Array.from({ length: 128 }, (_, index) => ({
      id: 'cue_' + index,
      start: index,
      end: index + 2,
      text: 'x'.repeat(8192),
    }));
    expect(parseSubtitleSourceCues(input)).toHaveLength(128);
    input.push({ id: 'extra', start: 128, end: 129, text: 'x' });
    expect(parseSubtitleSourceCues(input)).toBeNull();
    expect(
      parseSubtitleSourceCues(
        Array.from({ length: 4097 }, (_, index) => ({
          id: 'cue_' + index,
          start: index,
          end: index + 1,
          text: 'x',
        })),
      ),
    ).toBeNull();
  });
});

it('原item必须一一覆盖：截短重叠、延长显示、丢项、重排和改写文字都不能登记', () => {
  const parsed = parseSubtitleSourceCues(source())!;
  expect(matchesSubtitleSourceItems(parsed, items())).toBe(true);
  for (const changed of [
    [{ ...items()[0], end: 4 }, ...items().slice(1)],
    [{ ...items()[0], end: 7 }, ...items().slice(1)],
    items().slice(1),
    items().reverse(),
    [{ ...items()[0], text: 'A: Ada counted 18 stars. ' }, ...items().slice(1)],
    [...items(), items()[0]],
  ])
    expect(matchesSubtitleSourceItems(parsed, changed)).toBe(false);
});

it('匹配不读getter、不允许额外字段，也不能把相同文字不同时间的轨道当同源', () => {
  const parsed = parseSubtitleSourceCues(source())!;
  const getter = vi.fn(() => parsed[0].text);
  const forged = Object.defineProperty(items()[0], 'text', { get: getter, enumerable: true });
  expect(matchesSubtitleSourceItems(parsed, [forged, ...items().slice(1)])).toBe(false);
  expect(
    matchesSubtitleSourceItems(parsed, [
      { ...items()[0], translation: 'forged' },
      ...items().slice(1),
    ]),
  ).toBe(false);
  expect(
    matchesSubtitleSourceItems(
      parsed,
      items().map((item) => ({ ...item, start: item.start + 1, end: item.end + 1 })),
    ),
  ).toBe(false);
  expect(getter).not.toHaveBeenCalled();
});
