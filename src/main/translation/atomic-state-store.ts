import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  parseClientSettings,
  parsePersistedClientSettings,
  ClientSettingsError,
  type ClientSettingsSnapshot,
  type TranslationClientSettings,
} from './client-settings';
import {
  GLOSSARY_LIMITS,
  parseGlossary,
  parsePersistedGlossaryState,
  GlossaryStoreError,
  type GlossaryState,
  type TranslationGlossary,
} from './glossary-store';

export type AtomicStateCheckpoint =
  | 'block-written'
  | 'block-synced'
  | 'block-linked'
  | 'block-published'
  | 'bootstrap-prepared'
  | 'marker-published'
  | 'directory-published'
  | 'marker-active'
  | 'manifest-synced'
  | 'before-manifest-publish'
  | 'manifest-published'
  | 'before-gc-delete';
export class AtomicStateError extends Error {
  constructor(
    readonly code:
      | 'invalid'
      | 'corrupt'
      | 'unsafe-path'
      | 'budget'
      | 'conflict'
      | 'busy'
      | 'operation-mismatch'
      | 'io',
  ) {
    super('翻译原子状态操作失败：' + code);
    this.name = 'AtomicStateError';
  }
}
export interface AtomicStateBase {
  generation: number;
  settingsRevision: number;
  glossaryRevision: number;
}
export interface AtomicStateSnapshot extends AtomicStateBase {
  settings: ClientSettingsSnapshot;
  glossary: GlossaryState;
}
export interface AtomicStateCommit {
  operationId: string;
  base: AtomicStateBase;
  settings?: TranslationClientSettings;
  glossary?: TranslationGlossary[];
  touchSettings?: true;
  touchGlossaries?: string[];
  operationKind?: AtomicOperationKind;
  deleteHistory?: { kind: AtomicHistoryKind; historyId: string };
}
export type AtomicOperationKind =
  | 'ordinary'
  | 'backup-import'
  | 'settings-reset'
  | 'settings-restore'
  | 'glossary-restore'
  | 'history-delete';
export type AtomicHistoryKind = 'settings' | 'glossary';
export interface AtomicHistoryItem {
  historyId: string;
  operationId: string;
  createdAt: number;
  reason: AtomicOperationKind;
  name?: string;
  count?: number;
}
interface SettingsHistoryEntry {
  id: string;
  operationId: string;
  createdAt: number;
  reason: AtomicOperationKind;
  reference: Reference;
}
interface TermHistoryBatch extends Omit<SettingsHistoryEntry, 'id'> {
  items: { id: string; libraryId: string }[];
}
type SettingsHistory = { entries: SettingsHistoryEntry[] };
type TermHistory = { batches: TermHistoryBatch[] };
type BlockState = ClientSettingsSnapshot | GlossaryState | SettingsHistory | TermHistory;
interface PreparedBlock {
  kind: Participant;
  state: BlockState;
  bytes: Buffer;
  reference: Reference;
}
interface Receipt {
  id: string;
  intent: string;
  generation: number;
  kind: Exclude<AtomicOperationKind, 'ordinary'>;
}

type Participant = 'settings' | 'glossary' | 'settingsHistory' | 'termHistory';
interface Reference {
  name: string;
  sha256: string;
}
interface LegacyManifest {
  version: 1;
  storeId: string;
  generation: number;
  settings: Reference;
  glossary: Reference;
  operation: { id: string; intent: string } | null;
}
interface Manifest extends Omit<LegacyManifest, 'version'> {
  version: 2;
  settingsHistory: Reference;
  termHistory: Reference;
  receipts: Receipt[];
}
type DiskManifest = LegacyManifest | Manifest;
type Marker =
  | { version: 1; phase: 'prepared'; storeId: string; stage: string; manifest: string }
  | { version: 1; phase: 'active'; storeId: string };
