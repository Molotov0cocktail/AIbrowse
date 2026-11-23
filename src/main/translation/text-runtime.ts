import { RequestCapacity } from './request-capacity';
import {
  TEXT_LIMITS as LIMITS,
  parseTranslationBatch,
  parseTranslationOutput,
  translationIdentifier as identifier,
  exactTranslationRecord as exact,
} from './text-protocol';
import type { WebContents, WebFrameMain } from 'electron';
import type { DocumentLease, DocumentLeases } from './document-leases';
import type { TranslationTermReference } from '../../shared/translation-glossary';
import {
  parseTranslationInputBegin,
  parseTranslationInputCancel,
  parseTranslationInputOperation,
  type TranslationInputGrant,
  type TranslationInputOperation,
} from '../../shared/types/translation-input';
import type { InputTranslationSession } from './input-session';
import type { HoverTranslationSession } from './hover-session';
import type { SelectionTranslationSession } from './selection-session';
import type { SubtitleTranslationSession } from './subtitle-session';
import {
  parseTranslationSubtitleBegin,
  parseTranslationSubtitleCancel,
  parseTranslationSubtitleOperation,
  type TranslationSubtitleGrant,
  type TranslationSubtitleOperation,
} from '../../shared/types/translation-subtitle';
import {
  parseTranslationSelectionBegin,
  parseTranslationSelectionCancel,
  parseTranslationSelectionOperation,
  type TranslationSelectionGrant,
  type TranslationSelectionOperation,
} from '../../shared/types/translation-selection';
import {
  parseTranslationHoverBegin,
  parseTranslationHoverCancel,
  parseTranslationHoverOperation,
  type TranslationHoverGrant,
  type TranslationHoverOperation,
} from '../../shared/types/translation-hover';

export interface TranslationParagraph {
  readonly id: string;
  readonly text: string;
}
export interface TranslationBatch {
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly paragraphs: readonly TranslationParagraph[];
  readonly termRefs?: readonly TranslationTermReference[];
  /** Main-resolved data; never accepted by the content IPC parser. */
  readonly terms?: readonly {
    readonly source: string;
    readonly target: string;
    readonly domain?: string;
  }[];
}
/** The host supplies a configured adapter; content never supplies endpoints or keys. */
export interface TextTranslationAdapter {
  translate(batch: TranslationBatch, signal: AbortSignal): Promise<unknown>;
}
export type TranslationReply =
  | { readonly ok: true; readonly translations: readonly TranslationParagraph[] }
  | {
      readonly ok: false;
      readonly code: 'denied' | 'budget' | 'cancelled' | 'timeout' | 'service-error';
    };
export interface TranslationSender {
  readonly sender: WebContents;
  readonly senderFrame: WebFrameMain | null;
}
interface Request extends TranslationBatch {
  readonly leaseId: string;
  readonly nonce: string;
  readonly requestId: string;
  readonly inputOperation?: TranslationInputOperation;
  readonly hoverOperation?: TranslationHoverOperation;
  readonly selectionOperation?: TranslationSelectionOperation;
  readonly subtitleOperation?: TranslationSubtitleOperation;
}
interface Grant {
  readonly lease: DocumentLease;
  readonly adapter: TextTranslationAdapter;
  readonly requests: Set<string>;
  readonly operations: Map<string, AbortController>;
  readonly onAbort: () => void;
  readonly input?: InputTranslationSession;
  readonly hover?: HoverTranslationSession;
  readonly selection?: SelectionTranslationSession;
  readonly subtitle?: SubtitleTranslationSession;
}
interface DocumentBudget {
  readonly tabId: string;
  readonly generation: number;
  readonly operations: Set<AbortController>;
  requests: number;
  characters: number;
}

