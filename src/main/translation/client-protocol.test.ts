import { expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { createFixedClientProtocol } from './client-protocol';
import { parseTranslationTermReferences } from '../../shared/translation-glossary';

const protocol = createFixedClientProtocol(parseTranslationTermReferences);
const approved = { sourceLanguage: 'en', targetLanguage: 'zh-CN' };
const google = {
  url: 'https://translate-pa.googleapis.com/v1/translateHtml',
  method: 'POST',
  headers: {
    'content-type': 'application/json+protobuf',
    'x-goog-api-key': 'aibrowse-public-client',
  },
  body: JSON.stringify([[['one', 'two'], 'en', 'zh-CN'], 'te_lib']),
  requestType: 'json',
  retry: 2,
};
it('三服务固定协议保留字段、原映射和分段往返，重试字段不成为执行策略', () => {
  const requests = [
    ['google', google],
    [
      'bing',
      {
        url: 'https://edge.microsoft.com/translate/translatetext?from=en&to=zh-Hans&isEnterpriseClient=false',
        method: 'POST',
        headers: { accept: '*/*', 'content-type': 'application/json' },
        body: '["one","two"]',
      },
    ],
    [
      'aibrowse-model',
      {
        url: 'https://aibrowse-translation.invalid/text',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"text_list":["one","two"],"source_lang":"en","target_lang":"zh-CN"}',
      },
    ],
  ] as const;
  for (const [service, raw] of requests) {
    const decoded = protocol.parse(service, approved, raw);
    expect(decoded.paragraphs).toEqual([
      { id: 'p0', text: 'one' },
      { id: 'p1', text: 'two' },
    ]);
    expect(decoded).not.toHaveProperty('retry');
    const result = decoded.paragraphs.map((p) => ({ id: p.id, text: '译' + p.text }));
    expect(protocol.encode(service, result, decoded.paragraphs)).toEqual(
      service === 'google'
        ? [['译one', '译two']]
        : service === 'bing'
          ? [{ translations: [{ text: '译one' }] }, { translations: [{ text: '译two' }] }]
          : { translations: [{ text: '译one' }, { text: '译two' }] },
    );
  }
});
it('共享codec无状态仍拒绝URL/字段/语种/服务越界和错误响应身份', () => {
  for (const raw of [
    { ...google, url: google.url + '?extra' },
    { ...google, credentials: 'include' },
    { ...google, signal: {} },
    { ...google, retry: 3 },
    { ...google, headers: { ...google.headers, Authorization: 'secret' } },
  ])
    expect(() => protocol.parse('google', approved, raw)).toThrow();
  expect(() => protocol.parse('google', { ...approved, targetLanguage: 'ja' }, google)).toThrow();
  const batch = protocol.parse('google', approved, google);
  expect(() =>
    protocol.encode('google', [{ id: 'other', text: '错' }], batch.paragraphs),
  ).toThrow();
  expect(protocol.mapLanguage('bing', 'zh-CN')).toBe('zh-Hans');
  expect(protocol.mapLanguage('aibrowse-model', 'zh-CN')).toBe('zh-CN');
});
it('原免费请求的0/1/2重试元数据均丢弃，不扩大模型协议或传输字段', () => {
  const bing = {
    url: 'https://edge.microsoft.com/translate/translatetext?from=en&to=zh-Hans&isEnterpriseClient=false',
    method: 'POST',
    headers: { accept: '*/*', 'content-type': 'application/json' },
    body: '["one","two"]',
  };
  for (const [service, request] of [
    ['google', google],
    ['bing', bing],
  ] as const) {
    const expected = protocol.parse(service, approved, request);
    for (const retry of [0, 1, 2]) {
      const decoded = protocol.parse(service, approved, { ...request, retry, timeout: 30000 });
      expect(decoded).toEqual(expected);
      expect(decoded).not.toHaveProperty('retry');
      expect(decoded).not.toHaveProperty('timeout');
    }
    for (const retry of [-1, 3, 0.5, '1', null, true])
      expect(() => protocol.parse(service, approved, { ...request, retry })).toThrow();
    for (const extra of [
      { url: request.url + '&extra=1' },
      { headers: { ...request.headers, Authorization: 'fixture' } },
      { body: '{}' },
      { credentials: 'include' },
      { unknown: true },
    ])
      expect(() => protocol.parse(service, approved, { ...request, retry: 1, ...extra })).toThrow();
    expect(() =>
      protocol.parse(service, { ...approved, targetLanguage: 'ja' }, { ...request, retry: 1 }),
    ).toThrow();
  }
  expect(() =>
    protocol.parse('aibrowse-model', approved, {
      url: 'https://aibrowse-translation.invalid/text',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"text_list":["one"],"source_lang":"en","target_lang":"zh-CN"}',
      retry: 1,
    }),
  ).toThrow();
});
it('codec与引用解析器显式序列化后不依赖Node/import或可变宿主预算', () => {
  const isolated = runInNewContext(
    `(${createFixedClientProtocol.toString()})((${parseTranslationTermReferences.toString()})).parse('google',${JSON.stringify(approved)},${JSON.stringify(google)})`,
  );
  expect(isolated).toEqual(protocol.parse('google', approved, google));
});
