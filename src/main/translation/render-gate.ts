/// <reference lib="dom" />

export interface TranslationRenderOptions {
  document: Document;
  originalVariables: readonly Node[];
}

// This factory is serialized into the fixed content world; keep all runtime dependencies local.
export function createTranslationRenderGate() {
  const tags = new Set([
    'A',
    'ABBR',
    'B',
    'BDI',
    'BDO',
    'BLOCKQUOTE',
    'BR',
    'CAPTION',
    'CITE',
    'CODE',
    'COL',
    'COLGROUP',
    'DD',
    'DEL',
    'DFN',
    'DIV',
    'DL',
    'DT',
    'EM',
    'FONT',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'HR',
    'I',
    'IMG',
    'INS',
    'KBD',
    'LI',
    'MARK',
    'OL',
    'P',
    'PRE',
    'Q',
    'RP',
    'RT',
    'RUBY',
    'S',
    'SAMP',
    'SMALL',
    'SPAN',
    'STRONG',
    'SUB',
    'SUP',
    'TABLE',
    'TBODY',
    'TD',
    'TFOOT',
    'TH',
    'THEAD',
    'TIME',
    'TR',
    'U',
    'UL',
    'VAR',
    'WBR',
  ]);
  const styles = new Set([
    'color',
    'background-color',
    'font-family',
    'font-size',
    'font-style',
    'font-weight',
    'font-variant',
    'line-height',
    'letter-spacing',
    'word-spacing',
    'text-align',
    'text-decoration',
    'text-decoration-line',
    'text-decoration-color',
    'text-decoration-style',
    'text-decoration-thickness',
    'text-underline-offset',
    'text-indent',
    'text-transform',
    'text-shadow',
    'white-space',
    'word-break',
    'overflow-wrap',
    'vertical-align',
    'direction',
    'unicode-bidi',
    'display',
    'width',
    'min-width',
    'max-width',
    'height',
    'min-height',
    'max-height',
    'margin',
    'margin-left',
    'margin-right',
    'margin-top',
    'margin-bottom',
    'padding',
    'padding-left',
    'padding-right',
    'padding-top',
    'padding-bottom',
    'border',
    'border-color',
    'border-style',
    'border-width',
    'border-radius',
    'border-top',
    'border-bottom',
    'border-left',
    'border-right',
    'box-sizing',
    'border-collapse',
    'border-spacing',
    'table-layout',
    'list-style-type',
    'opacity',
    'float',
    'clear',
    'writing-mode',
    'text-orientation',
  ]);
  const markerAttributes = new Set([
    'data-immersive-translate-translation-element-mark',
    'data-imt',
    'data-imt-p',
    'data-imt-translation-only',
    'data-imt-split-line',
    'data-imt-split-divider',
    'data-imt-article-term-id',
    'data-imt-article-term-occurrence-id',
    'data-imt-article-term-owner',
  ]);

  class TranslationRenderRejected extends Error {
    constructor() {
      super('译文包含不受支持或不安全的格式，已拒绝回填');
      this.name = 'TranslationRenderRejected';
    }
  }
  function reject(): never {
    throw new TranslationRenderRejected();
  }
  function hasControl(value: string, allowTextWhitespace = false): boolean {
    return [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code === 127 || (code < 32 && !(allowTextWhitespace && [9, 10, 13].includes(code)));
    });
  }

  function isSafeTranslationLink(value: string, baseUrl?: string): boolean {
    if (!value || value.length > 4096 || hasControl(value) || /[ \\]/u.test(value)) return false;
    if (value.startsWith('#') && baseUrl === undefined) return true;
    try {
      return ['http:', 'https:', 'mailto:', 'tel:'].includes(new URL(value, baseUrl).protocol);
    } catch {
      return false;
    }
  }

  function isSafeTranslationStyle(value: string): boolean {
    if (
      value.length > 8192 ||
      hasControl(value) ||
      /[\\@{}<>]/u.test(value) ||
      /\/\*|\*\//u.test(value)
    )
      return false;
    for (const declaration of value.split(';')) {
      if (!declaration.trim()) continue;
      const match = /^\s*([a-z-]+)\s*:\s*(.*?)\s*$/iu.exec(declaration);
      if (!match || !styles.has(match[1]!.toLowerCase())) return false;
      const content = match[2]!;
      if (
        !content ||
        /url|image|expression|var\s*\(|attr\s*\(|element\s*\(|paint\s*\(/iu.test(content)
      )
        return false;
      if (!/^[\p{L}\p{N}\s#.,%+\-/'"()!]+$/u.test(content)) return false;
      for (const call of content.matchAll(/([a-z-]+)\s*\(/giu)) {
        if (
          !['rgb', 'rgba', 'hsl', 'hsla', 'calc', 'min', 'max', 'clamp'].includes(
            call[1]!.toLowerCase(),
          )
        )
          return false;
      }
    }
    return true;
  }

  // Parse and rebuild in the template's inert owner document; nothing is inserted here.
  // Existing website CSS/scripts reacting to a later insertion remain website behavior.
  function validateAndBuildTranslationFragment(
    html: string,
    options: TranslationRenderOptions,
  ): DocumentFragment {
    if (typeof html !== 'string' || html.length > 262144) reject();
    if (options.originalVariables.length > 256) reject();
    const allowedImages = new Set<string>();
    let capturedNodes = 0;
    const capture = (node: Node, depth = 0): void => {
      if (++capturedNodes > 4096 || depth > 64) reject();
      if (node.ownerDocument !== options.document) reject();
      if (node.nodeType === 1) {
        const element = node as Element;
        if (element.namespaceURI !== 'http://www.w3.org/1999/xhtml') reject();
        if (element.tagName === 'IMG') {
          allowedImages.add(
            JSON.stringify([
              element.getAttribute('src') ?? '',
              element.getAttribute('srcset') ?? '',
            ]),
          );
        }
      }
      for (const child of Array.from(node.childNodes)) capture(child, depth + 1);
    };
    for (const node of options.originalVariables) capture(node);
    const template = options.document.createElement('template');
    template.innerHTML = html;
    const inert = template.content.ownerDocument;
    const fragment = inert.createDocumentFragment();
    let count = 0;
    const build = (node: Node, depth: number): Node => {
      if (++count > 4096 || depth > 64) reject();
      if (node.nodeType === 3) return inert.createTextNode(node.nodeValue ?? '');
      if (node.nodeType !== 1) reject();
      const source = node as Element;
      if (source.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !tags.has(source.tagName))
        reject();
      if (
        source.tagName === 'IMG' &&
        !allowedImages.has(
          JSON.stringify([source.getAttribute('src') ?? '', source.getAttribute('srcset') ?? '']),
        )
      )
        reject();
      const target = inert.createElement(source.tagName.toLowerCase());
      for (const attribute of Array.from(source.attributes)) {
        const name = attribute.name.toLowerCase();
        const value = attribute.value;
        if (attribute.namespaceURI || value.length > 8192 || hasControl(value, true)) reject();
        if (name === 'style') {
          if (!isSafeTranslationStyle(value)) reject();
        } else if (name === 'href' && source.tagName === 'A') {
          if (!isSafeTranslationLink(value, options.document.baseURI)) reject();
        } else if (['src', 'srcset'].includes(name) && source.tagName === 'IMG') {
          /* Exact original image tuple was checked above. */
        } else if (name === 'target' && source.tagName === 'A') {
          if (!['_blank', '_self'].includes(value)) reject();
        } else if (name === 'rel' && source.tagName === 'A') {
          if (!/^(?:(?:noopener|noreferrer|nofollow)\s*)*$/u.test(value)) reject();
        } else if (name === 'class') {
          if (!/^[\p{L}\p{N}_\-\s]*$/u.test(value)) reject();
        } else if (['title', 'alt'].includes(name)) {
          /* Text-only attributes. */
        } else if (name === 'lang') {
          if (!/^[a-z0-9-]{1,40}$/iu.test(value)) reject();
        } else if (name === 'dir') {
          if (!['ltr', 'rtl', 'auto'].includes(value)) reject();
        } else if (name === 'translate') {
          if (!['yes', 'no'].includes(value)) reject();
        } else if (
          ['colspan', 'rowspan', 'span', 'start', 'value', 'width', 'height', 'size'].includes(name)
        ) {
          if (!/^\d{1,5}%?$/u.test(value)) reject();
        } else if (name === 'color' || name === 'face') {
          if (!isSafeTranslationStyle((name === 'color' ? 'color:' : 'font-family:') + value))
            reject();
        } else if (name === 'datetime' && source.tagName === 'TIME') {
          if (!/^[0-9T:Z+ .-]{1,64}$/u.test(value)) reject();
        } else if (markerAttributes.has(name)) {
          if (!/^[\p{L}\p{N}_ .:-]{0,256}$/u.test(value)) reject();
        } else reject();
        target.setAttribute(name, value);
      }
      if (source.tagName === 'A') target.setAttribute('rel', 'noopener noreferrer');
      for (const child of Array.from(source.childNodes))
        target.appendChild(build(child, depth + 1));
      return target;
    };
    for (const child of Array.from(template.content.childNodes))
      fragment.appendChild(build(child, 0));
    return fragment;
  }
  return Object.freeze({
    TranslationRenderRejected,
    isSafeTranslationLink,
    isSafeTranslationStyle,
    validateAndBuildTranslationFragment,
  });
}

const defaultGate = createTranslationRenderGate();
export const TranslationRenderRejected = defaultGate.TranslationRenderRejected;
export const isSafeTranslationLink = defaultGate.isSafeTranslationLink;
export const isSafeTranslationStyle = defaultGate.isSafeTranslationStyle;
export const validateAndBuildTranslationFragment = defaultGate.validateAndBuildTranslationFragment;
