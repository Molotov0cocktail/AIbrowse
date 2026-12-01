import { randomUUID } from 'node:crypto';
import type {
  PageTranslationReply,
  PageTranslationRequest,
} from '../../shared/types/page-translation';
import type { BrowserControllerImpl } from '../browser/browser-controller';
import { DOCUMENT_BOOTSTRAP_SCRIPT, TRANSLATION_WORLD_ID } from './document-bootstrap';
import type { UserDocumentBinding } from './document-leases';
import {
  PAGE_TRANSLATION_LIMITS as limits,
  PAGE_TRANSLATION_SCRIPT_MS,
  installPageTranslationSource,
  pageTranslationSource,
} from './page-translation-script';
import {
  exactTranslationRecord,
  parseTranslationBatch,
  parseTranslationOutput,
} from './text-protocol';
import type { TextTranslationAdapter, TranslationParagraph } from './text-runtime';

type Target = {
  target: string;
  model: string;
  isCurrent(): boolean;
  resolve(): Promise<TextTranslationAdapter | null>;
};
type Scope = {
  origin: string;
  target: string;
  model: string;
  selection: boolean;
  count: number;
  characters: number;
  remaining: boolean;
};
interface Ports {
  browser: Pick<
    BrowserControllerImpl,
    'observeActiveUserDocument' | 'registerTranslationProjection' | 'getActiveUserWebContentsId'
  >;
  target(): Target | null;
  confirm(scope: Scope): Promise<boolean>;
}
type Session = {
  binding: UserDocumentBinding;
  nonce: string;
  url: string;
  remove(): void;
  releaseProjection?: () => void;
};
type Job = {
  tabId: string;
  controller: AbortController;
};

/** A single native user action authorizes only the captured, displayed scope. */
export class PageTranslation {
  private readonly sessions = new Map<string, Session>();
  private readonly opening = new Set<string>();
  private job: Job | null = null;
  private disposed = false;
  private pendingScripts = 0;

  constructor(private readonly ports: Ports) {}

