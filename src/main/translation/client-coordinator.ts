import { clientSubtitleSettingsPolicy } from './client-subtitle-settings';
import {
  createNativeSubtitleCapability,
  ownsNativeSubtitleCapability,
  type NativeSubtitleCapability,
} from './client-subtitle-capability';
import type {
  UserDocumentBinding,
  UserDocumentIdentity,
  UserDocumentPort,
} from './document-leases';
import { isDeepStrictEqual } from 'node:util';
import { logWarn } from '../logger';
import type { TranslationContentBridge } from './content-bridge';
import type { ClientAssets } from './client-assets';
import type { ClientSettingsSnapshot } from './client-settings';
import { parseClientSettings } from './client-settings';
import type { TextTranslationAdapter } from './text-runtime';
import { buildActivatedClientScript } from './client-script';
import { TRANSLATION_WORLD_ID } from './document-bootstrap';
import { InputTranslationSession } from './input-session';
import { HoverTranslationSession } from './hover-session';
import { SelectionTranslationSession } from './selection-session';
import { SubtitleTranslationSession } from './subtitle-session';
import { resolveClientInputPolicy } from './client-input-policy';
import { createFixedClientProtocol } from './client-protocol';
import { parseTranslationTermReferences } from '../../shared/translation-glossary';
import { exactTranslationRecord } from './text-protocol';
import {
  freezeGlossarySnapshot,
  resolveGlossaryTerms,
  type GlossarySnapshot,
} from './glossary-context';

export type TranslationClientCommand =
  'getPageStatus' | 'translatePage' | 'restorePage' | 'switchTranslationMode';
type Authorization = Readonly<{ leaseId: string; nonce: string }>;
interface Controller extends UserDocumentPort {
  registerTranslationProjection(
    tabId: string,
    options: { nonce: string; isCurrent(): boolean },
  ): (() => void) | null;
}
interface Options {
  controller: Controller;
  bridge: Pick<TranslationContentBridge, 'activate' | 'deactivate' | 'getAuthorization'>;
  assets: ClientAssets;
  localeBytes?: Buffer;
  inputLanguages?: readonly string[];
  readSettings(): ClientSettingsSnapshot;
  saveInputTarget?(expectedRevision: number, targetLanguage: string): ClientSettingsSnapshot;
  saveSelectionService?(
    expectedRevision: number,
    service: 'google' | 'bing' | 'aibrowse-model',
  ): ClientSettingsSnapshot;
  readGlossary?(): GlossarySnapshot;
  resolveAdapter(
    service: 'google' | 'bing' | 'aibrowse-model',
  ): Promise<TextTranslationAdapter | null>;
  isOpen(): boolean;
  buildScript?: typeof buildActivatedClientScript;
}
interface ActiveClient {
  readonly subtitleCapability: NativeSubtitleCapability;
  binding: UserDocumentBinding;
  revision: number;
  approved: ClientSettingsSnapshot;
  glossaryRevision: number;
  ready: Promise<boolean>;
  authorization: Authorization | null;
  onAbort: () => void;
  input?: InputTranslationSession;
  hover?: HoverTranslationSession;
  selection?: SelectionTranslationSession;
  subtitle?: SubtitleTranslationSession;
  epoch: number;
  needsRefresh: boolean;
}
interface Refresh {
  readonly identity: UserDocumentIdentity;
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (reason: Error) => void;
  dirty: boolean;
}
const same = (a: UserDocumentIdentity, b: UserDocumentIdentity): boolean =>
  a.tabId === b.tabId &&
  a.webContentsId === b.webContentsId &&
  a.generation === b.generation &&
  a.navigationSerial === b.navigationSerial &&
  a.loadSerial === b.loadSerial;
const denied = () => new Error('翻译目标页面已变化、服务未配置或操作未完成');

/** Main-only orchestration. UI commands cannot change the document, provider or script. */
export class TranslationClientCoordinator {
  private readonly active = new Map<string, ActiveClient>();
  private readonly protections = new Map<string, { generation: number; cleanup: () => void }>();
  private readonly refreshes = new Map<string, Refresh>();
  private readonly refreshFailures = new WeakMap<object, UserDocumentIdentity>();
  private refreshDrain: Promise<void> | undefined;
  private nativePending = 0;
  private disposed = false;
  constructor(private readonly options: Options) {}

