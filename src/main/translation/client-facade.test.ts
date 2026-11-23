import { describe, it, expect, vi, afterEach } from 'vitest';
import { runInNewContext } from 'node:vm';
import { createTranslationClientFacade, type ClientFacadeOptions } from './client-facade';
import { createFixedClientProtocol } from './client-protocol';
import { createTranslationInputProtocol } from '../../shared/types/translation-input';
import { createClientInputTransport } from './client-input-transport';
import { createClientHoverTransport } from './client-hover-transport';
import { createTranslationHoverProtocol } from '../../shared/types/translation-hover';
import { createTranslationSelectionProtocol } from '../../shared/types/translation-selection';
import { createClientSelectionTransport } from './client-selection-transport';
import { CLIENT_INPUT_LANGUAGES } from './client-input-policy';
import type { TranslationReply } from './text-runtime';
import { parseTranslationTermReferences } from '../../shared/translation-glossary';
const settings = {
  version: 1 as const,
  revision: 1,
  values: {
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    interfaceLanguage: 'zh-CN',
    translationMode: 'dual' as const,
    translationPosition: 'after' as const,
    translationTheme: 'none',
    pcFloatBall: { enable: true },
  },
};
const request = {
  url: 'https://aibrowse-translation.invalid/text',
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  retry: 2,
  timeout: 30000,
  credentials: 'omit',
  body: JSON.stringify({
    text_list: ['One', 'Two', 'Three'],
    source_lang: 'en',
    target_lang: 'zh-CN',
  }),
};
it('批准鼠标模式仅投影到原localConfig，不改默认或混入用户翻译配置', async () => {
  for (const value of [undefined, false, true]) {
    const f = fixture();
    const facade = createTranslationClientFacade({
      ...f.options,
      settings: {
        ...settings,
        values: {
          ...settings.values,
          ...(value === undefined ? {} : { confirmSupportMouse: value }),
        },
      },
    });
    const stored = await facade.browser.storage.local.get(null);
    expect(stored.localConfig).toEqual(value === undefined ? {} : { confirmSupportMouse: value });
    expect(stored.fullLocalUserConfig).not.toHaveProperty('confirmSupportMouse');
    await expect(
      Reflect.apply(facade.browser.storage.local.set, null, [
        { localConfig: { confirmSupportMouse: !value } },
      ]),
    ).rejects.toThrow();
    facade.dispose();
    f.dispose();
  }
});
function fixture(
  glossary?: ClientFacadeOptions['glossary'],
  savePanelEntry?: ClientFacadeOptions['savePanelEntry'],
) {
  const translate = vi.fn(
    async (
      input: Parameters<ClientFacadeOptions['host']['translate']>[0],
    ): Promise<TranslationReply> => ({
      ok: true,
      translations: input.paragraphs.map((p) => ({ id: p.id, text: '译' + p.text })),
    }),
  );
  const cancel = vi.fn(async () => true);
  const getControlledConfig = vi.fn(
    async (_url: string, config: Record<string, unknown>) => config,
  );
  const options: ClientFacadeOptions = {
    settings,
    manifest: { version: '1.34.4' },
    documentUrl: 'https://example.com/frozen',
    host: { translate, cancel },
    getControlledConfig,
    savePanelEntry,
    builtInLocales: {},
    glossary,
  };
  const facade = createTranslationClientFacade(options);
  const call = (method: string, data?: unknown) =>
    facade.browser.runtime.sendMessage({
      from: 'content:main',
      to: 'background:main',
      payload: { method, data },
    });
  return { ...facade, call, translate, cancel, getControlledConfig, options };
}
const permit = (requestId: string) => ({
  key: 'custom1',
  limit: 4,
  meta: { requestId, reason: 'process-sentence-group' },
});
afterEach(() => vi.useRealTimers());
describe('原客户端闭合生产facade', () => {
  it('拒绝诊断只含编译期方法/存储字段分类，不回显正文或未知名称', async () => {
    const f = fixture();
    await expect(
      f.call('warmupManagedHostAcceleration', {
        url: 'https://secret.invalid/',
        body: 'synthetic-sensitive',
      }),
    ).rejects.toThrow('[method:warmupManagedHostAcceleration]');
    await expect(f.call('synthetic-sensitive')).rejects.toThrow('[method:unknown]');
    await expect(
      f.browser.storage.local.set({ localConfig: { secret: 'synthetic-sensitive' } }),
    ).rejects.toThrow('[storage.set:localConfig]');
    for (const key of [
      'feature_usage_stats',
      'power-user-stats',
      'lastTranslate',
      'immersiveTranslateStoreKey_language_service_available',
      'immersiveTranslateSyncStoreKey_floatBallGuideShowCount',
      'immersiveTranslateSyncStoreKey_floatBallGuideDismissedAt',
    ]) {
      await expect(
        f.browser.storage.local.set({ [key]: { secret: 'synthetic-sensitive' } }),
      ).rejects.toThrow('[storage.set:' + key + ']');
    }
    await expect(
      f.browser.storage.local.set({ 'synthetic-sensitive': 'synthetic-sensitive' }),
    ).rejects.toThrow('[storage.set:unknown]');
    f.dispose();
  });
  it('传入原配置合并器的配置强制关闭远端规则更新', async () => {
    const f = fixture();
    const result = await f.call('getConfig');
    expect(result.data).toHaveProperty('disableRuleUpdate', true);
    expect(f.getControlledConfig).toHaveBeenCalledWith(
      'https://example.com/frozen',
      expect.objectContaining({ disableRuleUpdate: true }),
    );
    f.dispose();
  });
  it('独立输入和悬停偏好向原合并器投影实际服务ID并保留add差量', async () => {
    const f = fixture();
    const client = createTranslationClientFacade({
      ...f.options,
      settings: {
        ...settings,
        values: {
          ...settings.values,
          inputTranslationService: 'aibrowse-model',
          mouseHoverTranslationService: 'inherit',
          generalRule: { 'selectionTranslation.add': { enable: true } },
        },
      },
    });
    await client.browser.runtime.sendMessage({
      from: 'content:main',
      to: 'background:main',
      payload: { method: 'getConfig', data: {} },
    });
    expect(f.getControlledConfig.mock.calls[0][1]).toMatchObject({
      inputTranslationService: 'custom1',
      mouseHoverTranslationService: 'inherit',
      generalRule: { 'selectionTranslation.add': { enable: true } },
    });
    expect(f.translate).not.toHaveBeenCalled();
    client.dispose();
    f.dispose();
  });
  it('原术语读取来自冻结副本且只向主进程发送引用', async () => {
    const term = {
      id: 'custom-fixture',
      author: 'self' as const,
      name: '术语',
      active: true,
      glossaries: [{ k: 'One', v: '一' }],
    };
    const f = fixture({ revision: 1, terms: [term] });
    term.glossaries[0]!.v = '后继变更';
    expect(await f.call('queryAllTermsMeta')).toEqual({
      ok: true,
      data: [{ id: term.id, author: 'self', name: '术语', active: true }],
    });
    expect(await f.call('queryTerms', term.id)).toMatchObject({
      ok: true,
      data: { glossaries: [{ k: 'One', v: '一' }] },
    });
    const termRefs = [{ glossaryId: term.id, entryIndex: 0 }];
    const body = { ...JSON.parse(request.body), termRefs };
    expect(
      ((await f.call('fetch', { ...request, body: JSON.stringify(body) })) as { ok: boolean }).ok,
    ).toBe(true);
    expect(f.translate.mock.calls[0]?.[0]).toMatchObject({ termRefs });
    expect(f.translate.mock.calls[0]?.[0]).not.toHaveProperty('terms');
    f.dispose();
  });
  it('原浮球启用仅写原add差量，保留固定默认点击行为', async () => {
    const f = fixture();
    await f.call('getConfig', {});
    const config = f.getControlledConfig.mock.calls[0][1];
    expect(config).not.toHaveProperty('pcFloatBall');
    expect(config['pcFloatBall.add']).toEqual({ enable: true });
    f.dispose();
  });
  it('原Bing/Google协议精确变换，正文桥不携service端点或headers', async () => {
    for (const service of ['google', 'bing'] as const) {
      const f = fixture();
      const options = {
        ...f.options,
        settings: {
          ...f.options.settings,
          version: 2 as const,
          values: { ...f.options.settings.values, service },
        },
      };
      const client = createTranslationClientFacade(options);
      const call = (data: unknown) =>
        client.browser.runtime.sendMessage({
          from: 'content:main',
          to: 'background:main',
          payload: { method: 'fetch', data },
        });
      const data =
        service === 'google'
          ? {
              url: 'https://translate-pa.googleapis.com/v1/translateHtml',
              method: 'POST',
              headers: {
                'content-type': 'application/json+protobuf',
                'x-goog-api-key': 'aibrowse-public-client',
              },
              body: JSON.stringify([[['One', 'Two', 'Three'], 'en', 'zh-CN'], 'te_lib']),
              requestType: 'json',
              retry: 0,
              timeout: 30000,
            }
          : {
              url: 'https://edge.microsoft.com/translate/translatetext?from=en&to=zh-Hans&isEnterpriseClient=false',
              method: 'POST',
              headers: { accept: '*/*', 'content-type': 'application/json' },
              body: JSON.stringify(['One', 'Two', 'Three']),
              retry: 0,
              timeout: 30000,
              credentials: 'omit',
            };
      await call(data);
      expect(f.translate).toHaveBeenCalledOnce();
      expect(f.translate.mock.calls[0][0]).not.toHaveProperty('url');
      expect(f.translate.mock.calls[0][0]).not.toHaveProperty('service');
      await expect(call({ ...data, url: 'https://evil/' })).rejects.toThrow();
      await expect(
        call({ ...data, headers: { ...data.headers, Authorization: 'secret' } }),
      ).rejects.toThrow();
      expect(f.translate).toHaveBeenCalledOnce();
      client.dispose();
      f.dispose();
    }
  });
  it('内部文本协议向原配置合并器声明双语和仅译文的富文本能力', async () => {
    const f = fixture();
    const reply = await f.call('getConfig', {});
    expect(reply.data).toMatchObject({
      translationServices: {
        custom1: {
          enableRichTranslate: true,
          dualEnableRichTranslate: true,
          translationEnableRichTranslate: true,
        },
      },
    });
    f.dispose();
  });
  it('三段原custom1协议映射实际host并正确对应返回；请求ID唯一', async () => {
    const f = fixture();
    expect(await f.call('fetch', request)).toEqual({
      ok: true,
      data: { translations: [{ text: '译One' }, { text: '译Two' }, { text: '译Three' }] },
    });
    await f.call('fetch', request);
    expect(f.translate.mock.calls[0]?.[0].requestId).not.toBe(
      f.translate.mock.calls[1]?.[0].requestId,
    );
    expect(f.translate.mock.calls[0]?.[0]).not.toHaveProperty('url');
    f.dispose();
  });
  it('未知method/URL/headers/body字段/语种/超预算均拒绝', async () => {
    const f = fixture();
    for (const bad of [
      { ...request, url: 'https://evil.test' },
      { ...request, headers: { Authorization: 'secret' } },
      { ...request, method: 'GET' },
      { ...request, body: '{' },
      {
        ...request,
        body: JSON.stringify({ text_list: ['x'], source_lang: 'en', target_lang: 'ja' }),
      },
      {
        ...request,
        body: JSON.stringify({
          text_list: ['x'.repeat(8193)],
          source_lang: 'en',
          target_lang: 'zh-CN',
        }),
      },
      {
        ...request,
        body: JSON.stringify({
          text_list: ['x'],
          source_lang: 'en',
          target_lang: 'zh-CN',
          url: 'x',
        }),
      },
    ])
      await expect(f.call('fetch', bad)).rejects.toThrow();
    await expect(f.call('shell', {})).rejects.toThrow();
    expect(f.translate).not.toHaveBeenCalled();
    f.dispose();
  });
  it('原t0只收到冻结目标和批准快照；内容写配置/存储不伪成功', async () => {
    const f = fixture();
    const first = await f.call('getUserConfig');
    const user = first.data as Record<string, unknown>;
    user.targetLanguage = 'evil';
    await f.call('getConfig', { url: 'https://evil' });
    expect(f.getControlledConfig).toHaveBeenCalledWith(
      'https://example.com/frozen',
      expect.objectContaining({ targetLanguage: 'zh-CN', translationService: 'custom1' }),
    );
    for (const name of ['setUserConfig', 'saveTermsIfCurrent', 'setParagraphCache'])
      await expect(f.call(name, {})).rejects.toThrow();
    await expect(f.browser.storage.local.set()).rejects.toThrow();
    expect(await f.call('queryAllTermsMeta')).toEqual({ ok: true, data: [] });
    f.dispose();
  });
  it('真实permit队列最多4活跃，第5等release且重复许可拒绝', async () => {
    const f = fixture();
    for (let i = 0; i < 4; i++) await f.call('acquirePermit', permit('p' + i));
    let done = false;
    const fifth = f.call('acquirePermit', permit('p4')).then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    await f.call('releasePermit', permit('p0'));
    await fifth;
    expect(done).toBe(true);
    await expect(f.call('acquirePermit', permit('p4'))).rejects.toThrow();
    f.dispose();
  });
  it('清队列和dispose实际取消host，不接受取消后的晚结果', async () => {
    const f = fixture();
    let resolve!: (r: TranslationReply) => void;
    f.translate.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const pending = f.call('fetch', request);
    await Promise.resolve();
    await f.call('clearTranslateQueue', { key: 'custom1' });
    expect(f.cancel).toHaveBeenCalledWith({ requestId: 'client_1' });
    resolve({
      ok: true,
      translations: [
        { id: 'p0', text: 'x' },
        { id: 'p1', text: 'x' },
        { id: 'p2', text: 'x' },
      ],
    });
    await expect(pending).rejects.toThrow();
    f.dispose();
  });
  it('原Uc无服务键清理只取消当前授权队列，晚结果拒绝且还原命令完成', async () => {
    for (const data of [
      { key: undefined, meta: { reason: 'clean-engine-ctx' } },
      { meta: { reason: 'clean-engine-ctx' } },
    ]) {
      const f = fixture();
      let resolve!: (value: TranslationReply) => void;
      f.translate.mockImplementation(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      );
      const pending = f.call('fetch', request);
      const late = expect(pending).rejects.toThrow();
      let cleanup: Promise<unknown> | undefined;
      f.browser.runtime.onMessage.addListener((_message, _sender, reply) => {
        cleanup = f.call('clearTranslateQueue', data).then(() => reply({ ok: true }));
        return true;
      });
      const control = f.dispatch('restorePage');
      const controlResult = expect(control).resolves.toEqual({ ok: true });
      await expect(cleanup).resolves.toBeUndefined();
      expect(f.cancel).toHaveBeenCalledExactlyOnceWith({ requestId: 'client_1' });
      resolve({ ok: true, translations: ['p0', 'p1', 'p2'].map((id) => ({ id, text: '晚结果' })) });
      await late;
      await controlResult;
      f.dispose();
    }
  });
  it('无服务键取消必须唯一固定理由，不能跨服务或携任意数据', async () => {
    const f = fixture();
    for (const data of [
      {},
      { key: null, meta: { reason: 'clean-engine-ctx' } },
      { meta: { reason: 'other' } },
      { meta: {} },
      { meta: { reason: 'clean-engine-ctx', requestId: 'other' } },
      { meta: { reason: 'clean-engine-ctx' }, service: 'google' },
      { key: 'google', meta: { reason: 'clean-engine-ctx' } },
    ])
      await expect(f.call('clearTranslateQueue', data)).rejects.toThrow();
    expect(f.cancel).not.toHaveBeenCalled();
    f.dispose();
  });
  it('原清理无服务键不会取消另一个文档的同服务请求', async () => {
    const first = fixture(),
      second = fixture();
    let finishFirst!: (value: TranslationReply) => void;
    let finishSecond!: (value: TranslationReply) => void;
    first.translate.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
    );
    second.translate.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishSecond = resolve;
        }),
    );
    const pendingFirst = first.call('fetch', request);
    const rejected = expect(pendingFirst).rejects.toThrow();
    const pendingSecond = second.call('fetch', request);
    await first.call('clearTranslateQueue', { meta: { reason: 'clean-engine-ctx' } });
    expect(first.cancel).toHaveBeenCalledOnce();
    expect(second.cancel).not.toHaveBeenCalled();
    const result: TranslationReply = {
      ok: true,
      translations: ['p0', 'p1', 'p2'].map((id) => ({ id, text: '译文' })),
    };
    finishFirst(result);
    finishSecond(result);
    await rejected;
    await expect(pendingSecond).resolves.toMatchObject({ ok: true });
    first.dispose();
    second.dispose();
  });
  it('实际getDelay记账不是恒0，超预算等待拒绝', async () => {
    vi.useFakeTimers();
    const f = fixture();
    expect(
      await f.call('getDelay', { key: 'custom1', options: { limit: 1, interval: 1000 } }),
    ).toEqual({ ok: true, data: 0 });
    expect(
      await f.call('getDelay', { key: 'custom1', options: { limit: 1, interval: 1000 } }),
    ).toEqual({ ok: true, data: 1000 });
    for (let i = 0; i < 4; i++) await f.call('acquirePermit', permit('p' + i));
    const waiting = f.call('acquirePermit', permit('pending'));
    const rejected = expect(waiting).rejects.toThrow('超时');
    await vi.advanceTimersByTimeAsync(30001);
    await rejected;
    f.dispose();
  });
  it('factory与窄引用解析器序列化独立执行，未知通用API未暴露', () => {
    const f = fixture();
    const helpers = runInNewContext(
      `({factory:(${createTranslationClientFacade.toString()}),parseRefs:(${parseTranslationTermReferences.toString()}),protocol:(${createFixedClientProtocol.toString()}),inputProtocol:(${createTranslationInputProtocol.toString()}),inputTransport:(${createClientInputTransport.toString()}),hoverProtocol:(${createTranslationHoverProtocol.toString()}),hoverTransport:(${createClientHoverTransport.toString()}),selectionProtocol:(${createTranslationSelectionProtocol.toString()}),selectionTransport:(${createClientSelectionTransport.toString()})})`,
    ) as {
      factory: typeof createTranslationClientFacade;
      parseRefs: typeof parseTranslationTermReferences;
      protocol: typeof createFixedClientProtocol;
      inputProtocol: typeof createTranslationInputProtocol;
      inputTransport: typeof createClientInputTransport;
      hoverProtocol: typeof createTranslationHoverProtocol;
      hoverTransport: typeof createClientHoverTransport;
      selectionProtocol: typeof createTranslationSelectionProtocol;
      selectionTransport: typeof createClientSelectionTransport;
    };
    const other = helpers.factory(
      f.options,
      helpers.parseRefs,
      helpers.protocol,
      helpers.inputProtocol,
      helpers.inputTransport,
      CLIENT_INPUT_LANGUAGES,
      helpers.hoverProtocol,
      helpers.hoverTransport,
      helpers.selectionProtocol,
      helpers.selectionTransport,
    );
    expect(Object.getPrototypeOf(other.browser)).not.toBe(null);
    expect(other.browser.runtime).not.toHaveProperty('connect');
    expect(other.browser).not.toHaveProperty('tabs');
    expect(() => other.browser.runtime.getURL()).toThrow();
    other.dispose();
    f.dispose();
  });
  it('dispose同步拒绝已claim命令并清timer，晚reply不能成功', async () => {
    vi.useFakeTimers();
    const f = fixture();
    let reply!: (value: unknown) => void;
    f.browser.runtime.onMessage.addListener((_m, _s, respond) => {
      reply = respond;
      return true;
    });
    const pending = f.dispatch('translatePage');
    const rejected = expect(pending).rejects.toThrow();
    f.dispose();
    reply({ ok: true });
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });
  it('listener异常不留下命令timer', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.browser.runtime.onMessage.addListener(() => {
      throw new Error('private');
    });
    await expect(f.dispatch('translatePage')).rejects.toThrow('内容命令失败');
    expect(vi.getTimerCount()).toBe(0);
    f.dispose();
  });
  it('原命令内部清旧网络队列不取消该控制命令确认', async () => {
    const f = fixture();
    f.browser.runtime.onMessage.addListener((_m, _s, reply) => {
      void f.call('clearTranslateQueue', { key: 'custom1' }).then(() => reply({ ok: true }));
      return true;
    });
    await expect(f.dispatch('restorePage')).resolves.toEqual({ ok: true });
    f.dispose();
  });
});

