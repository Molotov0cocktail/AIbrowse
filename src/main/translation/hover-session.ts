import {
  parseTranslationHoverBegin,
  parseTranslationHoverCancel,
  parseTranslationHoverOperation,
  type TranslationHoverGrant,
} from '../../shared/types/translation-hover';
import type { TextTranslationAdapter } from './text-runtime';
import { TEXT_LIMITS } from './text-protocol';

export interface HoverTranslationSessionOptions {
  readonly signal: AbortSignal;
  readonly service: TranslationHoverGrant['service'];
  readonly targetLanguage: string;
  isCurrent(): boolean;
  supportsLanguage(code: string): boolean;
  resolveAdapter(service: TranslationHoverGrant['service']): Promise<TextTranslationAdapter | null>;
}
interface Route {
  readonly adapter: TextTranslationAdapter;
  readonly signal: AbortSignal;
}
interface Operation {
  readonly id: string;
  readonly generation: number;
  readonly controller: AbortController;
  resolving: boolean;
  route?: Route;
}

/** Independent purpose authorization; translation budgets remain in TranslationTextRuntime. */
export class HoverTranslationSession {
  private readonly seen = new Map<string, number | null>();
  private readonly operations = new Map<string, Operation>();
  private readonly service: TranslationHoverGrant['service'];
  private readonly target: string;
  private generation = 0;
  private disposed = false;
  private readonly onAbort = () => this.dispose();
  constructor(private readonly options: HoverTranslationSessionOptions) {
    this.service = options.service;
    this.target = options.targetLanguage;
    if (
      !['google', 'bing', 'aibrowse-model'].includes(this.service) ||
      this.target === 'auto' ||
      !parseTranslationHoverBegin({
        operationId: 'configuration',
        requestedTargetLanguage: this.target,
      }) ||
      options.supportsLanguage(this.target) !== true
    )
      throw new Error('悬停翻译冻结配置无效');
    if (options.signal.aborted) this.disposed = true;
    else options.signal.addEventListener('abort', this.onAbort, { once: true });
  }
  async begin(value: unknown): Promise<TranslationHoverGrant | null> {
    let input;
    try {
      input = parseTranslationHoverBegin(value);
    } catch {
      return null;
    }
    if (
      !input ||
      !this.current() ||
      input.requestedTargetLanguage !== this.target ||
      this.seen.has(input.operationId) ||
      this.seen.size >= 512 ||
      this.operations.size >= 16
    )
      return null;
    const operation: Operation = {
      id: input.operationId,
      generation: ++this.generation,
      controller: new AbortController(),
      resolving: true,
    };
    this.seen.set(operation.id, operation.generation);
    this.operations.set(operation.id, operation);
    let abortListener!: () => void;
    const aborted = new Promise<null>((resolve) => {
      abortListener = () => resolve(null);
      operation.controller.signal.addEventListener('abort', abortListener, { once: true });
    });
    const timer = setTimeout(() => this.retire(operation), TEXT_LIMITS.timeout);
    timer.unref?.();
    const work = Promise.resolve()
      .then(async (): Promise<TranslationHoverGrant | null> => {
        if (!this.active(operation)) return null;
        const adapter = await this.options.resolveAdapter(this.service);
        if (!adapter || !this.active(operation)) return null;
        operation.route = Object.freeze({ adapter, signal: operation.controller.signal });
        return Object.freeze({
          operationId: operation.id,
          generation: operation.generation,
          service: this.service,
          targetLanguages: Object.freeze([this.target]),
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
      operation.controller.signal.removeEventListener('abort', abortListener);
    }
  }
  resolve(value: unknown, targetLanguage: string): Route | null {
    let token;
    try {
      token = parseTranslationHoverOperation(value);
    } catch {
      return null;
    }
    if (!token || !this.current() || targetLanguage !== this.target) return null;
    const operation = this.operations.get(token.operationId);
    if (!operation || operation.generation !== token.generation || !this.active(operation))
      return null;
    return operation.route ?? null;
  }
  cancel(value: unknown): boolean {
    let input;
    try {
      input = parseTranslationHoverCancel(value);
    } catch {
      return false;
    }
    if (!input || !this.current()) return false;
    if (!this.seen.has(input.operationId)) {
      if (input.generation !== undefined || this.seen.size >= 512) return false;
      this.seen.set(input.operationId, null);
      return true;
    }
    if (input.generation !== undefined && this.seen.get(input.operationId) !== input.generation)
      return false;
    const operation = this.operations.get(input.operationId);
    if (operation) this.retire(operation);
    return true;
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.options.signal.removeEventListener('abort', this.onAbort);
    for (const operation of this.operations.values()) this.retire(operation);
  }
  private retire(operation: Operation): void {
    operation.controller.abort();
    operation.route = undefined;
    // A cancelled resolver keeps its physical slot until it actually settles.
    if (!operation.resolving && this.operations.get(operation.id) === operation)
      this.operations.delete(operation.id);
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
    return (
      this.current() &&
      this.operations.get(operation.id) === operation &&
      !operation.controller.signal.aborted
    );
  }
}
