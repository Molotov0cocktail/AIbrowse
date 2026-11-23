import { randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import {
  type AtomicStateBase,
  type AtomicStateCommit,
  type AtomicHistoryKind,
  type AtomicHistoryItem,
  type TranslationAtomicStateStore,
} from './atomic-state-store';
import { parseClientSettings, type TranslationClientSettings } from './client-settings';
import { parseGlossary, type TranslationGlossary, type GlossaryEntry } from './glossary-store';
import { parseLocalBackup, prepareLocalBackup, exportLocalBackup } from './local-backup-schema';
import { readLocalBackupFile, writeLocalBackupFile } from './local-backup-files';
export interface LocalBackupContext {
  key: object;
  isCurrent(): boolean;
  onCommitted?(): void;
}
export interface LocalBackupServiceOptions {
  atomic: TranslationAtomicStateStore;
  initialSettings: TranslationClientSettings;
  chooseImport(key: object): Promise<string | null>;
  chooseExport(key: object): Promise<string | null>;
  now?: () => number;
  onMaintenanceFailure?(): void;
}
type Summary = {
  settings: TranslationClientSettings;
  glossaries: {
    id: string;
    name: string;
    count: number;
    active?: boolean;
    useTermNameAsDomain?: boolean;
  }[];
};
export type LocalBackupResult =
  | {
      status: 'prepared';
      planId: string;
      diff: { local: Summary; imported: Summary };
      changedSettings: string[];
      counts: { added: number; changed: number; unchanged: number };
      excluded: { sensitive: number; unsupported: number };
    }
  | { status: 'committed' | 'unknown'; operationId: string }
  | { status: 'cancelled' | 'unchanged' | 'stale' | 'exported' | 'export-unknown' }
  | {
      status: 'error';
      code:
        'invalid' | 'retired' | 'busy' | 'budget' | 'io' | 'conflict' | 'corrupt' | 'unsafe-path';
    }
  | {
      status: 'history';
      kind: AtomicHistoryKind;
      offset: number;
      total: number;
      items: AtomicHistoryItem[];
    }
  | { status: 'preview'; kind: 'settings'; historyId: string; settings: TranslationClientSettings }
  | {
      status: 'preview';
      kind: 'glossary';
      historyId: string;
      name: string;
      description?: string;
      terms: GlossaryEntry[];
      page: number;
      totalPages: number;
      total: number;
    }
  | { status: 'operation'; operationId: string; outcome: 'committed' | 'not-committed' | 'unknown' }
  | { status: 'operations'; items: ReturnType<TranslationAtomicStateStore['recentOperations']> }
  | { status: 'current'; settings: TranslationClientSettings };
type Request = { action: string; [key: string]: unknown };
class ServiceError extends Error {
  constructor(readonly code: Extract<LocalBackupResult, { status: 'error' }>['code'] | 'stale') {
    super('本机备份服务操作失败：' + code);
  }
}
const fail = (code: ServiceError['code'] = 'invalid'): never => {
  throw new ServiceError(code);
};
const same = (a: AtomicStateBase, b: AtomicStateBase) =>
  a.generation === b.generation &&
  a.settingsRevision === b.settingsRevision &&
  a.glossaryRevision === b.glossaryRevision;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
function request(value: unknown): Request {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    return fail();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of Reflect.ownKeys(value))
    if (typeof key !== 'string' || !descriptors[key]?.enumerable || !('value' in descriptors[key]!))
      return fail();
  const raw = value as Request;
  const fields: Record<string, string[]> = {
    prepareImport: ['includeTerms'],
    prepareReset: [],
    prepareRestore: ['kind', 'historyId'],
    commit: ['planId', 'choice'],
    cancel: ['planId'],
    export: ['includeTerms'],
    listHistory: ['kind', 'offset'],
    previewHistory: ['kind', 'historyId', 'query', 'page'],
    deleteHistory: ['kind', 'historyId'],
    operationStatus: ['operationId'],
    recentOperations: [],
    current: [],
  };
  if (
    typeof raw.action !== 'string' ||
    !Object.hasOwn(fields, raw.action) ||
    Object.keys(raw).some((key) => key !== 'action' && !fields[raw.action]!.includes(key))
  )
    return fail();
  if (['prepareImport', 'export'].includes(raw.action) && typeof raw.includeTerms !== 'boolean')
    return fail();
  if (
    ['prepareRestore', 'listHistory', 'previewHistory', 'deleteHistory'].includes(raw.action) &&
    raw.kind !== 'settings' &&
    raw.kind !== 'glossary'
  )
    return fail();
  for (const key of ['historyId', 'planId', 'operationId'])
    if (
      Object.hasOwn(raw, key) &&
      (typeof raw[key] !== 'string' ||
        (raw[key] as string).length > 128 ||
        !(raw[key] as string).length)
    )
      return fail();
  if (
    ['prepareRestore', 'previewHistory', 'deleteHistory'].includes(raw.action) &&
    typeof raw.historyId !== 'string'
  )
    return fail();
  if (['commit', 'cancel'].includes(raw.action) && typeof raw.planId !== 'string') return fail();
  if (raw.action === 'operationStatus' && typeof raw.operationId !== 'string') return fail();
  if (
    raw.action === 'commit' &&
    raw.choice !== 'localOverrideRemote' &&
    raw.choice !== 'remoteOverrideLocal'
  )
    return fail();
  if (
    Object.hasOwn(raw, 'offset') &&
    (!Number.isInteger(raw.offset) || Number(raw.offset) < 0 || Number(raw.offset) > 1280)
  )
    return fail();
  if (
    Object.hasOwn(raw, 'page') &&
    (!Number.isInteger(raw.page) || Number(raw.page) < 1 || Number(raw.page) > 200)
  )
    return fail();
  if (Object.hasOwn(raw, 'query') && (typeof raw.query !== 'string' || raw.query.length > 256))
    return fail();
  return raw;
}
interface Slot {
  id: string;
  context: LocalBackupContext;
  expires: number;
  timer: ReturnType<typeof setTimeout>;
  pin: ReturnType<TranslationAtomicStateStore['pin']>;
  operation: ReturnType<TranslationAtomicStateStore['beginOperation']>;
  commit?: AtomicStateCommit;
  revalidate?: () => void;
  bytes: number;
}
interface Session {
  observed: Map<string, { base: AtomicStateBase; context: LocalBackupContext }>;
  operations: Set<string>;
}
export class LocalBackupService {
  private readonly slots = new Map<object, Slot>();
  private readonly sessions = new Map<object, Session>();
  private disposed = false;
  private commits = 0;
  private readonly retired = new WeakSet<object>();
  private readonly initial: TranslationClientSettings;
  constructor(private readonly options: LocalBackupServiceOptions) {
    this.initial = parseClientSettings(options.initialSettings);
  }
  private now() {
    return this.options.now?.() ?? Date.now();
  }
  private current(context: LocalBackupContext) {
    if (
      this.disposed ||
      !context ||
      typeof context.key !== 'object' ||
      context.key === null ||
      typeof context.isCurrent !== 'function' ||
      this.retired.has(context.key) ||
      !context.isCurrent()
    )
      return fail('retired');
  }
  private session(context: LocalBackupContext) {
    let session = this.sessions.get(context.key);
    if (!session) {
      if (this.sessions.size >= 64) return fail('budget');
      session = { observed: new Map(), operations: new Set() };
      this.sessions.set(context.key, session);
    }
    return session;
  }
  private register(context: LocalBackupContext, id: string) {
    const set = this.session(context).operations;
    set.add(id);
    while (set.size > 64) {
      const first = set.values().next().value!;
      set.delete(first);
    }
  }
  private release(slot: Slot) {
    if (this.slots.get(slot.context.key) === slot) this.slots.delete(slot.context.key);
    clearTimeout(slot.timer);
    slot.pin.dispose();
  }
  private reserve(context: LocalBackupContext): Slot {
    this.current(context);
    for (const slot of this.slots.values()) if (slot.expires <= this.now()) this.release(slot);
    if (this.slots.has(context.key) || this.slots.size >= 2) return fail('busy');
    const pin = this.options.atomic.pin();
    try {
      const operation = this.options.atomic.beginOperation();
      if (!same(pin.snapshot, operation.base)) return fail('stale');
      const slot: Slot = {
        id: randomUUID(),
        context,
        expires: this.now() + 300000,
        timer: setTimeout(() => {}, 300000),
        pin,
        operation,
        bytes: Buffer.byteLength(JSON.stringify(pin.snapshot), 'utf8'),
      };
      clearTimeout(slot.timer);
      slot.timer = setTimeout(() => this.release(slot), 300000);
      slot.timer.unref();
      if (
        slot.bytes + [...this.slots.values()].reduce((sum, value) => sum + value.bytes, 0) >
        40 * 1024 * 1024
      ) {
        clearTimeout(slot.timer);
        return fail('budget');
      }
      this.slots.set(context.key, slot);
      return slot;
    } catch (error) {
      pin.dispose();
      throw error;
    }
  }
  private valid(slot: Slot, context: LocalBackupContext) {
    this.current(context);
    this.current(slot.context);
    if (this.slots.get(context.key) !== slot || slot.expires <= this.now()) {
      this.release(slot);
      return fail('retired');
    }
    if (!same(slot.operation.base, this.options.atomic.readPair())) return fail('stale');
  }
  private summary(settings: TranslationClientSettings, terms: TranslationGlossary[]): Summary {
    return {
      settings: clone(settings),
      glossaries: terms.map((term) => ({
        id: term.id,
        name: term.name,
        count: term.glossaries?.length ?? 0,
        ...(term.active !== undefined ? { active: term.active } : {}),
        ...(term.useTermNameAsDomain !== undefined
          ? { useTermNameAsDomain: term.useTermNameAsDomain }
          : {}),
      })),
    };
  }
  private prepared(
    slot: Slot,
    values: TranslationClientSettings,
    terms: TranslationGlossary[] | null,
    kind: AtomicStateCommit['operationKind'],
    excluded = { sensitive: 0, unsupported: 0 },
    restoreLibraryId?: string,
  ): LocalBackupResult {
    const snapshot = slot.pin.snapshot;
    const settings = parseClientSettings(values);
    const nextTerms = terms === null ? null : terms.map(parseGlossary);
    if (nextTerms !== null)
      exportLocalBackup(settings, nextTerms, new Date(this.now()).toISOString());
    const plan = prepareLocalBackup(
      { settings, terms: null, excluded, format: 'host-v1' },
      snapshot.settings.values,
      snapshot.glossary.terms,
    );
    const compare = (term: TranslationGlossary) => {
      const value = clone(term);
      delete value.lastUserOpTime;
      return JSON.stringify(value);
    };
    const old = new Map(snapshot.glossary.terms.map((term) => [term.id, compare(term)]));
    const counts = { added: 0, changed: 0, unchanged: 0 };
    for (const term of nextTerms ?? []) {
      const previous = old.get(term.id);
      if (previous === undefined) counts.added++;
      else if (previous === compare(term)) counts.unchanged++;
      else counts.changed++;
    }
    slot.commit = {
      ...slot.operation,
      ...(kind === 'glossary-restore' ? {} : { settings }),
      ...(nextTerms === null ? {} : { glossary: nextTerms }),
      operationKind: kind,
      ...(kind === 'settings-restore' ? { touchSettings: true as const } : {}),
      ...(kind === 'glossary-restore' && restoreLibraryId
        ? { touchGlossaries: [restoreLibraryId] }
        : {}),
    };
    slot.bytes = Buffer.byteLength(JSON.stringify({ snapshot, request: slot.commit }), 'utf8');
    if ([...this.slots.values()].reduce((sum, value) => sum + value.bytes, 0) > 40 * 1024 * 1024)
      return fail('budget');
    return {
      status: 'prepared',
      planId: slot.id,
      diff: {
        local: this.summary(
          snapshot.settings.values,
          nextTerms === null ? [] : snapshot.glossary.terms,
        ),
        imported: this.summary(settings, nextTerms ?? []),
      },
      changedSettings: plan.changedSettings,
      counts,
      excluded,
    };
  }
  private observation(kind: AtomicHistoryKind, id: string, context: LocalBackupContext) {
    const observed = this.session(context).observed.get(kind + ':' + id);
    if (!observed) return fail();
    this.current(observed.context);
    if (!same(observed.base, this.options.atomic.readPair())) return fail('stale');
    return observed;
  }
  private notify(context: LocalBackupContext) {
    try {
      context.onCommitted?.();
    } catch {
      /* Publication is authoritative even if UI invalidation fails. */
    }
  }
  private publish(commit: AtomicStateCommit, context: LocalBackupContext): LocalBackupResult {
    this.current(context);
    this.register(context, commit.operationId);
    try {
      this.options.atomic.commit(commit);
    } catch (error) {
      let state: 'committed' | 'not-committed' | 'unknown' = 'unknown';
      try {
        state = this.options.atomic.operationStatus(commit.operationId).status;
      } catch {
        /* Keep the result unknown. */
      }
      if (state === 'committed') {
        try {
          this.options.atomic.commit(commit);
        } catch {
          return { status: 'unknown', operationId: commit.operationId };
        }
      } else if (state === 'unknown') return { status: 'unknown', operationId: commit.operationId };
      else throw error;
    }
    this.notify(context);
    if (++this.commits >= 32) {
      this.commits = 0;
      try {
        if (this.options.atomic.collectGarbage().failed > 0) this.options.onMaintenanceFailure?.();
      } catch {
        try {
          this.options.onMaintenanceFailure?.();
        } catch {
          /* Maintenance cannot revoke a commit. */
        }
      }
    }
    return { status: 'committed', operationId: commit.operationId };
  }
  async handle(input: unknown, context: LocalBackupContext): Promise<LocalBackupResult> {
    try {
      this.current(context);
      const raw = request(input);
      this.session(context);
      const atomic = this.options.atomic;
      if (raw.action === 'current')
        return {
          status: 'current',
          settings: parseClientSettings(atomic.readPair().settings.values),
        };
      if (raw.action === 'recentOperations') {
        const items = atomic.recentOperations();
        for (const item of items) this.register(context, item.operationId);
        return { status: 'operations', items };
      }
      if (raw.action === 'operationStatus') {
        const id = raw.operationId as string;
        if (!this.session(context).operations.has(id)) return fail();
        let outcome: 'committed' | 'not-committed' | 'unknown' = 'unknown';
        try {
          outcome = atomic.operationStatus(id).status;
        } catch {
          /* The authorized result remains unknown. */
        }
        return { status: 'operation', operationId: id, outcome };
      }
      if (raw.action === 'cancel' || raw.action === 'commit') {
        const slot = this.slots.get(context.key);
        if (!slot || slot.id !== raw.planId || !slot.commit) return fail();
        try {
          this.valid(slot, context);
          if (raw.action === 'cancel') return { status: 'cancelled' };
          if (raw.choice === 'localOverrideRemote') return { status: 'unchanged' };
          slot.revalidate?.();
          this.valid(slot, context);
          return this.publish(slot.commit, context);
        } finally {
          this.release(slot);
        }
      }
      const kind = raw.kind as AtomicHistoryKind,
        id = raw.historyId as string;
      if (raw.action === 'listHistory') {
        const offset = Number(raw.offset ?? 0),
          listed = atomic.listHistory(kind, { offset, limit: 50 });
        const session = this.session(context);
        for (const [key, observation] of session.observed)
          if (!same(observation.base, listed.base)) session.observed.delete(key);
        for (const item of listed.items)
          session.observed.set(kind + ':' + item.historyId, { base: listed.base, context });
        return { status: 'history', kind, offset, total: listed.total, items: listed.items };
      }
      if (raw.action === 'previewHistory') {
        const observed = this.observation(kind, id, context),
          history = atomic.readHistory(kind, id);
        if (!history || !same(history.base, observed.base)) return fail('stale');
        if (kind === 'settings')
          return {
            status: 'preview',
            kind,
            historyId: id,
            settings: parseClientSettings(history.value),
          };
        const term = parseGlossary(history.value),
          query = String(raw.query ?? '')
            .trim()
            .toLocaleLowerCase(),
          all = (term.glossaries ?? []).filter(
            (item) =>
              !query ||
              item.k.toLocaleLowerCase().includes(query) ||
              (item.v ?? '').toLocaleLowerCase().includes(query),
          );
        const totalPages = Math.max(1, Math.ceil(all.length / 50)),
          page = Math.min(Number(raw.page ?? 1), totalPages);
        return {
          status: 'preview',
          kind,
          historyId: id,
          name: term.name,
          ...(term.description === undefined ? {} : { description: term.description }),
          terms: all.slice((page - 1) * 50, page * 50),
          page,
          totalPages,
          total: all.length,
        };
      }
      if (raw.action === 'deleteHistory') {
        const observed = this.observation(kind, id, context),
          history = atomic.readHistory(kind, id),
          operation = atomic.beginOperation();
        if (!history || !same(history.base, observed.base) || !same(operation.base, observed.base))
          return fail('stale');
        return this.publish(
          { ...operation, operationKind: 'history-delete', deleteHistory: { kind, historyId: id } },
          context,
        );
      }
      if (raw.action === 'prepareRestore') this.observation(kind, id, context);
      const slot = this.reserve(context);
      let kept = false;
      try {
        if (raw.action === 'prepareImport') {
          const file = await this.options.chooseImport(context.key);
          this.valid(slot, context);
          if (file === null) return { status: 'cancelled' };
          const read = readLocalBackupFile(file);
          this.valid(slot, context);
          read.revalidate();
          const parsed = parseLocalBackup(read.bytes, this.initial, raw.includeTerms as boolean);
          const prepared = prepareLocalBackup(
            parsed,
            slot.pin.snapshot.settings.values,
            slot.pin.snapshot.glossary.terms,
          );
          slot.revalidate = read.revalidate;
          this.valid(slot, context);
          const result = this.prepared(
            slot,
            prepared.settings,
            prepared.glossary,
            'backup-import',
            parsed.excluded,
          );
          kept = true;
          return result;
        }
        if (raw.action === 'prepareReset') {
          const result = this.prepared(slot, this.initial, null, 'settings-reset');
          kept = true;
          return result;
        }
        if (raw.action === 'prepareRestore') {
          const history = atomic.readHistory(kind, id);
          if (!history || !same(history.base, slot.operation.base)) return fail('stale');
          const restored =
            kind === 'settings' ? parseClientSettings(history.value) : parseGlossary(history.value);
          const result =
            kind === 'settings'
              ? this.prepared(slot, restored as TranslationClientSettings, null, 'settings-restore')
              : this.prepared(
                  slot,
                  slot.pin.snapshot.settings.values,
                  [
                    ...slot.pin.snapshot.glossary.terms.filter(
                      (term) => term.id !== (restored as TranslationGlossary).id,
                    ),
                    restored as TranslationGlossary,
                  ],
                  'glossary-restore',
                  undefined,
                  (restored as TranslationGlossary).id,
                );
          kept = true;
          return result;
        }
        if (raw.action === 'export') {
          const file = await this.options.chooseExport(context.key);
          this.valid(slot, context);
          if (file === null) return { status: 'cancelled' };
          const snapshot = slot.pin.snapshot,
            bytes = exportLocalBackup(
              snapshot.settings.values,
              raw.includeTerms ? snapshot.glossary.terms : null,
              new Date(this.now()).toISOString(),
            );
          try {
            writeLocalBackupFile(file, bytes, () => {
              try {
                this.valid(slot, context);
                return true;
              } catch {
                return false;
              }
            });
          } catch (error) {
            if (error && typeof error === 'object' && 'code' in error && error.code === 'unknown') {
              return { status: 'export-unknown' };
            }
            throw error;
          }
          return { status: 'exported' };
        }
        return fail();
      } finally {
        if (!kept) this.release(slot);
      }
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : 'io';
      if (code === 'stale') return { status: 'stale' };
      return {
        status: 'error',
        code: [
          'invalid',
          'retired',
          'busy',
          'budget',
          'io',
          'conflict',
          'corrupt',
          'unsafe-path',
        ].includes(String(code))
          ? (code as Extract<LocalBackupResult, { status: 'error' }>['code'])
          : 'io',
      };
    }
  }
  disposeContext(key: object) {
    this.retired.add(key);
    const slot = this.slots.get(key);
    if (slot) this.release(slot);
    this.sessions.delete(key);
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const slot of this.slots.values()) this.release(slot);
    this.sessions.clear();
  }
}
