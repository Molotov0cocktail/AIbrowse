import { afterEach, expect, it, vi } from 'vitest';
import type { WebContents, WebFrameMain } from 'electron';
import {
  DocumentLeases,
  type UserDocumentBinding,
} from '../../src/main/translation/document-leases';
import { SubtitleTranslationSession } from '../../src/main/translation/subtitle-session';
import { RequestCapacity } from '../../src/main/translation/request-capacity';
import {
  TranslationTextRuntime,
  type TextTranslationAdapter,
  type TranslationBatch,
} from '../../src/main/translation/text-runtime';
import { createTranslationSubtitleProtocol } from '../../src/shared/types/translation-subtitle';
import { createTranslationPreloadController } from '../../src/preload/translation';
import { createClientSubtitleTransport } from '../../src/main/translation/client-subtitle-transport';
import { createFixedClientProtocol } from '../../src/main/translation/client-protocol';
import { parseTranslationTermReferences } from '../../src/shared/translation-glossary';
vi.mock('electron', () => ({
  contextBridge: { exposeInIsolatedWorld: vi.fn() },
  ipcRenderer: {},
  webFrame: {},
}));

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanups.splice(0)) dispose();
});
const source = (operationId = 'one') => ({
  operationId,
  mediaId: 'media',
  trackId: 'track',
  trackRevision: 1,
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  cues: [
    { id: 'a', start: 1, end: 5, text: 'same' },
    { id: 'b', start: 2, end: 2, text: 'same' },
  ],
});
function harness(capacity = new RequestCapacity(), adapter?: TextTranslationAdapter) {
  const controller = new AbortController();
  const sender = {} as WebContents,
    frame = {} as WebFrameMain;
  const binding: UserDocumentBinding = {
    identity: { tabId: 'tab', webContentsId: 1, generation: 1, navigationSerial: 1, loadSerial: 1 },
    webContents: sender,
    mainFrame: frame,
    signal: controller.signal,
    isCurrent: () => !controller.signal.aborted,
    release() {},
  };
  const leases = new DocumentLeases({ observeUserDocument: () => binding });
  const challenge = leases.prepare('tab')!,
    nonce = 'z'.repeat(32);
  const lease = leases.acquire(challenge.id, nonce, sender, frame)!;
  const translate = vi.fn(async (batch: TranslationBatch) => batch.paragraphs);
  const page = vi.fn(async (batch: TranslationBatch) => batch.paragraphs);
  const session = new SubtitleTranslationSession({
    signal: controller.signal,
    service: 'bing',
    targetLanguage: 'zh-CN',
    supportsLanguage: (value) => value === 'zh-CN',
    isCurrent: () => !controller.signal.aborted,
    resolveAdapter: async () => adapter ?? { translate },
  });
  const runtime = new TranslationTextRuntime(leases, capacity);
  expect(runtime.grant(lease, { translate: page }, undefined, undefined, undefined, session)).toBe(
    true,
  );
  cleanups.push(() => {
    runtime.dispose();
    leases.dispose();
  });
  const auth = { leaseId: lease.id, nonce },
    event = { sender, senderFrame: frame };
  return {
    runtime,
    session,
    controller,
    translate,
    page,
    auth,
    event,
    begin: (operationId = 'one') =>
      runtime.beginSubtitle(event, { ...auth, ...source(operationId) }),
    request: (requestId: string, operationId: string, generation: number) => ({
      ...auth,
      requestId,
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      paragraphs: source().cues.map(({ id, text }) => ({ id, text })),
      subtitleOperation: { operationId, generation },
    }),
  };
}

it.each(['inputOperation', 'hoverOperation', 'selectionOperation'])(
  '字幕混入%s在session与物理配额前拒绝',
  async (purpose) => {
    const f = harness(new RequestCapacity(1));
    const grant = (await f.begin())!;
    const packet = f.request('r', grant.operationId, grant.generation);
    expect(
      await f.runtime.translate(f.event, { ...packet, [purpose]: packet.subtitleOperation }),
    ).toEqual({ ok: false, code: 'denied' });
    expect(f.translate).not.toHaveBeenCalled();
    expect(f.page).not.toHaveBeenCalled();
    expect(await f.runtime.translate(f.event, packet)).toMatchObject({ ok: true });
  },
);