  private execute(
    binding: UserDocumentBinding,
    code: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!binding.isCurrent() || signal?.aborted || this.pendingScripts >= 8)
      return Promise.resolve(null);
    const deadline = AbortSignal.any([
      binding.signal,
      AbortSignal.timeout(PAGE_TRANSLATION_SCRIPT_MS),
      ...(signal ? [signal] : []),
    ]);
    this.pendingScripts++;
    return new Promise((resolve) => {
      const cancel = () => resolve(null);
      deadline.addEventListener('abort', cancel, { once: true });
      void Promise.resolve()
        .then(() =>
          deadline.aborted
            ? null
            : binding.webContents.executeJavaScriptInIsolatedWorld(
                TRANSLATION_WORLD_ID,
                [{ code }],
                false,
              ),
        )
        .then((result: unknown) =>
          resolve(!deadline.aborted && binding.isCurrent() ? result : null),
        )
        .catch(cancel)
        .finally(() => {
          this.pendingScripts--;
          deadline.removeEventListener('abort', cancel);
        });
    });
  }

  private async open(tabId: string, signal: AbortSignal): Promise<Session | null> {
    const existing = this.sessions.get(tabId);
    if (existing?.binding.isCurrent()) return existing;
    if (this.sessions.size + this.opening.size >= 64 || this.opening.has(tabId)) return null;
    const binding = this.ports.browser.observeActiveUserDocument(tabId);
    if (!binding) return null;
    this.opening.add(tabId);
    let session: Session | undefined;
    try {
      const url = binding.webContents.getURL();
      const nonce = await this.execute(binding, DOCUMENT_BOOTSTRAP_SCRIPT, signal);
      if (
        this.disposed ||
        typeof nonce !== 'string' ||
        !/^[0-9a-f]{32}$/.test(nonce) ||
        binding.webContents.getURL() !== url ||
        (await this.execute(binding, installPageTranslationSource(nonce), signal)) !== true ||
        !binding.isCurrent() ||
        this.disposed
      )
        return null;
      const contents = binding.webContents;
      const onInPage = (_event: Electron.Event, address: string, mainFrame: boolean) => {
        if (!mainFrame || !session || address === session.url) return;
        this.cancel(tabId);
        session.url = address;
        void this.execute(
          binding,
          pageTranslationSource({ kind: 'restore', nonce, url: address }),
        ).catch(() => undefined);
      };
      const remove = () => {
        if (this.sessions.get(tabId) !== session) return;
        this.sessions.delete(tabId);
        this.cancel(tabId);
        contents.removeListener('did-navigate-in-page', onInPage);
        binding.signal.removeEventListener('abort', remove);
        session?.releaseProjection?.();
        binding.release();
      };
      session = { binding, nonce, url, remove };
      this.sessions.set(tabId, session);
      contents.on('did-navigate-in-page', onInPage);
      binding.signal.addEventListener('abort', remove, { once: true });
      return session;
    } finally {
      this.opening.delete(tabId);
      if (!session) binding.release();
    }
  }

  private cancel(tabId: string) {
    if (this.job?.tabId === tabId) this.job.controller.abort();
  }

  activeTabChanged(tabId: string | null): void {
    if (this.job && this.job.tabId !== tabId) this.job.controller.abort();
  }

  interruptUiRequests(): void {
    this.job?.controller.abort();
  }

  dispose(): void {
    this.disposed = true;
    this.interruptUiRequests();
    for (const session of this.sessions.values()) session.remove();
  }

  async run(
    input: PageTranslationRequest,
    isCurrent: () => boolean,
  ): Promise<PageTranslationReply> {
    const { tabId, action } = input;
    if (action === 'cancel') {
      this.cancel(tabId);
      return { status: 'cancelled' };
    }
    if (this.disposed || !isCurrent()) return { status: 'unavailable' };
    const translating = action === 'toggle' || action === 'page' || action === 'selection';
    if (translating) {
      if (this.job) {
        if (action !== 'toggle' || this.job.tabId !== tabId) return { status: 'busy' };
        this.cancel(tabId);
        return (await this.restoreIfTranslated(tabId)) === true
          ? { status: 'ok', restored: true }
          : { status: 'cancelled' };
      }
      const job = { tabId, controller: new AbortController() };
      this.job = job;
      try {
        if (action === 'toggle') {
          const restored = await this.restoreIfTranslated(tabId, job.controller.signal);
          if (job.controller.signal.aborted || !isCurrent() || restored === null)
            return { status: 'cancelled' };
          if (restored) return { status: 'ok', restored: true };
        }
        return await this.translate(input, job, isCurrent);
      } catch {
        return { status: job.controller.signal.aborted ? 'cancelled' : 'service' };
      } finally {
        if (this.job === job) this.job = null;
      }
    }
    if (action === 'restore') this.cancel(tabId);
    const session = this.sessions.get(tabId);
    if (!session) return { status: 'ok', count: 0 };
    const { binding, nonce } = session;
    if (!this.active(binding)) return { status: 'unavailable' };
    try {
      const result = await this.execute(
        binding,
        pageTranslationSource({
          kind: action,
          nonce,
          url: binding.webContents.getURL(),
        }),
      );
      return typeof result === 'number' ? { status: 'ok', count: result } : { status: 'cancelled' };
    } catch {
      return { status: 'unavailable' };
    }
  }

  private async restoreIfTranslated(tabId: string, signal?: AbortSignal): Promise<boolean | null> {
    const session = this.sessions.get(tabId);
    if (!session?.binding.isCurrent()) return false;
    const { binding, nonce } = session;
    if (!this.active(binding)) return null;
    const result = await this.execute(
      binding,
      pageTranslationSource({
        kind: 'restore-if-translated',
        nonce,
        url: binding.webContents.getURL(),
      }),
      signal,
    );
    return typeof result === 'boolean' ? result : null;
  }

  private active(binding: UserDocumentBinding): boolean {
    return (
      binding.isCurrent() &&
      this.ports.browser.getActiveUserWebContentsId() === binding.identity.webContentsId
    );
  }

  private async translate(
    input: PageTranslationRequest,
    job: Job,
    isCurrent: () => boolean,
  ): Promise<PageTranslationReply> {
    const target = this.ports.target();
    if (!target) return { status: 'unavailable' };
    const session = await this.open(input.tabId, job.controller.signal);
    if (!session) return { status: job.controller.signal.aborted ? 'cancelled' : 'unavailable' };
    const { binding, nonce } = session;
    const url = binding.webContents.getURL();
    const ticket = randomUUID();
    const selection = input.action === 'selection';
    const signal = AbortSignal.any([job.controller.signal, binding.signal]);
    const current = () =>
      !signal.aborted &&
      !this.disposed &&
      isCurrent() &&
      target.isCurrent() &&
      this.active(binding) &&
      binding.webContents.getURL() === url;
    const cancelled = { status: 'cancelled' } as const;
    if (!current()) return cancelled;
    let applied = false;
    try {
      const raw = await this.execute(
        binding,
        pageTranslationSource({
          kind: 'capture',
          nonce,
          url,
          ticket,
          selection,
        }),
        signal,
      );
      if (!current()) return cancelled;
      if (
        !exactTranslationRecord(raw, ['paragraphs', 'remaining']) ||
        !Array.isArray(raw.paragraphs) ||
        raw.paragraphs.length > limits.items ||
        typeof raw.remaining !== 'boolean'
      )
        return { status: 'unavailable' };
      if (!raw.paragraphs.length) return { status: raw.remaining ? 'limit' : 'empty' };
      const batches = [];
      let characters = 0;
      for (let offset = 0; offset < raw.paragraphs.length; offset += 24) {
        const batch = parseTranslationBatch({
          sourceLanguage: 'auto',
          targetLanguage: 'zh-CN',
          paragraphs: raw.paragraphs.slice(offset, offset + 24),
        });
        if (!batch) return { status: 'unavailable' };
        for (const item of batch.paragraphs) {
          if (item.text.length > limits.itemLength) return { status: 'limit' };
          characters += item.text.length;
        }
        batches.push(batch);
      }
      if (characters > limits.characters) return { status: 'limit' };
      const approved = await this.ports.confirm({
        origin: new URL(url).origin,
        model: target.model,
        target: target.target,
        selection,
        count: raw.paragraphs.length,
        characters,
        remaining: raw.remaining,
      });
      if (!approved || !current()) return cancelled;
      const adapter = await target.resolve();
      if (!current()) return cancelled;
      if (!adapter) return { status: 'unavailable' };
      const values: TranslationParagraph[] = [];
      for (const batch of batches) {
        if (!current()) return cancelled;
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
        const result = parseTranslationOutput(await adapter.translate(batch, deadline), batch);
        if (!current()) return cancelled;
        if (!result || deadline.aborted) return { status: 'service' };
        values.push(...result);
      }
      if (!current()) return cancelled;
      session.releaseProjection ??=
        this.ports.browser.registerTranslationProjection(input.tabId, {
          nonce,
          isCurrent: () => binding.isCurrent(),
        }) ?? undefined;
      if (!session.releaseProjection || !current()) return cancelled;
      const count = await this.execute(
        binding,
        pageTranslationSource({
          kind: 'apply',
          nonce,
          url,
          ticket,
          values,
          mode: input.mode ?? 'bilingual',
        }),
        signal,
      );
      if (!current() || typeof count !== 'number') return cancelled;
      applied = true;
      return { status: count ? 'ok' : 'empty', count, remaining: raw.remaining };
    } finally {
      if (binding.isCurrent() && binding.webContents.getURL() === url)
        await this.execute(
          binding,
          pageTranslationSource({
            kind: applied ? 'discard' : 'undo',
            nonce,
            url,
            ticket,
          }),
        ).catch(() => undefined);
    }
  }
}
