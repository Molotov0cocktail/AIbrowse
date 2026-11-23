import { expect, it, vi } from 'vitest';
import vm from 'node:vm';
import { createTranslationSubtitleProtocol } from './translation-subtitle';

const p = createTranslationSubtitleProtocol();
const begin = () => ({
  operationId: 'op',
  mediaId: 'media',
  trackId: 'track',
  trackRevision: 1,
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  cues: [
    { id: 'a', start: 0, end: 2, text: ' A ' },
    { id: 'b', start: 1, end: 1, text: 'B' },
  ],
});
const batch = () => ({
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  paragraphs: [{ id: 'a', text: ' A ' }],
});

it('字幕闭合协议复制冻结并精确保留零时长、重叠与空白', () => {
  const input = begin(),
    result = p.parseBegin(input)!;
  expect(result).toEqual(input);
  input.cues[0].text = 'mutated';
  expect(result.cues[0].text).toBe(' A ');
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(result.cues)).toBe(true);
  expect(result.cues.every(Object.isFrozen)).toBe(true);
  expect(
    p.matchesSourceItems(
      result.cues,
      begin().cues.map(({ start, end, text }) => ({ start, end, text })),
    ),
  ).toBe(true);
});

it.each([
  { ...begin(), url: 'https://outside.invalid' },
  { ...begin(), service: 'google' },
  { ...begin(), trackRevision: 0 },
  { ...begin(), trackRevision: Number.MAX_VALUE },
  { ...begin(), targetLanguage: 'auto' },
  { ...begin(), mediaId: '../media' },
  { ...begin(), cues: [begin().cues[0], begin().cues[0]] },
  Object.create(begin()),
])('非法开始字段整次拒绝 #%#', (value) => expect(p.parseBegin(value)).toBeNull());

it('accessor、数组扩展/空洞/symbol和throwing proxy不执行正文getter', () => {
  const getter = vi.fn(() => 'secret');
  const cue = Object.defineProperty(begin().cues[0], 'text', { get: getter, enumerable: true });
  for (const value of [
    { ...begin(), cues: [cue] },
    { ...begin(), cues: new Array(1) },
    { ...begin(), cues: Object.assign(begin().cues, { extra: true }) },
    Object.assign(begin(), { [Symbol('hidden')]: true }),
    new Proxy(
      {},
      {
        getPrototypeOf: () => {
          throw Error('private');
        },
      },
    ),
  ])
    expect(p.parseBegin(value)).toBeNull();
  expect(getter).not.toHaveBeenCalled();
});

it('operation/cancel/grant只接受正整数世代及确切固定服务', () => {
  expect(p.parseOperation({ operationId: 'op', generation: 1 })).toEqual({
    operationId: 'op',
    generation: 1,
  });
  expect(p.parseCancel({ operationId: 'op' })).toEqual({ operationId: 'op' });
  for (const generation of [0, -1, NaN, Infinity, 0.5, undefined]) {
    expect(p.parseOperation({ operationId: 'op', generation })).toBeNull();
    expect(p.parseCancel({ operationId: 'op', generation })).toBeNull();
  }
  const grant = { operationId: 'op', generation: 1, service: 'google', targetLanguage: 'zh-CN' };
  expect(p.parseGrant(grant)).toEqual(grant);
  expect(p.parseGrant({ ...grant, service: 'google-pro' })).toBeNull();
  expect(p.parseGrant({ ...grant, hasKey: true })).toBeNull();
});

it('逐批恰好64KiB接受，加一、33段、重复ID和client termRefs拒绝', () => {
  const exact = {
    ...batch(),
    paragraphs: Array.from({ length: 8 }, (_, index) => ({
      id: 'p' + index,
      text: 'x'.repeat(8192),
    })),
  };
  expect(p.parseBatch(exact)?.paragraphs).toHaveLength(8);
  expect(
    p.parseBatch({ ...exact, paragraphs: [...exact.paragraphs, { id: 'last', text: 'x' }] }),
  ).toBeNull();
  expect(
    p.parseBatch({
      ...batch(),
      paragraphs: Array.from({ length: 33 }, (_, index) => ({ id: 'p' + index, text: 'x' })),
    }),
  ).toBeNull();
  expect(
    p.parseBatch({ ...batch(), paragraphs: [batch().paragraphs[0], batch().paragraphs[0]] }),
  ).toBeNull();
  expect(p.parseBatch({ ...batch(), termRefs: [] })).toBeNull();
  expect(
    p.parseBatch({ ...batch(), paragraphs: [{ ...batch().paragraphs[0], html: 'forged' }] }),
  ).toBeNull();
});

it('batch字段访问器拒绝、descriptor副本不读取Proxy get', () => {
  const getter = vi.fn(() => 'secret');
  expect(
    p.parseBatch(
      Object.defineProperty(batch(), 'sourceLanguage', { get: getter, enumerable: true }),
    ),
  ).toBeNull();
  expect(getter).not.toHaveBeenCalled();
  const proxyGet = vi.fn(() => {
    throw Error('should not read');
  });
  expect(p.parseBatch(new Proxy(batch(), { get: proxyGet }))).toEqual(batch());
  expect(proxyGet).not.toHaveBeenCalled();
});

it('自包含factory可序列化到新world，不引入main/crypto或其它模块', () => {
  const result = vm.runInNewContext(
    `const protocol=(${createTranslationSubtitleProtocol.toString()})();JSON.stringify(protocol.parseBegin(JSON.parse(input)))`,
    { input: JSON.stringify(begin()) },
  ) as string;
  expect(JSON.parse(result)).toEqual(begin());
});
