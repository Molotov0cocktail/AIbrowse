import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  glossaryHash,
  type TranslationGlossary,
  type TranslationGlossaryStore,
} from './glossary-store';
import {
  GLOSSARY_CSV_LIMITS,
  GlossaryCsvError,
  inspectGlossaryCsv,
  parseGlossaryCsv,
  serializeGlossaryCsv,
  type GlossaryCsvFormulaDecision,
} from './glossary-csv';

export type GlossaryFileRequest = { kind: 'create' } | { kind: 'replace' | 'export'; id: string };
export type GlossaryFileResult =
  | { status: 'saved'; term: TranslationGlossary; hash: string }
  | { status: 'exported' }
  | { status: 'cancelled' };
export interface GlossaryFileContext {
  key: object;
  isCurrent(): boolean;
  observedHash(id: string): string | null;
  onSaved(term: TranslationGlossary, hash: string): void;
}
/** Trusted main-process dialog adapter; paths never cross the renderer boundary. */
export interface GlossaryFileDialogs {
  openCsv(key: object): Promise<string | null>;
  saveCsv(key: object, suggestedName: string): Promise<string | null>;
  chooseFormulaImport(key: object): Promise<GlossaryCsvFormulaDecision | 'cancel'>;
}
export class GlossaryFileError extends Error {
  constructor(
    readonly code:
      'invalid' | 'busy' | 'retired' | 'conflict' | 'unsafe-path' | 'budget' | 'csv' | 'io',
  ) {
    super('术语文件操作失败：' + code);
    this.name = 'GlossaryFileError';
  }
}
const fail = (code: GlossaryFileError['code']): never => {
  throw new GlossaryFileError(code);
};
const errorCode = (error: unknown) =>
  error && typeof error === 'object' && 'code' in error ? error.code : null;
const identity = (a: fs.Stats, b: fs.Stats) => a.dev === b.dev && a.ino === b.ino;
const same = (a: fs.Stats, b: fs.Stats) =>
  identity(a, b) &&
  a.size === b.size &&
  a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs &&
  a.nlink === b.nlink;
