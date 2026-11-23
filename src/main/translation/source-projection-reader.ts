/// <reference lib="dom" />
import { createSourceProjectionEpoch } from './source-projection';
import type { SourceStructureNode } from './source-projection-structure';

export type SourceProjectionEntry =
  | {
      path: number[];
      text: string;
      mode: 'text' | 'exclude';
    }
  | { path: number[]; text: ''; mode: 'structure'; forest: SourceStructureNode[] }
  | { path: number[]; text: string; mode: 'attribute'; name: 'title' | 'placeholder' }
  | { path: []; text: string; mode: 'current-ui'; selection: string };

export interface TranslationProjectionRegistration {
  readonly documentId: number;
  readonly nonce: string;
  readonly isCurrent: () => boolean;
}

// The only exchange entry point. The host installs a non-writable closure before
// third-party code; neither the page nor the third-party bundle gets the ledger.
export const SOURCE_PROJECTION_READ_SCRIPT = `(() => {
  const read = globalThis.__aibrowseReadTrustedSourceProjection;
  return typeof read === 'function' ? read() : null;
})()`;

function checkpoint(create: typeof createSourceProjectionEpoch): string {
  const scope = globalThis as typeof globalThis & {
    __aibrowseSourceEpoch?: {
      document: Document;
      gate: ReturnType<typeof createSourceProjectionEpoch>;
    };
  };
  let state = scope.__aibrowseSourceEpoch;
  if (!state || state.document !== document) {
    state?.gate.dispose();
    state = { document, gate: create(document) };
    scope.__aibrowseSourceEpoch = state;
  }
  return state.gate.checkpoint();
}

export const SOURCE_PROJECTION_CHECKPOINT_SCRIPT = `(${checkpoint.toString()})(${createSourceProjectionEpoch.toString()})`;

function verify(epoch: string, collect: () => unknown): unknown {
  const state = (
    globalThis as typeof globalThis & {
      __aibrowseSourceEpoch?: {
        document: Document;
        gate: ReturnType<typeof createSourceProjectionEpoch>;
      };
    }
  ).__aibrowseSourceEpoch;
  if (!state || state.document !== document || !state.gate.verify(epoch)) return null;
  return collect();
}

export function withSourceProjectionEpoch(epoch: string, source: string): string {
  return `(${verify.toString()})(${JSON.stringify(epoch)}, () => { return ${source} })`;
}