const denied = (): TranslationReply => ({ ok: false, code: 'denied' });
function parseRequest(value: unknown): Request | null {
  if (
    !exact(value, [
      'leaseId',
      'nonce',
      'requestId',
      'sourceLanguage',
      'targetLanguage',
      'paragraphs',
      ...(value && typeof value === 'object' && Object.hasOwn(value, 'termRefs')
        ? ['termRefs']
        : []),
      ...(value && typeof value === 'object' && Object.hasOwn(value, 'inputOperation')
        ? ['inputOperation']
        : []),
      ...(value && typeof value === 'object' && Object.hasOwn(value, 'hoverOperation')
        ? ['hoverOperation']
        : []),
      ...(value && typeof value === 'object' && Object.hasOwn(value, 'selectionOperation')
        ? ['selectionOperation']
        : []),
      ...(value && typeof value === 'object' && Object.hasOwn(value, 'subtitleOperation')
        ? ['subtitleOperation']
        : []),
    ]) ||
    typeof value.leaseId !== 'string' ||
    value.leaseId.length > 160 ||
    typeof value.nonce !== 'string' ||
    !/^[a-zA-Z0-9_-]{32,128}$/.test(value.nonce) ||
    !identifier(value.requestId)
  )
    return null;
  const inputOperation = Object.hasOwn(value, 'inputOperation')
    ? parseTranslationInputOperation(value.inputOperation)
    : undefined;
  const hoverOperation = Object.hasOwn(value, 'hoverOperation')
    ? parseTranslationHoverOperation(value.hoverOperation)
    : undefined;
  const selectionOperation = Object.hasOwn(value, 'selectionOperation')
    ? parseTranslationSelectionOperation(value.selectionOperation)
    : undefined;
  const subtitleOperation = Object.hasOwn(value, 'subtitleOperation')
    ? parseTranslationSubtitleOperation(value.subtitleOperation)
    : undefined;
  if (
    inputOperation === null ||
    hoverOperation === null ||
    selectionOperation === null ||
    subtitleOperation === null ||
    [inputOperation, hoverOperation, selectionOperation, subtitleOperation].filter(Boolean).length >
      1 ||
    (subtitleOperation !== undefined && Object.hasOwn(value, 'termRefs'))
  )
    return null;
  const batch = parseTranslationBatch(
    {
      sourceLanguage: value.sourceLanguage,
      targetLanguage: value.targetLanguage,
      paragraphs: value.paragraphs,
      ...(Object.hasOwn(value, 'termRefs') ? { termRefs: value.termRefs } : {}),
    },
    true,
  );
  return batch
    ? Object.freeze({
        ...batch,
        leaseId: value.leaseId,
        nonce: value.nonce,
        requestId: value.requestId,
        ...(inputOperation === undefined ? {} : { inputOperation }),
        ...(hoverOperation === undefined ? {} : { hoverOperation }),
        ...(selectionOperation === undefined ? {} : { selectionOperation }),
        ...(subtitleOperation === undefined ? {} : { subtitleOperation }),
      })
    : null;
}

/** Main-only grants bind a selected service to an already approved user document. */
export class TranslationTextRuntime {
  private readonly grants = new Map<string, Grant>();
  private readonly granted = new WeakSet<DocumentLease>();
  // Native contents identity bounds lifetime; authorization cycles do not reset totals.
  private readonly documents = new WeakMap<WebContents, DocumentBudget>();
  private disposed = false;
  constructor(
    private readonly leases: Pick<DocumentLeases, 'validate'>,
    private readonly capacity = new RequestCapacity(),
  ) {}

  grant(
    lease: DocumentLease,
    adapter: TextTranslationAdapter,
    input?: InputTranslationSession,
    hover?: HoverTranslationSession,
    selection?: SelectionTranslationSession,
    subtitle?: SubtitleTranslationSession,
  ): boolean {
    if (
      this.disposed ||
      lease.signal.aborted ||
      this.granted.has(lease) ||
      this.grants.has(lease.id) ||
      this.grants.size >= 64
    )
      return false;
    const onAbort = (): void => this.revoke(lease.id);
    this.granted.add(lease);
    const grant: Grant = {
      lease,
      adapter,
      requests: new Set(),
      operations: new Map(),
      onAbort,
      ...(input === undefined ? {} : { input }),
      ...(hover === undefined ? {} : { hover }),
      ...(selection === undefined ? {} : { selection }),
      ...(subtitle === undefined ? {} : { subtitle }),
    };
    this.grants.set(lease.id, grant);
    lease.signal.addEventListener('abort', onAbort, { once: true });
    return true;
  }

  async beginInput(
    event: TranslationSender,
    payload: unknown,
  ): Promise<TranslationInputGrant | null> {
    try {
      if (
        !exact(payload, ['leaseId', 'nonce', 'operationId', 'requestedTargetLanguage']) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string'
      )
        return null;
      const input = parseTranslationInputBegin({
        operationId: payload.operationId,
        requestedTargetLanguage: payload.requestedTargetLanguage,
      });
      const grant = this.grants.get(payload.leaseId);
      const auth = { leaseId: payload.leaseId, nonce: payload.nonce };
      if (!input || !grant?.input || !this.current(grant, event, auth)) return null;
      const reply = await grant.input.begin(input);
      if (!this.current(grant, event, auth)) {
        grant.input.cancel({ operationId: input.operationId });
        return null;
      }
      return reply;
    } catch {
      return null;
    }
  }

