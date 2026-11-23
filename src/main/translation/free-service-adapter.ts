import { createHash } from 'node:crypto';
import type {
  TextTranslationAdapter,
  TranslationBatch,
  TranslationParagraph,
} from './text-runtime';
export type FreeTranslationService = 'google' | 'bing';
const GOOGLE = 'https://translate-pa.googleapis.com/v1/translateHtml';
const BING = 'https://edge.microsoft.com/translate/translatetext';
const invalid = (): never => {
  throw new Error('免费翻译服务不可用');
};
/** Extract only the public protocol constant from the pinned installed program; never user config. */
export function extractGoogleClientKey(program: string): string {
  if (
    createHash('sha256').update(program).digest('hex') !==
    '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e'
  )
    return invalid();
  const matches = [...program.matchAll(/this\.publicKey=\w\.publicKey\|\|"([A-Za-z0-9_-]{39})"/g)];
  if (matches.length !== 1) return invalid();
  return matches[0][1];
}
export class FreeServiceTranslationAdapter implements TextTranslationAdapter {
  constructor(
    private readonly service: FreeTranslationService,
    private readonly googleClientKey?: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}
  async translate(
    batch: TranslationBatch,
    signal: AbortSignal,
  ): Promise<readonly TranslationParagraph[]> {
    if (batch.termRefs !== undefined || batch.terms !== undefined)
      throw new Error('此免费服务不接受模型术语协议');
    if (
      signal.aborted ||
      !['google', 'bing'].includes(this.service) ||
      !batch.paragraphs.length ||
      batch.paragraphs.length > 32 ||
      batch.paragraphs.some((p) => !p.text || p.text.length > 8192) ||
      batch.paragraphs.reduce((n, p) => n + p.text.length, 0) > 65536
    )
      return invalid();
    const lang = (value: string) =>
      /^(?:auto|[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.test(value);
    if (
      !lang(batch.sourceLanguage) ||
      !lang(batch.targetLanguage) ||
      batch.targetLanguage === 'auto'
    )
      return invalid();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 30000);
    timer.unref();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const texts = batch.paragraphs.map((p) => p.text);
      let url = GOOGLE;
      let body: string;
      let headers: Record<string, string>;
      if (this.service === 'google') {
        if (!this.googleClientKey || !/^[A-Za-z0-9_-]{39}$/.test(this.googleClientKey))
          return invalid();
        headers = {
          'content-type': 'application/json+protobuf',
          'x-goog-api-key': this.googleClientKey,
        };
        body = JSON.stringify([[texts, batch.sourceLanguage, batch.targetLanguage], 'te_lib']);
      } else {
        const target = new URL(BING);
        if (batch.sourceLanguage !== 'auto') target.searchParams.set('from', batch.sourceLanguage);
        target.searchParams.set('to', batch.targetLanguage);
        target.searchParams.set('isEnterpriseClient', 'false');
        url = target.href;
        headers = { accept: '*/*', 'content-type': 'application/json' };
        body = JSON.stringify(texts);
      }
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers,
        body,
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      });
      if (
        !response.ok ||
        response.redirected ||
        !response.body ||
        Number(response.headers.get('content-length') ?? 0) > 262144
      )
        return invalid();
      reader = response.body.getReader();
      let size = 0;
      const chunks: Uint8Array[] = [];
      for (;;) {
        if (controller.signal.aborted) return invalid();
        const part = await reader.read();
        if (part.done) break;
        size += part.value.length;
        if (size > 262144) return invalid();
        chunks.push(part.value);
      }
      const raw: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      let translated: unknown[];
      if (this.service === 'bing') {
        if (!Array.isArray(raw)) return invalid();
        translated = raw.map((v: unknown) =>
          v && typeof v === 'object' && 'translations' in v && Array.isArray(v.translations)
            ? v.translations[0]?.text
            : undefined,
        );
      } else {
        if (!Array.isArray(raw)) return invalid();
        const values = Array.isArray(raw[0]) ? raw[0] : raw;
        if (!Array.isArray(values)) return invalid();
        translated = values.map((v: unknown) => (Array.isArray(v) ? v[0] : v));
      }
      if (controller.signal.aborted || translated.length !== texts.length) return invalid();
      return translated.map((text, index) => {
        if (typeof text !== 'string' || !text || text.length > 32768) return invalid();
        return { id: batch.paragraphs[index].id, text };
      });
    } catch {
      return invalid();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      controller.abort();
      await reader?.cancel().catch(() => undefined);
    }
  }
}
