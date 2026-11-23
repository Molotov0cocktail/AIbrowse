import { createHash } from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import type { WebContents, WebFrameMain } from 'electron';
import { CLIENT_INPUT_LANGUAGES } from '../../src/main/translation/client-input-policy';
import { createTranslationClientFacade } from '../../src/main/translation/client-facade';
import { InputTranslationSession } from '../../src/main/translation/input-session';
import {
  TranslationTextRuntime,
  type TranslationBatch,
} from '../../src/main/translation/text-runtime';
import type { DocumentLease } from '../../src/main/translation/document-leases';

const sourcePath = process.env.AIBROWSE_INPUT_CATALOG_SOURCE;
const additions = [
  'ber-Latn',
  'ber-Tfng',
  'mww',
  'ne',
  'ny',
  'otq',
  'sd',
  'tlh',
  'tlh-Qaak',
  'to',
  'ty',
  'yua',
];
const sourceHash = '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e';
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
function original() {
  if (!sourcePath) throw Error('原资产路径未注入');
  const source = fs.readFileSync(sourcePath, 'utf8');
  expect(sha(source)).toBe(sourceHash);
  const ni = source.slice(186261, 186972);
  const nf = source.slice(212306, 214555);
  const up = source.slice(1753399, 1755567);
  const c3 = source.slice(1763209, 1763672);
  expect(sha(ni)).toBe('e7c25dffba367cf5480ede2c54d6cc93f0cac58ec99ee51079ed43b1a8eba900');
  expect(sha(nf)).toBe('cf081db8fad605cd0546b96a2b51606152e6a8a07c141952ca571cbdf38c74b8');
  expect(sha(up)).toBe('4f6f0a495b1dfd081e17b157883bc7f18b25560d8dbf34a86517b92fc97d85d5');
  expect(sha(c3)).toBe('0a17e47f7d38e80456bcec35616059f5c42a87f8edbd2d5935a6de387ca6fdeb');
  return {
    ni: JSON.parse(ni) as string[],
    nf: (JSON.parse(nf) as string[][]).map((row) => row[0]),
    up,
    c3,
  };
}
function fixture() {
  const abort = new AbortController();
  const sender = {} as WebContents;
  const senderFrame = {} as WebFrameMain;
  const event = { sender, senderFrame };
  const auth = { leaseId: 'catalog-review', nonce: 'a'.repeat(32) };
  const lease: DocumentLease = {
    id: auth.leaseId,
    signal: abort.signal,
    identity: {
      tabId: 'review',
      webContentsId: 1,
      generation: 1,
      navigationSerial: 1,
      loadSerial: 1,
    },
  };
  const runtime = new TranslationTextRuntime({
    validate: (id, nonce, contents, frame) =>
      id === auth.leaseId &&
      nonce === auth.nonce &&
      contents === sender &&
      frame === senderFrame &&
      !abort.signal.aborted
        ? lease
        : null,
  });
  const translate = vi.fn(async (batch: TranslationBatch) =>
    batch.paragraphs.map(({ id }) => ({ id, text: 'qualified translation' })),
  );
  const session = new InputTranslationSession({
    signal: abort.signal,
    service: 'aibrowse-model',
    isCurrent: () => !abort.signal.aborted,
    supportsLanguage: (code) => CLIENT_INPUT_LANGUAGES.includes(code),
    resolveAdapter: async () => ({ translate }),
  });
  runtime.grant(lease, { translate }, session);
  const facade = createTranslationClientFacade({
    settings: {
      version: 2,
      revision: 1,
      values: {
        service: 'aibrowse-model',
        sourceLanguage: 'auto',
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'zh-CN',
        translationMode: 'dual',
        translationPosition: 'after',
        translationTheme: 'none',
        pcFloatBall: { enable: false },
      },
    },
    manifest: {},
    documentUrl: 'https://review.test/',
    getControlledConfig: async (_url, config) => config,
    host: {
      beginInput: (value) => runtime.beginInput(event, { ...auth, ...value }),
      cancelInput: async (value) => runtime.cancelInput(event, { ...auth, ...value }),
      translate: (value) => runtime.translate(event, { ...auth, ...value }),
      cancel: async (value) => runtime.cancel(event, { ...auth, ...value }),
    },
  });
  const call = (method: string, data?: unknown) =>
    facade.browser.runtime.sendMessage({
      from: 'content:main',
      to: 'background:main',
      payload: { method, data },
    });
  const config = async () =>
    (
      (await call('getUserConfig')).data as {
        translationServices: { custom1: { langs: string; url: string } };
      }
    ).translationServices.custom1;
  return {
    facade,
    config,
    call,
    translate,
    runtime,
    session,
    event,
    auth,
    close: () => {
      facade.dispose();
      runtime.dispose();
      abort.abort();
    },
  };
}
const request = (target: string) => ({
  url: 'https://aibrowse-translation.invalid/text',
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    source_lang: 'en',
    target_lang: target,
    text_list: ['Synthetic sentence.'],
  }),
});

