import { expect, it, vi } from 'vitest';
import {
  createClientSubtitleTransport,
  type ClientSubtitleHost,
} from './client-subtitle-transport';
import { createFixedClientProtocol } from './client-protocol';
import { parseTranslationTermReferences } from '../../shared/translation-glossary';
import { createTranslationSubtitleProtocol } from '../../shared/types/translation-subtitle';
import { addClientTermReferences } from './client-glossary-patch';

const source = () => ({
  operationId: 's',
  mediaId: 'media',
  trackId: 'track',
  trackRevision: 1,
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  cues: [
    { id: 'cue_a', start: 0, end: 1, text: 'Same sentence.' },
    { id: 'cue_b', start: 2, end: 3, text: 'Same sentence.' },
  ],
});
const request = (texts = ['Same sentence.', 'Same sentence.']) => ({
  url: 'https://aibrowse-translation.invalid/text',
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text_list: texts, source_lang: 'en', target_lang: 'zh-CN' }),
});
function fixture() {
  const beginSubtitle = vi.fn(async () => ({
    operationId: 's',
    generation: 1,
    service: 'aibrowse-model',
    targetLanguage: 'zh-CN',
  }));
  const cancelSubtitle = vi.fn(async () => true);
  const translate = vi.fn<ClientSubtitleHost['translate']>(async (input) => ({
    ok: true,
    translations: input.paragraphs.map(({ id }, index) => ({ id, text: '译文' + index })),
  }));
  const release = vi.fn(),
    acquire = vi.fn(() => ({ requestId: 'request', release }));
  let active = true;
  const transport = createClientSubtitleTransport({
    host: { beginSubtitle, cancelSubtitle, translate },
    protocol: createFixedClientProtocol(parseTranslationTermReferences),
    subtitleProtocol: createTranslationSubtitleProtocol(),
    acquire,
    isActive: () => active,
  });
  return {
    transport,
    beginSubtitle,
    cancelSubtitle,
    translate,
    release,
    acquire,
    retire: () => {
      active = false;
    },
  };
}
const packet = () => ({
  operationId: 's',
  generation: 1,
  sourceCueIds: ['cue_a', 'cue_b'],
  request: request(),
});

it('实际原术语helper附加空引用等价未引用，typed字幕请求不带termRefs', async () => {
  const f = fixture();
  await f.transport.begin(source());
  const original = addClientTermReferences(request(), []);
  expect(JSON.parse(original.body).termRefs).toEqual([]);
  await expect(f.transport.fetch({ ...packet(), request: original })).resolves.toEqual({
    translations: [{ text: '译文0' }, { text: '译文1' }],
  });
  expect(f.translate).toHaveBeenCalledOnce();
  expect(f.translate.mock.calls[0][0]).not.toHaveProperty('termRefs');
  expect(f.translate.mock.calls[0][0].paragraphs).toEqual(
    source().cues.map(({ id, text }) => ({ id, text })),
  );
  f.transport.dispose();
});

it('非空原术语引用与非法元数据在permit和main前拒绝，不放松正文和cue目录门', async () => {
  const f = fixture();
  await f.transport.begin(source());
  const base = request();
  const body = JSON.parse(base.body) as Record<string, unknown>;
  const nonempty = addClientTermReferences(base, [
    { articleTerminologyIdentity: { glossaryId: 'default', entryIndex: 0 } },
  ]);
  const getter = vi.fn(() => base.body);
  for (const input of [
    { ...packet(), request: nonempty },
    ...[null, {}, 'none', [null], [{ glossaryId: 'default', entryIndex: -1 }]].map((termRefs) => ({
      ...packet(),
      request: { ...base, body: JSON.stringify({ ...body, termRefs }) },
    })),
    {
      ...packet(),
      request: Object.defineProperty({ ...base }, 'body', { enumerable: true, get: getter }),
    },
    { ...packet(), request: addClientTermReferences(request(['CHANGED', 'Same sentence.']), []) },
    { ...packet(), sourceCueIds: ['foreign', 'cue_b'], request: addClientTermReferences(base, []) },
    { ...packet(), generation: 2, request: addClientTermReferences(base, []) },
  ])
    await expect(f.transport.fetch(input)).rejects.toThrow('字幕格式');
  expect(getter).not.toHaveBeenCalled();
  expect(f.acquire).not.toHaveBeenCalled();
  expect(f.translate).not.toHaveBeenCalled();
  f.transport.dispose();
});

