import {
  parseTranslationInputBegin,
  parseTranslationInputCancel,
  parseTranslationInputOperation,
  parseTranslationInputTargetCommit,
  parseTranslationInputTargetResult,
  type TranslationInputGrant,
  type TranslationInputTargetResult,
} from '../../shared/types/translation-input';
import type { TextTranslationAdapter } from './text-runtime';
import { TEXT_LIMITS } from './text-protocol';

export interface InputTranslationSessionOptions {
  readonly signal: AbortSignal;
  readonly service: TranslationInputGrant['service'];
  readonly inputTargetLanguage?: string;
  isCurrent(): boolean;
  supportsLanguage(code: string): boolean;
  resolveAdapter(service: TranslationInputGrant['service']): Promise<TextTranslationAdapter | null>;
  readPreference?(): {
    revision: number;
    targetLanguage: string;
    selectionService?: TranslationInputGrant['service'];
  };
  saveTargetPreference?(
    expectedRevision: number,
    targetLanguage: string,
  ): Pick<TranslationInputTargetResult, 'previousRevision' | 'revision' | 'targetLanguage'> | null;
}
interface Route {
  readonly adapter: TextTranslationAdapter;
  readonly signal: AbortSignal;
}
interface Operation {
  readonly id: string;
  readonly generation: number;
  readonly targetLanguages: readonly string[];
  readonly controller: AbortController;
  resolving: boolean;
  readonly preferenceRevision: number;
  successfulTarget?: string;
  commitAttempted?: boolean;
  committed?: TranslationInputTargetResult;
  route?: Route;
}

/** Input owns only authorization. All translation accounting stays in TranslationTextRuntime. */
export class InputTranslationSession {
  private readonly seen = new Map<string, number | null>();
  private readonly operations = new Map<string, Operation>();
  private readonly service: TranslationInputGrant['service'];
  private readonly fallback: string;
  private readonly baseRevision: number;
  private generation = 0;
  private disposed = false;
  private readonly onAbort = () => this.dispose();
  constructor(private readonly options: InputTranslationSessionOptions) {
    this.service = options.service;
    this.fallback = options.inputTargetLanguage ?? 'en';
    if (
      !['google', 'bing', 'aibrowse-model'].includes(this.service) ||
      !this.supported(this.fallback)
    )
      throw new Error('输入翻译冻结配置无效');
    this.baseRevision = this.preference().revision;
    if (options.signal.aborted) this.disposed = true;
    else options.signal.addEventListener('abort', this.onAbort, { once: true });
  }