interface FileRead {
  bytes: Buffer;
  stamp: string;
}
interface Loaded {
  manifest: DiskManifest;
  settingsHistory: SettingsHistory;
  termHistory: TermHistory;
  file: FileRead;
  settings: ClientSettingsSnapshot;
  glossary: GlossaryState;
}
interface BlockCache {
  stamp: string;
  value: BlockState;
}
export interface AtomicStateMetrics {
  readBytes: number;
  writtenBytes: number;
  settingsBlockReads: number;
  glossaryBlockReads: number;
  cacheHits: number;
}
const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const UUID_RE = new RegExp('^' + UUID + '$');
const BLOCK_RE = new RegExp(
  '^(settings|glossary|settingsHistory|termHistory)-(' + UUID + ')-([a-f0-9]{64})\\.json$',
);
const OP_RE = new RegExp('^([1-9][0-9]{0,15}):(' + UUID + ')$');
const HASH_RE = /^[a-f0-9]{64}$/;
const MANIFEST_LIMIT = 65536;
const SETTINGS_LIMIT = 16384;
const ENUMERATION_LIMIT = 4096;
const held = new Set<string>();
const pins = new Map<string, Map<symbol, readonly string[]>>();
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const clone = <T>(value: T): T => structuredClone(value);
const fail = (code: AtomicStateError['code']): never => {
  throw new AtomicStateError(code);
};
const errorCode = (error: unknown): unknown =>
  error && typeof error === 'object' && 'code' in error ? error.code : null;
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Reflect.ownKeys(value).length !== keys.length
  )
    return fail('invalid');
  for (const key of keys) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d || !('value' in d) || !d.enumerable) return fail('invalid');
  }
  return value as Record<string, unknown>;
}
function dense(value: unknown, limit: number): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype)
    return fail('invalid');
  if (value.length > limit) return fail('budget');
  if (Reflect.ownKeys(value).length !== value.length + 1) return fail('invalid');
  for (let i = 0; i < value.length; i++) {
    const d = Object.getOwnPropertyDescriptor(value, String(i));
    if (!d || !('value' in d) || !d.enumerable) return fail('invalid');
  }
  return value;
}
function integer(value: unknown, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum)
    return fail('invalid');
  return value;
}
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
    );
  return value;
}
const canonical = (value: unknown) => JSON.stringify(sorted(value));
function parseJson(bytes: Buffer): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return fail('corrupt');
  }
}
function noLinks(file: string): void {
  let cursor = file;
  for (;;) {
    try {
      const stat = fs.lstatSync(cursor);
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) fail('unsafe-path');
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}
function stamp(stat: fs.BigIntStats): string {
  return [stat.dev, stat.ino, stat.mode, stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs].join(
    ':',
  );
}
function fileStamp(file: string): string {
  noLinks(file);
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) return fail('unsafe-path');
  return stamp(stat);
}
function exists(file: string): boolean {
  try {
    fs.lstatSync(file);
    return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
}
function parseRef(input: unknown, kind: Participant): Reference {
  const raw = record(input, ['name', 'sha256']);
  if (typeof raw.name !== 'string' || typeof raw.sha256 !== 'string') return fail('corrupt');
  const match = BLOCK_RE.exec(raw.name);
  if (!match || match[1] !== kind || match[3] !== raw.sha256) return fail('corrupt');
  return { name: raw.name, sha256: raw.sha256 };
}
function operationGeneration(id: unknown): number {
  if (typeof id !== 'string') return fail('invalid');
  const match = OP_RE.exec(id);
  if (!match) return fail('invalid');
  return integer(Number(match[1]), 1);
}
function operationKind(value: unknown): AtomicOperationKind {
  if (
    typeof value !== 'string' ||
    ![
      'ordinary',
      'backup-import',
      'settings-reset',
      'settings-restore',
      'glossary-restore',
      'history-delete',
    ].includes(value)
  )
    return fail('invalid');
  return value as AtomicOperationKind;
}
function historyIdentity(value: unknown): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) return fail('invalid');
  return value;
}
function historyHeader(value: unknown, term: boolean): SettingsHistoryEntry | TermHistoryBatch {
  const raw = record(value, [
    'operationId',
    'createdAt',
    'reason',
    'reference',
    term ? 'items' : 'id',
  ]);
  operationGeneration(raw.operationId);
  const header = {
    operationId: raw.operationId as string,
    createdAt: integer(raw.createdAt),
    reason: operationKind(raw.reason),
    reference: parseRef(raw.reference, term ? 'glossary' : 'settings'),
  };
  if (header.reason === 'history-delete') return fail('corrupt');
  if (!term) return { ...header, id: historyIdentity(raw.id) };
  const items = dense(raw.items, GLOSSARY_LIMITS.libraries).map((value) => {
    const item = record(value, ['id', 'libraryId']);
    if (
      typeof item.libraryId !== 'string' ||
      !/^(?:default|custom-[a-zA-Z0-9_-]{1,64})$/.test(item.libraryId)
    )
      return fail('corrupt');
    return { id: historyIdentity(item.id), libraryId: item.libraryId };
  });
  if (!items.length || new Set(items.map((i) => i.libraryId)).size !== items.length)
    return fail('corrupt');
  return { ...header, items };
}
function parseHistory(
  kind: 'settingsHistory' | 'termHistory',
  value: unknown,
): SettingsHistory | TermHistory {
  const key = kind === 'settingsHistory' ? 'entries' : 'batches';
  const raw = record(value, [key]);
  const entries = dense(raw[key], 10).map((value) => historyHeader(value, key === 'batches'));
  const ids = entries.flatMap((e) => ('items' in e ? e.items.map((i) => i.id) : [e.id]));
  if (
    new Set(ids).size !== ids.length ||
    new Set(entries.map((e) => e.operationId)).size !== entries.length
  )
    return fail('corrupt');
  for (let i = 1; i < entries.length; i++)
    if (
      operationGeneration(entries[i - 1]!.operationId) <=
      operationGeneration(entries[i]!.operationId)
    )
      return fail('corrupt');
  return key === 'entries'
    ? { entries: entries as SettingsHistoryEntry[] }
    : { batches: entries as TermHistoryBatch[] };
}
function blockLimit(kind: Participant): number {
  return kind === 'settings'
    ? SETTINGS_LIMIT
    : kind === 'glossary'
      ? GLOSSARY_LIMITS.bytes
      : kind === 'settingsHistory'
        ? 32768
        : 1024 * 1024;
}