it('固定原codec的pN与私有cue目录一一映射，重复文字不合并或按text猜ID', async () => {
  const f = fixture();
  await f.transport.begin(source());
  expect(await f.transport.fetch(packet())).toEqual({
    translations: [{ text: '译文0' }, { text: '译文1' }],
  });
  expect(f.translate).toHaveBeenCalledWith({
    requestId: 'request',
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    subtitleOperation: { operationId: 's', generation: 1 },
    paragraphs: [
      { id: 'cue_a', text: 'Same sentence.' },
      { id: 'cue_b', text: 'Same sentence.' },
    ],
  });
  expect(f.release).toHaveBeenCalledOnce();
  f.transport.dispose();
});

it('未begin、错ID、丢项、重复ID和已变换wire text在permit与main前拒绝', async () => {
  const f = fixture();
  await expect(f.transport.fetch(packet())).rejects.toThrow('字幕格式');
  await f.transport.begin(source());
  for (const input of [
    { ...packet(), sourceCueIds: ['unknown', 'cue_b'] },
    { ...packet(), sourceCueIds: ['cue_a', 'cue_a'] },
    { ...packet(), request: request(['Same sentence.']) },
    { ...packet(), request: request(['CHANGED', 'Same sentence.']) },
    { ...packet(), generation: 2 },
    { ...packet(), url: 'https://outside.invalid' },
  ])
    await expect(f.transport.fetch(input)).rejects.toThrow();
  expect(f.acquire).not.toHaveBeenCalled();
  expect(f.translate).not.toHaveBeenCalled();
  f.transport.dispose();
});

it('Provider错ID/回序/丢项均拒绝，不把返回次序当cue身份', async () => {
  const f = fixture();
  await f.transport.begin(source());
  for (const translations of [
    [{ id: 'cue_a', text: 'only' }],
    [
      { id: 'cue_b', text: 'b' },
      { id: 'cue_a', text: 'a' },
    ],
    [
      { id: 'cue_a', text: 'a' },
      { id: 'foreign', text: 'x' },
    ],
  ]) {
    f.translate.mockResolvedValue({ ok: true, translations });
    await expect(f.transport.fetch(packet())).rejects.toThrow();
  }
  expect(f.release).toHaveBeenCalledTimes(3);
  f.transport.dispose();
});

it('cancel之后旧main结果和迟到begin不得复活，许可只在真实promise结算后释放', async () => {
  const f = fixture();
  await f.transport.begin(source());
  let finish!: (reply: Awaited<ReturnType<ClientSubtitleHost['translate']>>) => void;
  f.translate.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = f.transport.fetch(packet()),
    assertion = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(f.translate).toHaveBeenCalled());
  await f.transport.cancel({ operationId: 's', generation: 1 });
  expect(f.release).not.toHaveBeenCalled();
  finish({
    ok: true,
    translations: [
      { id: 'cue_a', text: 'late' },
      { id: 'cue_b', text: 'late' },
    ],
  });
  await assertion;
  expect(f.release).toHaveBeenCalledOnce();
  await expect(f.transport.begin(source())).rejects.toThrow();
  f.transport.dispose();
});

it('冻结源目录，调用者改原数组不能洗白wire正文', async () => {
  const f = fixture(),
    input = source();
  await f.transport.begin(input);
  input.cues[0].text = 'MUTATED';
  await expect(
    f.transport.fetch({ ...packet(), request: request(['MUTATED', 'Same sentence.']) }),
  ).rejects.toThrow();
  expect(f.translate).not.toHaveBeenCalled();
  f.transport.dispose();
});

it('开始与调用仅允许闭合字段，数组getter不执行，停用拒绝新调用', async () => {
  const f = fixture(),
    getter = vi.fn(() => 'cue_a');
  await expect(f.transport.begin({ ...source(), token: 'SECRET' })).rejects.toThrow();
  await f.transport.begin(source());
  const ids = Object.defineProperty(['cue_a', 'cue_b'], '0', { get: getter, enumerable: true });
  await expect(f.transport.fetch({ ...packet(), sourceCueIds: ids })).rejects.toThrow();
  expect(getter).not.toHaveBeenCalled();
  f.retire();
  await expect(f.transport.fetch(packet())).rejects.toThrow();
  f.transport.dispose();
});

it('host或敌手getter异常只返回固定错误并释放已占许可', async () => {
  const f = fixture();
  await f.transport.begin(source());
  f.translate.mockRejectedValue(Error('PRIVATE-BODY-KEY'));
  await expect(f.transport.fetch(packet())).rejects.toThrow('字幕格式、分片或操作不符合受控原流程');
  expect(f.release).toHaveBeenCalledOnce();
  const value = new Proxy(
    {},
    {
      getPrototypeOf() {
        throw Error('PRIVATE-PROXY');
      },
    },
  );
  await expect(f.transport.fetch(value)).rejects.toThrow('字幕格式、分片或操作不符合受控原流程');
  f.transport.dispose();
});
