import { expect, it } from 'vitest';
import { validateArticleTermProposals } from './article-term-proposals';

const batch = {
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  paragraphs: [
    { id: 'intro', text: 'Ada studies Fermat.' },
    { id: 'next', text: 'ada catalogs blue stars.' },
  ],
};
const ada = { source: 'Ada', target: '艾达', paragraphId: 'intro', start: 0, end: 3 };
const fermat = { source: 'Fermat', target: '费马', paragraphId: 'intro', start: 12, end: 18 };
const term = (rows: unknown, input: unknown = batch) =>
  validateArticleTermProposals(input, JSON.stringify(rows), []);

it('只保留精确来源片段，通过的建议以不可变纯数据返回', () => {
  const result = term([ada, fermat]);
  expect(result).toEqual([ada, fermat]);
  expect(Object.isFrozen(result)).toBe(true);
  expect(result?.every(Object.isFrozen)).toBe(true);
  expect(term([])).toEqual([]);
});

it('已有手工术语保留优先权，模型建议不会替换原译法', () => {
  const manual = [{ source: 'ADA', target: '阿达' }];
  expect(validateArticleTermProposals(batch, JSON.stringify([ada, fermat]), manual)).toEqual([
    fermat,
  ]);
  expect(manual).toEqual([{ source: 'ADA', target: '阿达' }]);
});

it('拒绝不存在、错段、错位、重复、含标记或额外字段的模型建议', () => {
  for (const candidate of [
    { ...ada, source: 'Bob' },
    { ...ada, paragraphId: 'next' },
    { ...ada, start: 1, end: 4 },
    { ...ada, start: -1, end: 2 },
    { ...ada, start: 0.5, end: 3.5 },
    { ...ada, target: '<img>' },
    { ...ada, target: '艾\n达' },
    { ...ada, target: '艾\u202e达' },
    { ...ada, store: true },
  ]) {
    expect(term([candidate])).toBeNull();
  }
  const repeated = { ...ada, source: 'ada', paragraphId: 'next' };
  expect(term([ada, repeated])).toBeNull();
});

it('旧正文变化或超出输入、响应预算时整次拒绝', () => {
  expect(
    term([ada], { ...batch, paragraphs: [{ id: 'intro', text: 'Eve studies Fermat.' }] }),
  ).toBeNull();
  expect(term([ada], { ...batch, url: 'https://example.test' })).toBeNull();
  expect(term(Array.from({ length: 33 }, () => ada))).toBeNull();
  expect(validateArticleTermProposals(batch, ' '.repeat(32769), [])).toBeNull();
});
