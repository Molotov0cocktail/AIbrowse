import type { GlossaryEntry } from './glossary-store';

export const GLOSSARY_CSV_LIMITS = Object.freeze({ bytes: 8 * 1024 * 1024, rows: 10000 });
export type GlossaryCsvEncoding = 'utf-8' | 'gbk';
export type GlossaryCsvFormulaDecision = 'preserve' | 'restoreSafeExport';
export interface GlossaryCsvInspection {
  encoding: GlossaryCsvEncoding;
  rowCount: number;
  needsFormulaDecision: boolean;
}
export interface GlossaryCsvResult extends GlossaryCsvInspection {
  glossaries: GlossaryEntry[];
}
export class GlossaryCsvError extends Error {
  constructor(readonly code: 'format' | 'encoding' | 'budget' | 'decision') {
    super('术语CSV处理失败：' + code);
    this.name = 'GlossaryCsvError';
  }
}
const fail = (code: GlossaryCsvError['code']): never => {
  throw new GlossaryCsvError(code);
};
const control = (character: string): boolean => {
  const code = character.charCodeAt(0);
  return code <= 31 || (code >= 127 && code <= 159);
};
/** Protect ASCII formula operators after whitespace, and any leading control character. */
function unsafeCell(value: string): boolean {
  if (!value) return false;
  if (control(value[0]!)) return true;
  let position = 0;
  while (position < value.length && (/\s/u.test(value[position]!) || control(value[position]!)))
    position++;
  return position < value.length && '=+-@'.includes(value[position]!);
}
const protectedCell = (value: string): boolean =>
  value.startsWith("'") && unsafeCell(value.slice(1));
