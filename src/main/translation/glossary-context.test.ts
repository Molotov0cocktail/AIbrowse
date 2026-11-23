import { expect, it } from 'vitest';
import {
  freezeGlossarySnapshot,
  matchesGlossaryUrl,
  resolveGlossaryTerms,
} from './glossary-context';

const term = () => ({
  id: 'custom-a',
  author: 'self',
  name: '计算机',
  active: true,
  matches: ['fixture.test'],
  useTermNameAsDomain: true,
  i18ns: { en: { name: 'Computing' } },
  glossaries: [
    { k: 'C++', v: 'C加加', tl: 'zh-CN' },
    { k: 'cat', v: '' },
    { k: '(a+)+', v: '字面' },
  ],
});
const batch = () => ({
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  paragraphs: [{ id: 'p0', text: 'C++ cats (a+)+' }],
  termRefs: [
    { glossaryId: 'custom-a', entryIndex: 0 },
    { glossaryId: 'custom-a', entryIndex: 1 },
    { glossaryId: 'custom-a', entryIndex: 2 },
  ],
});
it('冻结词条快照并重建匹配词条、原空译法、domain和英语复数', () => {
  const input = { revision: 1, terms: [term()] };
  const snapshot = freezeGlossarySnapshot(input);
  input.terms[0].glossaries[0].v = '后改';
  expect(Object.isFrozen(snapshot.terms[0].glossaries?.[0])).toBe(true);
  expect(resolveGlossaryTerms(snapshot, 'https://fixture.test/page', batch())).toEqual([
    { source: 'C++', target: 'C加加', domain: 'Computing' },
    { source: 'cat', target: 'cat', domain: 'Computing' },
    { source: '(a+)+', target: '字面', domain: 'Computing' },
  ]);
});
it('拒绝不匹配、越界、未知引用和不活动词库，不接受页面正文为术语值', () => {
  const snapshot = freezeGlossarySnapshot({ revision: 0, terms: [term()] });
  for (const changed of [
    { ...batch(), paragraphs: [{ id: 'p0', text: 'aaaaaaaaaaaa' }] },
    { ...batch(), targetLanguage: 'fr' },
    { ...batch(), termRefs: [{ glossaryId: 'custom-a', entryIndex: 9 }] },
    { ...batch(), termRefs: [{ glossaryId: 'custom-z', entryIndex: 0 }] },
  ])
    expect(() => resolveGlossaryTerms(snapshot, 'https://fixture.test/', changed)).toThrow();
  expect(() => resolveGlossaryTerms(snapshot, 'https://other.test/', batch())).toThrow();
  expect(() =>
    resolveGlossaryTerms(
      freezeGlossarySnapshot({ revision: 0, terms: [{ ...term(), active: false }] }),
      'https://fixture.test/',
      batch(),
    ),
  ).toThrow();
  expect(
    resolveGlossaryTerms(snapshot, 'https://fixture.test/', { ...batch(), termRefs: undefined }),
  ).toEqual([]);
});
it('URL普通原语义保留，通配路径里的正则符号只按字面解释', () => {
  for (const [url, pattern, result] of [
    ['https://fixture.test/a?x=1', 'fixture.test', true],
    ['http://fixture.test/a', 'https://fixture.test', true],
    ['https://fixture.test/a?x=1', 'https://fixture.test/a', true],
    ['https://sub.fixture.test/a', '*.fixture.test', true],
    ['https://fixture.test/a', '*.fixture.test', false],
    ['https://fixture.test:8443/a', 'https://fixture.test:8443', true],
    ['https://fixture.test/a', 'https://fixture.test:8443', false],
    ['https://fixture.test/x/y', '*://fixture.test/x/*', true],
    ['https://fixture.test/aaaaab', 'https://fixture.test/(a+)+*', false],
    ['https://fixture.test/(a+)+x', 'https://fixture.test/(a+)+*', true],
  ] as const)
    expect(matchesGlossaryUrl(url, [pattern]), `${url} ${pattern}`).toBe(result);
});
it('拒绝快照重复ID、访问器、非法revision及输出预算超限', () => {
  let accessed = false;
  expect(() =>
    freezeGlossarySnapshot({
      revision: 1,
      get terms() {
        accessed = true;
        return [];
      },
    }),
  ).toThrow();
  expect(accessed).toBe(false);
  for (const input of [
    { revision: -1, terms: [] },
    { revision: 1, terms: [term(), term()] },
    { revision: 1, terms: new Array(1) },
  ])
    expect(() => freezeGlossarySnapshot(input)).toThrow();
  const entries = Array.from({ length: 40 }, (_, i) => ({ k: `term${i}`, v: '字'.repeat(1000) }));
  const snapshot = freezeGlossarySnapshot({
    revision: 1,
    terms: [{ ...term(), glossaries: entries }],
  });
  expect(() =>
    resolveGlossaryTerms(snapshot, 'https://fixture.test/', {
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      paragraphs: [{ id: 'p0', text: entries.map((e) => e.k).join(' ') }],
      termRefs: entries.map((_, entryIndex) => ({ glossaryId: 'custom-a', entryIndex })),
    }),
  ).toThrow();
});

it('default库不使用名称作领域，未启用名称覆盖时保留词条领域', () => {
  const snapshot = freezeGlossarySnapshot({
    revision: 0,
    terms: [
      { ...term(), id: 'default', glossaries: [{ k: 'CAT', v: '猫', domain: '动物', tl: 'auto' }] },
    ],
  });
  expect(
    resolveGlossaryTerms(snapshot, 'https://fixture.test/', {
      sourceLanguage: 'en',
      targetLanguage: 'fr',
      paragraphs: [{ id: 'p0', text: 'cats' }],
      termRefs: [{ glossaryId: 'default', entryIndex: 0 }],
    }),
  ).toEqual([{ source: 'CAT', target: '猫', domain: '动物' }]);
});
