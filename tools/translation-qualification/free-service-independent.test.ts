import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import path from 'node:path';
import { FreeServiceTranslationAdapter } from '../../src/main/translation/free-service-adapter';
import { createTranslationClientFacade } from '../../src/main/translation/client-facade';
import { createTranslationUiFacade } from '../../src/main/translation/ui-facade';
import {
  TranslationClientSettingsStore,
  type TranslationClientSettings,
  type ClientSettingsSnapshot,
} from '../../src/main/translation/client-settings';
import type { TranslationBatch } from '../../src/main/translation/text-runtime';

const initial: TranslationClientSettings = {
  service: 'google',
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  interfaceLanguage: 'zh-CN',
  translationMode: 'dual',
  translationPosition: 'after',
  translationTheme: 'none',
  pcFloatBall: { enable: true },
};
const batch: TranslationBatch = {
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  paragraphs: [{ id: 'p0', text: 'Hello' }],
};
function contentFixture() {
  const translate = vi.fn(async (input: TranslationBatch) => ({
    ok: true as const,
    translations: input.paragraphs.map((p) => ({ id: p.id, text: '译文' })),
  }));
  const facade = createTranslationClientFacade({
    settings: { version: 2, revision: 1, values: initial },
    manifest: {},
    documentUrl: 'https://fixture.test/',
    getControlledConfig: async (_url, config) => config,
    host: { translate, cancel: async () => true },
  });
  const data = {
    url: 'https://translate-pa.googleapis.com/v1/translateHtml',
    method: 'POST',
    headers: {
      'content-type': 'application/json+protobuf',
      'x-goog-api-key': 'aibrowse-public-client',
    },
    body: JSON.stringify([[['Hello'], 'en', 'zh-CN'], 'te_lib']),
    retry: 0,
    timeout: 30000,
  };
  return {
    facade,
    translate,
    data,
    call: (input: unknown) =>
      facade.browser.runtime.sendMessage({
        from: 'content:main',
        to: 'background:main',
        payload: { method: 'fetch', data: input },
      }),
  };
}
describe('独立免费服务边界', () => {
  it.each([
    ['跨服务端点', { url: 'https://edge.microsoft.com/translate/translatetext?to=zh-CN' }],
    ['固定host用户名', { url: 'https://evil@translate-pa.googleapis.com/v1/translateHtml' }],
    ['额外服务', { service: 'aibrowse-model' }],
    ['重试次数', { retry: 100 }],
    ['凭据选项', { credentials: 'include' }],
    ['取消超时', { timeout: 0 }],
    ['重定向元数据', { redirect: 'follow' }],
    [
      '注入请求头',
      {
        headers: {
          'content-type': 'application/json+protobuf',
          'x-goog-api-key': 'aibrowse-public-client',
          Cookie: 'synthetic',
        },
      },
    ],
    [
      '替换公有常量',
      { headers: { 'content-type': 'application/json+protobuf', 'x-goog-api-key': 'attacker' } },
    ],
    ['覆盖目标语种', { body: JSON.stringify([[['Hello'], 'en', 'ja'], 'te_lib']) }],
    ['覆盖固定源语种', { body: JSON.stringify([[['Hello'], 'ja', 'zh-CN'], 'te_lib']) }],
    ['改变协议标记', { body: JSON.stringify([[['Hello'], 'en', 'zh-CN'], 'other']) }],
    ['非字符串段落', { body: JSON.stringify([[[{}], 'en', 'zh-CN'], 'te_lib']) }],
    ['超过段数', { body: JSON.stringify([[Array(33).fill('x'), 'en', 'zh-CN'], 'te_lib']) }],
  ])('%s在内容桥前拒绝', async (_name, patch) => {
    const f = contentFixture();
    await expect(f.call({ ...f.data, ...patch })).rejects.toThrow();
    expect(f.translate).not.toHaveBeenCalled();
    f.facade.dispose();
  });
  it('有效原协议只产生闭合typedbatch，主端点/header/服务信息不通过桥', async () => {
    const f = contentFixture();
    await f.call(f.data);
    expect(Object.keys(f.translate.mock.calls[0][0]).sort()).toEqual([
      'paragraphs',
      'requestId',
      'sourceLanguage',
      'targetLanguage',
    ]);
    f.facade.dispose();
  });
  it.each([
    { raw: [] },
    { raw: [{}] },
    { raw: [{ translations: [] }] },
    { raw: [{ translations: [{ text: 1 }] }] },
    { raw: [{ translations: [{ text: 'x'.repeat(32769) }] }] },
    { raw: [{ translations: [{ text: 'ok' }] }, { translations: [{ text: 'extra' }] }] },
  ])('恶意Bing响应不得伪造完成 %#', async ({ raw }) => {
    const transport = vi.fn<typeof fetch>(async () => Response.json(raw));
    await expect(
      new FreeServiceTranslationAdapter('bing', undefined, transport).translate(
        batch,
        new AbortController().signal,
      ),
    ).rejects.toThrow('免费翻译服务不可用');
    expect(transport).toHaveBeenCalledOnce();
  });
  it('实际流累计预算不信content-length，超限取消且只请求一次', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(131073));
        controller.enqueue(new Uint8Array(131073));
      },
      cancel,
    });
    const transport = vi.fn<typeof fetch>(
      async () => new Response(body, { headers: { 'content-length': '0' } }),
    );
    await expect(
      new FreeServiceTranslationAdapter('bing', undefined, transport).translate(
        batch,
        new AbortController().signal,
      ),
    ).rejects.toThrow('免费翻译服务不可用');
    expect(transport).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  });
  it('忽略取消的fetch晚成功仍不得交付结果或重试', async () => {
    let resolve!: (value: Response) => void;
    const transport = vi.fn<typeof fetch>(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const controller = new AbortController();
    const pending = new FreeServiceTranslationAdapter('bing', undefined, transport).translate(
      batch,
      controller.signal,
    );
    controller.abort();
    resolve(Response.json([{ translations: [{ text: 'late' }] }]));
    await expect(pending).rejects.toThrow('免费翻译服务不可用');
    expect(transport).toHaveBeenCalledOnce();
  });
  it.each([
    { ...batch, targetLanguage: 'auto' },
    { ...batch, sourceLanguage: 'en&url=evil' },
    { ...batch, paragraphs: [{ id: 'p0', text: 'x'.repeat(8193) }] },
    {
      ...batch,
      paragraphs: Array.from({ length: 9 }, (_, i) => ({ id: 'p' + i, text: 'x'.repeat(8192) })),
    },
  ])('超出请求预算/语言范围不外发 %#', async (input) => {
    const transport = vi.fn<typeof fetch>();
    await expect(
      new FreeServiceTranslationAdapter('bing', undefined, transport).translate(
        input,
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });
  it.each([
    { version: 2, revision: 1, values: { ...initial, service: undefined } },
    { version: 1, revision: 1, values: initial },
    { version: 2, revision: 0, values: initial },
    { version: 2, revision: '1', values: initial },
    { version: '2', revision: 1, values: initial },
    { version: 3, revision: 1, values: initial },
    { version: 2, revision: 1, values: { ...initial, service: 'unknown' } },
    { version: 2, revision: 1, values: { ...initial, url: 'https://evil/' } },
  ])('不合法服务迁移文件读写均拒绝且原字节保留 %#', (raw) => {
    const dir = fs.mkdtempSync(
      path.resolve('log/translation-integration-20261107/free-service-settings-'),
    );
    const file = path.join(dir, 'settings.json');
    const bytes = JSON.stringify(raw);
    fs.writeFileSync(file, bytes);
    const store = new TranslationClientSettingsStore(file, initial);
    expect(() => store.read()).toThrow('corrupt');
    expect(() => store.save(1, initial)).toThrow('corrupt');
    expect(fs.readFileSync(file, 'utf8')).toBe(bytes);
  });
  it('UI合法服务只保存CAS，不翻译；无gesture与额外服务配置拒绝', async () => {
    let gesture = false;
    const save = vi.fn(async (_revision: number, values: TranslationClientSettings) => ({
      version: 2 as const,
      revision: 2,
      values,
    }));
    const command = vi.fn();
    const facade = createTranslationUiFacade({
      read: async () => ({
        settings: { version: 2, revision: 1, values: initial },
        target: { id: 3, title: 'fixture', url: 'https://fixture.test/' },
      }),
      save,
      command,
      hasGesture: () => gesture,
      report() {},
    });
    const call = (data: unknown) =>
      facade.browser.runtime.sendMessage({ payload: { method: 'setUserConfig', data } });
    await expect(call({ translationService: 'bing' })).rejects.toThrow();
    expect(save).not.toHaveBeenCalled();
    gesture = true;
    await call({ translationService: 'bing' });
    expect(save).toHaveBeenCalledWith(1, { ...initial, service: 'bing' });
    expect(command).not.toHaveBeenCalled();
    await expect(
      call({ translationService: 'bing', translationServices: { bing: { url: 'https://evil/' } } }),
    ).rejects.toThrow();
    expect(save).toHaveBeenCalledOnce();
  });
  it('服务选择保存失败后原调用方吞掉通知错误，后继翻译仍拒绝旧服务', async () => {
    let rejectSave!: (error: Error) => void;
    const gate = new Promise<never>((_resolve, reject) => {
      rejectSave = reject;
    });
    const save = vi.fn(() => gate);
    const command = vi.fn(async () => true);
    const facade = createTranslationUiFacade({
      read: async () => ({
        settings: { version: 2, revision: 1, values: initial },
        target: { id: 3, title: 'fixture', url: 'https://fixture.test/' },
      }),
      save,
      command,
      hasGesture: () => true,
      report() {},
    });
    const persistence = facade.browser.runtime
      .sendMessage({
        payload: {
          method: 'setUserConfig',
          data: { translationService: 'bing' },
        },
      })
      .catch(() => false);
    const update = facade.browser.tabs
      .sendMessage(3, {
        payload: {
          method: 'updateTranslationService',
          data: { translationService: 'bing' },
        },
      })
      .catch(() => false);
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    rejectSave(Error('synthetic conflict'));
    await Promise.all([persistence, update]);
    await expect(
      facade.browser.tabs.sendMessage(3, { payload: { method: 'translatePage', data: {} } }),
    ).rejects.toThrow();
    expect(command).not.toHaveBeenCalled();
  });
  it('不能用无保存的服务通知授予另一个服务或使随后翻译落回旧服务', async () => {
    const command = vi.fn(async () => true);
    const save = vi.fn();
    const facade = createTranslationUiFacade({
      read: async () => ({
        settings: { version: 2, revision: 1, values: initial },
        target: { id: 3, title: 'fixture', url: 'https://fixture.test/' },
      }),
      save,
      command,
      hasGesture: () => true,
      report() {},
    });
    await expect(
      facade.browser.tabs.sendMessage(3, {
        payload: {
          method: 'updateTranslationService',
          data: { translationService: 'aibrowse-model' },
        },
      }),
    ).rejects.toThrow();
    expect(save).not.toHaveBeenCalled();
    await expect(
      facade.browser.tabs.sendMessage(3, { payload: { method: 'translatePage', data: {} } }),
    ).rejects.toThrow();
    expect(command).not.toHaveBeenCalled();
  });
  it.each([true, false])(
    '快速选择两服务，仅当前成功CAS可解锁后继翻译 oldFirst=%s',
    async (oldFirst) => {
      let saved: ClientSettingsSnapshot = { version: 2, revision: 1, values: initial };
      const releases: (() => void)[] = [];
      const save = vi.fn(async (revision: number, values: TranslationClientSettings) => {
        await new Promise<void>((resolve) => releases.push(resolve));
        if (revision !== saved.revision) throw Error('synthetic conflict');
        saved = { version: 2, revision: revision + 1, values: structuredClone(values) };
        return structuredClone(saved);
      });
      const command = vi.fn(async () => true);
      const facade = createTranslationUiFacade({
        read: async () => ({
          settings: structuredClone(saved),
          target: { id: 3, title: 'fixture', url: 'https://fixture.test/' },
        }),
        save,
        command,
        hasGesture: () => true,
        report() {},
      });
      const select = (translationService: string) => {
        const persistence = facade.browser.runtime
          .sendMessage({
            payload: {
              method: 'setUserConfig',
              data: { translationService },
            },
          })
          .catch(() => false);
        const update = facade.browser.tabs
          .sendMessage(3, {
            payload: {
              method: 'updateTranslationService',
              data: { translationService },
            },
          })
          .catch(() => false);
        return { persistence, update };
      };
      const first = select('bing');
      await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
      const second = select('custom1');
      await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
      const earlier = oldFirst ? first : second;
      const later = oldFirst ? second : first;
      releases[oldFirst ? 0 : 1]();
      await earlier.persistence;
      releases[oldFirst ? 1 : 0]();
      await Promise.all([later.persistence, first.update, second.update]);
      expect(command).not.toHaveBeenCalled();
      const next = facade.browser.tabs.sendMessage(3, {
        payload: { method: 'translatePage', data: {} },
      });
      if (oldFirst) {
        await expect(next).rejects.toThrow();
        expect(saved.values.service).toBe('bing');
        expect(command).not.toHaveBeenCalled();
      } else {
        await next;
        expect(saved.values.service).toBe('aibrowse-model');
        expect(command).toHaveBeenCalledExactlyOnceWith('translatePage', {});
      }
    },
  );
  it.each([
    { translationService: 'google', trigger: 'page' },
    { translationService: 'google', trigger: 1 },
    { translationService: 'google', trigger: 'popup', url: 'https://evil/' },
    { trigger: 'popup' },
  ])('原popup服务通知只允许固定trigger和自身service字段 %#', async (data) => {
    const command = vi.fn();
    const save = vi.fn();
    const facade = createTranslationUiFacade({
      read: async () => ({
        settings: { version: 2, revision: 1, values: initial },
        target: { id: 3, title: 'fixture', url: 'https://fixture.test/' },
      }),
      save,
      command,
      hasGesture: () => true,
      report() {},
    });
    await expect(
      facade.browser.tabs.sendMessage(3, { payload: { method: 'updateTranslationService', data } }),
    ).rejects.toThrow();
    expect(command).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });
});