function wellFormed(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}
function validateCell(value: string, column: number, allowProtection: boolean): void {
  const actual = allowProtection && protectedCell(value) ? value.slice(1) : value;
  if (actual.length > (column === 0 ? 1024 : column === 1 ? 4096 : 21)) fail('budget');
  if ((column === 0 && !(allowProtection ? value : actual).trim()) || !wellFormed(actual))
    fail('format');
  if (column === 2 && !/^(?:|auto|[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.test(actual))
    fail('format');
}
function decode(bytes: Uint8Array): { text: string; encoding: GlossaryCsvEncoding } {
  if (!(bytes instanceof Uint8Array)) return fail('format');
  if (bytes.byteLength > GLOSSARY_CSV_LIMITS.bytes) return fail('budget');
  for (const encoding of ['utf-8', 'gbk'] as const) {
    try {
      return { text: new TextDecoder(encoding, { fatal: true }).decode(bytes), encoding };
    } catch {
      // The original local import accepts GBK after UTF-8; never use replacement decoding.
    }
  }
  return fail('encoding');
}
/** Bounded CSV scanner; line breaks inside quoted fields remain literal data. */
function rowsOf(text: string): string[][] {
  const rows: string[][] = [];
  let fields: string[] = [];
  let cell = '';
  let state: 'start' | 'plain' | 'quoted' | 'closed' = 'start';
  let firstRecord = true;
  const field = () => {
    fields.push(cell);
    if (fields.length > 3) fail('format');
    cell = '';
    state = 'start';
  };
  const row = () => {
    field();
    if (fields.length === 1 && fields[0] === '') {
      fields = [];
      return;
    }
    const header = fields.map((value) => value.trim().toLowerCase());
    if (firstRecord && header[0] === 'source' && header[1] === 'target') {
      if (header.length === 3 && header[2] !== 'tgt_lng') fail('format');
    } else {
      if (fields.length < 2) fail('format');
      fields.forEach((value, column) => validateCell(value, column, true));
      if (rows.length >= GLOSSARY_CSV_LIMITS.rows) fail('budget');
      rows.push(fields);
    }
    firstRecord = false;
    fields = [];
  };
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!;
    if (state === 'quoted') {
      if (character === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index++;
        } else state = 'closed';
      } else cell += character;
    } else if (character === ',') {
      field();
      if (fields.length >= 3) fail('format');
    } else if (character === '\r' || character === '\n') {
      if (character === '\r' && text[index + 1] === '\n') index++;
      row();
    } else if (state === 'closed') {
      fail('format');
    } else if (character === '"') {
      if (state !== 'start') fail('format');
      state = 'quoted';
    } else {
      cell += character;
      state = 'plain';
    }
    // One extra character permits explicit restoration of spreadsheet protection.
    if (cell.length > 4097) fail('budget');
  }
  if (state === 'quoted') fail('format');
  if (cell.length || fields.length || state === 'closed') row();
  return rows;
}
function read(bytes: Uint8Array) {
  const { text, encoding } = decode(bytes);
  const rows = rowsOf(text);
  return {
    rows,
    encoding,
    rowCount: rows.length,
    needsFormulaDecision: rows.some((row) => row.some(protectedCell)),
  };
}
export function inspectGlossaryCsv(bytes: Uint8Array): GlossaryCsvInspection {
  const { encoding, rowCount, needsFormulaDecision } = read(bytes);
  return { encoding, rowCount, needsFormulaDecision };
}
/** The caller obtains an explicit user decision; cancellation means this function is not called. */
export function parseGlossaryCsv(
  bytes: Uint8Array,
  decision: GlossaryCsvFormulaDecision = 'preserve',
): GlossaryCsvResult {
  if (decision !== 'preserve' && decision !== 'restoreSafeExport') return fail('decision');
  const { rows, encoding, rowCount, needsFormulaDecision } = read(bytes);
  const glossaries = rows.map((row): GlossaryEntry => {
    const values = row.map((value, column) => {
      const actual =
        decision === 'restoreSafeExport' && protectedCell(value) ? value.slice(1) : value;
      validateCell(actual, column, false);
      return actual;
    });
    return { k: values[0]!, v: values[1]!, ...(values[2] ? { tl: values[2] } : {}) };
  });
  return { encoding, rowCount, needsFormulaDecision, glossaries };
}
function dataProperty(object: object, key: string): unknown {
  const property = Object.getOwnPropertyDescriptor(object, key);
  if (!property) return undefined;
  if (!('value' in property) || !property.enumerable) return fail('format');
  return property.value;
}
/** Export is a three-column projection, not a library or domain backup. */
export function serializeGlossaryCsv(entries: readonly GlossaryEntry[]): Uint8Array {
  if (!Array.isArray(entries) || Object.getPrototypeOf(entries) !== Array.prototype)
    return fail('format');
  if (entries.length > GLOSSARY_CSV_LIMITS.rows) return fail('budget');
  if (Reflect.ownKeys(entries).length !== entries.length + 1) return fail('format');
  const chunks = ['source,target,tgt_lng'];
  let byteLength = chunks[0]!.length;
  for (let index = 0; index < entries.length; index++) {
    const entry = dataProperty(entries, String(index));
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(entry))
    )
      return fail('format');
    for (const key of Reflect.ownKeys(entry)) {
      if (typeof key !== 'string' || !['k', 'v', 'tl', 'domain'].includes(key))
        return fail('format');
      dataProperty(entry, key);
    }
    const values = ['k', 'v', 'tl'].map((key, column) => {
      const raw = dataProperty(entry, key);
      const value = raw === undefined && column !== 0 ? '' : raw;
      if (typeof value !== 'string') return fail('format');
      validateCell(value, column, false);
      const safe = unsafeCell(value) ? "'" + value : value;
      return /[,"\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
    });
    const line = '\r\n' + values.join(',');
    byteLength += new TextEncoder().encode(line).byteLength;
    if (byteLength > GLOSSARY_CSV_LIMITS.bytes) return fail('budget');
    chunks.push(line);
  }
  return new TextEncoder().encode(chunks.join(''));
}
