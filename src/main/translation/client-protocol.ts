import type { TranslationParagraph } from './text-runtime';
import type { parseTranslationTermReferences } from '../../shared/translation-glossary';
export type FixedTranslationService = 'google' | 'bing' | 'aibrowse-model';
/** Stateless pinned transport codec, shared by isolated content and original UI. */
export function createFixedClientProtocol(parseRefs: typeof parseTranslationTermReferences) {
  const INTERNAL_SERVICE = 'https://aibrowse-translation.invalid/text';
  const exact = (
    value: unknown,
    required: readonly string[],
    optional: readonly string[] = [],
  ): value is Record<string, unknown> =>
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).every((key) => {
      if (typeof key !== 'string' || (!required.includes(key) && !optional.includes(key)))
        return false;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return !!descriptor && 'value' in descriptor && descriptor.enumerable;
    }) &&
    required.every((key) => Object.hasOwn(value, key));
  const failure = (): never => {
    throw new Error('原客户端请求不受支持或不符合受控协议');
  };
  const language = (value: unknown): value is string =>
    typeof value === 'string' && /^(?:auto|[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.test(value);
  const languageMap = (service: FixedTranslationService): Record<string, string> => {
    const common: Record<string, string> = { 'pt-br': 'pt', pt: 'pt-PT' };
    const map: Record<string, string> =
      service === 'google'
        ? { ...common, 'zh-HK': 'zh-TW', fil: 'tl' }
        : {
            ...common,
            bs: 'bs-Latn',
            'zh-HK': 'zh-Hant',
            'zh-TW': 'zh-Hant',
            ku: 'kmr',
            ckb: 'ku',
            'zh-CN': 'zh-Hans',
            wyw: 'lzh',
            bn: 'bn-BD',
            hmn: 'mww',
            no: 'nb',
          };
    return service === 'aibrowse-model' ? {} : map;
  };
  const mapLanguage = (service: FixedTranslationService, code: string) =>
    languageMap(service)[code] ?? code;
  const canonicalLanguage = (service: FixedTranslationService, wire: string): string => {
    if (!language(wire)) return failure();
    if (mapLanguage(service, wire) === wire) return wire;
    const source = Object.entries(languageMap(service)).find(([, target]) => target === wire)?.[0];
    if (!source || mapLanguage(service, source) !== wire) return failure();
    return source;
  };
  const parse = (
    service: FixedTranslationService,
    approved: { sourceLanguage: string; targetLanguage: string },
    data: unknown,
  ) => {
    if (
      !['google', 'bing', 'aibrowse-model'].includes(service) ||
      !language(approved.sourceLanguage) ||
      !language(approved.targetLanguage) ||
      approved.targetLanguage === 'auto'
    )
      return failure();
    const mapped = (code: string) => mapLanguage(service, code);
    if (service !== 'aibrowse-model') {
      if (
        !exact(
          data,
          ['url', 'method', 'headers', 'body'],
          ['retry', 'timeout', 'credentials', 'requestType'],
        ) ||
        data.method !== 'POST' ||
        typeof data.url !== 'string' ||
        typeof data.body !== 'string' ||
        data.body.length > 262144 ||
        (data.retry !== undefined && data.retry !== 0 && data.retry !== 1 && data.retry !== 2) ||
        (data.timeout !== undefined && data.timeout !== 30000) ||
        (data.credentials !== undefined && data.credentials !== 'omit')
      )
        return failure();
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.body);
      } catch {
        return failure();
      }
      let texts: unknown, from: unknown, to: unknown;
      if (service === 'google') {
        if (
          data.url !== 'https://translate-pa.googleapis.com/v1/translateHtml' ||
          !exact(data.headers, ['content-type', 'x-goog-api-key']) ||
          data.headers['content-type'] !== 'application/json+protobuf' ||
          data.headers['x-goog-api-key'] !== 'aibrowse-public-client' ||
          (data.requestType !== undefined && data.requestType !== 'json') ||
          !Array.isArray(parsed) ||
          parsed.length !== 2 ||
          parsed[1] !== 'te_lib' ||
          !Array.isArray(parsed[0]) ||
          parsed[0].length !== 3
        )
          return failure();
        [texts, from, to] = parsed[0];
      } else {
        if (
          !exact(data.headers, ['accept', 'content-type']) ||
          data.headers.accept !== '*/*' ||
          data.headers['content-type'] !== 'application/json' ||
          data.requestType !== undefined
        )
          return failure();
        const url = new URL(data.url);
        const expected = new URL('https://edge.microsoft.com/translate/translatetext');
        from = url.searchParams.get('from') ?? 'auto';
        to = url.searchParams.get('to');
        if (from !== 'auto') expected.searchParams.set('from', String(from));
        expected.searchParams.set('to', String(to));
        expected.searchParams.set('isEnterpriseClient', 'false');
        if (url.href !== expected.href) return failure();
        texts = parsed;
      }
      if (
        to !== mapped(approved.targetLanguage) ||
        typeof from !== 'string' ||
        !language(from) ||
        (approved.sourceLanguage !== 'auto' && from !== mapped(approved.sourceLanguage))
      )
        return failure();
      // Pinned free clients report retry=1 for side text and default to 2 even with zero config.
      // Discard the bounded metadata: the main adapter still performs one physical request.
      data = {
        url: INTERNAL_SERVICE,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text_list: texts, source_lang: from, target_lang: to }),
      };
    }
    if (
      !exact(data, ['url', 'method', 'headers', 'body'], ['retry', 'timeout', 'credentials']) ||
      data.url !== INTERNAL_SERVICE ||
      data.method !== 'POST' ||
      !exact(data.headers, ['content-type']) ||
      data.headers['content-type'] !== 'application/json' ||
      typeof data.body !== 'string' ||
      data.body.length > 262144 ||
      (data.retry !== undefined && data.retry !== 2) ||
      (data.timeout !== undefined && data.timeout !== 30000) ||
      (data.credentials !== undefined && data.credentials !== 'omit')
    )
      return failure();
    let body: unknown;
    try {
      body = JSON.parse(data.body);
    } catch {
      return failure();
    }
    if (
      !exact(
        body,
        ['text_list', 'source_lang', 'target_lang'],
        service === 'aibrowse-model' ? ['termRefs'] : [],
      ) ||
      !Array.isArray(body.text_list) ||
      body.text_list.length < 1 ||
      body.text_list.length > 32 ||
      !language(body.source_lang) ||
      body.target_lang !== mapped(approved.targetLanguage) ||
      (approved.sourceLanguage !== 'auto' && body.source_lang !== mapped(approved.sourceLanguage))
    )
      return failure();
    let total = 0;
    const termRefs = Object.hasOwn(body, 'termRefs') ? parseRefs(body.termRefs) : undefined;
    if (termRefs === null) return failure();
    const paragraphs: { id: string; text: string }[] = [];
    for (let i = 0; i < body.text_list.length; i++) {
      const text: unknown = body.text_list[i];
      if (typeof text !== 'string' || !text.length || text.length > 8192) return failure();
      total += text.length;
      if (total > 65536) return failure();
      paragraphs.push({ id: 'p' + i, text });
    }
    return {
      sourceLanguage: body.source_lang,
      targetLanguage: mapped(approved.targetLanguage),
      paragraphs,
      ...(termRefs === undefined ? {} : { termRefs }),
    };
  };
  const encode = (
    service: FixedTranslationService,
    value: readonly TranslationParagraph[],
    expected: readonly TranslationParagraph[],
  ): unknown => {
    if (!Array.isArray(value) || value.length !== expected.length) return failure();
    const translations = value.map((item, index) => {
      if (
        !exact(item, ['id', 'text']) ||
        item.id !== expected[index]!.id ||
        typeof item.text !== 'string' ||
        !item.text.length ||
        item.text.length > 32768
      )
        return failure();
      return { text: item.text };
    });
    return service === 'google'
      ? [translations.map((t) => t.text)]
      : service === 'bing'
        ? translations.map((t) => ({ translations: [{ text: t.text }] }))
        : { translations };
  };
  return Object.freeze({ parse, encode, mapLanguage, canonicalLanguage });
}