describe('侧栏能力不经通用原消息授权', () => {
  it('公开方法名与任意target不能绕过私有事件意图', async () => {
    const client = fixture();
    for (const method of [
      'toggleSidePanel',
      'openSidePanelTab',
      'isOpenSidePanel',
      'setPanel',
      'queryPanel',
    ]) {
      await expect(client.call(method, { open: true, targetTab: 'text' })).rejects.toThrow();
    }
    expect(client.translate).not.toHaveBeenCalled();
    client.dispose();
  });
});

describe('私有浮球入口CAS配置', () => {
  it('默认不增侧栏字段，成功只更新入口且下一写使用新版本', async () => {
    const save = vi.fn(async (revision: number, entry: 'hidden' | 'hover' | 'pin') => ({
      revision: revision + 1,
      entry,
    }));
    const client = fixture(undefined, save);
    expect(
      ((await client.call('getUserConfig')).data as Record<string, unknown>)['pcFloatBall.add'],
    ).toEqual({ enable: true });
    expect(await client.savePanelEntry('hover')).toBe(true);
    expect(
      ((await client.call('getUserConfig')).data as Record<string, unknown>)['pcFloatBall.add'],
    ).toEqual({ enable: true, sidePanelEntry: 'hover' });
    expect(await client.savePanelEntry('hidden')).toBe(true);
    expect(save.mock.calls).toEqual([
      [1, 'hover'],
      [2, 'hidden'],
    ]);
    await expect(client.browser.storage.local.set()).rejects.toThrow();
    await expect(client.call('savePanelEntry', { entry: 'pin' })).rejects.toThrow();
    client.dispose();
  });
  it('CAS失败及错误回执不更新版本或配置', async () => {
    let calls = 0;
    const save = vi.fn(async (_revision: number, entry: 'hidden' | 'hover' | 'pin') => {
      calls++;
      return calls === 1
        ? null
        : calls === 2
          ? { revision: 99, entry }
          : calls === 3
            ? { revision: 2, entry: 'pin' as const }
            : { revision: 2, entry };
    });
    const client = fixture(undefined, save);
    for (let i = 0; i < 3; i++) expect(await client.savePanelEntry('hover')).toBe(false);
    expect(
      ((await client.call('getUserConfig')).data as Record<string, unknown>)['pcFloatBall.add'],
    ).toEqual({ enable: true });
    expect(await client.savePanelEntry('hover')).toBe(true);
    expect(save.mock.calls.map((c) => c[0])).toEqual([1, 1, 1, 1]);
    client.dispose();
  });
  it('并发第二意图冲突不会覆盖先成功的canonical入口', async () => {
    const replies: ((r: { revision: number; entry: 'hover' | 'hidden' } | null) => void)[] = [];
    const client = fixture(undefined, () => new Promise((r) => replies.push(r)));
    const first = client.savePanelEntry('hover'),
      second = client.savePanelEntry('hidden');
    replies[0]!({ revision: 2, entry: 'hover' });
    expect(await first).toBe(true);
    replies[1]!(null);
    expect(await second).toBe(false);
    expect(client.readPanelEntry()).toBe('hover');
    client.dispose();
  });
  it('退役后的晚回执不更新旧配置或允许后续写', async () => {
    let resolve!: (value: { revision: number; entry: 'hover' }) => void;
    const save = vi.fn(
      () =>
        new Promise<{ revision: number; entry: 'hover' }>((r) => {
          resolve = r;
        }),
    );
    const client = fixture(undefined, save);
    const pending = client.savePanelEntry('hover');
    client.dispose();
    resolve({ revision: 2, entry: 'hover' });
    expect(await pending).toBe(false);
    expect(await client.savePanelEntry('hover')).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
  });
});

