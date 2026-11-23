import { expect, it } from 'vitest';
import { planSubtitleTranslationGroups } from './subtitle-grouping';

const cue = (id: string, start: number, end: number, text: string) => ({ id, start, end, text });
const groupIds = (source: unknown) =>
  planSubtitleTranslationGroups(source)?.groups.map((group) => group.sourceCueIds);

it('将跨cue短句交给同一上下文，保留原文空格、标点、时刻与ID', () => {
  const source = [
    cue('a', 0, 1, 'Ada kept '),
    cue('b', 1.2, 2, 'the {0} by the window.'),
    cue('c', 2.1, 3, '她随后'),
    cue('d', 3, 4, '走出房间。'),
  ];
  const plan = planSubtitleTranslationGroups(source)!;
  expect(plan.groups.map((group) => group.sourceCueIds)).toEqual([
    ['a', 'b'],
    ['c', 'd'],
  ]);
  expect(plan.sourceCues).toEqual(source);
  source[0].text = 'changed';
  source[1].end = 0;
  expect(plan.sourceCues[0].text).toBe('Ada kept ');
  expect(plan.sourceCues[1].end).toBe(2);
  expect(Object.isFrozen(plan.groups[0].sourceCueIds)).toBe(true);
});

it('长重叠区间、同时起点、零时长与显式说话人保持独立', () => {
  const source = [
    cue('a', 0, 0.9, 'one'),
    cue('b', 1, 5, 'long'),
    cue('c', 1, 1.5, 'short'),
    cue('d', 2, 3, 'nested'),
    cue('e', 5, 5, '{0}'),
    cue('f', 5, 6, '甲：我们走'),
    cue('g', 6, 7, '- Second voice'),
    cue('h', 7, 8, '[wind]'),
    cue('i', 8, 9, '<i>word</i>'),
    cue('j', 9, 10, 'last'),
  ];
  expect(groupIds(source)).toEqual(source.map(({ id }) => [id]));
});

it.each([
  'ANA (V.O.): Wait',
  'Jose\u0301: Wait',
  'PROFESSOR ALEXANDER RICHARDSON: Wait',
  'Wait [door slams]',
])('带说话人或音效的片段不与前后cue合并：%s', (text) => {
  const source = [cue('a', 0, 1, 'we should'), cue('b', 1, 2, text), cue('c', 2, 3, 'leave')];
  expect(groupIds(source)).toEqual([['a'], ['b'], ['c']]);
  expect(planSubtitleTranslationGroups(source)?.sourceCues).toEqual(source);
});

it('严格限制间隔、持续时间、字符和组长度，长单条完整保留', () => {
  expect(groupIds([cue('a', 0, 1, 'a'), cue('b', 1.45, 2, 'b')])).toEqual([['a', 'b']]);
  expect(groupIds([cue('a', 0, 1, 'a'), cue('b', 1.451, 2, 'b')])).toEqual([['a'], ['b']]);
  expect(groupIds([cue('a', 0, 4, 'a'), cue('b', 4, 8, 'b')])).toEqual([['a', 'b']]);
  expect(groupIds([cue('a', 0, 4, 'a'), cue('b', 4, 8.001, 'b')])).toEqual([['a'], ['b']]);
  expect(groupIds([cue('a', 0, 1, 'x'.repeat(255)), cue('b', 1, 2, 'x')])).toEqual([['a', 'b']]);
  expect(groupIds([cue('a', 0, 1, 'x'.repeat(256)), cue('b', 1, 2, 'x')])).toEqual([['a'], ['b']]);
  const source = Array.from({ length: 5 }, (_, i) => cue('a' + i, i, i + 1, 'a'));
  expect(groupIds(source)).toEqual([['a0', 'a1', 'a2', 'a3'], ['a4']]);
  const long = cue('long', 0, 30, 'x'.repeat(8192));
  expect(planSubtitleTranslationGroups([long])?.sourceCues).toEqual([long]);
});

it('完整轨道只覆盖一次，拒绝重ID、乱序和额外字段', () => {
  const source = Array.from({ length: 4096 }, (_, i) => cue('c' + i, i, i + 1, 'a'));
  expect(groupIds(source)?.flat()).toEqual(source.map(({ id }) => id));
  expect(planSubtitleTranslationGroups([source[0], source[0]])).toBeNull();
  expect(planSubtitleTranslationGroups([source[1], source[0]])).toBeNull();
  expect(planSubtitleTranslationGroups([{ ...source[0], translated: '伪造' }])).toBeNull();
});
