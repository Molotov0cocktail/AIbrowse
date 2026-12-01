/// <reference lib="dom" />
import { DOCUMENT_GUARD_READ_SCRIPT } from './document-bootstrap';
import type {
  PageTranslationAction,
  PageTranslationMode,
} from '../../shared/types/page-translation';
import type { SourceProjectionEntry } from './source-projection-reader';
import type { TranslationParagraph } from './text-runtime';

export const PAGE_TRANSLATION_LIMITS = Object.freeze({
  items: 96,
  characters: 24_000,
  totalItems: 384,
  itemLength: 4000,
  visited: 20_000,
});

function install(nonce: string, limits: typeof PAGE_TRANSLATION_LIMITS): boolean {
  const scope = globalThis as typeof globalThis & {
    __aibrowsePageTranslation?: (input: ScriptCommand) => unknown;
  };
  if (scope.__aibrowsePageTranslation) return true;
  const doc = document;
  const exclude =
    'script,style,noscript,template,svg,math,iframe,form,input,textarea,select,button,[role="button"],[contenteditable],[hidden],[inert],[aria-hidden="true"],[translate="no"],.notranslate,code,pre';
  const blocks = 'p,h1,h2,h3,h4,h5,h6,li,dt,dd,td,th,figcaption,blockquote,div,section,article';
  type Source = {
    node: Text;
    parent: Element;
    block: Element;
    value: string;
    href: string;
    from: number;
    to: number;
  };
  type Rendition = Source & { text: string; wrapper?: HTMLSpanElement };
  let pending: { ticket: string; sources: Source[] } | null = null;
  let applied: {
    ticket: string;
    previous: Map<Text, Rendition | undefined>;
    previousMode: PageTranslationMode;
  } | null = null;
  let mode: PageTranslationMode = 'bilingual';
  const rows = new Map<Text, Rendition>();
  const generated: HTMLSpanElement[] = [];
  const owned = new WeakSet<Node>();
  const wrappers = new WeakMap<Node, Rendition>();

  function unwrap(row: Rendition) {
    const wrapper = row.wrapper;
    if (!wrapper) return;
    row.wrapper = undefined;
    if (!wrapper.parentNode) return;
    const range = doc.createRange();
    range.selectNodeContents(wrapper);
    wrapper.replaceWith(range.extractContents());
  }
  function clearLayout() {
    for (const row of rows.values()) unwrap(row);
    for (const host of generated.splice(0)) host.remove();
  }
  function restore() {
    clearLayout();
    rows.clear();
    pending = null;
    applied = null;
    mode = 'bilingual';
  }
  addEventListener('pagehide', (event) => {
    if (event.isTrusted) restore();
  });
  function originalParent(node: Text): Element | null {
    const parent = node.parentElement;
    return parent && wrappers.get(parent)?.node === node ? parent.parentElement : parent;
  }
  function eligible(node: Text, source?: Source): boolean {
    const parent = originalParent(node);
    return !!(
      node.isConnected &&
      parent &&
      !parent.closest(exclude) &&
      (!source ||
        (source.parent === parent &&
          source.value === node.data &&
          source.block === (parent.closest(blocks) ?? parent) &&
          source.href === (parent.closest('a[href]')?.getAttribute('href') ?? '')))
    );
  }
  function display(text: string, inline: boolean, source?: Rendition): HTMLSpanElement {
    const host = doc.createElement('span');
    owned.add(host);
    const root = host.attachShadow({ mode: 'closed' });
    const content = doc.createElement('span');
    if (inline) {
      content.textContent = source
        ? source.value.slice(0, source.from) + text + source.value.slice(source.to)
        : text;
    } else {
      host.style.cssText =
        'display:block;margin:.3em 0 .55em;border-inline-start:2px solid currentColor;padding-inline-start:.65em;font-size:.92em';
      content.textContent = text;
    }
    root.append(content);
    return host;
  }
  function rerender() {
    clearLayout();
    const groups = new Map<Element, string[]>();
    for (const [node, row] of rows) {
      if (!eligible(node, row)) {
        rows.delete(node);
        continue;
      }
      if (mode === 'translated') {
        const wrapper = display(row.text, true, row);
        row.wrapper = wrapper;
        wrappers.set(wrapper, row);
        node.before(wrapper);
        wrapper.append(node);
      } else {
        const group = groups.get(row.block) ?? [];
        group.push(row.text);
        groups.set(row.block, group);
      }
    }
    for (const [block, texts] of groups) {
      const host = display(texts.join(' '), false);
      generated.push(host);
      block.append(host);
    }
    observer.takeRecords();
  }
  const observer = new MutationObserver((records) => {
    if (!rows.size) return;
    if (
      location.href === lastUrl &&
      records.some(({ target }) => rows.has(target as Text) || wrappers.has(target))
    ) {
      rerender();
    }
  });
  observer.observe(doc, { subtree: true, characterData: true, childList: true });
  let lastUrl = location.href;
  function capture(input: Extract<ScriptCommand, { kind: 'capture' }>) {
    const selection = input.selection ? doc.getSelection() : null;
    if (input.selection && (!selection || selection.isCollapsed || selection.rangeCount !== 1))
      return { paragraphs: [], remaining: false };
    const selected = selection?.getRangeAt(0);
    const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, NodeFilter.SHOW_TEXT);
    const sources: Source[] = [];
    const paragraphs: TranslationParagraph[] = [];
    let characters = 0;
    let visited = 0;
    let remaining = false;
    for (let raw = walker.nextNode(); raw; raw = walker.nextNode()) {
      if (++visited > limits.visited) {
        remaining = true;
        break;
      }
      const node = raw as Text;
      if (!eligible(node) || (selected && !selected.intersectsNode(node))) continue;
      if (node.length > limits.itemLength) {
        remaining = true;
        continue;
      }
      const parent = originalParent(node)!;
      if (owned.has(parent) || getComputedStyle(parent).visibility !== 'visible') continue;
      const range = doc.createRange();
      const start = selected?.startContainer === node ? selected.startOffset : 0;
      const end = selected?.endContainer === node ? selected.endOffset : node.data.length;
      const part = node.data.slice(start, end);
      const text = part.trim();
      if (!/\p{L}/u.test(text)) continue;
      const from = start + part.indexOf(text);
      const prior = rows.get(node);
      if (prior?.value === node.data && prior.from === from && prior.to === from + text.length)
        continue;
      range.setStart(node, from);
      range.setEnd(node, from + text.length);
      if (!(prior?.wrapper ?? range).getClientRects().length) continue;
      if (
        sources.length >= limits.items ||
        rows.size + sources.length >= limits.totalItems ||
        characters + text.length > limits.characters
      ) {
        remaining = true;
        break;
      }
      sources.push({
        node,
        parent,
        value: node.data,
        from,
        to: from + text.length,
        block: parent.closest(blocks) ?? parent,
        href: parent.closest('a[href]')?.getAttribute('href') ?? '',
      });
      paragraphs.push({ id: String(sources.length), text });
      characters += text.length;
    }
    if (input.selection && remaining) return { paragraphs: [], remaining };
    pending = { ticket: input.ticket, sources };
    return { paragraphs, remaining };
  }
  function project(): { nonce: string; entries: SourceProjectionEntry[] } {
    const entries: SourceProjectionEntry[] = [];
    let remainingCharacters = 100_000;
    function path(node: Node) {
      const indexes: number[] = [];
      for (let cursor = node; cursor !== doc;) {
        const parent = cursor.parentNode;
        if (!parent || indexes.length >= 128) throw new Error('原文投影节点失效');
        let index = 0;
        for (let sibling = cursor.previousSibling; sibling; sibling = sibling.previousSibling)
          if (++index > limits.visited) throw new Error('原文投影节点预算耗尽');
        indexes.unshift(index);
        cursor = parent;
      }
      return indexes;
    }
    for (const host of generated) {
      if (host.isConnected) entries.push({ path: path(host), text: '', mode: 'exclude' });
    }
    for (const { wrapper, node } of rows.values()) {
      if (!wrapper?.isConnected || !wrappers.has(wrapper)) continue;
      if (wrapper.firstChild !== node || wrapper.childNodes.length !== 1)
        throw new Error('译文显示节点已被网页改动');
      const text = node.data;
      remainingCharacters -= text.length;
      if (remainingCharacters < 0) throw new Error('原文投影字符预算耗尽');
      entries.push({
        path: path(wrapper),
        text: '',
        mode: 'structure',
        forest: [{ kind: 'text', text, visible: true }],
      });
    }
    return { nonce, entries };
  }
  Object.defineProperty(scope, '__aibrowseReadSourceProjection', { value: project });
  Object.defineProperty(scope, '__aibrowsePageTranslation', {
    value(input: ScriptCommand) {
      if (
        document !== doc ||
        input.nonce !== nonce ||
        location.href !== input.url ||
        Date.now() >= input.expiresAt
      )
        return null;
      if (lastUrl !== input.url) {
        restore();
        lastUrl = input.url;
      }
      if (input.kind === 'restore-if-translated') {
        if (!rows.size) return false;
        restore();
        return true;
      }
      if (input.kind === 'capture') return capture(input);
      if (input.kind === 'apply') {
        if (pending?.ticket !== input.ticket || pending.sources.length !== input.values.length)
          return null;
        const { sources } = pending;
        pending = null;
        const previousMode = mode;
        if (!rows.size) mode = input.mode;
        const previous = new Map<Text, Rendition | undefined>();
        for (const [index, source] of sources.entries()) {
          if (eligible(source.node, source)) {
            const prior = rows.get(source.node);
            if (prior) unwrap(prior);
            previous.set(source.node, prior);
            rows.set(source.node, { ...source, text: input.values[index].text });
          }
        }
        applied = { ticket: input.ticket, previous, previousMode };
        rerender();
        return previous.size;
      }
      if (input.kind === 'discard' || input.kind === 'undo') {
        if (pending?.ticket === input.ticket) pending = null;
        if (applied?.ticket === input.ticket) {
          if (input.kind === 'undo') {
            clearLayout();
            mode = applied.previousMode;
            for (const [node, previous] of applied.previous) {
              if (previous) rows.set(node, previous);
              else rows.delete(node);
            }
            rerender();
          }
          applied = null;
        }
        return 0;
      }
      pending = null;
      if (input.kind === 'restore') {
        restore();
      } else {
        mode = input.kind;
        rerender();
      }
      observer.takeRecords();
      return rows.size;
    },
  });
  return true;
}