it('字幕内部许可与旧交互/页面共用4并发及总请求ID，不加入browser兼容API', () => {
  const f = fixture();
  const permits = Array.from({ length: 4 }, () => f.acquireSubtitleRequest());
  expect(new Set(permits.map((permit) => permit.requestId)).size).toBe(4);
  expect(() => f.acquireSubtitleRequest()).toThrow();
  permits[0].release();
  permits[0].release();
  const next = f.acquireSubtitleRequest();
  expect(permits.map((permit) => permit.requestId)).not.toContain(next.requestId);
  expect(f.browser).not.toHaveProperty('acquireSubtitleRequest');
  f.dispose();
  expect(() => f.acquireSubtitleRequest()).toThrow();
});

it('字幕独立服务把canonical模型映射回原custom1，inherit保持原继承语义', async () => {
  for (const service of ['inherit', 'google', 'bing', 'aibrowse-model'] as const) {
    const f = fixture();
    const client = createTranslationClientFacade({
      ...f.options,
      settings: {
        ...settings,
        values: {
          ...settings.values,
          subtitleTranslateService: service,
          generalRule: { enableSubtitle: true },
        },
      },
    });
    const stored = await client.browser.storage.local.get(null);
    expect(stored.fullLocalUserConfig).toMatchObject({
      subtitleTranslateService: service === 'aibrowse-model' ? 'custom1' : service,
      generalRule: { enableSubtitle: true },
    });
    client.dispose();
    f.dispose();
  }
});
