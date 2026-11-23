import type { createFixedClientProtocol } from './client-protocol';
import type { TranslationReply } from './text-runtime';
import type {
  createTranslationSelectionProtocol,
  TranslationSelectionBegin,
  TranslationSelectionCancel,
  TranslationSelectionGrant,
  TranslationSelectionOperation,
  TranslationSelectionServiceCommit,
  TranslationSelectionServiceResult,
} from '../../shared/types/translation-selection';
import type { TranslationTermReference } from '../../shared/translation-glossary';

export interface ClientSelectionHost {
  beginSelection?(selection: TranslationSelectionBegin): Promise<unknown>;
  cancelSelection?(selection: TranslationSelectionCancel): Promise<boolean>;
  commitSelectionService?(selection: TranslationSelectionServiceCommit): Promise<unknown>;
  translate(selection: {
    requestId: string;
    sourceLanguage: string;
    targetLanguage: string;
    paragraphs: { id: string; text: string }[];
    termRefs?: readonly TranslationTermReference[];
    selectionOperation: TranslationSelectionOperation;
  }): Promise<TranslationReply>;
}

/** Private transport only; it is never attached to the original browser compatibility API. */
export function createClientSelectionTransport(options: {
  host: ClientSelectionHost;
  protocol: ReturnType<typeof createFixedClientProtocol>;
  selectionProtocol: ReturnType<typeof createTranslationSelectionProtocol>;
  isActive(): boolean;
  acquire(): { requestId: string; release(): void };
  onServiceCommitted?(result: TranslationSelectionServiceResult): boolean;
}) {
  type Record = {
    cancelled: boolean;
    grant?: TranslationSelectionGrant;
  };
  const records = new Map<string, Record>();
  const seen = new Set<string>();
  let disposed = false;
  const fail = (): never => {
    throw Error('划词翻译授权或请求已失效');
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
        (await options.host.cancelSelection?.({
          operationId,
          ...(generation === undefined ? {} : { generation }),
        })) === true
      );
    } catch {
      return false;
    }
  };
  return Object.freeze({
    async begin(selection: {
      operationId: string;
      purpose: 'selection';
      requestedTargetLanguage: string;
    }): Promise<TranslationSelectionGrant> {
      const data = fields(selection, ['operationId', 'purpose', 'requestedTargetLanguage']);
      if (!data || data.purpose !== 'selection') return fail();
      const parsed = options.selectionProtocol.parseBegin({
        operationId: data.operationId,
        requestedTargetLanguage: data.requestedTargetLanguage,
      });
      if (
        !active() ||
        !parsed ||
        !options.host.beginSelection ||
        seen.has(parsed.operationId) ||
        seen.size >= 512 ||
        records.size >= 16
      )
        return fail();
      const record: Record = { cancelled: false };
      seen.add(parsed.operationId);
      records.set(parsed.operationId, record);
      try {
        const grant = options.selectionProtocol.parseGrant(
          await options.host.beginSelection(parsed),
        );
        if (
          !current(parsed.operationId, record) ||
          !grant ||
          grant.operationId !== parsed.operationId ||
          grant.targetLanguages.length !== 1 ||
          grant.targetLanguages[0] !== parsed.requestedTargetLanguage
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
    async fetch(selection: {
      operationId: string;
      generation: number;
      request: unknown;
    }): Promise<unknown> {
      const data = fields(selection, ['operationId', 'generation', 'request']);
      if (!data) return fail();
      const operation = options.selectionProtocol.parseOperation({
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
      const target = grant.targetLanguages[0]!;
      const batch = options.protocol.parse(
        grant.service,
        { sourceLanguage: 'auto', targetLanguage: target },
        data.request,
      );
      if (!current(operation.operationId, record)) return fail();
      const permit = options.acquire();
      try {
        const reply = await options.host.translate({
          ...batch,
          requestId: permit.requestId,
          sourceLanguage: options.protocol.canonicalLanguage(grant.service, batch.sourceLanguage),
          targetLanguage: target,
          selectionOperation: operation,
        });
        if (!current(operation.operationId, record) || !reply.ok) return fail();
        const encoded = options.protocol.encode(
          grant.service,
          reply.translations,
          batch.paragraphs,
        );
        return encoded;
      } finally {
        permit.release();
      }
    },
    async commitService(
      value: TranslationSelectionServiceCommit,
    ): Promise<TranslationSelectionServiceResult> {
      const input = options.selectionProtocol.parseServiceCommit(value);
      const record = input && records.get(input.operationId);
      if (
        !input ||
        !record ||
        !current(input.operationId, record) ||
        record.grant?.generation !== input.generation ||
        !options.host.commitSelectionService ||
        !options.onServiceCommitted
      )
        return fail();
      const result = options.selectionProtocol.parseServiceResult(
        await options.host.commitSelectionService(input),
      );
      if (
        !active() ||
        !result ||
        result.operationId !== input.operationId ||
        result.generation !== input.generation ||
        result.service !== input.service ||
        !options.onServiceCommitted(result)
      )
        return fail();
      if (!current(input.operationId, record)) return fail();
      return result;
    },
    async cancel(value: TranslationSelectionCancel): Promise<boolean> {
      const selection = options.selectionProtocol.parseCancel(value);
      if (!selection || !active()) return false;
      const record = records.get(selection.operationId);
      if (
        record &&
        selection.generation !== undefined &&
        record.grant?.generation !== selection.generation
      )
        return false;
      if (!seen.has(selection.operationId)) {
        if (seen.size >= 512) return false;
        seen.add(selection.operationId);
      }
      if (record) {
        record.cancelled = true;
        records.delete(selection.operationId);
      }
      return revoke(selection.operationId, selection.generation);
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
