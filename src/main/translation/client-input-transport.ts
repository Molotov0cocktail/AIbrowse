import type { createFixedClientProtocol } from './client-protocol';
import type { TranslationReply } from './text-runtime';
import type {
  createTranslationInputProtocol,
  TranslationInputBegin,
  TranslationInputCancel,
  TranslationInputGrant,
  TranslationInputOperation,
  TranslationInputTargetCommit,
  TranslationInputTargetResult,
} from '../../shared/types/translation-input';
import type { TranslationTermReference } from '../../shared/translation-glossary';

export interface ClientInputHost {
  beginInput?(input: TranslationInputBegin): Promise<unknown>;
  cancelInput?(input: TranslationInputCancel): Promise<boolean>;
  commitInputTarget?(input: TranslationInputTargetCommit): Promise<unknown>;
  translate(input: {
    requestId: string;
    sourceLanguage: string;
    targetLanguage: string;
    paragraphs: { id: string; text: string }[];
    termRefs?: readonly TranslationTermReference[];
    inputOperation: TranslationInputOperation;
  }): Promise<TranslationReply>;
}

/** Private transport only; it is never attached to the original browser compatibility API. */
export function createClientInputTransport(options: {
  host: ClientInputHost;
  protocol: ReturnType<typeof createFixedClientProtocol>;
  inputProtocol: ReturnType<typeof createTranslationInputProtocol>;
  isActive(): boolean;
  acquire(): { requestId: string; release(): void };
  onTargetCommitted?(result: TranslationInputTargetResult): boolean;
}) {
  type Record = {
    cancelled: boolean;
    grant?: TranslationInputGrant;
    translated: Set<string>;
  };
  const records = new Map<string, Record>();
  const seen = new Set<string>();
  let disposed = false;
  const fail = (): never => {
    throw Error('输入翻译授权或请求已失效');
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
      if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return null;
      out[key] = descriptor.value;
    }
    return out;
  };
  const revoke = async (operationId: string, generation?: number): Promise<boolean> => {
    try {
      return (
        (await options.host.cancelInput?.({
          operationId,
          ...(generation === undefined ? {} : { generation }),
        })) === true
      );
    } catch {
      return false;
    }
  };
  return Object.freeze({
    async begin(input: {
      operationId: string;
      purpose: 'input';
      requestedTargetLanguage: string;
    }): Promise<TranslationInputGrant> {
      const data = fields(input, ['operationId', 'purpose', 'requestedTargetLanguage']);
      if (!data || data.purpose !== 'input') return fail();
      const parsed = options.inputProtocol.parseBegin({
        operationId: data.operationId,
        requestedTargetLanguage: data.requestedTargetLanguage,
      });
      if (
        !active() ||
        !parsed ||
        !options.host.beginInput ||
        seen.has(parsed.operationId) ||
        seen.size >= 512 ||
        records.size >= 16
      )
        return fail();
      const record: Record = { cancelled: false, translated: new Set() };
      seen.add(parsed.operationId);
      records.set(parsed.operationId, record);
      try {
        const grant = options.inputProtocol.parseGrant(await options.host.beginInput(parsed));
        if (
          !current(parsed.operationId, record) ||
          !grant ||
          grant.operationId !== parsed.operationId ||
          !grant.targetLanguages.includes(parsed.requestedTargetLanguage)
        )
          return fail();
        record.grant = grant;
        return grant;
      } catch {
        record.cancelled = true;
        if (records.get(parsed.operationId) === record) records.delete(parsed.operationId);
        await revoke(parsed.operationId);
        return fail();
      }
    },
    async fetch(input: {
      operationId: string;
      generation: number;
      request: unknown;
    }): Promise<unknown> {
      const data = fields(input, ['operationId', 'generation', 'request']);
      if (!data) return fail();
      const operation = options.inputProtocol.parseOperation({
        operationId: data.operationId,
        generation: data.generation,
      });
      const record = operation && records.get(operation.operationId);
      if (
        !operation ||
        !record ||
        !current(operation.operationId, record) ||
        record.grant?.generation !== operation.generation
      )
        return fail();
      const grant = record.grant;
      let batch: ReturnType<typeof options.protocol.parse> | undefined;
      let target: string | undefined;
      for (const allowed of grant.targetLanguages) {
        try {
          batch = options.protocol.parse(
            grant.service,
            { sourceLanguage: 'auto', targetLanguage: allowed },
            data.request,
          );
          target = allowed;
          break;
        } catch {
          /* The second frozen target is the pinned client's same-language fallback. */
        }
      }
      if (!batch || !target || !current(operation.operationId, record)) return fail();
      const permit = options.acquire();
      try {
        const reply = await options.host.translate({
          ...batch,
          requestId: permit.requestId,
          sourceLanguage: options.protocol.canonicalLanguage(grant.service, batch.sourceLanguage),
          targetLanguage: target,
          inputOperation: operation,
        });
        if (!current(operation.operationId, record) || !reply.ok) return fail();
        const encoded = options.protocol.encode(
          grant.service,
          reply.translations,
          batch.paragraphs,
        );
        record.translated.add(target);
        return encoded;
      } finally {
        permit.release();
      }
    },
    async commitTarget(value: TranslationInputTargetCommit): Promise<TranslationInputTargetResult> {
      const input = options.inputProtocol.parseTargetCommit(value);
      const record = input && records.get(input.operationId);
      if (
        !input ||
        !record ||
        !current(input.operationId, record) ||
        record.grant?.generation !== input.generation ||
        !record.translated.has(input.targetLanguage) ||
        !options.host.commitInputTarget ||
        !options.onTargetCommitted
      )
        return fail();
      const result = options.inputProtocol.parseTargetResult(
        await options.host.commitInputTarget(input),
      );
      if (
        !active() ||
        !result ||
        result.operationId !== input.operationId ||
        result.generation !== input.generation ||
        result.targetLanguage !== input.targetLanguage ||
        !options.onTargetCommitted(result)
      )
        return fail();
      if (!current(input.operationId, record)) return fail();
      return result;
    },
    async cancel(value: TranslationInputCancel): Promise<boolean> {
      const input = options.inputProtocol.parseCancel(value);
      if (!input || !active()) return false;
      const record = records.get(input.operationId);
      if (record && input.generation !== undefined && record.grant?.generation !== input.generation)
        return false;
      if (!seen.has(input.operationId)) {
        if (seen.size >= 512) return false;
        seen.add(input.operationId);
      }
      if (record) {
        record.cancelled = true;
        records.delete(input.operationId);
      }
      return revoke(input.operationId, input.generation);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const [id, record] of records) {
        record.cancelled = true;
        void revoke(id, record.grant?.generation);
      }
      records.clear();
    },
  });
}