type Base = { url: string; nonce: string; expiresAt: number };
type ScriptCommand = Base &
  (
    | { kind: 'capture'; ticket: string; selection: boolean }
    | { kind: 'discard' | 'undo'; ticket: string }
    | {
        kind: 'apply';
        ticket: string;
        values: readonly TranslationParagraph[];
        mode: PageTranslationMode;
      }
    | { kind: 'restore-if-translated' }
    | { kind: Extract<PageTranslationAction, 'bilingual' | 'translated' | 'restore'> }
  );

export function installPageTranslationSource(nonce: string): string {
  return (
    '(' +
    DOCUMENT_GUARD_READ_SCRIPT +
    ') === ' +
    JSON.stringify(nonce) +
    ' && (' +
    install.toString() +
    ')(' +
    JSON.stringify(nonce) +
    ', ' +
    JSON.stringify(PAGE_TRANSLATION_LIMITS) +
    ')'
  );
}

type Command = ScriptCommand extends infer C
  ? C extends ScriptCommand
    ? Omit<C, 'expiresAt'>
    : never
  : never;

export const PAGE_TRANSLATION_SCRIPT_MS = 8000;

export function pageTranslationSource(command: Command): string {
  return (
    'globalThis.__aibrowsePageTranslation?.(' +
    JSON.stringify({ ...command, expiresAt: Date.now() + PAGE_TRANSLATION_SCRIPT_MS }) +
    ') ?? null'
  );
}