function parseManifest(input: unknown): DiskManifest {
  const descriptor =
    input && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, 'version') : null;
  const version = descriptor && 'value' in descriptor ? descriptor.value : null;

  const raw = record(input, [
    'version',
    'storeId',
    'generation',
    'settings',
    'glossary',
    'operation',
    ...(version === 2 ? ['settingsHistory', 'termHistory', 'receipts'] : []),
  ]);
  if (
    (raw.version !== 1 && raw.version !== 2) ||
    typeof raw.storeId !== 'string' ||
    !UUID_RE.test(raw.storeId)
  )
    return fail('corrupt');
  const generation = integer(raw.generation, 1);
  let operation: LegacyManifest['operation'] = null;
  if (raw.operation !== null) {
    const item = record(raw.operation, ['id', 'intent']);
    if (
      operationGeneration(item.id) !== generation - 1 ||
      typeof item.intent !== 'string' ||
      !HASH_RE.test(item.intent)
    )
      return fail('corrupt');
    operation = { id: item.id as string, intent: item.intent };
  } else if (generation !== 1) return fail('corrupt');
  const common = {
    storeId: raw.storeId,
    generation,
    settings: parseRef(raw.settings, 'settings'),
    glossary: parseRef(raw.glossary, 'glossary'),
    operation,
  };
  if (version === 1) return { version: 1, ...common };
  const receipts = dense(raw.receipts, 64).map((value) => {
    const item = record(value, ['id', 'intent', 'generation', 'kind']);
    const committedGeneration = integer(item.generation, 2),
      kind = operationKind(item.kind);
    if (
      kind === 'ordinary' ||
      operationGeneration(item.id) !== committedGeneration - 1 ||
      committedGeneration > generation ||
      typeof item.intent !== 'string' ||
      !HASH_RE.test(item.intent)
    )
      return fail('corrupt');
    if (operation && item.id === operation.id && item.intent !== operation.intent)
      return fail('corrupt');
    return { id: item.id as string, intent: item.intent, generation: committedGeneration, kind };
  });
  for (let i = 1; i < receipts.length; i++)
    if (receipts[i - 1]!.generation <= receipts[i]!.generation) return fail('corrupt');
  if (new Set(receipts.map((r) => r.id)).size !== receipts.length) return fail('corrupt');
  return {
    version: 2,
    ...common,
    receipts,
    settingsHistory: parseRef(raw.settingsHistory, 'settingsHistory'),
    termHistory: parseRef(raw.termHistory, 'termHistory'),
  };
}
function parseMarker(input: unknown): Marker {
  if (!input || typeof input !== 'object') return fail('corrupt');
  const phase = Object.getOwnPropertyDescriptor(input, 'phase');
  if (!phase || !('value' in phase)) return fail('corrupt');
  const raw = record(
    input,
    phase.value === 'prepared'
      ? ['version', 'phase', 'storeId', 'stage', 'manifest']
      : ['version', 'phase', 'storeId'],
  );
  if (raw.version !== 1 || typeof raw.storeId !== 'string' || !UUID_RE.test(raw.storeId))
    return fail('corrupt');
  if (raw.phase === 'active') return { version: 1, phase: 'active', storeId: raw.storeId };
  if (
    raw.phase !== 'prepared' ||
    typeof raw.stage !== 'string' ||
    !UUID_RE.test(raw.stage) ||
    typeof raw.manifest !== 'string' ||
    !HASH_RE.test(raw.manifest)
  )
    return fail('corrupt');
  return {
    version: 1,
    phase: 'prepared',
    storeId: raw.storeId,
    stage: raw.stage,
    manifest: raw.manifest,
  };
}
function parseBlock(kind: Participant, bytes: Buffer): BlockState {
  const raw = record(parseJson(bytes), ['version', 'kind', 'genesis', 'state']);
  if (raw.version !== 1 || raw.kind !== kind || typeof raw.genesis !== 'boolean')
    return fail('corrupt');
  if (Buffer.byteLength(JSON.stringify(raw.state)) > blockLimit(kind)) return fail('budget');
  if (kind === 'settingsHistory' || kind === 'termHistory') {
    if (raw.genesis) return fail('corrupt');
    return parseHistory(kind, raw.state);
  }
  if (kind === 'settings') {
    if (!raw.genesis) return parsePersistedClientSettings(raw.state);
    const state = record(raw.state, ['version', 'revision', 'values']);
    if (state.version !== 2 || state.revision !== 0) return fail('corrupt');
    const parsed = parsePersistedClientSettings({ ...state, revision: 1 });
    return { ...parsed, revision: 0 };
  }
  if (!raw.genesis) return parsePersistedGlossaryState(raw.state);
  const state = record(raw.state, ['version', 'revision', 'clock', 'terms']);
  if (
    state.version !== 1 ||
    state.revision !== 0 ||
    state.clock !== 0 ||
    dense(state.terms, 0).length
  )
    return fail('corrupt');
  return { version: 1, revision: 0, clock: 0, terms: [] };
}