  cancelInput(event: TranslationSender, payload: unknown): boolean {
    try {
      const hasGeneration =
        !!payload && typeof payload === 'object' && Object.hasOwn(payload, 'generation');
      if (
        !exact(payload, [
          'leaseId',
          'nonce',
          'operationId',
          ...(hasGeneration ? ['generation'] : []),
        ]) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string'
      )
        return false;
      const input = parseTranslationInputCancel({
        operationId: payload.operationId,
        ...(hasGeneration ? { generation: payload.generation } : {}),
      });
      const grant = this.grants.get(payload.leaseId);
      return (
        !!input &&
        !!grant?.input &&
        this.current(grant, event, { leaseId: payload.leaseId, nonce: payload.nonce }) &&
        grant.input.cancel(input)
      );
    } catch {
      return false;
    }
  }

  async beginHover(
    event: TranslationSender,
    payload: unknown,
  ): Promise<TranslationHoverGrant | null> {
    try {
      if (
        !exact(payload, ['leaseId', 'nonce', 'operationId', 'requestedTargetLanguage']) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string'
      )
        return null;
      const hover = parseTranslationHoverBegin({
        operationId: payload.operationId,
        requestedTargetLanguage: payload.requestedTargetLanguage,
      });
      const grant = this.grants.get(payload.leaseId);
      const auth = { leaseId: payload.leaseId, nonce: payload.nonce };
      if (!hover || !grant?.hover || !this.current(grant, event, auth)) return null;
      const reply = await grant.hover.begin(hover);
      if (
        !reply ||
        !this.current(grant, event, auth) ||
        !grant.hover.resolve(
          { operationId: reply.operationId, generation: reply.generation },
          hover.requestedTargetLanguage,
        )
      ) {
        grant.hover.cancel({ operationId: hover.operationId });
        return null;
      }
      return reply;
    } catch {
      return null;
    }
  }

  cancelHover(event: TranslationSender, payload: unknown): boolean {
    try {
      const hasGeneration =
        !!payload && typeof payload === 'object' && Object.hasOwn(payload, 'generation');
      if (
        !exact(payload, [
          'leaseId',
          'nonce',
          'operationId',
          ...(hasGeneration ? ['generation'] : []),
        ]) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string'
      )
        return false;
      const hover = parseTranslationHoverCancel({
        operationId: payload.operationId,
        ...(hasGeneration ? { generation: payload.generation } : {}),
      });
      const grant = this.grants.get(payload.leaseId);
      return (
        !!hover &&
        !!grant?.hover &&
        this.current(grant, event, { leaseId: payload.leaseId, nonce: payload.nonce }) &&
        grant.hover.cancel(hover)
      );
    } catch {
      return false;
    }
  }

  async beginSelection(
    event: TranslationSender,
    payload: unknown,
  ): Promise<TranslationSelectionGrant | null> {
    try {
      if (
        !exact(payload, ['leaseId', 'nonce', 'operationId', 'requestedTargetLanguage']) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string'
      )
        return null;
      const selection = parseTranslationSelectionBegin({
        operationId: payload.operationId,
        requestedTargetLanguage: payload.requestedTargetLanguage,
      });
      const grant = this.grants.get(payload.leaseId);
      const auth = { leaseId: payload.leaseId, nonce: payload.nonce };
      if (!selection || !grant?.selection || !this.current(grant, event, auth)) return null;
      const reply = await grant.selection.begin(selection);
      if (
        !reply ||
        !this.current(grant, event, auth) ||
        !grant.selection.resolve(
          { operationId: reply.operationId, generation: reply.generation },
          selection.requestedTargetLanguage,
        )
      ) {
        grant.selection.cancel({ operationId: selection.operationId });
        return null;
      }
      return reply;
    } catch {
      return null;
    }
  }

  cancelSelection(event: TranslationSender, payload: unknown): boolean {
    try {
      const hasGeneration =
        !!payload && typeof payload === 'object' && Object.hasOwn(payload, 'generation');
      if (
        !exact(payload, [
          'leaseId',
          'nonce',
          'operationId',
          ...(hasGeneration ? ['generation'] : []),
        ]) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string'
      )
        return false;
      const selection = parseTranslationSelectionCancel({
        operationId: payload.operationId,
        ...(hasGeneration ? { generation: payload.generation } : {}),
      });
      const grant = this.grants.get(payload.leaseId);
      return (
        !!selection &&
        !!grant?.selection &&
        this.current(grant, event, { leaseId: payload.leaseId, nonce: payload.nonce }) &&
        grant.selection.cancel(selection)
      );
    } catch {
      return false;
    }
  }

