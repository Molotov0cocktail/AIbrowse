import type { WebContents, WebFrameMain } from 'electron';
import type { DocumentBootstrap } from './document-bootstrap';
import type {
  DocumentLease,
  DocumentLeases,
  UserDocumentPort,
  UserDocumentIdentity,
} from './document-leases';
import type {
  TextTranslationAdapter,
  TranslationSender,
  TranslationTextRuntime,
} from './text-runtime';
import { exactTranslationRecord } from './text-protocol';
import type { InputTranslationSession } from './input-session';
import type { HoverTranslationSession } from './hover-session';
import type { SelectionTranslationSession } from './selection-session';
import type { SubtitleTranslationSession } from './subtitle-session';
import {
  parseTranslationSelectionServiceCommit,
  type TranslationSelectionServiceResult,
} from '../../shared/types/translation-selection';
import {
  parseTranslationInputTargetCommit,
  type TranslationInputTargetResult,
} from '../../shared/types/translation-input';
import {
  isFloatingSideEntry,
  parseFloatingSideEntryResult,
  type FloatingSideEntry,
  type FloatingSideEntryResult,
} from '../../shared/types/translation-settings';

export const TRANSLATION_CONTENT_CHANNELS = Object.freeze({
  authorize: 'translation-content:authorize',
  ready: 'translation-content:ready',
  translate: 'translation-content:translate',
  cancel: 'translation-content:cancel',
  openOptions: 'translation-content:open-options',
  queryPanel: 'translation-content:query-panel',
  setPanel: 'translation-content:set-panel',
  setPanelEntry: 'translation-content:set-panel-entry',
  readGuide: 'translation-content:read-guide',
  dismissGuide: 'translation-content:dismiss-guide',
  beginInput: 'translation-content:begin-input',
  cancelInput: 'translation-content:cancel-input',
  beginHover: 'translation-content:begin-hover',
  cancelHover: 'translation-content:cancel-hover',
  beginSelection: 'translation-content:begin-selection',
  cancelSelection: 'translation-content:cancel-selection',
  beginSubtitle: 'translation-content:begin-subtitle',
  cancelSubtitle: 'translation-content:cancel-subtitle',
  commitSelectionService: 'translation-content:commit-selection-service',
  commitInputTarget: 'translation-content:commit-input-target',
});
interface IpcPort {
  handle(channel: string, handler: (event: TranslationSender, payload: unknown) => unknown): void;
  removeHandler(channel: string): void;
}
interface Activation {
  readonly tabId: string;
  readonly finish: (ready: boolean) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  lease?: DocumentLease;
  nonce?: string;
  sender?: WebContents;
  frame?: WebFrameMain;
  onAbort?: () => void;
  acknowledged: boolean;
  openingOptions?: boolean;
  input?: InputTranslationSession;
  hover?: HoverTranslationSession;
  selection?: SelectionTranslationSession;
  subtitle?: SubtitleTranslationSession;
}
const exact = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Reflect.ownKeys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

