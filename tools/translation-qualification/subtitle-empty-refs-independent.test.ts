import { expect, it, vi } from 'vitest';
import { createClientSubtitleTransport } from '../../src/main/translation/client-subtitle-transport';
import { createFixedClientProtocol } from '../../src/main/translation/client-protocol';
import { parseTranslationTermReferences } from '../../src/shared/translation-glossary';
import { createTranslationSubtitleProtocol } from '../../src/shared/types/translation-subtitle';
import { addClientTermReferences } from '../../src/main/translation/client-glossary-patch';

const cue = { id: 'cue', start: 0, end: 1, text: 'Exact {0} text. ' };
function fixture() {
  const translate = vi.fn(
    async (value: { paragraphs: readonly { id: string; text: string }[] }) => ({
      ok: true as const,
      translations: value.paragraphs.map(({ id }) => ({ id, text: '译文' })),
    }),
  );
  const release = vi.fn(),
    acquire = vi.fn(() => ({ requestId: 'request', release }));
  const transport = createClientSubtitleTransport({
    host: {
      beginSubtitle: async () => ({
        operationId: 'op',
        generation: 1,
        service: 'aibrowse-model',
        targetLanguage: 'zh-CN',
      }),
      cancelSubtitle: async () => true,
      translate,
    },
    protocol: createFixedClientProtocol(parseTranslationTermReferences),
    subtitleProtocol: createTranslationSubtitleProtocol(),
    isActive: () => true,
    acquire,
  });
  const begin = () =>
    transport.begin({
      operationId: 'op',
      mediaId: 'media',
      trackId: 'track',
      trackRevision: 1,
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      cues: [cue],
    });
  const request = () => ({
    url: 'https://aibrowse-translation.invalid/text',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text_list: [cue.text], source_lang: 'en', target_lang: 'zh-CN' }),
  });
  const packet = (wire: unknown = request()) => ({
    operationId: 'op',
    generation: 1,
    sourceCueIds: [cue.id],
    request: wire,
  });
  return { transport, begin, request, packet, acquire, release, translate };
}

it('实际helper空引用与缺省完全等价，仍提交原始尾空格且typed不携带metadata', async () => {
  const f = fixture();
  try {
    await f.begin();
    const absent = await f.transport.fetch(f.packet());
    const empty = await f.transport.fetch(f.packet(addClientTermReferences(f.request(), [])));
    expect(empty).toEqual(absent);
    expect(f.translate.mock.calls).toHaveLength(2);
    expect(f.translate.mock.calls[0][0]).toEqual(f.translate.mock.calls[1][0]);
    expect(f.translate.mock.calls[0][0]).not.toHaveProperty('termRefs');
    expect(f.translate.mock.calls[0][0].paragraphs).toEqual([{ id: cue.id, text: cue.text }]);
    expect(f.release).toHaveBeenCalledTimes(2);
  } finally {
    f.transport.dispose();
  }
});

it('伪造零length与非空引用不能借空元数据例外越过严格parser或取得permit', async () => {
  const f = fixture();
  try {
    await f.begin();
    for (const termRefs of [
      null,
      false,
      0,
      '',
      {},
      { length: 0 },
      [[]],
      [{ glossaryId: 'default', entryIndex: 0 }],
      [
        { glossaryId: 'default', entryIndex: 0 },
        { glossaryId: 'default', entryIndex: 0 },
      ],
    ]) {
      const wire = f.request(),
        body = JSON.parse(wire.body) as Record<string, unknown>;
      wire.body = JSON.stringify({ ...body, termRefs });
      await expect(f.transport.fetch(f.packet(wire))).rejects.toThrow('字幕格式');
    }
    expect(f.acquire).not.toHaveBeenCalled();
    expect(f.translate).not.toHaveBeenCalled();
  } finally {
    f.transport.dispose();
  }
});

it('空元数据不改变raw/目录/世代和body闭合门，getter正文零执行', async () => {
  const f = fixture(),
    getter = vi.fn(() => f.request().body);
  try {
    await f.begin();
    const empty = addClientTermReferences(f.request(), []);
    const changed = { ...empty, body: empty.body.replace('Exact {0} text. ', 'Exact {0} text.') };
    const unknown = {
      ...empty,
      body: JSON.stringify({ ...JSON.parse(empty.body), other: 'synthetic-private' }),
    };
    const accessor = Object.defineProperty({ ...empty }, 'body', { enumerable: true, get: getter });
    for (const input of [
      f.packet(changed),
      f.packet(unknown),
      f.packet(accessor),
      { ...f.packet(empty), sourceCueIds: ['foreign'] },
      { ...f.packet(empty), generation: 2 },
    ])
      await expect(f.transport.fetch(input)).rejects.toThrow('字幕格式');
    expect(getter).not.toHaveBeenCalled();
    expect(f.acquire).not.toHaveBeenCalled();
    expect(f.translate).not.toHaveBeenCalled();
  } finally {
    f.transport.dispose();
  }
});