  async beginSubtitle(
    event: TranslationSender,
    payload: unknown,
  ): Promise<TranslationSubtitleGrant | null> {
    try {
      if (
        !exact(payload, [
          'leaseId',
          'nonce',
          'operationId',
          'mediaId',
          'trackId',
          'trackRevision',
          'sourceLanguage',
          'targetLanguage',
          'cues',
        ]) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string'
      )
        return null;
      const input = parseTranslationSubtitleBegin({
        operationId: payload.operationId,
        mediaId: payload.mediaId,
        trackId: payload.trackId,
        trackRevision: payload.trackRevision,
        sourceLanguage: payload.sourceLanguage,
        targetLanguage: payload.targetLanguage,
        cues: payload.cues,
      });
      const grant = this.grants.get(payload.leaseId),
        auth = { leaseId: payload.leaseId, nonce: payload.nonce };
      if (!input || !grant?.subtitle || !this.current(grant, event, auth)) return null;
      const reply = await grant.subtitle.begin(input);
      if (!reply) return null;
      if (
        !this.current(grant, event, auth) ||
        !grant.subtitle.resolve(
          { operationId: reply.operationId, generation: reply.generation },
          input.targetLanguage,
        )
      ) {
        grant.subtitle.cancel({ operationId: reply.operationId, generation: reply.generation });
        return null;
      }
      return reply;
    } catch {
      return null;
    }
  }

  cancelSubtitle(event: TranslationSender, payload: unknown): boolean {
    try {
      const hasGeneration =
        !!payload && typeof payload === 'object' && Object.hasOwn(payload, 'generation');
      if (
        !exact(payload, [
          'leaseId',
          'nonce',
          'operationId',
          ...(hasGeneration ? ['generation'] : []),
        ]) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string'
      )
        return false;
      const input = parseTranslationSubtitleCancel({
        operationId: payload.operationId,
        ...(hasGeneration ? { generation: payload.generation } : {}),
      });
      const grant = this.grants.get(payload.leaseId);
      return (
        !!input &&
        !!grant?.subtitle &&
        this.current(grant, event, { leaseId: payload.leaseId, nonce: payload.nonce }) &&
        grant.subtitle.cancel(input)
      );
    } catch {
      return false;
    }
  }