describe('目录后继独立边界', () => {
  it('生产custom1提供128目录且原请求固定地址未变，返回副本不能改主目录', async () => {
    const f = fixture();
    const config = await f.config();
    expect(config.langs.split(',')).toEqual(['auto', ...CLIENT_INPUT_LANGUAGES]);
    expect(new Set(config.langs.split(',')).size).toBe(128);
    expect(config.url).toBe('https://aibrowse-translation.invalid/text');
    config.langs = 'auto,xx';
    expect((await f.config()).langs.split(',')).toHaveLength(128);
    expect(Object.isFrozen(CLIENT_INPUT_LANGUAGES)).toBe(true);
    f.close();
  });
  it('127目标只扩展候选目录，每次grant仍仅requested与en，第三目标不能出私有codec', async () => {
    const f = fixture();
    const grant = await f.facade.inputTransport.begin({
      operationId: 'review',
      purpose: 'input',
      requestedTargetLanguage: 'ne',
    });
    expect(grant.targetLanguages).toEqual(['ne', 'en']);
    for (const target of ['ja', 'tlh-Qaak', 'xx', 'auto']) {
      await expect(
        f.facade.inputTransport.fetch({
          operationId: grant.operationId,
          generation: grant.generation,
          request: request(target),
        }),
      ).rejects.toThrow();
    }
    expect(f.translate).not.toHaveBeenCalled();
    await f.facade.inputTransport.fetch({
      operationId: grant.operationId,
      generation: grant.generation,
      request: request('ne'),
    });
    expect(f.translate).toHaveBeenCalledOnce();
    expect(f.translate.mock.calls[0][0].targetLanguage).toBe('ne');
    f.close();
  });
  it.each(['endpoint', 'service', 'headers', 'getter'] as const)(
    '目录扩展不开放%s能力或副作用',
    async (kind) => {
      const f = fixture();
      const grant = await f.facade.inputTransport.begin({
        operationId: 'review',
        purpose: 'input',
        requestedTargetLanguage: 'ne',
      });
      const value = request('ne');
      const getter = vi.fn(() => value.body);
      if (kind === 'endpoint') value.url = 'https://not-approved.test/translate';
      if (kind === 'service') Object.assign(value, { service: 'google' });
      if (kind === 'headers') Object.assign(value.headers, { authorization: 'synthetic' });
      if (kind === 'getter')
        Object.defineProperty(value, 'body', { get: getter, enumerable: true });
      await expect(
        f.facade.inputTransport.fetch({
          operationId: grant.operationId,
          generation: grant.generation,
          request: value,
        }),
      ).rejects.toThrow();
      expect(getter).not.toHaveBeenCalled();
      expect(f.translate).not.toHaveBeenCalled();
      f.close();
    },
  );
  it('原页面用途仍仅冻结目标zh-CN，目录中的ne不能借普通fetch授权', async () => {
    const f = fixture();
    await expect(f.call('fetch', request('ne'))).rejects.toThrow();
    expect(f.translate).not.toHaveBeenCalled();
    await expect(f.call('fetch', request('zh-CN'))).resolves.toMatchObject({ ok: true });
    expect(f.translate).toHaveBeenCalledOnce();
    f.close();
  });
  it('未知目标与content附带service/URL仍在begin前拒绝', async () => {
    const f = fixture();
    for (const payload of [
      { operationId: 'one', requestedTargetLanguage: 'xx-Unknown' },
      { operationId: 'two', requestedTargetLanguage: 'ne', service: 'google' },
      { operationId: 'three', requestedTargetLanguage: 'ne', url: 'https://not-approved.test' },
    ]) {
      expect(await f.runtime.beginInput(f.event, { ...f.auth, ...payload })).toBeNull();
    }
    expect(f.translate).not.toHaveBeenCalled();
    f.close();
  });
});

describe.skipIf(!sourcePath)('固定原资产后继独立回放', () => {
  it('实际ni集合等于auto加主进程127目录，新增12项齐全无其他扩张', () => {
    const { ni, nf } = original();
    expect(ni).toHaveLength(128);
    expect([...ni].sort()).toEqual(['auto', ...CLIENT_INPUT_LANGUAGES].sort());
    expect(nf).toHaveLength(116);
    expect(nf.every((code) => ni.includes(code))).toBe(true);
    expect(ni.filter((code) => !nf.includes(code)).sort()).toEqual([...additions].sort());
  });
  it.each([['en', 'zh-CN'], ['zh-CN', 'en'], ['en', 'ja'], ...additions.map((to) => ['en', to])])(
    '实际up/c3 %s→%s经私有codec与main目标grant只调用一次',
    async (from, to) => {
      const f = fixture();
      const pieces = original();
      const config = await f.config();
      const grant = await f.facade.inputTransport.begin({
        operationId: 'review',
        purpose: 'input',
        requestedTargetLanguage: to,
      });
      const context = vm.createContext({
        om: ['{{', '}}'],
        ye: Error,
        send: (value: unknown) =>
          f.facade.inputTransport.fetch({
            operationId: grant.operationId,
            generation: grant.generation,
            request: JSON.parse(JSON.stringify(value)),
          }),
      });
      const result: unknown = await vm.runInContext(
        `class Bt{constructor(t){this.serviceConfig=t;this.requestTimeout=30000;this.retry=2;this.headerConfigs={}}handleBodyHeaders(h){return h}request(a){return send(a)}}const up=${pieces.up};const c3=${pieces.c3};new c3(${JSON.stringify(config)},{},{},false).translateList({text:['Synthetic sentence.'],from:${JSON.stringify(from)},to:${JSON.stringify(to)}})`,
        context,
      );
      expect(JSON.parse(JSON.stringify(result))).toMatchObject({ text: ['qualified translation'] });
      expect(f.translate).toHaveBeenCalledOnce();
      expect(f.translate.mock.calls[0][0]).toMatchObject({
        sourceLanguage: from,
        targetLanguage: to,
      });
      f.close();
    },
  );
});
