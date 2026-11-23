import type { createFixedClientProtocol } from './client-protocol';
import type { TranslationReply } from './text-runtime';
import type {
  createTranslationSubtitleProtocol,
  TranslationSubtitleBegin,
  TranslationSubtitleCancel,
  TranslationSubtitleGrant,
  TranslationSubtitleOperation,
} from '../../shared/types/translation-subtitle';

export interface ClientSubtitleHost {
  beginSubtitle(input: TranslationSubtitleBegin): Promise<unknown>;
  cancelSubtitle(input: TranslationSubtitleCancel): Promise<boolean>;
  translate(input: {
    readonly requestId: string;
    readonly sourceLanguage: string;
    readonly targetLanguage: string;
    readonly paragraphs: readonly { readonly id: string; readonly text: string }[];
    readonly subtitleOperation: TranslationSubtitleOperation;
  }): Promise<TranslationReply>;
}

/** Private fixed-codec bridge. The source-id list is supplied by the owned original sentence batch. */
export function createClientSubtitleTransport(options: {
  readonly host: ClientSubtitleHost;
  readonly protocol: ReturnType<typeof createFixedClientProtocol>;
  readonly subtitleProtocol: ReturnType<typeof createTranslationSubtitleProtocol>;
  isActive(): boolean;
  acquire(): { requestId: string; release(): void };
}) {
  type Record = {
    readonly input: TranslationSubtitleBegin;
    cancelled: boolean;
    grant?: TranslationSubtitleGrant;
  };
  const records = new Map<string, Record>(),
    seen = new Set<string>();
  let disposed = false;
  const fail = (): never => {
    throw Error('字幕格式、分片或操作不符合受控原流程');
  };
  const active = () => !disposed && options.isActive();
  const current = (id: string, record: Record) =>
    active() && !record.cancelled && records.get(id) === record;
  const fields = (value: unknown, keys: readonly string[]): { [key: string]: unknown } | null => {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).length !== keys.length
    )
      return null;
    const out: { [key: string]: unknown } = Object.create(null);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !('value' in descriptor)) return null;
      out[key] = descriptor.value;
    }
    return out;
  };
  const revoke = async (input: TranslationSubtitleCancel): Promise<boolean> => {
    try {
      return (await options.host.cancelSubtitle(input)) === true;
    } catch {
      return false;
    }
  };
  const sourceIds = (value: unknown): readonly string[] | null => {
    if (
      !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < 1 ||
      value.length > 32 ||
      Reflect.ownKeys(value).length !== value.length + 1
    )
      return null;
    const ids: string[] = [];
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      const id: unknown = descriptor && 'value' in descriptor ? descriptor.value : undefined;
      if (
        !descriptor?.enumerable ||
        typeof id !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,80}$/.test(id) ||
        ids.includes(id)
      )
        return null;
      ids.push(id);
    }
    return Object.freeze(ids);
  };
  return Object.freeze({
    async begin(value: unknown): Promise<TranslationSubtitleGrant> {
      const input = options.subtitleProtocol.parseBegin(value);
      if (
        !active() ||
        !input ||
        seen.has(input.operationId) ||
        seen.size >= 512 ||
        records.size >= 16
      )
        return fail();
      const record: Record = { input, cancelled: false };
      records.set(input.operationId, record);
      seen.add(input.operationId);
      try {
        const grant = options.subtitleProtocol.parseGrant(await options.host.beginSubtitle(input));
        if (
          !current(input.operationId, record) ||
          !grant ||
          grant.operationId !== input.operationId ||
          grant.targetLanguage !== input.targetLanguage
        )
          return fail();
        record.grant = grant;
        return grant;
      } catch {
        record.cancelled = true;
        if (records.get(input.operationId) === record) records.delete(input.operationId);
        await revoke({ operationId: input.operationId });
        return fail();
      }
    },
    async fetch(value: unknown): Promise<unknown> {
      try {
        const input = fields(value, ['operationId', 'generation', 'sourceCueIds', 'request']);
        if (!input) return fail();
        const token = options.subtitleProtocol.parseOperation({
          operationId: input.operationId,
          generation: input.generation,
        });
        const ids = sourceIds(input.sourceCueIds),
          record = token && records.get(token.operationId);
        if (
          !token ||
          !ids ||
          !record ||
          !current(token.operationId, record) ||
          record.grant?.generation !== token.generation
        )
          return fail();
        const grant = record.grant;
        const batch = options.protocol.parse(
          grant.service,
          {
            sourceLanguage: record.input.sourceLanguage,
            targetLanguage: grant.targetLanguage,
          },
          input.request,
        );
        // The original glossary helper emits an empty list even when no term is referenced.
        if ((batch.termRefs?.length ?? 0) > 0 || batch.paragraphs.length !== ids.length)
          return fail();
        const catalogue = new Map(record.input.cues.map((cue) => [cue.id, cue]));
        const paragraphs: { id: string; text: string }[] = [];
        for (let index = 0; index < ids.length; index++) {
          const cue = catalogue.get(ids[index]),
            wire = batch.paragraphs[index];
          if (!cue || wire.id !== 'p' + index || wire.text !== cue.text) return fail();
          paragraphs.push({ id: cue.id, text: cue.text });
        }
        if (!current(token.operationId, record)) return fail();
        const permit = options.acquire();
        try {
          const reply = await options.host.translate({
            requestId: permit.requestId,
            sourceLanguage: record.input.sourceLanguage,
            targetLanguage: grant.targetLanguage,
            paragraphs,
            subtitleOperation: token,
          });
          if (
            !current(token.operationId, record) ||
            !reply.ok ||
            reply.translations.length !== paragraphs.length
          )
            return fail();
          const wireTranslations: { id: string; text: string }[] = [];
          for (let index = 0; index < paragraphs.length; index++) {
            const item = fields(reply.translations[index], ['id', 'text']);
            if (
              !item ||
              item.id !== paragraphs[index].id ||
              typeof item.text !== 'string' ||
              !item.text.length ||
              item.text.length > 32768
            )
              return fail();
            wireTranslations.push({ id: batch.paragraphs[index].id, text: item.text });
          }
          const encoded = options.protocol.encode(
            grant.service,
            wireTranslations,
            batch.paragraphs,
          );
          if (!current(token.operationId, record)) return fail();
          return encoded;
        } finally {
          permit.release();
        }
      } catch {
        return fail();
      }
    },
    async cancel(value: unknown): Promise<boolean> {
      const input = options.subtitleProtocol.parseCancel(value);
      if (!input) return false;
      const record = records.get(input.operationId);
      if (record && input.generation !== undefined && record.grant?.generation !== input.generation)
        return false;
      if (record) {
        record.cancelled = true;
        records.delete(input.operationId);
      }
      return revoke(input);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const [operationId, record] of records) {
        record.cancelled = true;
        void revoke({
          operationId,
          ...(record.grant ? { generation: record.grant.generation } : {}),
        });
      }
      records.clear();
    },
  });
}