  async translate(event: TranslationSender, payload: unknown): Promise<TranslationReply> {
    let request: Request | null;
    try {
      request = parseRequest(payload);
    } catch {
      return denied();
    }
    if (!request || !event.senderFrame || this.disposed) return denied();
    const grant = this.grants.get(request.leaseId);
    if (!grant || !this.current(grant, event, request) || grant.requests.has(request.requestId))
      return denied();
    const resolvePurpose = () =>
      request.inputOperation
        ? grant.input?.resolve(request.inputOperation, request.targetLanguage)
        : request.hoverOperation
          ? grant.hover?.resolve(request.hoverOperation, request.targetLanguage)
          : request.selectionOperation
            ? grant.selection?.resolve(request.selectionOperation, request.targetLanguage)
            : request.subtitleOperation
              ? grant.subtitle?.resolve(request.subtitleOperation, request.targetLanguage, {
                  sourceLanguage: request.sourceLanguage,
                  targetLanguage: request.targetLanguage,
                  paragraphs: request.paragraphs,
                })
              : undefined;
    const purposeRoute = resolvePurpose();
    if (
      (request.inputOperation ||
        request.hoverOperation ||
        request.selectionOperation ||
        request.subtitleOperation) &&
      !purposeRoute
    )
      return denied();
    const adapter = purposeRoute?.adapter ?? grant.adapter;
    const purposeCurrent = () => {
      if (
        !request.inputOperation &&
        !request.hoverOperation &&
        !request.selectionOperation &&
        !request.subtitleOperation
      )
        return true;
      const route = resolvePurpose();
      return (
        !!route &&
        route.adapter === purposeRoute?.adapter &&
        route.signal === purposeRoute?.signal &&
        !route.signal.aborted
      );
    };
    const document = this.documentBudget(event.sender, grant.lease);
    const characters = request.paragraphs.reduce((sum, item) => sum + item.text.length, 0);
    if (
      document.requests >= LIMITS.requests ||
      document.characters + characters > LIMITS.document ||
      document.operations.size >= LIMITS.concurrent
    )
      return { ok: false, code: 'budget' };
    const release = this.capacity.tryAcquire();
    if (!release) return { ok: false, code: 'budget' };
    grant.requests.add(request.requestId);
    document.requests++;
    document.characters += characters;
    const controller = new AbortController();
    grant.operations.set(request.requestId, controller);
    document.operations.add(controller);
    let timedOut = false;
    let abortListener: (() => void) | undefined;
    const aborted = new Promise<TranslationReply>((resolve) => {
      abortListener = (): void => resolve({ ok: false, code: timedOut ? 'timeout' : 'cancelled' });
      controller.signal.addEventListener('abort', abortListener, { once: true });
    });
    const purposeAbort = () => controller.abort();
    purposeRoute?.signal.addEventListener('abort', purposeAbort, { once: true });
    if (purposeRoute?.signal.aborted) controller.abort();
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, LIMITS.timeout);
    timer.unref?.();
    // Hold the capacity until the adapter actually settles, even if it ignores abort.
    const work = Promise.resolve()
      .then(async (): Promise<TranslationReply> => {
        if (controller.signal.aborted || !this.current(grant, event, request) || !purposeCurrent())
          return { ok: false, code: 'cancelled' };
        const output = await adapter.translate(
          Object.freeze({
            sourceLanguage: request.sourceLanguage,
            targetLanguage: request.targetLanguage,
            paragraphs: request.paragraphs,
            ...(request.termRefs === undefined ? {} : { termRefs: request.termRefs }),
          }),
          controller.signal,
        );
        if (controller.signal.aborted || !this.current(grant, event, request) || !purposeCurrent())
          return { ok: false, code: 'cancelled' };
        const translations = parseTranslationOutput(output, request);
        if (translations) {
          // Output parsing may inspect untrusted values: recheck identity, cancellation and route afterwards.
          if (
            controller.signal.aborted ||
            !this.current(grant, event, request) ||
            !purposeCurrent()
          )
            return { ok: false, code: 'cancelled' };
          if (request.inputOperation)
            grant.input?.markTranslated(request.inputOperation, request.targetLanguage);
        }
        return translations ? { ok: true, translations } : { ok: false, code: 'service-error' };
      })
      .catch((): TranslationReply => ({ ok: false, code: 'service-error' }))
      .finally(() => {
        clearTimeout(timer);
        if (abortListener) controller.signal.removeEventListener('abort', abortListener);
        purposeRoute?.signal.removeEventListener('abort', purposeAbort);
        grant.operations.delete(request.requestId);
        document.operations.delete(controller);
        release();
      });
    return Promise.race([work, aborted]);
  }

  cancel(event: TranslationSender, payload: unknown): boolean {
    if (
      !exact(payload, ['leaseId', 'nonce', 'requestId']) ||
      typeof payload.leaseId !== 'string' ||
      typeof payload.nonce !== 'string' ||
      !identifier(payload.requestId) ||
      !event.senderFrame ||
      this.disposed
    )
      return false;
    const grant = this.grants.get(payload.leaseId);
    if (
      !grant ||
      !this.leases.validate(payload.leaseId, payload.nonce, event.sender, event.senderFrame)
    )
      return false;
    const controller = grant.operations.get(payload.requestId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  revoke(id: string): void {
    const grant = this.grants.get(id);
    if (!grant) return;
    this.grants.delete(id);
    grant.lease.signal.removeEventListener('abort', grant.onAbort);
    grant.input?.dispose();
    grant.hover?.dispose();
    grant.selection?.dispose();
    grant.subtitle?.dispose();
    for (const controller of grant.operations.values()) controller.abort();
  }
  dispose(): void {
    this.disposed = true;
    for (const id of this.grants.keys()) this.revoke(id);
  }
  private documentBudget(contents: WebContents, lease: DocumentLease): DocumentBudget {
    const existing = this.documents.get(contents);
    if (
      existing?.tabId === lease.identity.tabId &&
      existing.generation === lease.identity.generation
    )
      return existing;
    const budget: DocumentBudget = {
      tabId: lease.identity.tabId,
      generation: lease.identity.generation,
      operations: new Set(),
      requests: 0,
      characters: 0,
    };
    this.documents.set(contents, budget);
    return budget;
  }
  private current(
    grant: Grant,
    event: TranslationSender,
    request: { leaseId: string; nonce: string },
  ): boolean {
    return (
      !this.disposed &&
      this.grants.get(grant.lease.id) === grant &&
      !grant.lease.signal.aborted &&
      event.senderFrame !== null &&
      this.leases.validate(request.leaseId, request.nonce, event.sender, event.senderFrame) ===
        grant.lease
    );
  }
}
