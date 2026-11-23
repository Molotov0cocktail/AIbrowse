import { createHash } from 'node:crypto';
import { translationLanguage, TEXT_LIMITS } from './text-protocol';
import {
  parseTranslationSubtitleBegin,
  parseTranslationSubtitleOperation,
  parseTranslationSubtitleCancel,
  parseTranslationSubtitleBatch,
  type TranslationSubtitleOperation,
  type TranslationSubtitleGrant,
} from '../../shared/types/translation-subtitle';
import type { SubtitleSourceCue } from './subtitle-cue-table';
import type { TextTranslationAdapter, TranslationBatch } from './text-runtime';

export type SubtitleOperation = TranslationSubtitleOperation;
export type SubtitleGrant = TranslationSubtitleGrant;
export const parseSubtitleOperation = parseTranslationSubtitleOperation;
export interface SubtitleSessionOptions {
  readonly signal: AbortSignal;
  readonly service: SubtitleGrant['service'];
  readonly targetLanguage: string;
  isCurrent(): boolean;
  supportsLanguage(value: string): boolean;
  resolveAdapter(service: SubtitleGrant['service']): Promise<TextTranslationAdapter | null>;
}
interface Route {
  readonly adapter: TextTranslationAdapter;
  readonly signal: AbortSignal;
}
interface Operation {
  readonly id: string;
  readonly generation: number;
  readonly sourceLanguage: string;
  readonly cues: ReadonlyMap<string, SubtitleSourceCue>;
  readonly controller: AbortController;
  resolving: boolean;
  route?: Route;
}
/** Main-owned subtitle purpose. Media node ownership is established by the private document guard. */
export class SubtitleTranslationSession {
  private readonly seen = new Map<string, number | null>();
  private readonly operations = new Set<Operation>();
  private readonly tracks = new Map<string, { revision: number; digest: string }>();
  private readonly service: SubtitleGrant['service'];
  private readonly target: string;
  private generation = 0;
  private selected: Operation | null = null;
  private disposed = false;
  private readonly onAbort = () => this.dispose();
  constructor(private readonly options: SubtitleSessionOptions) {
    this.service = options.service;
    this.target = options.targetLanguage;
    if (
      !['google', 'bing', 'aibrowse-model'].includes(this.service) ||
      !translationLanguage(this.target) ||
      this.target === 'auto' ||
      options.supportsLanguage(this.target) !== true
    )
      throw Error('字幕翻译冻结配置无效');
    if (options.signal.aborted) this.disposed = true;
    else options.signal.addEventListener('abort', this.onAbort, { once: true });
  }
  async begin(value: unknown): Promise<SubtitleGrant | null> {
    const input = parseTranslationSubtitleBegin(value);
    if (
      !input ||
      !this.current() ||
      input.targetLanguage !== this.target ||
      this.seen.has(input.operationId) ||
      this.seen.size >= 512 ||
      this.operations.size >= 16
    )
      return null;
    const trackKey = JSON.stringify([input.mediaId, input.trackId]);
    const digest = createHash('sha256')
      .update(JSON.stringify([input.sourceLanguage, input.cues]))
      .digest('hex');
    const known = this.tracks.get(trackKey);
    if (
      (known &&
        (input.trackRevision < known.revision ||
          (input.trackRevision === known.revision && digest !== known.digest))) ||
      (!known && this.tracks.size >= 64)
    )
      return null;
    this.tracks.set(trackKey, { revision: input.trackRevision, digest });
    if (this.selected) this.retire(this.selected);
    const operation: Operation = {
      id: input.operationId,
      generation: ++this.generation,
      sourceLanguage: input.sourceLanguage,
      cues: new Map(input.cues.map((cue) => [cue.id, cue])),
      controller: new AbortController(),
      resolving: true,
    };
    this.selected = operation;
    this.seen.set(operation.id, operation.generation);
    this.operations.add(operation);
    let onAbort!: () => void;
    const aborted = new Promise<null>((resolve) => {
      onAbort = () => resolve(null);
      operation.controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    const timer = setTimeout(() => this.retire(operation), TEXT_LIMITS.timeout);
    timer.unref?.();
    const work = Promise.resolve()
      .then(async (): Promise<SubtitleGrant | null> => {
        if (!this.active(operation)) return null;
        const delegate = await this.options.resolveAdapter(this.service);
        if (!delegate || !this.active(operation)) return null;
        const adapter: TextTranslationAdapter = Object.freeze({
          translate: async (batch: TranslationBatch, signal: AbortSignal): Promise<unknown> => {
            const admitted = this.admit(operation, batch);
            if (!admitted || signal.aborted) throw Error('字幕操作已失效');
            const output = await delegate.translate(admitted, signal);
            if (!this.active(operation) || signal.aborted) throw Error('字幕操作已失效');
            return output;
          },
        });
        operation.route = Object.freeze({ adapter, signal: operation.controller.signal });
        return Object.freeze({
          operationId: operation.id,
          generation: operation.generation,
          service: this.service,
          targetLanguage: this.target,
        });
      })
      .catch(() => null)
      .finally(() => {
        operation.resolving = false;
        if (!operation.route || !this.active(operation)) this.retire(operation);
      });
    try {
      return await Promise.race([work, aborted]);
    } finally {
      clearTimeout(timer);
      operation.controller.signal.removeEventListener('abort', onAbort);
    }
  }
  resolve(value: unknown, targetLanguage: string, batch?: unknown): Route | null {
    const token = parseSubtitleOperation(value);
    const operation = this.selected;
    if (
      !token ||
      !operation ||
      targetLanguage !== this.target ||
      token.operationId !== operation.id ||
      token.generation !== operation.generation ||
      !this.active(operation) ||
      (batch !== undefined && !this.admit(operation, batch))
    )
      return null;
    return operation.route ?? null;
  }
  cancel(value: unknown): boolean {
    const input = parseTranslationSubtitleCancel(value);
    if (!input || !this.current()) return false;
    if (!this.seen.has(input.operationId)) {
      if (input.generation !== undefined || this.seen.size >= 512) return false;
      this.seen.set(input.operationId, null);
      return true;
    }
    if (input.generation !== undefined && this.seen.get(input.operationId) !== input.generation)
      return false;
    if (this.selected?.id === input.operationId) this.retire(this.selected);
    return true;
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.options.signal.removeEventListener('abort', this.onAbort);
    for (const operation of this.operations) this.retire(operation);
    this.tracks.clear();
  }
  private admit(operation: Operation, value: unknown): TranslationBatch | null {
    const batch = parseTranslationSubtitleBatch(value);
    if (
      !batch ||
      !this.active(operation) ||
      batch.sourceLanguage !== operation.sourceLanguage ||
      batch.targetLanguage !== this.target
    )
      return null;
    for (const paragraph of batch.paragraphs)
      if (operation.cues.get(paragraph.id)?.text !== paragraph.text) return null;
    return batch;
  }
  private retire(operation: Operation): void {
    operation.controller.abort();
    operation.route = undefined;
    if (this.selected === operation) this.selected = null;
    if (!operation.resolving) this.operations.delete(operation);
  }
  private current(): boolean {
    if (this.disposed) return false;
    try {
      if (!this.options.signal.aborted && this.options.isCurrent()) return true;
    } catch {
      /* Revoke below. */
    }
    this.dispose();
    return false;
  }
  private active(operation: Operation): boolean {
    return this.current() && this.selected === operation && !operation.controller.signal.aborted;
  }
}