  /** Explicit main/UI intent can install the original client without translating the page. */
  async prepare(identity: UserDocumentIdentity): Promise<void> {
    if (!this.open()) throw denied();
    const refreshing = this.refreshes.get(identity.tabId);
    if (refreshing && same(refreshing.identity, identity)) await refreshing.promise;
    this.validateIdentity(identity);
    let record = this.active.get(identity.tabId);
    if (record && (!this.current(record) || !same(record.binding.identity, identity))) {
      await this.deactivate(identity.tabId);
      return this.prepare(identity);
    }
    if (record && !this.versionsCurrent(record)) {
      await this.enqueueRefresh(record);
      return this.prepare(identity);
    }
    record ??= this.create(identity, this.options.readSettings(), this.glossary());
    if (!(await this.waitReady(record)) || !this.current(record) || !record.authorization)
      throw denied();
    const waiting = this.refreshes.get(identity.tabId);
    if (waiting && same(waiting.identity, identity)) {
      await waiting.promise;
      return this.prepare(identity);
    }
    if (!this.versionsCurrent(record)) return this.prepare(identity);
  }

  refreshSettings(): Promise<void> {
    if (!this.open()) return Promise.resolve();
    const pending = new Set([...this.refreshes.values()].map((refresh) => refresh.promise));
    for (const record of this.active.values()) pending.add(this.enqueueRefresh(record));
    return Promise.all(pending).then(() => undefined);
  }

  async command(
    identity: UserDocumentIdentity,
    method: TranslationClientCommand,
    data: Readonly<{ mode?: 'dual' | 'translation' }> = {},
  ): Promise<unknown> {
    if (
      !this.open() ||
      !['getPageStatus', 'translatePage', 'restorePage', 'switchTranslationMode'].includes(method)
    )
      throw denied();
    if (method === 'switchTranslationMode' && data.mode !== 'dual' && data.mode !== 'translation')
      throw denied();
    const refreshing = this.refreshes.get(identity.tabId);
    if (refreshing && same(refreshing.identity, identity)) await refreshing.promise;
    if (!this.open()) throw denied();
    this.validateIdentity(identity);
    let record = this.active.get(identity.tabId);
    if (record && (!record.binding.isCurrent() || !same(record.binding.identity, identity))) {
      await this.deactivate(identity.tabId);
      record = this.active.get(identity.tabId);
    }
    if (!record && method !== 'translatePage')
      return method === 'getPageStatus' ? 'Original' : true;
    const settings = this.options.readSettings();
    const glossary = this.glossary();
    if (
      record &&
      (record.revision !== settings.revision || record.glossaryRevision !== glossary.revision) &&
      method !== 'getPageStatus' &&
      method !== 'restorePage'
    ) {
      await this.enqueueRefresh(record);
      return this.command(identity, method, data);
    }
    if (
      record &&
      (!this.current(record) ||
        !same(record.binding.identity, identity) ||
        (method !== 'getPageStatus' &&
          method !== 'restorePage' &&
          (record.revision !== settings.revision || record.glossaryRevision !== glossary.revision)))
    )
      throw denied();
    record ??= this.create(identity, settings, glossary);
    if (!(await this.waitReady(record)) || !this.current(record) || !record.authorization)
      throw denied();
    const waiting = this.refreshes.get(identity.tabId);
    if (waiting && same(waiting.identity, identity)) {
      await waiting.promise;
      return this.command(identity, method, data);
    }
    const epoch = record.epoch;
    const reply = await this.invoke(record, method, data.mode);
    if (record.epoch !== epoch) throw denied();
    return reply;
  }

