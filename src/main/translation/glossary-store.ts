import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const GLOSSARY_LIMITS = Object.freeze({
  libraries: 128,
  entriesPerGlossary: 10000,
  entriesTotal: 20000,
  bytes: 8 * 1024 * 1024,
});
export interface GlossaryEntry {
  k: string;
  v?: string;
  tl?: string;
  domain?: string;
}
export interface TranslationGlossary {
  id: string;
  author: 'self';
  name: string;
  description?: string;
  matches?: string[];
  active?: boolean;
  useTermNameAsDomain?: boolean;
  glossaries?: GlossaryEntry[];
  lastUserOpTime?: string;
  order?: number;
  langs?: string[];
  suffix?: string;
  i18ns?: Record<string, { name?: string; description?: string }>;
}
export type GlossarySaveResult =
  | { status: 'saved'; term: TranslationGlossary; hash: string }
  | { status: 'stale'; term: TranslationGlossary | null; hash: string | null };
export type GlossaryDeleteResult =
  | { status: 'deleted' }
  | { status: 'stale'; term: TranslationGlossary | null; hash: string | null };
export class GlossaryStoreError extends Error {
  constructor(readonly code: 'invalid' | 'budget' | 'corrupt' | 'unsafe-path' | 'conflict' | 'io') {
    super('术语库操作失败：' + code);
    this.name = 'GlossaryStoreError';
  }
}
const fail = (code: GlossaryStoreError['code']): never => {
  throw new GlossaryStoreError(code);
};
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    return fail('invalid');
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      typeof key !== 'string' ||
      !keys.includes(key) ||
      !descriptor ||
      !('value' in descriptor) ||
      !descriptor.enumerable
    )
      return fail('invalid');
  }
  return value as Record<string, unknown>;
}
function text(value: unknown, limit: number, nonempty = false): string {
  if (typeof value !== 'string' || (nonempty && !value.trim())) return fail('invalid');
  if (value.length > limit) return fail('budget');
  return value;
}
function array(value: unknown, limit: number): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype)
    return fail('invalid');
  if (value.length > limit) return fail('budget');
  if (Reflect.ownKeys(value).length !== value.length + 1) return fail('invalid');
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return fail('invalid');
  }
  return value;
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:default|custom-[a-zA-Z0-9_-]{1,64})$/.test(value))
    return fail('invalid');
  return value;
}
function language(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^(?:|auto|[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.test(value)
  )
    return fail('invalid');
  return value;
}
function entry(value: unknown): GlossaryEntry {
  const raw = record(value, ['k', 'v', 'tl', 'domain', 'id']);
  if (Object.hasOwn(raw, 'id') && (!Number.isSafeInteger(raw.id) || Number(raw.id) < 0))
    return fail('invalid');
  return {
    k: text(raw.k, 1024, true),
    ...(Object.hasOwn(raw, 'v') ? { v: text(raw.v, 4096) } : {}),
    ...(Object.hasOwn(raw, 'tl') ? { tl: language(raw.tl) } : {}),
    ...(Object.hasOwn(raw, 'domain') ? { domain: text(raw.domain, 256) } : {}),
  };
}
export function parseGlossary(value: unknown): TranslationGlossary {
  const raw = record(value, [
    'id',
    'author',
    'name',
    'description',
    'matches',
    'active',
    'useTermNameAsDomain',
    'glossaries',
    'lastUserOpTime',
    'order',
    'langs',
    'suffix',
    'i18ns',
  ]);
  if (raw.author !== 'self') return fail('invalid');
  const result: TranslationGlossary = { id: id(raw.id), author: 'self', name: text(raw.name, 256) };
  if (Object.hasOwn(raw, 'description')) result.description = text(raw.description, 4096);
  if (Object.hasOwn(raw, 'suffix')) result.suffix = text(raw.suffix, 256);
  if (Object.hasOwn(raw, 'matches'))
    result.matches = array(raw.matches, 128).map((value) => text(value, 2048, true));
  if (Object.hasOwn(raw, 'langs')) result.langs = array(raw.langs, 64).map(language);
  for (const key of ['active', 'useTermNameAsDomain'] as const)
    if (Object.hasOwn(raw, key)) {
      if (typeof raw[key] !== 'boolean') return fail('invalid');
      result[key] = raw[key];
    }
  if (Object.hasOwn(raw, 'order')) {
    if (!Number.isSafeInteger(raw.order) || Number(raw.order) < 0) return fail('invalid');
    result.order = Number(raw.order);
  }
  if (Object.hasOwn(raw, 'lastUserOpTime')) {
    if (
      typeof raw.lastUserOpTime !== 'string' ||
      !/^(?:0|[1-9]\d{0,15})$/.test(raw.lastUserOpTime) ||
      !Number.isSafeInteger(Number(raw.lastUserOpTime))
    )
      return fail('invalid');
    result.lastUserOpTime = raw.lastUserOpTime;
  }
  if (Object.hasOwn(raw, 'glossaries'))
    result.glossaries = array(raw.glossaries, GLOSSARY_LIMITS.entriesPerGlossary).map(entry);
  if (Object.hasOwn(raw, 'i18ns')) {
    const names = raw.i18ns;
    if (!names || typeof names !== 'object') return fail('invalid');
    const keys = Reflect.ownKeys(names);
    if (keys.length > 64) return fail('budget');
    const localized = record(
      names,
      keys.map((key) => {
        if (typeof key !== 'string' || !language(key)) return fail('invalid');
        return key;
      }),
    );
    result.i18ns = {};
    for (const [key, value] of Object.entries(localized)) {
      const fields = record(value, ['name', 'description']);
      const translated: { name?: string; description?: string } = {};
      if (Object.hasOwn(fields, 'name')) translated.name = text(fields.name, 256);
      if (Object.hasOwn(fields, 'description'))
        translated.description = text(fields.description, 4096);
      result.i18ns[key] = translated;
    }
  }
  return result;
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
export function glossaryHash(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(sorted(parseGlossary(value))))
    .digest('hex');
}
export interface GlossaryState {
  version: 1;
  revision: number;
  clock: number;
  terms: TranslationGlossary[];
}
type State = GlossaryState;
/** Keep disk and atomic-state validation identical; empty genesis is a separate in-memory state. */
export function parsePersistedGlossaryState(value: unknown): GlossaryState {
  try {
    const raw = record(value, ['version', 'revision', 'clock', 'terms']);
    if (
      raw.version !== 1 ||
      !Number.isSafeInteger(raw.revision) ||
      Number(raw.revision) < 1 ||
      !Number.isSafeInteger(raw.clock) ||
      Number(raw.clock) < 1
    )
      return fail('corrupt');
    const rawTerms = array(raw.terms, GLOSSARY_LIMITS.libraries);
    const terms = rawTerms.map(parseGlossary),
      seen = new Set<string>();
    let count = 0;
    for (const term of terms) {
      if (
        seen.has(term.id) ||
        !term.glossaries ||
        !term.lastUserOpTime ||
        Number(term.lastUserOpTime) > Number(raw.clock)
      )
        return fail('corrupt');
      seen.add(term.id);
      count += term.glossaries.length;
    }
    // Persisted records must already be normalized; transient fields are not silently repaired.
    if (
      JSON.stringify(sorted(rawTerms)) !== JSON.stringify(sorted(terms)) ||
      count > GLOSSARY_LIMITS.entriesTotal
    )
      return fail('corrupt');
    return { version: 1, revision: Number(raw.revision), clock: Number(raw.clock), terms };
  } catch {
    return fail('corrupt');
  }
}
const code = (error: unknown) =>
  error && typeof error === 'object' && 'code' in error ? error.code : null;
function noLinks(file: string): void {
  let cursor = path.resolve(file);
  for (;;) {
    try {
      const stat = fs.lstatSync(cursor);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) fail('unsafe-path');
    } catch (error) {
      if (code(error) !== 'ENOENT') throw error;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}
const same = (a: fs.Stats, b: fs.Stats) =>
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mtimeMs === b.mtimeMs &&
  a.nlink === b.nlink;
function guard<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof GlossaryStoreError) throw error;
    return fail('io');
  }
}
/** Synchronous main-process API, only under the application's native single-instance ownership. */
export class TranslationGlossaryStore {
  constructor(private readonly filePath: string) {
    guard(() => {
      if (!path.isAbsolute(filePath)) fail('unsafe-path');
      noLinks(filePath);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      noLinks(filePath);
    });
  }
  private read(): State {
    return guard(() => {
      noLinks(this.filePath);
      let before: fs.Stats;
      try {
        before = fs.lstatSync(this.filePath);
      } catch (error) {
        if (code(error) === 'ENOENT') return { version: 1, revision: 0, clock: 0, terms: [] };
        throw error;
      }
      if (!before.isFile() || before.nlink !== 1) return fail('unsafe-path');
      if (before.size > GLOSSARY_LIMITS.bytes) return fail('budget');
      const fd = fs.openSync(this.filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      let bytes: Buffer;
      try {
        const opened = fs.fstatSync(fd);
        noLinks(this.filePath);
        if (!same(before, opened) || !same(opened, fs.lstatSync(this.filePath)))
          return fail('unsafe-path');
        const buffer = Buffer.alloc(opened.size + 1);
        let count = 0;
        while (count < buffer.length) {
          const read = fs.readSync(fd, buffer, count, buffer.length - count, count);
          if (!read) break;
          count += read;
        }
        if (count !== opened.size || !same(opened, fs.fstatSync(fd))) return fail('conflict');
        bytes = buffer.subarray(0, count);
      } finally {
        fs.closeSync(fd);
      }
      try {
        return parsePersistedGlossaryState(
          JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
        );
      } catch {
        return fail('corrupt');
      }
    });
  }
  list(): Omit<TranslationGlossary, 'glossaries'>[] {
    return this.read().terms.map((term) => {
      const metadata = { ...term };
      delete metadata.glossaries;
      return metadata;
    });
  }
  snapshot(): { revision: number; terms: TranslationGlossary[] } {
    const state = this.read();
    return { revision: state.revision, terms: state.terms };
  }
  get(glossaryId: unknown): TranslationGlossary | null {
    const key = id(glossaryId);
    return this.read().terms.find((term) => term.id === key) ?? null;
  }
  save(input: unknown): GlossarySaveResult {
    const request = record(input, ['term', 'expectedHash']);
    if (!Object.hasOwn(request, 'term') || !Object.hasOwn(request, 'expectedHash'))
      return fail('invalid');
    const term = parseGlossary(request.term),
      expected = this.expected(request.expectedHash);
    const current = this.read(),
      previous = current.terms.find((value) => value.id === term.id) ?? null;
    const hash = previous ? glossaryHash(previous) : null;
    if (hash !== expected) return { status: 'stale', term: previous, hash };
    const clock = this.nextClock(current);
    const next = {
      // Original metadata-only saves retain omitted fields; explicit entries replace the library.
      ...(term.glossaries === undefined && previous ? previous : {}),
      ...term,
      glossaries: term.glossaries ?? previous?.glossaries ?? [],
      lastUserOpTime: String(clock),
    };
    const terms = current.terms.filter((value) => value.id !== term.id);
    terms.push(next);
    this.commit(current, { version: 1, revision: current.revision + 1, clock, terms });
    return { status: 'saved', term: next, hash: glossaryHash(next) };
  }
  delete(glossaryId: unknown, expectedHash: unknown): GlossaryDeleteResult {
    const key = id(glossaryId),
      expected = this.expected(expectedHash),
      current = this.read();
    const previous = current.terms.find((term) => term.id === key) ?? null,
      hash = previous ? glossaryHash(previous) : null;
    if (hash !== expected || !previous) return { status: 'stale', term: previous, hash };
    this.commit(current, {
      version: 1,
      revision: current.revision + 1,
      clock: this.nextClock(current),
      terms: current.terms.filter((term) => term.id !== key),
    });
    return { status: 'deleted' };
  }
  private expected(value: unknown): string | null {
    if (value === null) return null;
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) return fail('invalid');
    return value;
  }
  private nextClock(current: State): number {
    const clock = Math.max(Date.now(), current.clock + 1);
    if (!Number.isSafeInteger(clock) || clock < 1 || current.revision >= Number.MAX_SAFE_INTEGER)
      return fail('budget');
    return clock;
  }
  private commit(previous: State, next: State): void {
    if (
      next.terms.length > GLOSSARY_LIMITS.libraries ||
      next.terms.reduce((sum, term) => sum + (term.glossaries?.length ?? 0), 0) >
        GLOSSARY_LIMITS.entriesTotal
    )
      return fail('budget');
    const bytes = Buffer.from(JSON.stringify(next));
    if (bytes.length > GLOSSARY_LIMITS.bytes) return fail('budget');
    const temporary = this.filePath + '.tmp-' + randomUUID();
    guard(() => {
      noLinks(this.filePath);
      let fd: number | undefined;
      try {
        fd = fs.openSync(temporary, 'wx', 0o600);
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
        const identity = fs.fstatSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        noLinks(this.filePath);
        noLinks(temporary);
        if (
          identity.nlink !== 1 ||
          !same(identity, fs.lstatSync(temporary)) ||
          JSON.stringify(previous) !== JSON.stringify(this.read())
        )
          return fail('conflict');
        fs.renameSync(temporary, this.filePath);
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
    });
  }
}