/** Fixed participants only. Requires the application's existing native single-instance ownership. */
export class TranslationAtomicStateStore {
  private readonly directory: string;
  private readonly root: string;
  private readonly ownerKey: string;
  private readonly markerFile: string;
  private readonly manifestFile: string;
  private readonly cache = new Map<string, BlockCache>();
  private readonly historyProofs = new Map<
    string,
    {
      stamp: string;
      revision: number;
      metadata: Map<string, { name: string; count: number }>;
    }
  >();
  private readonly counters: AtomicStateMetrics = {
    readBytes: 0,
    writtenBytes: 0,
    settingsBlockReads: 0,
    glossaryBlockReads: 0,
    cacheHits: 0,
  };
  constructor(
    directory: string,
    initial: TranslationClientSettings,
    private readonly checkpoint?: (point: AtomicStateCheckpoint) => void,
  ) {
    if (!path.isAbsolute(directory)) fail('unsafe-path');
    this.directory = path.resolve(directory);
    this.root = path.join(this.directory, 'atomic-state-v1');
    this.ownerKey = process.platform === 'win32' ? this.directory.toLowerCase() : this.directory;
    this.markerFile = path.join(this.directory, 'atomic-state-v1.marker.json');
    this.manifestFile = path.join(this.root, 'manifest.json');
    this.run(() => {
      noLinks(this.directory);
      fs.mkdirSync(this.directory, { recursive: true });
      noLinks(this.directory);
      if (!exists(this.markerFile)) this.initialize(parseClientSettings(initial));
      this.resumeInitialization();
      const loaded = this.load();
      if (loaded.manifest.version === 1) this.upgrade(loaded);
      this.load();
    });
  }
  private run<T>(work: () => T): T {
    const key = this.ownerKey;
    if (held.has(key)) return fail('busy');
    held.add(key);
    try {
      return work();
    } catch (error) {
      if (error instanceof AtomicStateError) throw error;
      if (error instanceof ClientSettingsError || error instanceof GlossaryStoreError)
        return fail(error.code);
      return fail('io');
    } finally {
      held.delete(key);
    }
  }
  private point(point: AtomicStateCheckpoint): void {
    this.checkpoint?.(point);
  }
  private readFile(file: string, limit: number): FileRead {
    const before = fileStamp(file);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const opened = fs.fstatSync(fd, { bigint: true });
      if (stamp(opened) !== before || fileStamp(file) !== before) return fail('unsafe-path');
      if (opened.size > BigInt(limit)) return fail('budget');
      const bytes = Buffer.alloc(Number(opened.size) + 1);
      let count = 0;
      while (count < bytes.length) {
        const read = fs.readSync(fd, bytes, count, bytes.length - count, count);
        if (!read) break;
        count += read;
      }
      this.counters.readBytes += count;
      if (
        count !== Number(opened.size) ||
        stamp(fs.fstatSync(fd, { bigint: true })) !== before ||
        fileStamp(file) !== before
      )
        return fail('conflict');
      return { bytes: bytes.subarray(0, count), stamp: before };
    } finally {
      fs.closeSync(fd);
    }
  }
  private stageFile(parent: string, bytes: Buffer, block: boolean): string {
    noLinks(parent);
    const temporary = path.join(parent, '.pending-' + randomUUID());
    let fd: number | undefined;
    try {
      fd = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(fd, bytes);
      this.counters.writtenBytes += bytes.length;
      if (block) this.point('block-written');
      fs.fsyncSync(fd);
      const identity = stamp(fs.fstatSync(fd, { bigint: true }));
      fs.closeSync(fd);
      fd = undefined;
      if (fileStamp(temporary) !== identity) return fail('unsafe-path');
      if (block) this.point('block-synced');
      return temporary;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  private publishExclusive(temporary: string, target: string, bytes: Buffer, block: boolean): void {
    const before = this.readFile(temporary, bytes.length);
    if (!before.bytes.equals(bytes)) return fail('corrupt');
    noLinks(target);
    // link is atomic no-replace. No manifest may select the new name until nlink is back to one.
    fs.linkSync(temporary, target);
    if (block) this.point('block-linked');
    const source = fs.lstatSync(temporary, { bigint: true });
    const destination = fs.lstatSync(target, { bigint: true });
    if (
      source.ino !== destination.ino ||
      source.dev !== destination.dev ||
      source.nlink !== 2n ||
      destination.nlink !== 2n
    )
      return fail('unsafe-path');
    fs.unlinkSync(temporary);
    const final = this.readFile(target, bytes.length);
    if (!final.bytes.equals(bytes)) return fail('corrupt');
    if (block) this.point('block-published');
  }
  private prepareBlock(kind: Participant, state: BlockState): PreparedBlock {
    const bytes = Buffer.from(
      JSON.stringify({
        version: 1,
        kind,
        genesis: 'revision' in state && state.revision === 0,
        state,
      }),
    );
    parseBlock(kind, bytes);
    const digest = sha(bytes);
    return {
      kind,
      state,
      bytes,
      reference: { name: kind + '-' + randomUUID() + '-' + digest + '.json', sha256: digest },
    };
  }
  private publishPrepared(root: string, block: PreparedBlock): Reference {
    const parent = path.join(root, 'blocks');
    const temporary = this.stageFile(parent, block.bytes, true);
    this.publishExclusive(temporary, path.join(parent, block.reference.name), block.bytes, true);
    return block.reference;
  }
  private publishBlock(root: string, kind: Participant, state: BlockState): Reference {
    return this.publishPrepared(root, this.prepareBlock(kind, state));
  }
  private readBlock(root: string, kind: Participant, reference: Reference): BlockState {
    const file = path.join(root, 'blocks', reference.name);
    const identity = fileStamp(file);
    const cached = this.cache.get(file);
    if (cached?.stamp === identity) {
      this.counters.cacheHits++;
      this.cache.delete(file);
      this.cache.set(file, cached);
      return cached.value;
    }
    const read = this.readFile(file, blockLimit(kind) + 256);
    if (sha(read.bytes) !== reference.sha256) return fail('corrupt');
    let value: BlockState;
    try {
      value = parseBlock(kind, read.bytes);
    } catch {
      return fail('corrupt');
    }
    if (kind === 'settings' || kind === 'glossary')
      this.counters[kind === 'settings' ? 'settingsBlockReads' : 'glossaryBlockReads']++;
    if (this.cache.size >= 6) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(file, { stamp: read.stamp, value });
    return value;
  }
  private loadAt(root: string, expectedStoreId: string): Loaded {
    const manifestFile = path.join(root, 'manifest.json');
    const file = this.readFile(manifestFile, MANIFEST_LIMIT);
    let manifest: DiskManifest;
    try {
      manifest = parseManifest(parseJson(file.bytes));
    } catch {
      return fail('corrupt');
    }
    if (manifest.storeId !== expectedStoreId) return fail('corrupt');
    const settings = this.readBlock(root, 'settings', manifest.settings) as ClientSettingsSnapshot;
    const glossary = this.readBlock(root, 'glossary', manifest.glossary) as GlossaryState;
    const history = this.validateHistory(root, manifest, settings, glossary);
    if (fileStamp(manifestFile) !== file.stamp) return fail('conflict');
    return { manifest, file, settings, glossary, ...history };
  }
  private marker(): { value: Marker; file: FileRead } {
    const file = this.readFile(this.markerFile, MANIFEST_LIMIT);
    try {
      return { value: parseMarker(parseJson(file.bytes)), file };
    } catch {
      return fail('corrupt');
    }
  }
  private load(): Loaded {
    const marker = this.marker();
    if (marker.value.phase !== 'active') return fail('corrupt');
    const loaded = this.loadAt(this.root, marker.value.storeId);
    if (fileStamp(this.markerFile) !== marker.file.stamp) return fail('conflict');
    return loaded;
  }
  private initialize(initial: TranslationClientSettings): void {
    if (exists(this.root)) return fail('corrupt');
    const legacy = [
      { file: path.join(this.directory, 'client.json'), limit: SETTINGS_LIMIT },
      { file: path.join(this.directory, 'glossaries.json'), limit: GLOSSARY_LIMITS.bytes },
    ].map(({ file, limit }) => ({ file, read: exists(file) ? this.readFile(file, limit) : null }));
    let settings: ClientSettingsSnapshot;
    let glossary: GlossaryState;
    try {
      settings = legacy[0]!.read
        ? parsePersistedClientSettings(parseJson(legacy[0]!.read!.bytes))
        : { version: 2, revision: 0, values: initial };
      glossary = legacy[1]!.read
        ? parsePersistedGlossaryState(parseJson(legacy[1]!.read!.bytes))
        : { version: 1, revision: 0, clock: 0, terms: [] };
    } catch {
      return fail('corrupt');
    }
    const stage = randomUUID();
    const root = path.join(this.directory, '.atomic-state-init-' + stage);
    noLinks(root);
    fs.mkdirSync(root);
    fs.mkdirSync(path.join(root, 'blocks'));
    const manifest: Manifest = {
      version: 2,
      storeId: randomUUID(),
      generation: 1,
      settings: this.publishBlock(root, 'settings', settings),
      glossary: this.publishBlock(root, 'glossary', glossary),
      operation: null,
      settingsHistory: this.publishBlock(root, 'settingsHistory', { entries: [] }),
      termHistory: this.publishBlock(root, 'termHistory', { batches: [] }),
      receipts: [],
    };
    const bytes = Buffer.from(JSON.stringify(manifest));
    this.publishExclusive(
      this.stageFile(root, bytes, false),
      path.join(root, 'manifest.json'),
      bytes,
      false,
    );
    this.loadAt(root, manifest.storeId);
    this.point('bootstrap-prepared');
    for (const item of legacy) {
      if (item.read ? fileStamp(item.file) !== item.read.stamp : exists(item.file))
        return fail('conflict');
    }
    const marker: Marker = {
      version: 1,
      phase: 'prepared',
      storeId: manifest.storeId,
      stage,
      manifest: sha(bytes),
    };
    const markerBytes = Buffer.from(JSON.stringify(marker));
    this.publishExclusive(
      this.stageFile(this.directory, markerBytes, false),
      this.markerFile,
      markerBytes,
      false,
    );
    this.point('marker-published');
  }
  private resumeInitialization(): void {
    const marker = this.marker();
    if (marker.value.phase === 'active') return;
    const stage = path.join(this.directory, '.atomic-state-init-' + marker.value.stage);
    const rootExists = exists(this.root);
    if (rootExists && exists(stage)) return fail('corrupt');
    const source = rootExists ? this.root : stage;
    const loaded = this.loadAt(source, marker.value.storeId);
    if (loaded.manifest.generation !== 1 || sha(loaded.file.bytes) !== marker.value.manifest)
      return fail('corrupt');
    if (!rootExists) {
      noLinks(this.root);
      if (exists(this.root)) return fail('conflict');
      fs.renameSync(stage, this.root);
      this.point('directory-published');
    }
    this.loadAt(this.root, marker.value.storeId);
    const active: Marker = { version: 1, phase: 'active', storeId: marker.value.storeId };
    const bytes = Buffer.from(JSON.stringify(active));
    const temporary = this.stageFile(this.directory, bytes, false);
    if (fileStamp(this.markerFile) !== marker.file.stamp) return fail('conflict');
    fs.renameSync(temporary, this.markerFile);
    this.point('marker-active');
  }
  private verifyHistoryReference(
    root: string,
    kind: 'settings' | 'glossary',
    reference: Reference,
  ) {
    const file = path.join(root, 'blocks', reference.name);
    const identity = fileStamp(file);
    const previous = this.historyProofs.get(file);
    if (previous?.stamp === identity) return previous;
    const state = this.readBlock(root, kind, reference) as ClientSettingsSnapshot | GlossaryState;
    const metadata = new Map<string, { name: string; count: number }>();
    if ('terms' in state)
      for (const term of state.terms)
        metadata.set(term.id, { name: term.name, count: term.glossaries?.length ?? 0 });
    // History verification retains only identity and bounded display metadata, never whole bodies.
    this.cache.delete(file);
    const proof = { stamp: identity, revision: state.revision, metadata };
    this.historyProofs.set(file, proof);
    return proof;
  }
  private validateHistory(
    root: string,
    manifest: DiskManifest,
    settings: ClientSettingsSnapshot,
    glossary: GlossaryState,
  ) {
    if (manifest.version === 1)
      return { settingsHistory: { entries: [] }, termHistory: { batches: [] } };
    const settingsHistory = this.readBlock(
      root,
      'settingsHistory',
      manifest.settingsHistory,
    ) as SettingsHistory;
    const termHistory = this.readBlock(root, 'termHistory', manifest.termHistory) as TermHistory;
    const ids = new Set<string>();
    for (const entry of settingsHistory.entries) {
      if (operationGeneration(entry.operationId) >= manifest.generation || ids.has(entry.id))
        return fail('corrupt');
      ids.add(entry.id);
      const proof = this.verifyHistoryReference(root, 'settings', entry.reference);
      if (proof.revision >= settings.revision) return fail('corrupt');
    }
    for (const batch of termHistory.batches) {
      if (operationGeneration(batch.operationId) >= manifest.generation) return fail('corrupt');
      const proof = this.verifyHistoryReference(root, 'glossary', batch.reference);
      if (proof.revision >= glossary.revision) return fail('corrupt');
      for (const item of batch.items) {
        if (ids.has(item.id) || !proof.metadata.has(item.libraryId)) return fail('corrupt');
        ids.add(item.id);
      }
    }
    // Keep only small validation facts for the currently selected history graph.
    const selected = new Set([
      ...settingsHistory.entries.map((e) => path.join(root, 'blocks', e.reference.name)),
      ...termHistory.batches.map((e) => path.join(root, 'blocks', e.reference.name)),
    ]);
    for (const name of this.historyProofs.keys())
      if (!selected.has(name)) this.historyProofs.delete(name);
    return { settingsHistory, termHistory };
  }
  private references(
    loaded: Pick<Loaded, 'manifest' | 'settingsHistory' | 'termHistory'>,
  ): Reference[] {
    return [
      loaded.manifest.settings,
      loaded.manifest.glossary,
      ...(loaded.manifest.version === 2
        ? [loaded.manifest.settingsHistory, loaded.manifest.termHistory]
        : []),
      ...loaded.settingsHistory.entries.map((e) => e.reference),
      ...loaded.termHistory.batches.map((e) => e.reference),
    ];
  }
  private diskBytes(): number {
    let count = 0,
      bytes = 0;
    const visit = (parent: string, depth: number) => {
      if (depth > 32) return fail('budget');
      noLinks(parent);
      const directory = fs.opendirSync(parent);
      try {
        for (;;) {
          const entry = directory.readSync();
          if (!entry) break;
          if (++count > ENUMERATION_LIMIT) return fail('budget');
          const file = path.join(parent, entry.name);
          noLinks(file);
          const stat = fs.lstatSync(file);
          if (stat.isDirectory()) visit(file, depth + 1);
          else if (stat.isFile()) bytes += stat.size;
          else return fail('unsafe-path');
          if (!Number.isSafeInteger(bytes)) return fail('budget');
        }
      } finally {
        directory.closeSync();
      }
    };
    visit(this.root, 0);
    return bytes;
  }
  private checkBudget(
    current: Loaded,
    next: Pick<Loaded, 'manifest' | 'settingsHistory' | 'termHistory'>,
    blocks: PreparedBlock[],
  ): void {
    const prepared = new Map(blocks.map((block) => [block.reference.name, block.bytes.length]));
    let active = Buffer.byteLength(JSON.stringify(next.manifest));
    for (const name of new Set(this.references(next).map((ref) => ref.name))) {
      const file = path.join(this.root, 'blocks', name);
      active += prepared.get(name) ?? Number(fs.lstatSync(file).size);
    }
    if (active > 96 * 1024 * 1024) return fail('budget');
    const extra =
      blocks.reduce((sum, block) => sum + block.bytes.length, 0) +
      Buffer.byteLength(JSON.stringify(next.manifest));
    let occupied = this.diskBytes();
    if (occupied + extra > 128 * 1024 * 1024) {
      this.collectLoaded(current);
      occupied = this.diskBytes();
    }
    if (occupied + extra > 128 * 1024 * 1024) return fail('budget');
  }
  listHistory(
    kind: AtomicHistoryKind,
    options: { offset?: number; limit?: number } = {},
  ): {
    base: AtomicStateBase;
    total: number;
    items: AtomicHistoryItem[];
  } {
    return this.run(() => {
      if (kind !== 'settings' && kind !== 'glossary') return fail('invalid');
      const raw = record(options, [
        ...(Object.hasOwn(options, 'offset') ? ['offset'] : []),
        ...(Object.hasOwn(options, 'limit') ? ['limit'] : []),
      ]);
      const offset = Object.hasOwn(raw, 'offset') ? integer(raw.offset) : 0;
      const limit = Object.hasOwn(raw, 'limit') ? integer(raw.limit, 1) : 50;
      if (offset > 1280 || limit > 50) return fail('invalid');
      const loaded = this.load();
      const all: AtomicHistoryItem[] =
        kind === 'settings'
          ? loaded.settingsHistory.entries.map((e) => ({
              historyId: e.id,
              operationId: e.operationId,
              createdAt: e.createdAt,
              reason: e.reason,
            }))
          : loaded.termHistory.batches.flatMap((batch) => {
              const metadata = this.verifyHistoryReference(
                this.root,
                'glossary',
                batch.reference,
              ).metadata;
              return batch.items.map((item) => ({
                historyId: item.id,
                operationId: batch.operationId,
                createdAt: batch.createdAt,
                reason: batch.reason,
                ...metadata.get(item.libraryId)!,
              }));
            });
      return {
        base: this.base(loaded),
        total: all.length,
        items: clone(all.slice(offset, offset + limit)),
      };
    });
  }
  readHistory(
    kind: 'settings',
    historyId: string,
  ): { base: AtomicStateBase; value: TranslationClientSettings } | null;
  readHistory(
    kind: 'glossary',
    historyId: string,
  ): { base: AtomicStateBase; value: TranslationGlossary } | null;
  readHistory(
    kind: AtomicHistoryKind,
    historyId: string,
  ): { base: AtomicStateBase; value: TranslationClientSettings | TranslationGlossary } | null;
  readHistory(kind: AtomicHistoryKind, historyId: string) {
    return this.run(() => {
      historyIdentity(historyId);
      if (kind !== 'settings' && kind !== 'glossary') return fail('invalid');
      const loaded = this.load();
      if (kind === 'settings') {
        const entry = loaded.settingsHistory.entries.find((e) => e.id === historyId);
        if (!entry) return null;
        const state = this.readBlock(
          this.root,
          'settings',
          entry.reference,
        ) as ClientSettingsSnapshot;
        return { base: this.base(loaded), value: clone(state.values) };
      }
      const batch = loaded.termHistory.batches.find((b) => b.items.some((i) => i.id === historyId));
      if (!batch) return null;
      const item = batch.items.find((i) => i.id === historyId)!;
      const state = this.readBlock(this.root, 'glossary', batch.reference) as GlossaryState;
      const term = state.terms.find((t) => t.id === item.libraryId);
      if (!term) return fail('corrupt');
      return { base: this.base(loaded), value: clone(term) };
    });
  }

  private base(loaded: Loaded): AtomicStateBase {
    return {
      generation: loaded.manifest.generation,
      settingsRevision: loaded.settings.revision,
      glossaryRevision: loaded.glossary.revision,
    };
  }
  readPair(): AtomicStateSnapshot {
    return this.run(() => {
      const loaded = this.load();
      return {
        ...this.base(loaded),
        settings: clone(loaded.settings),
        glossary: clone(loaded.glossary),
      };
    });
  }
  readSettings(): ClientSettingsSnapshot {
    return this.run(() => clone(this.load().settings));
  }
  readGlossary(): GlossaryState {
    return this.run(() => clone(this.load().glossary));
  }
  beginOperation(): { operationId: string; base: AtomicStateBase } {
    return this.run(() => {
      const base = this.base(this.load());
      return { operationId: base.generation + ':' + randomUUID(), base };
    });
  }
  operationStatus(operationId: string): {
    status: 'committed' | 'not-committed' | 'unknown';
    generation: number;
  } {
    return this.run(() => {
      const generation = operationGeneration(operationId);
      const current = this.load().manifest;
      return {
        status:
          current.operation?.id === operationId ||
          (current.version === 2 && current.receipts.some((r) => r.id === operationId))
            ? 'committed'
            : generation === current.generation
              ? 'not-committed'
              : 'unknown',
        generation: current.generation,
      };
    });
  }
  recentOperations(): {
    operationId: string;
    kind: Exclude<AtomicOperationKind, 'ordinary'>;
    generation: number;
  }[] {
    return this.run(() => {
      const manifest = this.load().manifest;
      if (manifest.version !== 2) return fail('corrupt');
      return manifest.receipts.map((receipt) => ({
        operationId: receipt.id,
        kind: receipt.kind,
        generation: receipt.generation,
      }));
    });
  }
  commit(input: AtomicStateCommit): AtomicStateBase & { status: 'committed' } {
    return this.run(() => {
      const has = (name: string) =>
        !!input && typeof input === 'object' && Object.hasOwn(input, name);
      const raw = record(input, [
        'operationId',
        'base',
        ...(has('settings') ? ['settings'] : []),
        ...(has('glossary') ? ['glossary'] : []),
        ...(has('touchSettings') ? ['touchSettings'] : []),
        ...(has('touchGlossaries') ? ['touchGlossaries'] : []),
        ...(has('operationKind') ? ['operationKind'] : []),
        ...(has('deleteHistory') ? ['deleteHistory'] : []),
      ]);
      const kind = has('operationKind') ? operationKind(raw.operationKind) : 'ordinary';
      let deletion: { kind: AtomicHistoryKind; historyId: string } | undefined;
      if (has('deleteHistory')) {
        const item = record(raw.deleteHistory, ['kind', 'historyId']);
        if (
          (item.kind !== 'settings' && item.kind !== 'glossary') ||
          kind !== 'history-delete' ||
          has('settings') ||
          has('glossary') ||
          has('touchSettings') ||
          has('touchGlossaries')
        )
          return fail('invalid');
        deletion = { kind: item.kind, historyId: historyIdentity(item.historyId) };
      } else if (kind === 'history-delete' || (!has('settings') && !has('glossary')))
        return fail('invalid');
      if (
        (kind === 'settings-reset' || kind === 'settings-restore') &&
        (!has('settings') || has('glossary'))
      )
        return fail('invalid');
      if (kind === 'glossary-restore' && (!has('glossary') || has('settings')))
        return fail('invalid');
      const base = record(raw.base, ['generation', 'settingsRevision', 'glossaryRevision']);
      const generation = integer(base.generation, 1);
      integer(base.settingsRevision);
      integer(base.glossaryRevision);
      if (operationGeneration(raw.operationId) !== generation) return fail('invalid');
      const settings = has('settings') ? parseClientSettings(raw.settings) : undefined;
      const terms = has('glossary')
        ? dense(raw.glossary, GLOSSARY_LIMITS.libraries).map(parseGlossary)
        : undefined;
      if (terms?.some((term) => !term.glossaries)) return fail('invalid');
      if (
        terms &&
        terms.reduce((sum, term) => sum + (term.glossaries?.length ?? 0), 0) >
          GLOSSARY_LIMITS.entriesTotal
      )
        return fail('budget');
      if (has('touchSettings') && (raw.touchSettings !== true || !settings)) return fail('invalid');
      const touched = new Set<string>();
      if (has('touchGlossaries')) {
        if (!terms) return fail('invalid');
        for (const id of dense(raw.touchGlossaries, GLOSSARY_LIMITS.libraries)) {
          if (typeof id !== 'string' || touched.has(id) || !terms.some((term) => term.id === id))
            return fail('invalid');
          touched.add(id);
        }
      }
      const withoutTime = (term: TranslationGlossary): TranslationGlossary => {
        const result = { ...term };
        delete result.lastUserOpTime;
        return result;
      };
      const intent = sha(
        canonical({
          base,
          ...(settings ? { settings } : {}),
          ...(terms ? { terms: terms.map(withoutTime) } : {}),
          ...(has('touchSettings') ? { touchSettings: true } : {}),
          ...(has('touchGlossaries') ? { touchGlossaries: [...touched].sort() } : {}),
          ...(kind !== 'ordinary' ? { operationKind: kind } : {}),
          ...(deletion ? { deleteHistory: deletion } : {}),
        }),
      );
      const current = this.load();
      if (current.manifest.version !== 2) return fail('corrupt');
      const previousOperation =
        current.manifest.receipts.find((r) => r.id === raw.operationId) ??
        current.manifest.operation;
      if (previousOperation && previousOperation.id === raw.operationId) {
        if (previousOperation.intent !== intent) return fail('operation-mismatch');
        return { status: 'committed', ...this.base(current) };
      }
      if (canonical(this.base(current)) !== canonical(base)) return fail('conflict');
      if (generation >= Number.MAX_SAFE_INTEGER) return fail('budget');
      let nextSettings = current.settings;
      let nextGlossary = current.glossary;
      if (
        settings &&
        (raw.touchSettings === true || canonical(settings) !== canonical(current.settings.values))
      ) {
        if (current.settings.revision >= Number.MAX_SAFE_INTEGER) return fail('budget');
        nextSettings = { version: 2, revision: current.settings.revision + 1, values: settings };
      }
      if (
        terms &&
        (touched.size > 0 ||
          canonical(terms.map(withoutTime)) !== canonical(current.glossary.terms.map(withoutTime)))
      ) {
        const clock = Math.max(Date.now(), current.glossary.clock + 1);
        if (!Number.isSafeInteger(clock) || current.glossary.revision >= Number.MAX_SAFE_INTEGER)
          return fail('budget');
        const previous = new Map(current.glossary.terms.map((term) => [term.id, term]));
        nextGlossary = parsePersistedGlossaryState({
          version: 1,
          revision: current.glossary.revision + 1,
          clock,
          terms: terms.map((term) => {
            const old = previous.get(term.id);
            return {
              ...term,
              lastUserOpTime:
                old &&
                !touched.has(term.id) &&
                canonical(withoutTime(old)) === canonical(withoutTime(term))
                  ? old.lastUserOpTime
                  : String(clock),
            };
          }),
        });
      }
      // Validate both participants and their byte budgets before any publication.
      for (const [kind, state, previous] of [
        ['settings', nextSettings, current.settings],
        ['glossary', nextGlossary, current.glossary],
      ] as const)
        if (state !== previous)
          parseBlock(
            kind,
            Buffer.from(JSON.stringify({ version: 1, kind, genesis: state.revision === 0, state })),
          );
      let settingsHistory = current.settingsHistory,
        termHistory = current.termHistory;
      const createdAt = integer(Date.now());
      if (settings && canonical(settings) !== canonical(current.settings.values)) {
        settingsHistory = {
          entries: [
            {
              id: randomUUID(),
              operationId: raw.operationId as string,
              createdAt,
              reason: kind,
              reference: current.manifest.settings,
            },
            ...settingsHistory.entries,
          ].slice(0, 10),
        };
      }
      if (terms) {
        const nextById = new Map(terms.map((term) => [term.id, term]));
        const changed = current.glossary.terms.filter((old) => {
          const next = nextById.get(old.id);
          return !next || canonical(withoutTime(old)) !== canonical(withoutTime(next));
        });
        if (changed.length)
          termHistory = {
            batches: [
              {
                operationId: raw.operationId as string,
                createdAt,
                reason: kind,
                reference: current.manifest.glossary,
                items: changed.map((term) => ({ id: randomUUID(), libraryId: term.id })),
              },
              ...termHistory.batches,
            ].slice(0, 10),
          };
      }
      if (deletion) {
        if (deletion.kind === 'settings') {
          if (!settingsHistory.entries.some((e) => e.id === deletion.historyId))
            return fail('conflict');
          settingsHistory = {
            entries: settingsHistory.entries.filter((e) => e.id !== deletion.historyId),
          };
        } else {
          if (!termHistory.batches.some((b) => b.items.some((i) => i.id === deletion.historyId)))
            return fail('conflict');
          termHistory = {
            batches: termHistory.batches
              .map((batch) => ({
                ...batch,
                items: batch.items.filter((i) => i.id !== deletion.historyId),
              }))
              .filter((batch) => batch.items.length > 0),
          };
        }
      }
      const blocks: PreparedBlock[] = [];
      const select = (
        participant: Participant,
        state: BlockState,
        previous: BlockState,
        reference: Reference,
      ) => {
        if (state === previous) return reference;
        const block = this.prepareBlock(participant, state);
        blocks.push(block);
        return block.reference;
      };
      const receipts: Receipt[] =
        kind === 'ordinary'
          ? current.manifest.receipts
          : [
              {
                id: raw.operationId as string,
                intent,
                generation: generation + 1,
                kind,
              },
              ...current.manifest.receipts,
            ].slice(0, 64);
      const manifest: Manifest = {
        version: 2,
        storeId: current.manifest.storeId,
        generation: generation + 1,
        settings: select('settings', nextSettings, current.settings, current.manifest.settings),
        glossary: select('glossary', nextGlossary, current.glossary, current.manifest.glossary),
        settingsHistory: select(
          'settingsHistory',
          settingsHistory,
          current.settingsHistory,
          current.manifest.settingsHistory,
        ),
        termHistory: select(
          'termHistory',
          termHistory,
          current.termHistory,
          current.manifest.termHistory,
        ),
        operation: { id: raw.operationId as string, intent },
        receipts,
      };
      this.checkBudget(current, { manifest, settingsHistory, termHistory }, blocks);
      for (const block of blocks) this.publishPrepared(this.root, block);
      const loaded = this.publishManifest(current, manifest);
      return { status: 'committed', ...this.base(loaded) };
    });
  }
  private upgrade(current: Loaded): void {
    if (current.manifest.version !== 1) return;
    const settings = this.prepareBlock('settingsHistory', { entries: [] });
    const terms = this.prepareBlock('termHistory', { batches: [] });
    const manifest: Manifest = {
      ...current.manifest,
      version: 2,
      settingsHistory: settings.reference,
      termHistory: terms.reference,
      receipts: [],
    };
    this.checkBudget(
      current,
      { manifest, settingsHistory: { entries: [] }, termHistory: { batches: [] } },
      [settings, terms],
    );
    this.publishPrepared(this.root, settings);
    this.publishPrepared(this.root, terms);
    this.publishManifest(current, manifest);
  }
  private publishManifest(current: Loaded, manifest: Manifest): Loaded {
    const bytes = Buffer.from(JSON.stringify(manifest));
    if (bytes.length > MANIFEST_LIMIT) return fail('budget');
    parseManifest(manifest);
    const temporary = this.stageFile(this.root, bytes, false);
    const temporaryStamp = fileStamp(temporary);
    this.point('manifest-synced');
    const observed = this.load();
    if (
      observed.file.stamp !== current.file.stamp ||
      !observed.file.bytes.equals(current.file.bytes)
    )
      return fail('conflict');
    this.point('before-manifest-publish');
    const prepared = this.readFile(temporary, MANIFEST_LIMIT);
    if (prepared.stamp !== temporaryStamp || !prepared.bytes.equals(bytes)) return fail('conflict');
    const finalCurrent = this.load();
    if (finalCurrent.file.stamp !== current.file.stamp) return fail('conflict');
    const settings = this.readBlock(
      this.root,
      'settings',
      manifest.settings,
    ) as ClientSettingsSnapshot;
    const glossary = this.readBlock(this.root, 'glossary', manifest.glossary) as GlossaryState;
    this.validateHistory(this.root, manifest, settings, glossary);
    if (
      fileStamp(this.manifestFile) !== current.file.stamp ||
      fileStamp(temporary) !== temporaryStamp
    )
      return fail('conflict');
    fs.renameSync(temporary, this.manifestFile);
    this.point('manifest-published');
    const loaded = this.load();
    if (!loaded.file.bytes.equals(bytes)) return fail('conflict');
    return loaded;
  }
  pin(): { snapshot: AtomicStateSnapshot; dispose(): void } {
    return this.run(() => {
      const loaded = this.load();
      const key = Symbol();
      if ([...pins.values()].reduce((sum, owners) => sum + owners.size, 0) >= 2)
        return fail('budget');
      let owned = pins.get(this.ownerKey);
      if (!owned) pins.set(this.ownerKey, (owned = new Map()));
      owned.set(
        key,
        this.references(loaded).map((ref) => ref.name),
      );
      let disposed = false;
      return {
        snapshot: {
          ...this.base(loaded),
          settings: clone(loaded.settings),
          glossary: clone(loaded.glossary),
        },
        dispose: () => {
          if (disposed) return;
          disposed = true;
          owned.delete(key);
          if (!owned.size && pins.get(this.ownerKey) === owned) pins.delete(this.ownerKey);
        },
      };
    });
  }
  collectGarbage(): { removed: number; retained: number; failed: number } {
    return this.run(() => this.collectLoaded(this.load()));
  }
  private collectLoaded(current: Loaded): { removed: number; retained: number; failed: number } {
    const keep = new Set(this.references(current).map((ref) => ref.name));
    for (const values of pins.get(this.ownerKey)?.values() ?? [])
      for (const name of values) keep.add(name);
    const parent = path.join(this.root, 'blocks');
    const directory = fs.opendirSync(parent);
    const names: string[] = [];
    try {
      for (;;) {
        const entry = directory.readSync();
        if (!entry) break;
        if (names.length >= ENUMERATION_LIMIT) return fail('budget');
        names.push(entry.name);
      }
    } finally {
      directory.closeSync();
    }
    const result = { removed: 0, retained: 0, failed: 0 };
    for (const name of names) {
      const match = BLOCK_RE.exec(name);
      if (!match || keep.has(name)) {
        result.retained++;
        continue;
      }
      try {
        const file = path.join(parent, name);
        const read = this.readFile(file, blockLimit(match[1] as Participant) + 256);
        if (sha(read.bytes) !== match[3]) return fail('corrupt');
        parseBlock(match[1] as Participant, read.bytes);
        this.point('before-gc-delete');
        if (fileStamp(this.manifestFile) !== current.file.stamp)
          return { ...result, failed: result.failed + 1 };
        if (fileStamp(file) !== read.stamp) return fail('conflict');
        fs.unlinkSync(file);
        this.cache.delete(file);
        result.removed++;
      } catch {
        result.failed++;
      }
    }
    return result;
  }
  metrics(): AtomicStateMetrics {
    return { ...this.counters };
  }
}