  private async invoke(
    record: ActiveClient,
    method: TranslationClientCommand | 'prepareRefresh',
    mode?: 'dual' | 'translation',
  ): Promise<unknown> {
    if (!this.current(record) || !record.authorization) throw denied();
    const auth = record.authorization;
    const code = `(()=>{if(globalThis.__aibrowseTranslationDocumentGuard?.()!==${JSON.stringify(auth.nonce)})return null;return globalThis.__aibrowseTranslationCommand(${JSON.stringify(method)},${JSON.stringify(mode) ?? 'undefined'},${JSON.stringify(auth)})})()`;
    const result = await this.execute(record.binding, code);
    if (!this.current(record)) throw denied();
    if (
      !exactTranslationRecord(result, [
        'ok',
        ...(result && typeof result === 'object' && Object.hasOwn(result, 'data') ? ['data'] : []),
      ]) ||
      result.ok !== true
    )
      throw denied();
    const reply = (result as Record<string, unknown>).data;
    if (method === 'getPageStatus' || method === 'prepareRefresh') {
      if (
        typeof reply !== 'string' ||
        !['Original', 'Translated', 'Translating', 'Error'].includes(reply)
      )
        throw denied();
      return reply;
    }
    if (reply !== undefined && reply !== null && reply !== true) throw denied();
    return true;
  }

