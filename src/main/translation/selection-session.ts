import {
  parseTranslationSelectionBegin,
  parseTranslationSelectionOperation,
  parseTranslationSelectionCancel,
  parseTranslationSelectionServiceCommit,
  parseTranslationSelectionServiceResult,
  type TranslationSelectionGrant,
  type TranslationSelectionServiceResult,
} from '../../shared/types/translation-selection';
import type { TextTranslationAdapter, TranslationBatch } from './text-runtime';

type Service = TranslationSelectionGrant['service'];
interface Preference {
  revision: number;
  inputTargetLanguage: string;
  selectionService: Service;
}
export interface SelectionTranslationSessionOptions {
  readonly signal: AbortSignal;
  readonly targetLanguage: string;
  isCurrent(): boolean;
  supportsLanguage(code: string): boolean;
  readPreference(): Preference;
  saveServicePreference?(
    revision: number,
    service: Service,
  ): Pick<TranslationSelectionServiceResult, 'previousRevision' | 'revision' | 'service'> | null;
  resolveAdapter(service: Service): Promise<TextTranslationAdapter | null>;
}
interface Route {
  readonly adapter: TextTranslationAdapter;
  readonly signal: AbortSignal;
}
interface Operation {
  readonly id: string;
  readonly generation: number;
  readonly preferenceRevision: number;
  readonly controller: AbortController;
  readonly route: Route;
  committed?: TranslationSelectionServiceResult;
  commitAttempted?: boolean;
}
/** Begin grants a purpose, not a provider. Resolution happens inside an admitted runtime request. */
export class SelectionTranslationSession {
  private readonly seen = new Map<string, number | null>();
  private readonly operations = new Map<string, Operation>();
  private readonly target: string;
  private readonly baseRevision: number;
  private generation = 0;
  private disposed = false;
  private readonly onAbort = () => this.dispose();
  constructor(private readonly options: SelectionTranslationSessionOptions) {
    this.target = options.targetLanguage;
    if (
      !parseTranslationSelectionBegin({
        operationId: 'configuration',
        requestedTargetLanguage: this.target,
      }) ||
      !options.supportsLanguage(this.target)
    )
      throw Error('划词翻译冻结配置无效');
    this.baseRevision = this.preference().revision;
    if (options.signal.aborted) this.disposed = true;
    else options.signal.addEventListener('abort', this.onAbort, { once: true });
  }
  begin(value: unknown): TranslationSelectionGrant | null {
    try {
      const input = parseTranslationSelectionBegin(value);
      if (
        !input ||
        !this.current() ||
        input.requestedTargetLanguage !== this.target ||
        this.seen.has(input.operationId) ||
        this.seen.size >= 512 ||
        this.operations.size >= 16
      )
        return null;
      const preference = this.preference();
      const controller = new AbortController();
      const operation: Operation = {
        id: input.operationId,
        generation: ++this.generation,
        preferenceRevision: preference.revision,
        controller,
        route: Object.freeze({
          signal: controller.signal,
          adapter: {
            translate: async (batch: TranslationBatch, signal: AbortSignal) => {
              const current = () =>
                this.active(operation) && !signal.aborted && batch.targetLanguage === this.target;
              if (!current()) throw Error('划词操作已失效');
              const adapter = await this.options.resolveAdapter(preference.selectionService);
              if (!adapter || !current()) throw Error('划词翻译服务未配置或操作已失效');
              const result = await adapter.translate(batch, signal);
              if (!current()) throw Error('划词操作已失效');
              return result;
            },
          },
        }),
      };
      this.seen.set(operation.id, operation.generation);
      this.operations.set(operation.id, operation);
      return Object.freeze({
        operationId: operation.id,
        generation: operation.generation,
        service: preference.selectionService,
        targetLanguages: Object.freeze([this.target]),
      });
    } catch {
      return null;
    }
  }
  resolve(value: unknown, targetLanguage: string): Route | null {
    try {
      const token = parseTranslationSelectionOperation(value);
      if (!token || !this.current() || targetLanguage !== this.target) return null;
      const operation = this.operations.get(token.operationId);
      return operation && operation.generation === token.generation && this.active(operation)
        ? operation.route
        : null;
    } catch {
      return null;
    }
  }
  commitService(value: unknown): TranslationSelectionServiceResult | null {
    try {
      const input = parseTranslationSelectionServiceCommit(value);
      if (
        !input ||
        !this.options.saveServicePreference ||
        !this.resolve({ operationId: input.operationId, generation: input.generation }, this.target)
      )
        return null;
      const operation = this.operations.get(input.operationId)!;
      const before = this.preference();
      if (operation.commitAttempted) {
        const saved = operation.committed;
        return saved &&
          saved.service === input.service &&
          saved.revision === before.revision &&
          saved.preferences.inputTargetLanguage === before.inputTargetLanguage &&
          saved.service === before.selectionService
          ? saved
          : null;
      }
      operation.commitAttempted = true;
      if (operation.preferenceRevision !== before.revision) return null;
      const saved = this.options.saveServicePreference(before.revision, input.service);
      const after = this.preference();
      const result = parseTranslationSelectionServiceResult(
        saved && {
          ...input,
          ...saved,
          baseRevision: this.baseRevision,
          preferences: {
            inputTargetLanguage: after.inputTargetLanguage,
            selectionService: after.selectionService,
          },
        },
      );
      if (
        !result ||
        !this.active(operation) ||
        result.previousRevision !== before.revision ||
        result.revision !== after.revision ||
        result.service !== input.service
      )
        return null;
      operation.committed = result;
      return result;
    } catch {
      return null;
    }
  }
  cancel(value: unknown): boolean {
    try {
      const input = parseTranslationSelectionCancel(value);
      if (!input || !this.current()) return false;
      if (!this.seen.has(input.operationId)) {
        if (input.generation !== undefined || this.seen.size >= 512) return false;
        this.seen.set(input.operationId, null);
        return true;
      }
      if (input.generation !== undefined && this.seen.get(input.operationId) !== input.generation)
        return false;
      const operation = this.operations.get(input.operationId);
      if (operation) {
        operation.controller.abort();
        this.operations.delete(operation.id);
      }
      return true;
    } catch {
      return false;
    }
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.options.signal.removeEventListener('abort', this.onAbort);
    for (const operation of this.operations.values()) operation.controller.abort();
    this.operations.clear();
  }
  private preference(): Preference {
    const value = this.options.readPreference();
    if (
      !Number.isSafeInteger(value.revision) ||
      value.revision < 0 ||
      !['google', 'bing', 'aibrowse-model'].includes(value.selectionService) ||
      value.inputTargetLanguage === 'auto' ||
      !this.options.supportsLanguage(value.inputTargetLanguage)
    )
      throw Error('划词偏好已失效');
    return {
      revision: value.revision,
      inputTargetLanguage: value.inputTargetLanguage,
      selectionService: value.selectionService,
    };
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