it.each(['text', 'id', 'sourceLanguage', 'targetLanguage', 'termRefs'])(
  '字幕目录篡改%s拒绝且不消耗requestID',
  async (field) => {
    const f = harness();
    const grant = (await f.begin())!;
    const packet = f.request('r', grant.operationId, grant.generation);
    const invalid =
      field === 'text'
        ? { ...packet, paragraphs: [{ id: 'a', text: 'modified' }] }
        : field === 'id'
          ? { ...packet, paragraphs: [{ id: 'outside', text: 'same' }] }
          : field === 'termRefs'
            ? { ...packet, termRefs: [] }
            : { ...packet, [field]: 'ja' };
    expect(await f.runtime.translate(f.event, invalid)).toEqual({ ok: false, code: 'denied' });
    expect(f.translate).not.toHaveBeenCalled();
    expect(f.page).not.toHaveBeenCalled();
    expect(await f.runtime.translate(f.event, packet)).toMatchObject({ ok: true });
  },
);

it('字幕取消后跨runtime普通页面仍被同一物理槽阻挡直到旧delegate真正结束', async () => {
  let settle!: (value: unknown) => void;
  const delegate = vi.fn(
    () =>
      new Promise<unknown>((resolve) => {
        settle = resolve;
      }),
  );
  const capacity = new RequestCapacity(1),
    old = harness(capacity, { translate: delegate }),
    next = harness(capacity);
  const grant = (await old.begin())!;
  const work = old.runtime.translate(
    old.event,
    old.request('old', grant.operationId, grant.generation),
  );
  await vi.waitFor(() => expect(delegate).toHaveBeenCalledOnce());
  old.controller.abort();
  expect(await work).toEqual({ ok: false, code: 'cancelled' });
  const pageRequest = {
    ...next.auth,
    requestId: 'page',
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    paragraphs: [{ id: 'a', text: 'page' }],
  };
  expect(await next.runtime.translate(next.event, pageRequest)).toEqual({
    ok: false,
    code: 'budget',
  });
  expect(next.page).not.toHaveBeenCalled();
  settle([
    { id: 'a', text: 'late' },
    { id: 'b', text: 'late' },
  ]);
  await vi.waitFor(async () =>
    expect(await next.runtime.translate(next.event, pageRequest)).toMatchObject({ ok: true }),
  );
  expect(next.page).toHaveBeenCalledOnce();
});

it('字幕begin精确sender/frame与nonce复验，不给相同外观对象文档授权', async () => {
  const f = harness();
  for (const event of [
    { ...f.event, sender: {} as WebContents },
    { ...f.event, senderFrame: {} as WebFrameMain },
    { ...f.event, senderFrame: null },
  ])
    expect(await f.runtime.beginSubtitle(event, { ...f.auth, ...source() })).toBeNull();
  expect(
    await f.runtime.beginSubtitle(f.event, { ...f.auth, nonce: 'x'.repeat(32), ...source() }),
  ).toBeNull();
  expect(await f.begin()).not.toBeNull();
});

it('同revision修改时间/顺序/语言均拒绝，旧目录仍可用；高revision撤销旧token', async () => {
  const f = harness(),
    grant = (await f.begin())!;
  const variants = [
    { ...source('bad_time'), cues: source().cues.map((cue) => ({ ...cue, end: cue.end + 1 })) },
    { ...source('bad_language'), sourceLanguage: 'ja' },
    {
      ...source('bad_id'),
      cues: source().cues.map((cue, index) => ({ ...cue, id: index ? 'a' : 'b' })),
    },
  ];
  for (const variant of variants)
    expect(await f.runtime.beginSubtitle(f.event, { ...f.auth, ...variant })).toBeNull();
  expect(
    await f.runtime.translate(f.event, f.request('first', grant.operationId, grant.generation)),
  ).toMatchObject({ ok: true });
  const newer = await f.runtime.beginSubtitle(f.event, {
    ...f.auth,
    ...source('new'),
    trackRevision: 2,
  });
  expect(newer).not.toBeNull();
  expect(
    await f.runtime.translate(f.event, f.request('late', grant.operationId, grant.generation)),
  ).toEqual({ ok: false, code: 'denied' });
  expect(await f.runtime.beginSubtitle(f.event, { ...f.auth, ...source('rollback') })).toBeNull();
});

it('重复begin拒绝不会取消原代；cancel-before-begin的ID不复活', async () => {
  const f = harness(),
    grant = (await f.begin())!;
  expect(await f.begin()).toBeNull();
  expect(
    await f.runtime.translate(f.event, f.request('live', grant.operationId, grant.generation)),
  ).toMatchObject({ ok: true });
  expect(f.runtime.cancelSubtitle(f.event, { ...f.auth, operationId: 'cancelled' })).toBe(true);
  expect(await f.begin('cancelled')).toBeNull();
});