  async deactivate(tabId: string): Promise<void> {
    const record = this.active.get(tabId);
    if (!record) return;
    this.active.delete(tabId);
    record.input?.dispose();
    record.hover?.dispose();
    record.selection?.dispose();
    record.subtitle?.dispose();
    record.binding.signal.removeEventListener('abort', record.onAbort);
    this.options.bridge.deactivate(tabId);
    try {
      if (record.authorization && record.binding.isCurrent()) {
        const auth = record.authorization;
        await this.execute(
          record.binding,
          `(()=>{if(globalThis.__aibrowseTranslationDocumentGuard?.()!==${JSON.stringify(auth.nonce)})return false;return globalThis.__aibrowseTranslationCommand?.('dispose',${JSON.stringify(auth)})})()`,
        );
      }
    } catch {
      /* The preload revocation is authoritative even if its document has already gone. */
    } finally {
      record.binding.release();
    }
    // Keep source protection alive for this document after restore/stop. The durable
    // in-memory ledger still distinguishes any remaining generated nodes from source.
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await Promise.all([...this.active.keys()].map((id) => this.deactivate(id)));
    await this.refreshDrain;
    for (const protection of this.protections.values()) protection.cleanup();
    this.protections.clear();
  }
  private open(): boolean {
    return !this.disposed && this.options.isOpen();
  }
  private current(record: ActiveClient): boolean {
    return (
      this.open() &&
      this.active.get(record.binding.identity.tabId) === record &&
      record.binding.isCurrent()
    );
  }
  private glossary(): GlossarySnapshot {
    return freezeGlossarySnapshot(this.options.readGlossary?.() ?? { revision: 0, terms: [] });
  }
  private versionsCurrent(record: ActiveClient): boolean {
    return (
      record.revision === this.options.readSettings().revision &&
      record.glossaryRevision === this.glossary().revision
    );
  }
  private saveInputTarget(record: ActiveClient, expectedRevision: number, targetLanguage: string) {
    try {
      if (
        !this.options.saveInputTarget ||
        !this.current(record) ||
        record.needsRefresh ||
        this.refreshes.has(record.binding.identity.tabId) ||
        !this.versionsCurrent(record) ||
        record.approved.revision !== expectedRevision ||
        !this.options.inputLanguages?.includes(targetLanguage)
      )
        return null;
      const before = this.options.readSettings();
      if (!isDeepStrictEqual(before, record.approved)) return null;
      if ((before.values.inputTargetLanguage ?? 'en') === targetLanguage)
        return { previousRevision: expectedRevision, revision: expectedRevision, targetLanguage };
      const expectedValues = parseClientSettings({
        ...before.values,
        inputTargetLanguage: targetLanguage,
      });
      const saved = this.options.saveInputTarget(expectedRevision, targetLanguage);
      if (
        saved.version !== 2 ||
        saved.revision !== expectedRevision + 1 ||
        !isDeepStrictEqual(saved.values, expectedValues) ||
        !isDeepStrictEqual(saved, this.options.readSettings())
      )
        throw denied();
      if (
        !this.current(record) ||
        record.needsRefresh ||
        record.glossaryRevision !== this.glossary().revision
      )
        throw denied();
      record.approved = {
        version: saved.version,
        revision: saved.revision,
        values: parseClientSettings(saved.values),
      };
      record.revision = saved.revision;
      // This narrow commit preserves only the originating bar. Other documents use normal refresh.
      for (const other of this.active.values())
        if (other !== record)
          void this.enqueueRefresh(other).catch(() =>
            logWarn('translation', '输入目标已保存，其他页面刷新未完成。'),
          );
      return { previousRevision: expectedRevision, revision: saved.revision, targetLanguage };
    } catch {
      logWarn('translation', '输入目标偏好提交未能完成。');
      return null;
    }
  }
  private saveSelectionService(
    record: ActiveClient,
    expectedRevision: number,
    service: 'google' | 'bing' | 'aibrowse-model',
  ) {
    try {
      if (
        !this.options.saveSelectionService ||
        !this.current(record) ||
        record.needsRefresh ||
        this.refreshes.has(record.binding.identity.tabId) ||
        !this.versionsCurrent(record) ||
        record.approved.revision !== expectedRevision ||
        !['google', 'bing', 'aibrowse-model'].includes(service)
      )
        return null;
      const before = this.options.readSettings();
      if (!isDeepStrictEqual(before, record.approved)) return null;
      if (before.values.generalRule?.['selectionTranslation.add']?.service === service)
        return { previousRevision: expectedRevision, revision: expectedRevision, service };
      const expectedValues = parseClientSettings({
        ...before.values,
        generalRule: {
          ...before.values.generalRule,
          'selectionTranslation.add': {
            ...before.values.generalRule?.['selectionTranslation.add'],
            service,
          },
        },
      });
      const saved = this.options.saveSelectionService(expectedRevision, service);
      if (
        saved.version !== 2 ||
        saved.revision !== expectedRevision + 1 ||
        !isDeepStrictEqual(saved.values, expectedValues) ||
        !isDeepStrictEqual(saved, this.options.readSettings())
      )
        throw denied();
      if (
        !this.current(record) ||
        record.needsRefresh ||
        record.glossaryRevision !== this.glossary().revision
      )
        throw denied();
      record.approved = {
        version: saved.version,
        revision: saved.revision,
        values: parseClientSettings(saved.values),
      };
      record.revision = saved.revision;
      // This narrow commit preserves only the originating bar. Other documents use normal refresh.
      for (const other of this.active.values())
        if (other !== record)
          void this.enqueueRefresh(other).catch(() =>
            logWarn('translation', '划词服务已保存，其他页面刷新未完成。'),
          );
      return { previousRevision: expectedRevision, revision: saved.revision, service };
    } catch {
      logWarn('translation', '划词服务偏好提交未能完成。');
      return null;
    }
  }
  private selectionService(settings: ClientSettingsSnapshot): 'google' | 'bing' | 'aibrowse-model' {
    return (
      settings.values.generalRule?.['selectionTranslation.add']?.service ??
      settings.values.service ??
      'aibrowse-model'
    );
  }
  private validateIdentity(identity: UserDocumentIdentity): void {
    if (!this.open()) throw denied();
    const observed = this.options.controller.observeUserDocument(identity.tabId);
    if (!observed) throw denied();
    try {
      if (!observed.isCurrent() || !same(observed.identity, identity)) throw denied();
      const failed = this.refreshFailures.get(observed.webContents);
      if (failed && same(failed, identity)) throw denied();
    } finally {
      observed.release();
    }
  }
  private enqueueRefresh(record: ActiveClient): Promise<void> {
    record.input?.dispose();
    record.hover?.dispose();
    record.selection?.dispose();
    record.subtitle?.dispose();
    record.epoch++;
    record.needsRefresh = true;
    const tabId = record.binding.identity.tabId;
    const existing = this.refreshes.get(tabId);
    if (existing && same(existing.identity, record.binding.identity)) {
      existing.dirty = true;
      return existing.promise;
    }
    if (this.refreshes.size >= 64) return Promise.reject(denied());
    let resolve!: () => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<void>((r, j) => {
      resolve = r;
      reject = j;
    });
    const refresh: Refresh = {
      identity: record.binding.identity,
      promise,
      resolve,
      reject,
      dirty: true,
    };
    this.refreshes.set(tabId, refresh);
    this.startRefreshDrain();
    return promise;
  }
  private startRefreshDrain(): void {
    if (this.refreshDrain) return;
    this.refreshDrain = Promise.resolve()
      .then(async () => {
        while (this.refreshes.size) {
          const [tabId, refresh] = this.refreshes.entries().next().value!;
          try {
            do {
              refresh.dirty = false;
              await this.refreshDocument(refresh);
            } while (refresh.dirty && this.refreshes.get(tabId) === refresh && this.open());
            refresh.resolve();
          } catch {
            refresh.reject(denied());
          } finally {
            if (this.refreshes.get(tabId) === refresh) this.refreshes.delete(tabId);
          }
        }
      })
      .finally(() => {
        this.refreshDrain = undefined;
        if (this.refreshes.size) this.startRefreshDrain();
      });
  }
  private async refreshDocument(refresh: Refresh): Promise<void> {
    const identity = refresh.identity;
    let record = this.active.get(identity.tabId);
    if (!record || !same(record.binding.identity, identity) || !this.current(record)) return;
    if (!record.needsRefresh && this.versionsCurrent(record)) return;
    let restoreTranslation = false;
    try {
      for (;;) {
        if (!(await this.waitReady(record))) throw denied();
        if (!this.current(record) || !same(record.binding.identity, identity)) return;
        const status = await this.invoke(record, 'prepareRefresh');
        restoreTranslation ||= status === 'Translated' || status === 'Translating';
        await this.deactivate(identity.tabId);
        if (!this.open()) return;
        const observed = this.options.controller.observeUserDocument(identity.tabId);
        if (!observed) return;
        try {
          if (!observed.isCurrent() || !same(observed.identity, identity)) return;
        } finally {
          observed.release();
        }
        // Read after the previous instance has retired, so saves during cleanup coalesce.
        record = this.create(identity, this.options.readSettings(), this.glossary());
        if (!(await this.waitReady(record))) throw denied();
        if (!this.current(record)) return;
        if (record.needsRefresh || !this.versionsCurrent(record)) continue;
        if (restoreTranslation) await this.invoke(record, 'translatePage');
        if (record.needsRefresh || !this.versionsCurrent(record)) continue;
        return;
      }
    } catch {
      // A failed restore leaves unknown DOM ownership. Only a new document can reset it.
      if (record.binding.isCurrent())
        this.refreshFailures.set(record.binding.webContents, identity);
      if (this.active.get(identity.tabId) === record) await this.deactivate(identity.tabId);
      throw denied();
    }
  }
  private waitReady(record: ActiveClient): Promise<boolean> {
    if (!this.current(record)) return Promise.resolve(false);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ready: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        record.binding.signal.removeEventListener('abort', aborted);
        resolve(ready && this.current(record));
      };
      const aborted = () => finish(false);
      const timer = setTimeout(aborted, 30000);
      timer.unref?.();
      record.binding.signal.addEventListener('abort', aborted, { once: true });
      void record.ready.then(finish, aborted);
    });
  }
  private create(
    identity: UserDocumentIdentity,
    settings: ClientSettingsSnapshot,
    glossary: GlossarySnapshot,
  ): ActiveClient {
    if (!this.open() || this.active.size >= 64) throw denied();
    const binding = this.options.controller.observeUserDocument(identity.tabId);
    if (!binding || !binding.isCurrent() || !same(binding.identity, identity)) {
      binding?.release();
      throw denied();
    }
    const record: ActiveClient = {
      subtitleCapability: createNativeSubtitleCapability(),
      binding,
      revision: settings.revision,
      approved: {
        version: settings.version,
        revision: settings.revision,
        values: parseClientSettings(settings.values),
      },
      glossaryRevision: glossary.revision,
      authorization: null,
      ready: Promise.resolve(false),
      epoch: 0,
      needsRefresh: false,
      onAbort: () => {
        void this.deactivate(identity.tabId);
      },
    };
    this.active.set(identity.tabId, record);
    binding.signal.addEventListener('abort', record.onAbort, { once: true });
    record.ready = this.install(record, settings, glossary);
    return record;
  }
  private async install(
    record: ActiveClient,
    settings: ClientSettingsSnapshot,
    glossary: GlossarySnapshot,
  ): Promise<boolean> {
    const tabId = record.binding.identity.tabId;
    try {
      settings = {
        version: settings.version,
        revision: settings.revision,
        values: parseClientSettings(settings.values),
      };
      const service = settings.values.service ?? 'aibrowse-model';
      if (!this.current(record) || this.glossary().revision !== glossary.revision) throw denied();
      const documentUrl = record.binding.webContents.getURL();
      const adapter: TextTranslationAdapter = {
        translate: (batch, signal) => {
          const current = () =>
            this.current(record) && this.versionsCurrent(record) && !signal.aborted;
          if (!current()) throw denied();
          let selectedBatch = batch;
          if (service === 'aibrowse-model') {
            if (
              batch.targetLanguage !== settings.values.targetLanguage ||
              (settings.values.sourceLanguage !== 'auto' &&
                batch.sourceLanguage !== settings.values.sourceLanguage)
            )
              throw denied();
            const terms = resolveGlossaryTerms(
              glossary,
              documentUrl,
              batch,
              settings.values.interfaceLanguage,
            );
            selectedBatch = Object.freeze({
              sourceLanguage: batch.sourceLanguage,
              targetLanguage: batch.targetLanguage,
              paragraphs: batch.paragraphs,
              ...(terms.length ? { terms } : {}),
            });
          }
          // Resolve only for an admitted request; never cache missing credentials or providers.
          return Promise.resolve().then(async () => {
            if (!current()) throw denied();
            const baseAdapter = await this.options.resolveAdapter(service);
            if (!baseAdapter || !current()) throw denied();
            const result = await baseAdapter.translate(selectedBatch, signal);
            if (!current()) throw denied();
            return result;
          });
        },
      };
      const policy = resolveClientInputPolicy(settings);
      const input =
        policy && this.options.inputLanguages
          ? new InputTranslationSession({
              signal: record.binding.signal,
              isCurrent: () =>
                this.current(record) &&
                this.versionsCurrent(record) &&
                this.glossary().revision === glossary.revision,
              service: policy.service,
              inputTargetLanguage: policy.inputTargetLanguage,
              readPreference: () => ({
                revision: record.approved.revision,
                targetLanguage: record.approved.values.inputTargetLanguage ?? 'en',
                selectionService: this.selectionService(record.approved),
              }),
              saveTargetPreference: (revision, target) =>
                this.saveInputTarget(record, revision, target),
              supportsLanguage: (code) => this.options.inputLanguages!.includes(code),
              resolveAdapter: async (inputService) => {
                const selected = await this.options.resolveAdapter(inputService);
                if (!selected || !this.current(record) || !this.versionsCurrent(record))
                  return null;
                const protocol = createFixedClientProtocol(parseTranslationTermReferences);
                return {
                  translate: (batch, signal) => {
                    if (
                      !this.current(record) ||
                      !this.versionsCurrent(record) ||
                      this.glossary().revision !== glossary.revision
                    )
                      throw denied();
                    const terms =
                      inputService === 'aibrowse-model'
                        ? resolveGlossaryTerms(
                            glossary,
                            documentUrl,
                            batch,
                            settings.values.interfaceLanguage,
                          )
                        : [];
                    return selected
                      .translate(
                        Object.freeze({
                          sourceLanguage: protocol.mapLanguage(inputService, batch.sourceLanguage),
                          targetLanguage: protocol.mapLanguage(inputService, batch.targetLanguage),
                          paragraphs: batch.paragraphs,
                          ...(terms.length ? { terms } : {}),
                        }),
                        signal,
                      )
                      .then((result) => {
                        if (
                          !this.current(record) ||
                          !this.versionsCurrent(record) ||
                          signal.aborted
                        )
                          throw denied();
                        return result;
                      });
                  },
                };
              },
            })
          : undefined;
      const hoverService = settings.values.mouseHoverTranslationService;
      const hoverAllowed =
        settings.values.generalRule?.mouseHoverHoldKey !== 'Off' &&
        !(
          settings.values.popupMode === 'simple' &&
          (settings.values.simpleModeDisabledFeatures === undefined ||
            settings.values.simpleModeDisabledFeatures.includes('hover'))
        );
      const hover =
        hoverAllowed && this.options.inputLanguages?.includes(settings.values.targetLanguage)
          ? new HoverTranslationSession({
              signal: record.binding.signal,
              isCurrent: () => this.current(record) && this.versionsCurrent(record),
              service: !hoverService || hoverService === 'inherit' ? service : hoverService,
              targetLanguage: settings.values.targetLanguage,
              supportsLanguage: (code) => this.options.inputLanguages!.includes(code),
              resolveAdapter: async (hoverService) => {
                const selected = await this.options.resolveAdapter(hoverService);
                if (!selected || !this.current(record) || !this.versionsCurrent(record))
                  return null;
                const protocol = createFixedClientProtocol(parseTranslationTermReferences);
                return {
                  translate: (batch, signal) => {
                    if (
                      !this.current(record) ||
                      !this.versionsCurrent(record) ||
                      this.glossary().revision !== glossary.revision
                    )
                      throw denied();
                    const terms =
                      hoverService === 'aibrowse-model'
                        ? resolveGlossaryTerms(
                            glossary,
                            documentUrl,
                            batch,
                            settings.values.interfaceLanguage,
                          )
                        : [];
                    return selected
                      .translate(
                        Object.freeze({
                          sourceLanguage: protocol.mapLanguage(hoverService, batch.sourceLanguage),
                          targetLanguage: protocol.mapLanguage(hoverService, batch.targetLanguage),
                          paragraphs: batch.paragraphs,
                          ...(terms.length ? { terms } : {}),
                        }),
                        signal,
                      )
                      .then((result) => {
                        if (
                          !this.current(record) ||
                          !this.versionsCurrent(record) ||
                          signal.aborted
                        )
                          throw denied();
                        return result;
                      });
                  },
                };
              },
            })
          : undefined;
      const selectionAllowed =
        settings.values.generalRule?.['selectionTranslation.add']?.enable === true &&
        !(
          settings.values.popupMode === 'simple' &&
          (settings.values.simpleModeDisabledFeatures === undefined ||
            settings.values.simpleModeDisabledFeatures.includes('selection'))
        );
      const selection =
        selectionAllowed && this.options.inputLanguages?.includes(settings.values.targetLanguage)
          ? new SelectionTranslationSession({
              signal: record.binding.signal,
              targetLanguage: settings.values.targetLanguage,
              supportsLanguage: (code) => this.options.inputLanguages!.includes(code),
              isCurrent: () => this.current(record) && this.versionsCurrent(record),
              readPreference: () => ({
                revision: record.approved.revision,
                inputTargetLanguage: record.approved.values.inputTargetLanguage ?? 'en',
                selectionService: this.selectionService(record.approved),
              }),
              saveServicePreference: (revision, service) =>
                this.saveSelectionService(record, revision, service),
              resolveAdapter: async (selectionService) => {
                const selected = await this.options.resolveAdapter(selectionService);
                if (!selected || !this.current(record) || !this.versionsCurrent(record))
                  return null;
                const protocol = createFixedClientProtocol(parseTranslationTermReferences);
                return {
                  translate: (batch, signal) => {
                    if (
                      !this.current(record) ||
                      !this.versionsCurrent(record) ||
                      this.glossary().revision !== glossary.revision
                    )
                      throw denied();
                    const terms =
                      selectionService === 'aibrowse-model'
                        ? resolveGlossaryTerms(
                            glossary,
                            documentUrl,
                            batch,
                            settings.values.interfaceLanguage,
                          )
                        : [];
                    return selected
                      .translate(
                        Object.freeze({
                          sourceLanguage: protocol.mapLanguage(
                            selectionService,
                            batch.sourceLanguage,
                          ),
                          targetLanguage: protocol.mapLanguage(
                            selectionService,
                            batch.targetLanguage,
                          ),
                          paragraphs: batch.paragraphs,
                          ...(terms.length ? { terms } : {}),
                        }),
                        signal,
                      )
                      .then((result) => {
                        if (
                          !this.current(record) ||
                          !this.versionsCurrent(record) ||
                          signal.aborted
                        )
                          throw denied();
                        return result;
                      });
                  },
                };
              },
            })
          : undefined;
      const capability = record.subtitleCapability;
      const subtitleAllowed =
        ownsNativeSubtitleCapability(capability) &&
        clientSubtitleSettingsPolicy.allowsStored(settings.values);
      const subtitleService = settings.values.subtitleTranslateService;
      const subtitle =
        subtitleAllowed && this.options.inputLanguages?.includes(settings.values.targetLanguage)
          ? new SubtitleTranslationSession({
              signal: record.binding.signal,
              isCurrent: () =>
                record.subtitleCapability === capability &&
                ownsNativeSubtitleCapability(capability) &&
                this.current(record) &&
                this.versionsCurrent(record),
              service:
                !subtitleService || subtitleService === 'inherit' ? service : subtitleService,
              targetLanguage: settings.values.targetLanguage,
              supportsLanguage: (code) => this.options.inputLanguages!.includes(code),
              resolveAdapter: async (selectedService) => {
                const selected = await this.options.resolveAdapter(selectedService);
                if (!selected || !this.current(record) || !this.versionsCurrent(record))
                  return null;
                const protocol = createFixedClientProtocol(parseTranslationTermReferences);
                return {
                  translate: async (batch, signal) => {
                    if (
                      !this.current(record) ||
                      !this.versionsCurrent(record) ||
                      signal.aborted ||
                      this.glossary().revision !== glossary.revision
                    )
                      throw denied();
                    const result = await selected.translate(
                      Object.freeze({
                        sourceLanguage: protocol.mapLanguage(selectedService, batch.sourceLanguage),
                        targetLanguage: protocol.mapLanguage(selectedService, batch.targetLanguage),
                        paragraphs: batch.paragraphs,
                      }),
                      signal,
                    );
                    if (
                      !this.current(record) ||
                      !this.versionsCurrent(record) ||
                      signal.aborted ||
                      this.glossary().revision !== glossary.revision
                    )
                      throw denied();
                    return result;
                  },
                };
              },
            })
          : undefined;
      record.subtitle = subtitle;
      record.input = input;
      record.hover = hover;
      record.selection = selection;
      if (record.needsRefresh) {
        input?.dispose();
        hover?.dispose();
        selection?.dispose();
        subtitle?.dispose();
      }
      const activated = subtitle
        ? await this.options.bridge.activate(tabId, adapter, input, hover, selection, subtitle)
        : selection
          ? await this.options.bridge.activate(tabId, adapter, input, hover, selection)
          : hover
            ? await this.options.bridge.activate(tabId, adapter, input, hover)
            : input
              ? await this.options.bridge.activate(tabId, adapter, input)
              : await this.options.bridge.activate(tabId, adapter);
      if (!activated || !this.current(record)) throw denied();
      const auth = this.options.bridge.getAuthorization(tabId);
      if (!auth) throw denied();
      record.authorization = auth;
      const old = this.protections.get(tabId);
      if (!old || old.generation !== record.binding.identity.generation) {
        old?.cleanup();
        const cleanup = this.options.controller.registerTranslationProjection(tabId, {
          nonce: auth.nonce,
          isCurrent: () => this.open(),
        });
        if (!cleanup) throw denied();
        this.protections.set(tabId, { generation: record.binding.identity.generation, cleanup });
      }
      const script = (this.options.buildScript ?? buildActivatedClientScript)(
        this.options.assets,
        settings,
        documentUrl,
        auth,
        this.options.localeBytes,
        glossary,
        record.subtitleCapability,
      ).script;
      if (!this.current(record)) throw denied();
      const installed = await this.execute(record.binding, script);
      if (installed !== true || !this.current(record)) throw denied();
      return true;
    } catch {
      if (this.active.get(tabId) === record) await this.deactivate(tabId);
      return false;
    }
  }
  private execute(binding: UserDocumentBinding, code: string): Promise<unknown> {
    if (!binding.isCurrent() || this.nativePending >= 8) return Promise.reject(denied());
    this.nativePending++;
    return new Promise((resolve, reject) => {
      let finished = false;
      const finish = (ok: boolean, value?: unknown) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        binding.signal.removeEventListener('abort', abort);
        if (ok && binding.isCurrent()) resolve(value);
        else reject(denied());
      };
      const abort = () => finish(false);
      const timer = setTimeout(abort, 30000);
      timer.unref?.();
      binding.signal.addEventListener('abort', abort, { once: true });
      try {
        const work = binding.webContents.executeJavaScriptInIsolatedWorld(TRANSLATION_WORLD_ID, [
          { code },
        ]);
        void work
          .then(
            (value: unknown) => finish(true, value),
            () => finish(false),
          )
          .finally(() => {
            this.nativePending--;
          });
      } catch {
        this.nativePending--;
        finish(false);
      }
    });
  }
}