function fileName(input: unknown, exporting: boolean): string {
  if (
    typeof input !== 'string' ||
    !path.isAbsolute(input) ||
    input.startsWith('\\\\') ||
    input.startsWith('//') ||
    input.includes('\0') ||
    input.slice(path.parse(input).root.length).includes(':') ||
    input.split(/[\\/]/).includes('..') ||
    !(exporting ? /^\.csv$/i : /^\.(?:csv|txt)$/i).test(path.extname(input))
  )
    return fail('unsafe-path');
  return path.normalize(input);
}
interface PathState {
  file: fs.Stats | null;
  parents: Map<string, fs.Stats>;
}
function pathState(file: string, allowMissing: boolean): PathState {
  const parents = new Map<string, fs.Stats>();
  for (let parent = path.dirname(file); ; parent = path.dirname(parent)) {
    const stat = fs.lstatSync(parent);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return fail('unsafe-path');
    parents.set(parent, stat);
    if (path.dirname(parent) === parent) break;
  }
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (allowMissing && errorCode(error) === 'ENOENT') return { file: null, parents };
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return fail('unsafe-path');
  return { file: stat, parents };
}
function verifyPath(file: string, expected: PathState): void {
  const actual = pathState(file, expected.file === null);
  if (
    (expected.file === null
      ? actual.file !== null
      : !actual.file || !same(expected.file, actual.file)) ||
    [...expected.parents].some(
      ([parent, stat]) =>
        !actual.parents.has(parent) || !identity(stat, actual.parents.get(parent)!),
    )
  )
    fail('conflict');
}
function readCsv(file: string): { bytes: Buffer; state: PathState } {
  const state = pathState(file, false);
  const before = state.file!;
  if (before.size > GLOSSARY_CSV_LIMITS.bytes) return fail('budget');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(fd);
    if (!same(before, opened)) return fail('conflict');
    verifyPath(file, state);
    const bytes = Buffer.alloc(opened.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = fs.readSync(fd, bytes, count, bytes.length - count, count);
      if (!read) break;
      count += read;
    }
    if (count !== opened.size || !same(opened, fs.fstatSync(fd))) return fail('conflict');
    verifyPath(file, state);
    return { bytes: bytes.subarray(0, count), state };
  } finally {
    fs.closeSync(fd);
  }
}
function requestOf(input: GlossaryFileRequest): GlossaryFileRequest {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    return fail('invalid');
  for (const key of Reflect.ownKeys(input)) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (
      typeof key !== 'string' ||
      !['kind', 'id'].includes(key) ||
      !descriptor ||
      !('value' in descriptor) ||
      !descriptor.enumerable
    )
      return fail('invalid');
  }
  if (!Object.hasOwn(input, 'kind')) return fail('invalid');
  if (input.kind === 'create' && Reflect.ownKeys(input).length === 1) return { kind: 'create' };
  if (
    (input.kind === 'replace' || input.kind === 'export') &&
    Reflect.ownKeys(input).length === 2 &&
    typeof input.id === 'string' &&
    /^(?:default|custom-[a-zA-Z0-9_-]{1,64})$/.test(input.id)
  )
    return { kind: input.kind, id: input.id };
  return fail('invalid');
}
/** Single-operation per-window service; authorization and native frame ownership stay upstream. */
export class GlossaryFileService {
  private readonly busy = new WeakSet<object>();
  constructor(
    private readonly options: {
      store: Pick<TranslationGlossaryStore, 'get' | 'save'>;
      dialogs: GlossaryFileDialogs;
    },
  ) {}
  async run(input: GlossaryFileRequest, context: GlossaryFileContext): Promise<GlossaryFileResult> {
    if (!context.key || typeof context.key !== 'object') return fail('invalid');
    if (this.busy.has(context.key)) return fail('busy');
    this.busy.add(context.key);
    try {
      const request = requestOf(input);
      const id = request.kind === 'create' ? 'custom-' + randomUUID() : request.id;
      const expectedHash = request.kind === 'create' ? null : context.observedHash(id);
      if (
        request.kind !== 'create' &&
        (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash))
      )
        return fail('conflict');
      const check = (): TranslationGlossary | null => {
        if (!context.isCurrent()) return fail('retired');
        const term = this.options.store.get(id);
        if ((term ? glossaryHash(term) : null) !== expectedHash) return fail('conflict');
        return term;
      };
      const before = check();
      if (request.kind === 'export') {
        const bytes = serializeGlossaryCsv(before!.glossaries ?? []);
        // A name is a dialog suggestion only; no glossary text becomes a directory or request path.
        const safeName =
          before!.name
            .replace(/[<>:"/\\|?*]/g, '_')
            .split('')
            .map((character) =>
              character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? '_' : character,
            )
            .join('')
            .replace(/\s+$/u, '')
            .slice(0, 120) || 'glossary';
        const selected = await this.options.dialogs.saveCsv(
          context.key,
          safeName + '_glossary.csv',
        );
        check();
        if (selected === null) return { status: 'cancelled' };
        const destination = fileName(selected, true);
        const target = pathState(destination, true);
        check();
        this.writeCsv(destination, bytes, target, check);
        return { status: 'exported' };
      }
      const selected = await this.options.dialogs.openCsv(context.key);
      check();
      if (selected === null) return { status: 'cancelled' };
      const selectedFile = fileName(selected, false);
      const { bytes, state } = readCsv(selectedFile);
      const inspection = inspectGlossaryCsv(bytes);
      if (!inspection.rowCount) return fail('csv');
      let decision: GlossaryCsvFormulaDecision = 'preserve';
      if (inspection.needsFormulaDecision) {
        const chosen = await this.options.dialogs.chooseFormulaImport(context.key);
        check();
        if (chosen === 'cancel') return { status: 'cancelled' };
        if (chosen !== 'preserve' && chosen !== 'restoreSafeExport') return fail('invalid');
        decision = chosen;
      }
      const parsed = parseGlossaryCsv(bytes, decision);
      const term: TranslationGlossary = before
        ? { ...before, glossaries: parsed.glossaries }
        : {
            id,
            author: 'self',
            name: path.basename(selectedFile).replace(/\.(?:csv|txt)$/i, ''),
            description: '',
            matches: ['*'],
            active: true,
            useTermNameAsDomain: false,
            glossaries: parsed.glossaries,
          };
      verifyPath(selectedFile, state);
      check();
      const saved = this.options.store.save({ term, expectedHash });
      if (saved.status !== 'saved') return fail('conflict');
      // A notification failure cannot truthfully turn an already committed save into a failure.
      try {
        context.onSaved(saved.term, saved.hash);
      } catch {
        /* The canonical result remains available to the caller. */
      }
      return saved;
    } catch (error) {
      if (error instanceof GlossaryFileError) throw error;
      if (error instanceof GlossaryCsvError)
        return fail(error.code === 'budget' ? 'budget' : 'csv');
      return fail('io');
    } finally {
      this.busy.delete(context.key);
    }
  }
  private writeCsv(
    destination: string,
    bytes: Uint8Array,
    target: PathState,
    check: () => unknown,
  ): void {
    const temporary = destination + '.tmp-' + randomUUID();
    verifyPath(destination, target);
    let fd: number | undefined;
    try {
      fd = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
      const written = fs.fstatSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      check();
      verifyPath(destination, target);
      const temporaryState = pathState(temporary, false);
      if (!temporaryState.file || !same(written, temporaryState.file)) return fail('conflict');
      fs.renameSync(temporary, destination);
    } finally {
      // Failed temporary files are evidence; do not unlink them or touch the existing target.
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
}
