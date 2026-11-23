import { RequestCapacity } from './request-capacity';
import {
  TEXT_LIMITS,
  exactTranslationRecord as exact,
  translationIdentifier as identifier,
  translationLanguage as language,
  parseTranslationBatch,
  parseTranslationOutput,
} from './text-protocol';
import type { TextTranslationAdapter, TranslationReply } from './text-runtime';

export type UiTextService = 'google' | 'bing' | 'aibrowse-model';
interface Selection {
  sourceLanguage: string;
  targetLanguages: readonly string[];
  services: readonly UiTextService[];
}
interface Operation {
  generation: number;
  requestId: string;
  controller: AbortController;
}
export interface UiTextSessionOptions {
  capacity: RequestCapacity;
  isCurrent(): boolean;
  resolveAdapter(service: UiTextService): Promise<TextTranslationAdapter | null>;
  signal: AbortSignal;
}
export class UiTextSessionError extends Error {
  constructor() {
    super('侧栏文本翻译授权无效或已失效');
    this.name = 'UiTextSessionError';
  }
}
const service = (value: unknown): value is UiTextService =>
  value === 'google' || value === 'bing' || value === 'aibrowse-model';
const denied = (): TranslationReply => ({ ok: false, code: 'denied' });
const cancelled = (): TranslationReply => ({ ok: false, code: 'cancelled' });
function uniqueList<T extends string>(
  value: unknown,
  maximum: number,
  check: (value: unknown) => value is T,
): readonly T[] | null {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    !value.length ||
    value.length > maximum ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return null;
  const result: T[] = [];
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (
      !descriptor ||
      !('value' in descriptor) ||
      !descriptor.enumerable ||
      !check(descriptor.value) ||
      result.includes(descriptor.value)
    )
      return null;
    result.push(descriptor.value);
  }
  return Object.freeze(result);
}
/** A native side-panel lifetime owns its cumulative budgets and physical operations. */
export class UiTextSession {
  private selection: Selection | null = null;
  private generation = 0;
  private requests = 0;
  private characters = 0;
  private ids = new Set<string>();
  private readonly operations = new Set<Operation>();
  private readonly pending = new Set<Promise<TranslationReply>>();
  private disposed = false;
  private readonly onAbort = () => this.dispose();
  constructor(private readonly options: UiTextSessionOptions) {
    if (options.signal.aborted) this.disposed = true;
    else options.signal.addEventListener('abort', this.onAbort, { once: true });
  }
  begin(input: unknown): { generation: number } {
    try {
      if (
        !this.current() ||
        !exact(input, ['sourceLanguage', 'targetLanguages', 'services']) ||
        !language(input.sourceLanguage) ||
        this.generation >= Number.MAX_SAFE_INTEGER
      )
        throw new UiTextSessionError();
      const targets = uniqueList(
        input.targetLanguages,
        4,
        (value): value is string => language(value) && value !== 'auto',
      );
      const services = uniqueList(input.services, 3, service);
      if (!targets || !services) throw new UiTextSessionError();
      this.clear();
      this.selection = Object.freeze({
        sourceLanguage: input.sourceLanguage,
        targetLanguages: targets,
        services,
      });
      this.generation++;
      this.ids = new Set();
      return { generation: this.generation };
    } catch {
      throw new UiTextSessionError();
    }
  }
  async translate(input: unknown): Promise<TranslationReply> {
    try {
      if (
        !this.current() ||
        !this.selection ||
        !exact(input, [
          'generation',
          'requestId',
          'service',
          'sourceLanguage',
          'targetLanguage',
          'paragraphs',
        ]) ||
        input.generation !== this.generation ||
        !identifier(input.requestId) ||
        this.ids.has(input.requestId) ||
        !service(input.service) ||
        !this.selection.services.includes(input.service) ||
        !language(input.sourceLanguage) ||
        (this.selection.sourceLanguage !== 'auto' &&
          input.sourceLanguage !== this.selection.sourceLanguage) ||
        typeof input.targetLanguage !== 'string' ||
        !this.selection.targetLanguages.includes(input.targetLanguage)
      )
        return denied();
      const batch = parseTranslationBatch({
        sourceLanguage: input.sourceLanguage,
        targetLanguage: input.targetLanguage,
        paragraphs: input.paragraphs,
      });
      if (!batch) return denied();
      const count = batch.paragraphs.reduce((sum, paragraph) => sum + paragraph.text.length, 0);
      if (
        this.requests >= TEXT_LIMITS.requests ||
        this.characters + count > TEXT_LIMITS.document ||
        this.operations.size >= TEXT_LIMITS.concurrent
      )
        return { ok: false, code: 'budget' };
      const release = this.options.capacity.tryAcquire();
      if (!release) return { ok: false, code: 'budget' };
      this.requests++;
      this.characters += count;
      this.ids.add(input.requestId);
      const operation: Operation = {
        generation: this.generation,
        requestId: input.requestId,
        controller: new AbortController(),
      };
      this.operations.add(operation);
      const chosenService = input.service;
      let timedOut = false;
      let abortListener: () => void;
      const aborted = new Promise<TranslationReply>((resolve) => {
        abortListener = () => resolve({ ok: false, code: timedOut ? 'timeout' : 'cancelled' });
        operation.controller.signal.addEventListener('abort', abortListener, { once: true });
      });
      const timer = setTimeout(() => {
        timedOut = true;
        operation.controller.abort();
      }, TEXT_LIMITS.timeout);
      timer.unref?.();
      const active = () =>
        !operation.controller.signal.aborted &&
        this.current() &&
        this.selection !== null &&
        operation.generation === this.generation;
      const work = Promise.resolve()
        .then(async (): Promise<TranslationReply> => {
          if (!active()) return cancelled();
          const adapter = await this.options.resolveAdapter(chosenService);
          if (!active()) return cancelled();
          if (!adapter) return { ok: false, code: 'service-error' };
          const output = await adapter.translate(batch, operation.controller.signal);
          if (!active()) return cancelled();
          const translations = parseTranslationOutput(output, batch);
          return translations ? { ok: true, translations } : { ok: false, code: 'service-error' };
        })
        .catch((): TranslationReply =>
          active() ? { ok: false, code: 'service-error' } : cancelled(),
        )
        .finally(() => {
          clearTimeout(timer);
          operation.controller.signal.removeEventListener('abort', abortListener!);
          this.operations.delete(operation);
          this.pending.delete(work);
          release();
        });
      this.pending.add(work);
      return await Promise.race([work, aborted]);
    } catch {
      return denied();
    }
  }
  cancel(input: unknown): boolean {
    try {
      const hasId = !!input && typeof input === 'object' && Object.hasOwn(input, 'requestId');
      if (
        !this.current() ||
        !this.selection ||
        !exact(input, ['generation', ...(hasId ? ['requestId'] : [])]) ||
        input.generation !== this.generation ||
        (hasId && !identifier(input.requestId))
      )
        return false;
      if (!hasId) {
        this.clear();
        return true;
      }
      let found = false;
      for (const operation of this.operations)
        if (
          operation.generation === this.generation &&
          (!hasId || operation.requestId === input.requestId)
        ) {
          found = true;
          operation.controller.abort();
        }
      return found;
    } catch {
      return false;
    }
  }
  clear(): void {
    this.selection = null;
    for (const operation of this.operations) operation.controller.abort();
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.options.signal.removeEventListener('abort', this.onAbort);
    this.clear();
  }
  async drain(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
  }
  private current(): boolean {
    try {
      return !this.disposed && !this.options.signal.aborted && this.options.isCurrent();
    } catch {
      return false;
    }
  }
}