/** Only trusted main code can activate a document and supply a configured adapter. */
export class TranslationContentBridge {
  private readonly activations = new Map<string, Activation>();
  private readonly handlers: string[] = [];
  private enabled = true;
  private disposed = false;
  constructor(
    private readonly ipc: IpcPort,
    private readonly port: UserDocumentPort,
    private readonly bootstrap: Pick<DocumentBootstrap, 'bootstrap'>,
    private readonly leases: Pick<DocumentLeases, 'validate' | 'revoke'>,
    private readonly runtime: Pick<
      TranslationTextRuntime,
      'grant' | 'translate' | 'cancel' | 'revoke'
    > &
      Partial<
        Pick<
          TranslationTextRuntime,
          | 'beginInput'
          | 'cancelInput'
          | 'beginHover'
          | 'cancelHover'
          | 'beginSelection'
          | 'cancelSelection'
          | 'beginSubtitle'
          | 'cancelSubtitle'
        >
      >,
    private readonly openOptions?: (identity: UserDocumentIdentity) => Promise<boolean>,
    private readonly panel?: {
      query(identity: UserDocumentIdentity): boolean;
      set(identity: UserDocumentIdentity, open: boolean): Promise<boolean>;
      saveEntry?(
        identity: UserDocumentIdentity,
        revision: number,
        entry: FloatingSideEntry,
      ): FloatingSideEntryResult;
    },
    private readonly guide?: { read(): boolean; dismiss(): boolean },
  ) {
    try {
      this.register(TRANSLATION_CONTENT_CHANNELS.ready, (event, payload) =>
        this.ready(event, payload),
      );
      this.register(TRANSLATION_CONTENT_CHANNELS.translate, async (event, payload) => {
        try {
          if (!this.authorized(event, payload)) return { ok: false, code: 'denied' };
          return await this.runtime.translate(event, payload);
        } catch {
          return { ok: false, code: 'denied' };
        }
      });
      this.register(TRANSLATION_CONTENT_CHANNELS.cancel, (event, payload) => {
        try {
          return this.authorized(event, payload) && this.runtime.cancel(event, payload);
        } catch {
          return false;
        }
      });
      this.register(TRANSLATION_CONTENT_CHANNELS.beginInput, async (event, payload) => {
        try {
          if (!this.authorized(event, payload)) return null;
          return (await this.runtime.beginInput?.(event, payload)) ?? null;
        } catch {
          return null;
        }
      });
      this.register(TRANSLATION_CONTENT_CHANNELS.cancelInput, (event, payload) => {
        try {
          return (
            this.authorized(event, payload) && this.runtime.cancelInput?.(event, payload) === true
          );
        } catch {
          return false;
        }
      });
      this.register(TRANSLATION_CONTENT_CHANNELS.commitInputTarget, (event, payload) =>
        this.commitInputTarget(event, payload),
      );
      this.register(TRANSLATION_CONTENT_CHANNELS.beginHover, async (event, payload) => {
        try {
          if (!this.authorized(event, payload)) return null;
          return (await this.runtime.beginHover?.(event, payload)) ?? null;
        } catch {
          return null;
        }
      });
      this.register(TRANSLATION_CONTENT_CHANNELS.cancelHover, (event, payload) => {
        try {
          return (
            this.authorized(event, payload) && this.runtime.cancelHover?.(event, payload) === true
          );
        } catch {
          return false;
        }
      });
      this.register(TRANSLATION_CONTENT_CHANNELS.beginSelection, async (event, payload) => {
        try {
          if (!this.authorized(event, payload)) return null;
          return (await this.runtime.beginSelection?.(event, payload)) ?? null;
        } catch {
          return null;
        }
      });
      this.register(TRANSLATION_CONTENT_CHANNELS.cancelSelection, (event, payload) => {
        try {
          return (
            this.authorized(event, payload) &&
            this.runtime.cancelSelection?.(event, payload) === true
          );
        } catch {
          return false;
        }
      });

      this.register(TRANSLATION_CONTENT_CHANNELS.commitSelectionService, (event, payload) =>
        this.commitSelectionService(event, payload),
      );
      this.register(TRANSLATION_CONTENT_CHANNELS.beginSubtitle, async (event, payload) => {
        try {
          if (!this.authorized(event, payload)) return null;
          return (await this.runtime.beginSubtitle?.(event, payload)) ?? null;
        } catch {
          return null;
        }
      });
      this.register(TRANSLATION_CONTENT_CHANNELS.cancelSubtitle, (event, payload) => {
        try {
          return (
            this.authorized(event, payload) &&
            this.runtime.cancelSubtitle?.(event, payload) === true
          );
        } catch {
          return false;
        }
      });
      this.register(TRANSLATION_CONTENT_CHANNELS.openOptions, (event, payload) =>
        this.openBoundOptions(event, payload),
      );
      this.register(TRANSLATION_CONTENT_CHANNELS.queryPanel, (event, payload) =>
        this.boundPanel(event, payload, false),
      );
      this.register(TRANSLATION_CONTENT_CHANNELS.setPanel, (event, payload) =>
        this.boundPanel(event, payload, true),
      );
      this.register(TRANSLATION_CONTENT_CHANNELS.setPanelEntry, (event, payload) =>
        this.saveBoundPanelEntry(event, payload),
      );
      this.register(TRANSLATION_CONTENT_CHANNELS.readGuide, (event, payload) =>
        this.boundGuide(event, payload, false),
      );
      this.register(TRANSLATION_CONTENT_CHANNELS.dismissGuide, (event, payload) =>
        this.boundGuide(event, payload, true),
      );
    } catch {
      this.dispose();
      throw new Error('翻译内容通道注册失败');
    }
  }
  activate(
    tabId: string,
    adapter: TextTranslationAdapter,
    input?: InputTranslationSession,
    hover?: HoverTranslationSession,
    selection?: SelectionTranslationSession,
    subtitle?: SubtitleTranslationSession,
  ): Promise<boolean> {
    if (this.disposed || !this.enabled) return Promise.resolve(false);
    this.deactivate(tabId);
    let finish!: (ready: boolean) => void;
    const ready = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const timer = setTimeout(() => this.deactivateIfCurrent(activation), 10000);
    timer.unref?.();
    const activation: Activation = {
      tabId,
      finish,
      timer,
      acknowledged: false,
      input,
      hover,
      selection,
      subtitle,
    };
    this.activations.set(tabId, activation);
    void this.prepare(activation, adapter, input, hover, selection, subtitle);
    return ready;
  }
  deactivate(tabId: string): void {
    const activation = this.activations.get(tabId);
    if (!activation) return;
    this.activations.delete(tabId);
    clearTimeout(activation.timer);
    activation.finish(false);
    activation.input?.dispose();
    activation.hover?.dispose();
    activation.selection?.dispose();
    activation.subtitle?.dispose();
    const lease = activation.lease;
    if (lease) {
      if (activation.onAbort) lease.signal.removeEventListener('abort', activation.onAbort);
      this.runtime.revoke(lease.id);
      this.leases.revoke(lease.id);
      try {
        activation.frame?.send(TRANSLATION_CONTENT_CHANNELS.authorize, {
          type: 'revoke',
          leaseId: lease.id,
        });
      } catch {
        /* Native frame may already be gone. */
      }
    }
  }
  /** Main-only handoff to the fixed loader; never an IPC operation. */
  getAuthorization(tabId: string): Readonly<{ leaseId: string; nonce: string }> | null {
    const activation = this.activations.get(tabId);
    if (
      !activation ||
      !this.current(activation) ||
      !activation.acknowledged ||
      !activation.lease ||
      !activation.nonce ||
      !activation.sender ||
      !activation.frame
    )
      return null;
    try {
      if (
        !this.leases.validate(
          activation.lease.id,
          activation.nonce,
          activation.sender,
          activation.frame,
        )
      )
        return null;
      return Object.freeze({ leaseId: activation.lease.id, nonce: activation.nonce });
    } catch {
      return null;
    }
  }
  disable(): void {
    this.enabled = false;
    for (const tabId of this.activations.keys()) this.deactivate(tabId);
  }
  enable(): void {
    if (!this.disposed) this.enabled = true;
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disable();
    for (const channel of this.handlers) this.ipc.removeHandler(channel);
    this.handlers.length = 0;
  }
  private register(
    channel: string,
    handler: (event: TranslationSender, payload: unknown) => unknown,
  ): void {
    this.ipc.handle(channel, handler);
    this.handlers.push(channel);
  }
  private current(activation: Activation): boolean {
    return !this.disposed && this.enabled && this.activations.get(activation.tabId) === activation;
  }
  private deactivateIfCurrent(activation: Activation): void {
    if (this.activations.get(activation.tabId) === activation) this.deactivate(activation.tabId);
  }
  private async prepare(
    activation: Activation,
    adapter: TextTranslationAdapter,
    input?: InputTranslationSession,
    hover?: HoverTranslationSession,
    selection?: SelectionTranslationSession,
    subtitle?: SubtitleTranslationSession,
  ): Promise<void> {
    let binding: ReturnType<UserDocumentPort['observeUserDocument']> = null;
    try {
      const prepared = await this.bootstrap.bootstrap(activation.tabId);
      if (!prepared) {
        this.deactivateIfCurrent(activation);
        return;
      }
      if (!this.current(activation)) {
        this.leases.revoke(prepared.lease.id);
        return;
      }
      activation.lease = prepared.lease;
      activation.nonce = prepared.nonce;
      binding = this.port.observeUserDocument(activation.tabId);
      if (
        !binding ||
        binding.signal.aborted ||
        !binding.isCurrent() ||
        !this.leases.validate(
          prepared.lease.id,
          prepared.nonce,
          binding.webContents,
          binding.mainFrame,
        )
      ) {
        this.deactivateIfCurrent(activation);
        return;
      }
      activation.sender = binding.webContents;
      activation.frame = binding.mainFrame;
      const onAbort = () => this.deactivateIfCurrent(activation);
      activation.onAbort = onAbort;
      prepared.lease.signal.addEventListener('abort', onAbort, { once: true });
      if (
        !this.current(activation) ||
        prepared.lease.signal.aborted ||
        !(subtitle
          ? this.runtime.grant(prepared.lease, adapter, input, hover, selection, subtitle)
          : selection
            ? this.runtime.grant(prepared.lease, adapter, input, hover, selection)
            : hover
              ? this.runtime.grant(prepared.lease, adapter, input, hover)
              : input
                ? this.runtime.grant(prepared.lease, adapter, input)
                : this.runtime.grant(prepared.lease, adapter))
      ) {
        this.deactivateIfCurrent(activation);
        return;
      }
      binding.mainFrame.send(TRANSLATION_CONTENT_CHANNELS.authorize, {
        type: 'grant',
        leaseId: prepared.lease.id,
        nonce: prepared.nonce,
      });
    } catch {
      this.deactivateIfCurrent(activation);
    } finally {
      binding?.release();
    }
  }
  private ready(event: TranslationSender, payload: unknown): boolean {
    try {
      if (
        !exact(payload, ['leaseId', 'nonce']) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string'
      )
        return false;
      for (const activation of this.activations.values()) {
        if (activation.lease?.id !== payload.leaseId) continue;
        if (
          !this.current(activation) ||
          activation.acknowledged ||
          activation.nonce !== payload.nonce ||
          activation.sender !== event.sender ||
          activation.frame !== event.senderFrame ||
          !event.senderFrame ||
          !this.leases.validate(payload.leaseId, payload.nonce, event.sender, event.senderFrame)
        )
          return false;
        activation.acknowledged = true;
        clearTimeout(activation.timer);
        activation.finish(true);
        return true;
      }
    } catch {
      /* Reject without reflecting renderer values. */
    }
    return false;
  }
  private authorized(event: TranslationSender, payload: unknown): boolean {
    if (!payload || typeof payload !== 'object' || !event.senderFrame) return false;
    const descriptor = Object.getOwnPropertyDescriptor(payload, 'leaseId');
    if (
      !descriptor ||
      !('value' in descriptor) ||
      !descriptor.enumerable ||
      typeof descriptor.value !== 'string'
    )
      return false;
    for (const activation of this.activations.values())
      if (activation.lease?.id === descriptor.value)
        return (
          this.current(activation) &&
          activation.acknowledged &&
          activation.sender === event.sender &&
          activation.frame === event.senderFrame
        );
    return false;
  }
  private commitInputTarget(
    event: TranslationSender,
    payload: unknown,
  ): TranslationInputTargetResult | null {
    let binding: ReturnType<UserDocumentPort['observeUserDocument']> = null;
    try {
      const frame = event.senderFrame;
      if (
        !frame ||
        !exactTranslationRecord(payload, [
          'leaseId',
          'nonce',
          'operationId',
          'generation',
          'targetLanguage',
        ]) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string' ||
        !this.authorized(event, payload) ||
        !this.leases.validate(payload.leaseId, payload.nonce, event.sender, frame)
      )
        return null;
      const input = parseTranslationInputTargetCommit({
        operationId: payload.operationId,
        generation: payload.generation,
        targetLanguage: payload.targetLanguage,
      });
      const activation = [...this.activations.values()].find(
        (item) => item.lease?.id === payload.leaseId,
      );
      if (!input || !activation?.input) return null;
      binding = this.port.observeUserDocument(activation.tabId);
      if (
        !binding ||
        binding.signal.aborted ||
        !binding.isCurrent() ||
        binding.webContents !== event.sender ||
        binding.mainFrame !== frame
      )
        return null;
      const result = activation.input.commitTarget(input);
      return this.current(activation) &&
        binding.isCurrent() &&
        this.leases.validate(payload.leaseId, payload.nonce, event.sender, frame) !== null
        ? result
        : null;
    } catch {
      return null;
    } finally {
      binding?.release();
    }
  }
  private commitSelectionService(
    event: TranslationSender,
    payload: unknown,
  ): TranslationSelectionServiceResult | null {
    let binding: ReturnType<UserDocumentPort['observeUserDocument']> = null;
    try {
      const frame = event.senderFrame;
      if (
        !frame ||
        !exactTranslationRecord(payload, [
          'leaseId',
          'nonce',
          'operationId',
          'generation',
          'service',
        ]) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string' ||
        !this.authorized(event, payload) ||
        !this.leases.validate(payload.leaseId, payload.nonce, event.sender, frame)
      )
        return null;
      const input = parseTranslationSelectionServiceCommit({
        operationId: payload.operationId,
        generation: payload.generation,
        service: payload.service,
      });
      const activation = [...this.activations.values()].find(
        (item) => item.lease?.id === payload.leaseId,
      );
      if (!input || !activation?.selection) return null;
      binding = this.port.observeUserDocument(activation.tabId);
      if (
        !binding ||
        binding.signal.aborted ||
        !binding.isCurrent() ||
        binding.webContents !== event.sender ||
        binding.mainFrame !== frame
      )
        return null;
      const result = activation.selection.commitService(input);
      return this.current(activation) &&
        binding.isCurrent() &&
        this.leases.validate(payload.leaseId, payload.nonce, event.sender, frame) !== null
        ? result
        : null;
    } catch {
      return null;
    } finally {
      binding?.release();
    }
  }
  private boundGuide(event: TranslationSender, payload: unknown, write: boolean): boolean {
    let binding: ReturnType<UserDocumentPort['observeUserDocument']> = null;
    try {
      const frame = event.senderFrame;
      if (
        !this.guide ||
        !frame ||
        !exactTranslationRecord(payload, ['leaseId', 'nonce']) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string' ||
        !this.authorized(event, payload) ||
        !this.leases.validate(payload.leaseId, payload.nonce, event.sender, frame)
      )
        return false;
      const activation = [...this.activations.values()].find(
        (item) => item.lease?.id === payload.leaseId,
      );
      if (!activation) return false;
      binding = this.port.observeUserDocument(activation.tabId);
      if (
        !binding ||
        binding.signal.aborted ||
        !binding.isCurrent() ||
        binding.webContents !== event.sender ||
        binding.mainFrame !== frame
      )
        return false;
      const result = write ? this.guide.dismiss() : this.guide.read();
      return (
        result === true &&
        this.current(activation) &&
        binding.isCurrent() &&
        this.leases.validate(payload.leaseId, payload.nonce, event.sender, frame) !== null
      );
    } catch {
      return false;
    } finally {
      binding?.release();
    }
  }
  private saveBoundPanelEntry(
    event: TranslationSender,
    payload: unknown,
  ): FloatingSideEntryResult | null {
    let binding: ReturnType<UserDocumentPort['observeUserDocument']> = null;
    try {
      const frame = event.senderFrame;
      if (
        !this.panel?.saveEntry ||
        !frame ||
        !exactTranslationRecord(payload, ['leaseId', 'nonce', 'revision', 'entry']) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string' ||
        typeof payload.revision !== 'number' ||
        !Number.isSafeInteger(payload.revision) ||
        payload.revision < 0 ||
        payload.revision >= Number.MAX_SAFE_INTEGER ||
        !isFloatingSideEntry(payload.entry) ||
        !this.authorized(event, payload) ||
        !this.leases.validate(payload.leaseId, payload.nonce, event.sender, frame)
      )
        return null;
      const activation = [...this.activations.values()].find(
        (item) => item.lease?.id === payload.leaseId,
      );
      if (!activation) return null;
      binding = this.port.observeUserDocument(activation.tabId);
      if (
        !binding ||
        !binding.isCurrent() ||
        binding.webContents !== event.sender ||
        binding.mainFrame !== frame
      )
        return null;
      const saved = parseFloatingSideEntryResult(
        this.panel.saveEntry(binding.identity, payload.revision, payload.entry),
      );
      return saved &&
        saved.revision === payload.revision + 1 &&
        saved.entry === payload.entry &&
        this.current(activation) &&
        binding.isCurrent() &&
        this.leases.validate(payload.leaseId, payload.nonce, event.sender, frame) !== null
        ? saved
        : null;
    } catch {
      return null;
    } finally {
      binding?.release();
    }
  }
  private async boundPanel(
    event: TranslationSender,
    payload: unknown,
    write: boolean,
  ): Promise<boolean> {
    let binding: ReturnType<UserDocumentPort['observeUserDocument']> = null;
    try {
      const frame = event.senderFrame;
      if (
        !this.panel ||
        !frame ||
        !exactTranslationRecord(payload, ['leaseId', 'nonce', ...(write ? ['open'] : [])]) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string' ||
        (write && typeof payload.open !== 'boolean') ||
        !this.authorized(event, payload) ||
        !this.leases.validate(payload.leaseId, payload.nonce, event.sender, frame)
      )
        return false;
      const activation = [...this.activations.values()].find(
        (item) => item.lease?.id === payload.leaseId,
      );
      if (!activation) return false;
      binding = this.port.observeUserDocument(activation.tabId);
      if (
        !binding ||
        !binding.isCurrent() ||
        binding.webContents !== event.sender ||
        binding.mainFrame !== frame
      )
        return false;
      const result = write
        ? await this.panel.set(binding.identity, payload.open as boolean)
        : this.panel.query(binding.identity);
      return (
        result === true &&
        this.current(activation) &&
        binding.isCurrent() &&
        this.leases.validate(payload.leaseId, payload.nonce, event.sender, frame) !== null
      );
    } catch {
      return false;
    } finally {
      binding?.release();
    }
  }
  private async openBoundOptions(event: TranslationSender, payload: unknown): Promise<boolean> {
    let activation: Activation | undefined;
    let ownsOpening = false;
    let binding: ReturnType<UserDocumentPort['observeUserDocument']> = null;
    try {
      if (
        !this.openOptions ||
        !exact(payload, ['leaseId', 'nonce']) ||
        typeof payload.leaseId !== 'string' ||
        typeof payload.nonce !== 'string' ||
        !this.authorized(event, payload) ||
        !event.senderFrame ||
        !this.leases.validate(payload.leaseId, payload.nonce, event.sender, event.senderFrame)
      )
        return false;
      activation = [...this.activations.values()].find(
        (item) => item.lease?.id === payload.leaseId,
      );
      if (!activation || activation.openingOptions) return false;
      binding = this.port.observeUserDocument(activation.tabId);
      if (
        !binding ||
        !binding.isCurrent() ||
        binding.webContents !== event.sender ||
        binding.mainFrame !== event.senderFrame
      )
        return false;
      activation.openingOptions = true;
      ownsOpening = true;
      const opened = await this.openOptions(binding.identity);
      return (
        opened === true &&
        this.current(activation) &&
        binding.isCurrent() &&
        this.leases.validate(payload.leaseId, payload.nonce, event.sender, event.senderFrame) !==
          null
      );
    } catch {
      return false;
    } finally {
      if (activation && ownsOpening) activation.openingOptions = false;
      binding?.release();
    }
  }
}