export function validateSourceProjection(
  raw: unknown,
  nonce: string,
): SourceProjectionEntry[] | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (
    Object.keys(value).sort().join(',') !== 'entries,nonce' ||
    value.nonce !== nonce ||
    !Array.isArray(value.entries) ||
    value.entries.length > 5000
  )
    return null;
  let characters = 0;
  let nodes = 0;
  const tags = new Set([
    'A',
    'B',
    'I',
    'STRONG',
    'EM',
    'SPAN',
    'DIV',
    'P',
    'BR',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'TABLE',
    'THEAD',
    'TBODY',
    'TFOOT',
    'TR',
    'TH',
    'TD',
    'UL',
    'OL',
    'LI',
    'PRE',
    'CODE',
    'BLOCKQUOTE',
    'BUTTON',
    'SECTION',
    'ARTICLE',
    'INPUT',
    'TEXTAREA',
    'SELECT',
  ]);
  const dense = (array: unknown[]): boolean =>
    Reflect.ownKeys(array).length === array.length + 1 &&
    array.length <= 20000 &&
    Array.from({ length: array.length }, (_, i) =>
      Object.getOwnPropertyDescriptor(array, String(i)),
    ).every((p) => p && 'value' in p);
  const parseForest = (raw: unknown, depth = 0): SourceStructureNode[] | null => {
    if (depth >= 128 || !Array.isArray(raw) || !dense(raw)) return null;
    const out: SourceStructureNode[] = [];
    const items: unknown[] = raw;
    for (const candidate of items) {
      if (
        ++nodes > 20000 ||
        !candidate ||
        typeof candidate !== 'object' ||
        Array.isArray(candidate)
      )
        return null;
      const node = candidate as Record<string, unknown>;
      if (typeof node.visible !== 'boolean') return null;
      if (node.kind === 'text') {
        if (
          Object.keys(node).sort().join(',') !== 'kind,text,visible' ||
          typeof node.text !== 'string'
        )
          return null;
        characters += node.text.length;
        if (characters > 100000) return null;
        out.push({ kind: 'text', text: node.text, visible: node.visible });
      } else if (node.kind === 'element') {
        if (
          Object.keys(node).sort().join(',') !== 'block,children,href,kind,role,tag,visible' ||
          typeof node.tag !== 'string' ||
          !tags.has(node.tag) ||
          typeof node.role !== 'string' ||
          !['', 'table', 'row', 'gridcell', 'columnheader', 'button'].includes(node.role) ||
          typeof node.href !== 'string' ||
          node.href.length > 2000 ||
          (node.tag !== 'A' && node.href !== '') ||
          typeof node.block !== 'boolean'
        )
          return null;
        characters += node.href.length;
        if (characters > 100000) return null;
        const children = parseForest(node.children, depth + 1);
        if (!children) return null;
        if (
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tag) &&
          (children.length !== 0 || node.role !== '' || node.href !== '')
        )
          return null;
        out.push({
          kind: 'element',
          tag: node.tag,
          role: node.role,
          href: node.href,
          visible: node.visible,
          block: node.block,
          children,
        });
      } else return null;
    }
    return out;
  };
  const paths = new Set<string>();
  const entries: SourceProjectionEntry[] = [];
  let hasCurrentUi = false;
  for (const rawEntry of value.entries) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) return null;
    const entry = rawEntry as Record<string, unknown>;
    if (entry.mode === 'current-ui') {
      if (
        hasCurrentUi ||
        Object.keys(entry).sort().join(',') !== 'mode,path,selection,text' ||
        !Array.isArray(entry.path) ||
        entry.path.length !== 0 ||
        !dense(entry.path) ||
        typeof entry.text !== 'string' ||
        entry.text.length > 100000 ||
        typeof entry.selection !== 'string' ||
        entry.selection.length > 10000
      )
        return null;
      hasCurrentUi = true;
      entries.push({ mode: 'current-ui', path: [], text: entry.text, selection: entry.selection });
      continue;
    }
    if (
      Object.keys(entry).sort().join(',') !==
        (entry.mode === 'structure'
          ? 'forest,mode,path,text'
          : entry.mode === 'attribute'
            ? 'mode,name,path,text'
            : 'mode,path,text') ||
      !Array.isArray(entry.path) ||
      entry.path.length >= 256 ||
      Reflect.ownKeys(entry.path).length !== entry.path.length + 1 ||
      typeof entry.text !== 'string' ||
      (entry.mode !== 'text' &&
        entry.mode !== 'exclude' &&
        entry.mode !== 'structure' &&
        entry.mode !== 'attribute')
    )
      return null;
    const path: number[] = [];
    for (let i = 0; i < entry.path.length; i++) {
      const property = Object.getOwnPropertyDescriptor(entry.path, String(i));
      if (!property || !('value' in property)) return null;
      const n: unknown = property.value;
      if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || n >= 20000) return null;
      path.push(n);
    }
    if (entry.mode !== 'text' && entry.mode !== 'attribute' && entry.text !== '') return null;
    if (entry.mode === 'attribute' && entry.name !== 'title' && entry.name !== 'placeholder')
      return null;
    characters += entry.text.length;
    if (characters > 100000) return null;
    const key = path.join('/');
    if (paths.has(key)) return null;
    paths.add(key);
    if (entry.mode === 'structure') {
      const forest = parseForest(entry.forest);
      if (!forest || forest.length > 128) return null;
      entries.push({ path, text: '', mode: 'structure', forest });
    } else if (entry.mode === 'attribute') {
      entries.push({
        path,
        text: entry.text,
        mode: 'attribute',
        name: entry.name as 'title' | 'placeholder',
      });
    } else entries.push({ path, text: entry.text, mode: entry.mode });
  }
  for (const entry of entries) {
    if (entry.mode === 'current-ui') continue;
    for (let n = 0; n < entry.path.length; n++)
      if (paths.has(entry.path.slice(0, n).join('/'))) return null;
  }
  return entries;
}