it('解析目录逐字复制零时长重叠，getter与稀疏cue数组不执行', () => {
  const protocol = createTranslationSubtitleProtocol(),
    input = source(),
    parsed = protocol.parseBegin(input)!;
  input.cues[0].text = 'edited';
  expect(parsed.cues[0]).toEqual({ id: 'a', start: 1, end: 5, text: 'same' });
  expect(parsed.cues[1]).toEqual({ id: 'b', start: 2, end: 2, text: 'same' });
  expect(Object.isFrozen(parsed.cues[0])).toBe(true);
  const getter = vi.fn(() => 'attack');
  const hostile = source();
  Object.defineProperty(hostile.cues[0], 'text', { enumerable: true, get: getter });
  expect(protocol.parseBegin(hostile)).toBeNull();
  expect(getter).not.toHaveBeenCalled();
  expect(protocol.parseBegin({ ...source(), cues: new Array(2) })).toBeNull();
});

it('preload等待nonce期间复制字幕目录；撤销到达后迟到grant不能复活', async () => {
  const nonce = 'a'.repeat(32),
    document = {};
  let finish!: (value: unknown) => void;
  const invoke = vi.fn(async (channel: string): Promise<unknown> =>
    channel.endsWith(':begin-subtitle')
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : true,
  );
  const readNonce = vi.fn(async () => nonce);
  const c = createTranslationPreloadController({
    mainFrame: true,
    getDocument: () => document,
    readNonce,
    invoke,
  });
  await c.onAuthorization({ type: 'grant', leaseId: 'lease', nonce });
  const input = source();
  const pending = c.api.beginSubtitle(input);
  input.cues[0].text = 'mutated after caller returns';
  await vi.waitFor(() => expect(typeof finish).toBe('function'));
  expect(invoke).toHaveBeenCalledWith('translation-content:begin-subtitle', {
    leaseId: 'lease',
    nonce,
    ...source(),
  });
  await c.onAuthorization({ type: 'revoke', leaseId: 'lease' });
  finish({ operationId: 'one', generation: 1, service: 'bing', targetLanguage: 'zh-CN' });
  expect(await pending).toBeNull();
  const before = invoke.mock.calls.length;
  expect(await c.api.beginSubtitle(source('new'))).toBeNull();
  expect(invoke.mock.calls).toHaveLength(before);
});

it.each(['url', 'service', 'headers', 'cookie'])(
  'preload字幕begin禁止额外%s且无IPC',
  async (key) => {
    const nonce = 'a'.repeat(32),
      document = {},
      invoke = vi.fn(async () => true);
    const c = createTranslationPreloadController({
      mainFrame: true,
      getDocument: () => document,
      readNonce: async () => nonce,
      invoke,
    });
    await c.onAuthorization({ type: 'grant', leaseId: 'lease', nonce });
    invoke.mockClear();
    expect(await c.api.beginSubtitle({ ...source(), [key]: 'injected' })).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  },
);

it('原codec wire必须逐字等于绑定cue，不能trim或重新排序归因', async () => {
  const translate = vi.fn(
    async (input: { paragraphs: readonly { id: string; text: string }[] }) => ({
      ok: true as const,
      translations: input.paragraphs,
    }),
  );
  const acquire = vi.fn(() => ({ requestId: 'r', release() {} }));
  const transport = createClientSubtitleTransport({
    host: {
      beginSubtitle: async () => ({
        operationId: 'one',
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
  cleanups.push(transport.dispose);
  const input = {
    ...source(),
    cues: [
      { id: 'a', start: 0, end: 1, text: '  First line.  ' },
      { id: 'b', start: 0, end: 1, text: 'Second line.' },
    ],
  };
  await transport.begin(input);
  const wire = (texts: string[]) => ({
    url: 'https://aibrowse-translation.invalid/text',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text_list: texts, source_lang: 'en', target_lang: 'zh-CN' }),
  });
  for (const texts of [
    ['First line.', 'Second line.'],
    ['Second line.', '  First line.  '],
  ])
    await expect(
      transport.fetch({
        operationId: 'one',
        generation: 1,
        sourceCueIds: ['a', 'b'],
        request: wire(texts),
      }),
    ).rejects.toThrow();
  expect(acquire).not.toHaveBeenCalled();
  expect(translate).not.toHaveBeenCalled();
  await expect(
    transport.fetch({
      operationId: 'one',
      generation: 1,
      sourceCueIds: ['a', 'b'],
      request: wire(input.cues.map((c) => c.text)),
    }),
  ).resolves.toEqual({ translations: [{ text: '  First line.  ' }, { text: 'Second line.' }] });
  expect(translate).toHaveBeenCalledOnce();
});