  async begin(value: unknown): Promise<TranslationInputGrant | null> {
    let input;
    try {
      input = parseTranslationInputBegin(value);
    } catch {
      return null;
    }
    if (
      !input ||
      !this.current() ||
      !this.supported(input.requestedTargetLanguage) ||
      this.seen.has(input.operationId) ||
      this.seen.size >= 512 ||
      this.operations.size >= 16
    )
      return null;
    let preference;
    try {
      preference = this.preference();
    } catch {
      return null;
    }
    const operation: Operation = {
      id: input.operationId,
      generation: ++this.generation,
      targetLanguages: Object.freeze([
        ...new Set([input.requestedTargetLanguage, preference.targetLanguage]),
      ]),
      preferenceRevision: preference.revision,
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
      .then(async (): Promise<TranslationInputGrant | null> => {
        if (!this.active(operation)) return null;
        const adapter = await this.options.resolveAdapter(this.service);
        if (!adapter || !this.active(operation)) return null;
        operation.route = Object.freeze({ adapter, signal: operation.controller.signal });
        return Object.freeze({
          operationId: operation.id,
          generation: operation.generation,
          service: this.service,
          targetLanguages: operation.targetLanguages,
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
      token = parseTranslationInputOperation(value);
    } catch {
      return null;
    }
    if (!token || !this.current()) return null;
    const operation = this.operations.get(token.operationId);
    if (
      !operation ||
      operation.generation !== token.generation ||
      !operation.targetLanguages.includes(targetLanguage) ||
      !this.active(operation)
    )
      return null;
    return operation.route ?? null;
  }

  /** Main-only: called after strict output parsing and the request's final authorization checks. */
  markTranslated(value: unknown, targetLanguage: string): boolean {
    try {
      const token = parseTranslationInputOperation(value);
      if (!token || !this.resolve(token, targetLanguage)) return false;
      const operation = this.operations.get(token.operationId)!;
      if (operation.commitAttempted) return false;
      operation.successfulTarget = targetLanguage;
      return true;
    } catch {
      return false;
    }
  }

  commitTarget(value: unknown): TranslationInputTargetResult | null {
    try {
      const input = parseTranslationInputTargetCommit(value);
      if (
        !input ||
        !this.options.saveTargetPreference ||
        !this.resolve(
          { operationId: input.operationId, generation: input.generation },
          input.targetLanguage,
        )
      )
        return null;
      const operation = this.operations.get(input.operationId)!;
      const current = this.preference();
      if (operation.commitAttempted) {
        const saved = operation.committed;
        return saved &&
          saved.targetLanguage === input.targetLanguage &&
          current.revision === saved.revision &&
          current.selectionService === saved.preferences.selectionService &&
          current.targetLanguage === saved.targetLanguage
          ? saved
          : null;
      }
      if (operation.successfulTarget !== input.targetLanguage) return null;
      operation.commitAttempted = true;
      if (operation.preferenceRevision !== current.revision) return null;
      const saved = this.options.saveTargetPreference(
        operation.preferenceRevision,
        input.targetLanguage,
      );
      const after = this.preference();
      const result = parseTranslationInputTargetResult(
        saved && {
          ...input,
          ...saved,
          baseRevision: this.baseRevision,
          preferences: {
            inputTargetLanguage: after.targetLanguage,
            selectionService: after.selectionService,
          },
        },
      );
      if (
        !result ||
        result.targetLanguage !== input.targetLanguage ||
        result.previousRevision !== operation.preferenceRevision ||
        !this.active(operation)
      )
        return null;
      if (after.revision !== result.revision || after.targetLanguage !== result.targetLanguage)
        return null;
      operation.committed = result;
      return result;
    } catch {
      return null;
    }
  }

  cancel(value: unknown): boolean {
    let input;
    try {
      input = parseTranslationInputCancel(value);
    } catch {
      return false;
    }
    if (!input || !this.current()) return false;
    const known = this.seen.has(input.operationId);
    if (!known) {
      if (input.generation !== undefined || this.seen.size >= 512) return false;
      // A cancellation may arrive before begin or before its asynchronous reply.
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
    // An uncooperative resolver retains a slot until it actually settles.
    if (!operation.resolving && this.operations.get(operation.id) === operation)
      this.operations.delete(operation.id);
  }
  private supported(code: string): boolean {
    try {
      return code !== 'auto' && this.options.supportsLanguage(code) === true;
    } catch {
      return false;
    }
  }
  private preference(): {
    revision: number;
    targetLanguage: string;
    selectionService: TranslationInputGrant['service'];
  } {
    const value = this.options.readPreference?.() ?? { revision: 0, targetLanguage: this.fallback };
    if (
      !Number.isSafeInteger(value.revision) ||
      value.revision < 0 ||
      !this.supported(value.targetLanguage)
    )
      throw Error('输入目标偏好已失效');
    const selectionService = value.selectionService ?? this.service;
    if (!['google', 'bing', 'aibrowse-model'].includes(selectionService))
      throw Error('划词服务偏好已失效');
    return { revision: value.revision, targetLanguage: value.targetLanguage, selectionService };
  }
  private current(): boolean {
    if (this.disposed) return false;
    try {
      if (!this.options.signal.aborted && this.options.isCurrent()) return true;
    } catch {
      // Revocation remains deterministic if the host identity observation fails.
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
