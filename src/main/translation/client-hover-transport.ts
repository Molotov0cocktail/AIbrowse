import type { createFixedClientProtocol } from './client-protocol';
import type { TranslationReply } from './text-runtime';
import type {
  createTranslationHoverProtocol,
  TranslationHoverBegin,
  TranslationHoverCancel,
  TranslationHoverGrant,
  TranslationHoverOperation,
} from '../../shared/types/translation-hover';
import type { TranslationTermReference } from '../../shared/translation-glossary';

export interface ClientHoverHost {
  beginHover?(hover: TranslationHoverBegin): Promise<unknown>;
  cancelHover?(hover: TranslationHoverCancel): Promise<boolean>;
  translate(hover: {
    requestId: string;
    sourceLanguage: string;
    targetLanguage: string;
    paragraphs: { id: string; text: string }[];
    termRefs?: readonly TranslationTermReference[];
    hoverOperation: TranslationHoverOperation;
  }): Promise<TranslationReply>;
}

/** Private transport only; it is never attached to the original browser compatibility API. */
export function createClientHoverTransport(options: {
  host: ClientHoverHost;
  protocol: ReturnType<typeof createFixedClientProtocol>;
  hoverProtocol: ReturnType<typeof createTranslationHoverProtocol>;
  isActive(): boolean;
  acquire(): { requestId: string; release(): void };
}) {
  type Record = {
    cancelled: boolean;
    grant?: TranslationHoverGrant;
  };
  const records = new Map<string, Record>();
  const seen = new Set<string>();
  let disposed = false;
  const fail = (): never => {
    throw Error('悬停翻译授权或请求已失效');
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
        (await options.host.cancelHover?.({
          operationId,
          ...(generation === undefined ? {} : { generation }),
        })) === true
      );
    } catch {
      return false;
    }
  };
  return Object.freeze({
    async begin(hover: {
      operationId: string;
      purpose: 'hover';
      requestedTargetLanguage: string;
    }): Promise<TranslationHoverGrant> {
      const data = fields(hover, ['operationId', 'purpose', 'requestedTargetLanguage']);
      if (!data || data.purpose !== 'hover') return fail();
      const parsed = options.hoverProtocol.parseBegin({
        operationId: data.operationId,
        requestedTargetLanguage: data.requestedTargetLanguage,
      });
      if (
        !active() ||
        !parsed ||
        !options.host.beginHover ||
        seen.has(parsed.operationId) ||
        seen.size >= 512 ||
        records.size >= 16
      )
        return fail();
      const record: Record = { cancelled: false };
      seen.add(parsed.operationId);
      records.set(parsed.operationId, record);
      try {
        const grant = options.hoverProtocol.parseGrant(await options.host.beginHover(parsed));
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
    async fetch(hover: {
      operationId: string;
      generation: number;
      request: unknown;
    }): Promise<unknown> {
      const data = fields(hover, ['operationId', 'generation', 'request']);
      if (!data) return fail();
      const operation = options.hoverProtocol.parseOperation({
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
          hoverOperation: operation,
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
    async cancel(value: TranslationHoverCancel): Promise<boolean> {
      const hover = options.hoverProtocol.parseCancel(value);
      if (!hover || !active()) return false;
      const record = records.get(hover.operationId);
      if (record && hover.generation !== undefined && record.grant?.generation !== hover.generation)
        return false;
      if (!seen.has(hover.operationId)) {
        if (seen.size >= 512) return false;
        seen.add(hover.operationId);
      }
      if (record) {
        record.cancelled = true;
        records.delete(hover.operationId);
      }
      return revoke(hover.operationId, hover.generation);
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
