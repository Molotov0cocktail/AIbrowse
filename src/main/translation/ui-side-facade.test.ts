import { expect, it, vi } from 'vitest';
import {
  createUiSideFacade,
  parseSideLastTranslate,
  type SideTextTranslateInput,
} from './ui-side-facade';

const selection = {
  sourceLanguage: 'auto',
  targetLanguages: ['zh-CN', 'fr'],
  services: ['google-free', 'bing-free', 'custom1'],
};
function fixture() {
  let generation = 0;
  const translate = vi.fn(async (input: SideTextTranslateInput) => ({
    ok: true as const,
    translations: input.paragraphs.map((p) => ({ id: p.id, text: '译' + p.text })),
  }));
  const begin = vi.fn(async () => ({ generation: ++generation }));
  const cancel = vi.fn(async () => true);
  const side = createUiSideFacade({
    kind: 'side-panel',
    hasGesture: () => true,
    sideTextBegin: begin,
    sideTextTranslate: translate,
    sideTextCancel: cancel,
  });
  return { side, translate, begin, cancel };
}
function http(service = 'google-free', target = 'zh-CN', source = 'en') {
  if (service === 'google-free')
    return {
      url: 'https://translate-pa.googleapis.com/v1/translateHtml',
      method: 'POST',
      headers: {
        'content-type': 'application/json+protobuf',
        'x-goog-api-key': 'aibrowse-public-client',
      },
      body: JSON.stringify([[['hello'], source, target], 'te_lib']),
      retry: 2,
    };
  if (service === 'bing-free')
    return {
      url: `https://edge.microsoft.com/translate/translatetext?from=${source}&to=${target}&isEnterpriseClient=false`,
      method: 'POST',
      headers: { accept: '*/*', 'content-type': 'application/json' },
      body: JSON.stringify(['hello']),
    };
  return {
    url: 'https://aibrowse-translation.invalid/text',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text_list: ['hello'], source_lang: source, target_lang: target }),
  };
}
it('原三服务只传typed数据到main并回原协议；目标wire逆映射为已准入canonical', async () => {
  const f = fixture();
  expect(await f.side.begin(selection)).toEqual({ generation: 1 });
  expect(f.begin).toHaveBeenCalledWith({
    ...selection,
    services: ['google', 'bing', 'aibrowse-model'],
  });
  for (const service of selection.services) {
    const value = await f.side.fetch({
      generation: 1,
      service,
      request: http(service, service === 'bing-free' ? 'zh-Hans' : 'zh-CN'),
    });
    expect(JSON.stringify(value)).toContain('译hello');
    expect(f.translate.mock.lastCall?.[0]).toMatchObject({
      generation: 1,
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      paragraphs: [{ id: 'p0', text: 'hello' }],
    });
    expect(f.translate.mock.lastCall?.[0]).not.toHaveProperty('request');
  }
  expect(new Set(f.translate.mock.calls.map((c) => c[0].requestId)).size).toBe(3);
});
it('旧begin晚完成不能覆盖新代，旧fetch晚完成不能回译文', async () => {
  const f = fixture();
  let resolve!: (value: { generation: number }) => void;
  f.begin.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const old = f.side.begin(selection);
  await f.side.begin(selection);
  resolve({ generation: 2 });
  await expect(old).rejects.toThrow();
  expect(f.cancel).toHaveBeenCalledWith({ generation: 2 });
  let reply!: (value: { ok: true; translations: { id: string; text: string }[] }) => void;
  f.translate.mockImplementationOnce(
    () =>
      new Promise((r) => {
        reply = r;
      }),
  );
  const pending = f.side.fetch({ generation: 1, service: 'google-free', request: http() });
  await f.side.cancel({ generation: 1 });
  reply({ ok: true, translations: [{ id: 'p0', text: 'late' }] });
  await expect(pending).rejects.toThrow();
});
it.each([
  { ...selection, services: ['google', 'google-free'] },
  { ...selection, services: ['openai'] },
  { ...selection, targetLanguages: ['auto'] },
  { ...selection, targetLanguages: ['en', 'fr', 'de', 'ja', 'ko'] },
  { ...selection, sourceLanguage: 'en', text: 'secret' },
])('闭合begin拒绝未知服务/重复别名/语种/额外字段 %#', async (input) => {
  const f = fixture();
  await expect(f.side.begin(input)).rejects.toThrow();
  expect(f.begin).not.toHaveBeenCalled();
});
it('任意HTTP/非选语种/过期generation/termRefs均拒绝，不静默删字段', async () => {
  const f = fixture();
  await f.side.begin(selection);
  const custom = http('custom1');
  custom.body = JSON.stringify({
    text_list: ['hello'],
    source_lang: 'en',
    target_lang: 'zh-CN',
    termRefs: [],
  });
  for (const input of [
    { generation: 0, service: 'google-free', request: http() },
    { generation: 1, service: 'google-free', request: { ...http(), url: 'https://evil.test' } },
    { generation: 1, service: 'google-free', request: http('google-free', 'ja') },
    { generation: 1, service: 'custom1', request: custom },
    { generation: 1, service: 'google-free', request: http(), extra: true },
  ])
    await expect(f.side.fetch(input)).rejects.toThrow();
  expect(f.translate).not.toHaveBeenCalled();
});
it('非auto源wire恢复为原规范语言，其他源拒绝', async () => {
  const f = fixture();
  await f.side.begin({ ...selection, sourceLanguage: 'zh-CN' });
  await f.side.fetch({
    generation: 1,
    service: 'bing-free',
    request: http('bing-free', 'fr', 'zh-Hans'),
  });
  expect(f.translate.mock.lastCall?.[0].sourceLanguage).toBe('zh-CN');
  await expect(
    f.side.fetch({ generation: 1, service: 'bing-free', request: http('bing-free', 'fr', 'en') }),
  ).rejects.toThrow();
});
it.each([
  ['google-free', 'pt', 'pt-br'],
  ['bing-free', 'ku', 'ckb'],
])('auto源%s/%s逆映射避免main二次转换', async (service, wire, canonical) => {
  const f = fixture();
  await f.side.begin(selection);
  await f.side.fetch({ generation: 1, service, request: http(service, 'fr', wire) });
  expect(f.translate.mock.lastCall?.[0].sourceLanguage).toBe(canonical);
});
it('begin及lastTranslate不执行数组getter，空术语数组拒绝改原型', async () => {
  const f = fixture();
  const getter = vi.fn(() => 'google-free');
  const services = ['google-free'];
  Object.defineProperty(services, '0', { get: getter, enumerable: true });
  await expect(f.side.begin({ ...selection, services })).rejects.toThrow();
  expect(getter).not.toHaveBeenCalled();
  const state = {
    services: ['google-free'],
    langs: ['zh-CN'],
    sourceLang: 'auto',
    autoDetectLang: 'en',
    professionalModeEnabled: true,
    glossaryIds: [],
    text: '',
  };
  expect(parseSideLastTranslate({ ...state, services })).toBeNull();
  expect(getter).not.toHaveBeenCalled();
  Object.setPrototypeOf(state.glossaryIds, null);
  expect(parseSideLastTranslate(state)).toBeNull();
});
it('跨begin仍保留1Mi字符累计预算', async () => {
  const f = fixture();
  const request = http('custom1');
  request.body = JSON.stringify({
    text_list: ['x'.repeat(8192)],
    source_lang: 'en',
    target_lang: 'zh-CN',
  });
  await f.side.begin(selection);
  for (let i = 0; i < 128; i++) await f.side.fetch({ generation: 1, service: 'custom1', request });
  await f.side.begin(selection);
  await expect(
    f.side.fetch({ generation: 2, service: 'google-free', request: http() }),
  ).rejects.toThrow();
  expect(f.translate).toHaveBeenCalledTimes(128);
});
it('主响应拒绝错id/额外HTML字段，错误文本不泄漏', async () => {
  const f = fixture();
  await f.side.begin(selection);
  for (const response of [
    { ok: true as const, translations: [{ id: 'wrong', text: 'bad' }] },
    { ok: true as const, translations: [{ id: 'p0', text: 'bad', html: '<img>' }] },
  ]) {
    f.translate.mockResolvedValueOnce(response);
    await expect(
      f.side.fetch({ generation: 1, service: 'google-free', request: http() }),
    ).rejects.toThrow();
  }
  f.translate.mockRejectedValueOnce(new Error('private-provider-secret'));
  await expect(
    f.side.fetch({ generation: 1, service: 'google-free', request: http() }),
  ).rejects.not.toThrow('private-provider-secret');
});
it('跨begin仍保留累计512次预算与唯一requestId', async () => {
  const f = fixture();
  await f.side.begin(selection);
  for (let i = 0; i < 512; i++) {
    const generation = i < 256 ? 1 : 2;
    if (i === 256) await f.side.begin(selection);
    await f.side.fetch({ generation, service: 'google-free', request: http() });
  }
  await f.side.begin(selection);
  await expect(
    f.side.fetch({ generation: 3, service: 'google-free', request: http() }),
  ).rejects.toThrow();
  expect(f.translate).toHaveBeenCalledTimes(512);
  expect(new Set(f.translate.mock.calls.map((c) => c[0].requestId)).size).toBe(512);
});
it('真实手势和side kind缺失均不能begin', async () => {
  for (const options of [
    { kind: 'popup' as const, hasGesture: () => true },
    { kind: 'side-panel' as const, hasGesture: () => false },
  ]) {
    const begin = vi.fn();
    await expect(
      createUiSideFacade({ ...options, sideTextBegin: begin }).begin(selection),
    ).rejects.toThrow();
    expect(begin).not.toHaveBeenCalled();
  }
});
it('原scheduler闭合字段、四槽排队、取消唤醒；迟到release不借新代授权', async () => {
  const f = fixture();
  await f.side.begin(selection);
  const permit = (id: string) => ({
    key: 'google-free',
    limit: 4,
    meta: { requestId: id, reason: 'process-sentence-group' },
  });
  for (let i = 0; i < 4; i++) await f.side.scheduler('acquirePermit', permit('a' + i));
  let done = false;
  const fifth = f.side.scheduler('acquirePermit', permit('a4')).then(() => {
    done = true;
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(done).toBe(false);
  await f.side.scheduler('releasePermit', permit('a0'));
  await fifth;
  const queued = f.side.scheduler('acquirePermit', permit('a5')).catch(() => 'cancelled');
  await Promise.resolve();
  await Promise.resolve();
  await f.side.cancel({ generation: 1 });
  expect(await queued).toBe('cancelled');
  await expect(f.side.begin({})).rejects.toThrow();
  expect(await f.side.scheduler('releasePermit', permit('a1'))).toBeNull();
  await expect(f.side.scheduler('releasePermit', permit('a1'))).rejects.toThrow();
  await f.side.begin(selection);
  await expect(
    f.side.scheduler('getDelay', { key: 'openai', options: { limit: 10, interval: 1050 } }),
  ).rejects.toThrow();
  await expect(
    f.side.scheduler('acquirePermit', { ...permit('new'), path: 'secret' }),
  ).rejects.toThrow();
  await expect(
    f.side.scheduler('acquirePermit', {
      ...permit('new'),
      meta: { requestId: 'new', reason: 'arbitrary' },
    }),
  ).rejects.toThrow();
  expect(
    await f.side.scheduler('getDelay', {
      key: 'google-free',
      options: { limit: 10, interval: 1050 },
    }),
  ).toBe(0);
});
