/// <reference lib="dom" />

/** Private per-document provenance, retained across client reactivation. */
export function createEditableProjectionLedger(options: {
  document: Document;
  registerGenerated(node: Node): void;
  revokeProjection(): void;
}) {
  const doc = options.document,
    apply = Reflect.apply;
  const getter = (prototype: object, key: string) => {
    let current: object | null = prototype;
    for (let depth = 0; current && depth < 8; depth++) {
      const fn = Object.getOwnPropertyDescriptor(current, key)?.get;
      if (fn) return (target: object): unknown => apply(fn, target, []);
      current = Object.getPrototypeOf(current) as object | null;
    }
    throw Error('编辑态投影环境不兼容');
  };
  const children = getter(Node.prototype, 'childNodes'),
    kind = getter(Node.prototype, 'nodeType'),
    owner = getter(Node.prototype, 'ownerDocument'),
    parent = getter(Node.prototype, 'parentNode'),
    value = getter(Node.prototype, 'nodeValue'),
    connected = getter(Node.prototype, 'isConnected'),
    tag = getter(Element.prototype, 'tagName'),
    shadow = getter(Element.prototype, 'shadowRoot'),
    host = getter(ShadowRoot.prototype, 'host'),
    size = getter(NodeList.prototype, 'length'),
    rectSize = getter(DOMRectList.prototype, 'length'),
    added = getter(MutationRecord.prototype, 'addedNodes'),
    removed = getter(MutationRecord.prototype, 'removedNodes');
  const item = NodeList.prototype.item,
    rects = Element.prototype.getClientRects,
    attribute = Element.prototype.getAttribute,
    computed = getComputedStyle.bind(globalThis),
    style = CSSStyleDeclaration.prototype.getPropertyValue;
  const nativeSelection = Document.prototype.getSelection,
    selectionCount = getter(Selection.prototype, 'rangeCount'),
    selectionText = Selection.prototype.toString,
    selectionRange = Selection.prototype.getRangeAt,
    selectionContains = Selection.prototype.containsNode,
    rootOf = Node.prototype.getRootNode,
    composedRanges = Selection.prototype.getComposedRanges,
    staticStart = getter(StaticRange.prototype, 'startContainer'),
    staticEnd = getter(StaticRange.prototype, 'endContainer'),
    staticStartOffset = getter(StaticRange.prototype, 'startOffset'),
    staticEndOffset = getter(StaticRange.prototype, 'endOffset'),
    makeRange = Document.prototype.createRange,
    setStart = Range.prototype.setStart,
    setEnd = Range.prototype.setEnd,
    rangeIntersects = Range.prototype.intersectsNode;
  const edited = new WeakSet<Node>();
  // Retain bounded element identities: a collected detached host could otherwise hide
  // an unobserved shadow tree that already moved new nodes back into the document.
  const hosts = new Map<Element, ShadowRoot | null>();
  const has = edited.has.bind(edited),
    remember = edited.add.bind(edited);
  const observe = MutationObserver.prototype.observe,
    take = MutationObserver.prototype.takeRecords,
    disconnect = MutationObserver.prototype.disconnect;
  let count = 0,
    active = true;
  function fail(): never {
    active = false;
    apply(disconnect, observer, []);
    hosts.clear();
    options.revokeProjection();
    throw Error('编辑态来源隔离已失效');
  }
  function childArray(node: Node): Node[] {
    const list = children(node) as NodeList,
      length = size(list) as number;
    if (length > 20000) fail();
    const out: Node[] = [];
    for (let i = 0; i < length; i++) out.push(apply(item, list, [i]) as Node);
    return out;
  }
  function markTree(root: Node, initial = false) {
    const nodes = [root];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (owner(node) !== doc || nodes.length > 20000) fail();
      if (!has(node)) {
        if (++count > 20000) fail();
        remember(node);
        if (kind(node) === 1 || kind(node) === 11)
          apply(observe, observer, [node, { childList: true, subtree: true }]);
      }
      nodes.push(...childArray(node));
      if (kind(node) === 1) {
        const root = shadow(node) as ShadowRoot | null;
        const element = node as Element;
        if (hosts.has(element)) {
          if (hosts.get(element) !== root) fail();
        } else {
          if (!initial && root) fail();
          hosts.set(element, root);
        }
        if (root) {
          nodes.push(root);
          options.registerGenerated(root);
        }
      }
    }
    options.registerGenerated(root);
  }
  function reconcile(records: MutationRecord[]) {
    try {
      for (const record of records) {
        for (const list of [added(record), removed(record)] as NodeList[]) {
          const length = size(list) as number;
          for (let i = 0; i < length; i++) markTree(apply(item, list, [i]) as Node);
        }
      }
    } catch {
      fail();
    }
  }
  const observer = new MutationObserver((records) => {
    try {
      reconcile(records);
    } catch {
      /* Revoked. */
    }
  });
  function flush() {
    if (!active) fail();
    for (const [element, root] of hosts) if (shadow(element) !== root) fail();
    reconcile(apply(take, observer, []) as MutationRecord[]);
  }
  function topologyParent(node: Node): Node | null {
    return (
      (parent(node) as Node | null) || (node instanceof ShadowRoot ? (host(node) as Node) : null)
    );
  }
  function visible(node: Node): boolean {
    let depth = 0;
    for (let n: Node | null = node; n && n !== doc; n = topologyParent(n)) {
      if (++depth > 256) fail();
      if (kind(n) !== 1) continue;
      const name = tag(n) as string;
      if (
        [
          'INPUT',
          'TEXTAREA',
          'SELECT',
          'OPTION',
          'SCRIPT',
          'STYLE',
          'NOSCRIPT',
          'TEMPLATE',
          'IFRAME',
          'SVG',
        ].includes(name)
      )
        return false;
      if (
        apply(attribute, n, ['hidden']) !== null ||
        apply(attribute, n, ['aria-hidden']) === 'true'
      )
        return false;
      const css = computed(n as Element);
      if (
        apply(style, css, ['display']) === 'none' ||
        ['hidden', 'collapse'].includes(apply(style, css, ['visibility']) as string)
      )
        return false;
    }
    let element: Node | null = node;
    while (element && kind(element) !== 1) element = topologyParent(element);
    return !!element && kind(element) === 1 && (rectSize(apply(rects, element, [])) as number) > 0;
  }
  function traverse(root: Node, visitor: (node: Node) => void, shadows?: ShadowRoot[]) {
    let visited = 0;
    const walk = (node: Node, depth: number): void => {
      if (++visited > 20000 || depth > 255) fail();
      visitor(node);
      for (const child of childArray(node)) walk(child, depth + 1);
      if (kind(node) === 1) {
        const root = shadow(node) as ShadowRoot | null;
        if (root) {
          if (has(node) && !has(root)) fail();
          shadows?.push(root);
          walk(root, depth + 1);
        }
      }
    };
    walk(root, 0);
  }
  function touches(root: Node): boolean {
    let found = false;
    traverse(root, (node) => {
      if (has(node)) found = true;
    });
    return found;
  }
  function project(): { text: string; selection: string } {
    flush();
    try {
      const selected: Node[] = [],
        shadows: ShadowRoot[] = [],
        parts: string[] = [];
      let chars = 0;
      traverse(
        doc,
        (node) => {
          if (!has(node) || connected(node) !== true || !visible(node)) return;
          selected.push(node);
          const type = kind(node);
          const text =
            type === 3
              ? (value(node) as string)
              : type === 1 &&
                  ['BR', 'DIV', 'P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'].includes(
                    tag(node) as string,
                  )
                ? '\n'
                : '';
          if (text && chars < 100000) {
            const part = text.slice(0, 100000 - chars);
            parts.push(part);
            chars += part.length;
          }
        },
        shadows,
      );
      const selection = apply(nativeSelection, doc, []) as Selection | null;
      let uiSelection = '';
      if (selection && (selectionCount(selection) as number) > 0) {
        if ((selectionCount(selection) as number) > 32) fail();
        const ranges: Range[] = [];
        let crossTree = false;
        let endpointEdited = false;
        if (composedRanges) {
          const staticRanges = apply(composedRanges, selection, [
            { shadowRoots: shadows },
          ]) as StaticRange[];
          if (staticRanges.length > 32) fail();
          for (const source of staticRanges) {
            const startNode = staticStart(source) as Node,
              endNode = staticEnd(source) as Node;
            endpointEdited ||= has(startNode) || has(endNode);
            if (apply(rootOf, startNode, []) !== apply(rootOf, endNode, [])) {
              crossTree = true;
              continue;
            }
            const range = apply(makeRange, doc, []) as Range;
            apply(setStart, range, [staticStart(source), staticStartOffset(source)]);
            apply(setEnd, range, [staticEnd(source), staticEndOffset(source)]);
            ranges.push(range);
          }
        } else
          for (let i = 0; i < (selectionCount(selection) as number); i++)
            ranges.push(apply(selectionRange, selection, [i]) as Range);
        if (
          endpointEdited ||
          (crossTree && selected.length > 0) ||
          selected.some((node) => apply(selectionContains, selection, [node, true]) === true) ||
          ranges.some((range) =>
            selected.some((node) => apply(rangeIntersects, range, [node]) === true),
          )
        )
          uiSelection = (apply(selectionText, selection, []) as string).slice(0, 10000);
      }
      return { text: parts.join('').trim(), selection: uiSelection };
    } catch {
      return fail();
    }
  }
  return Object.freeze({
    markEditing(root: Node): void {
      flush();
      try {
        markTree(root, true);
      } catch {
        fail();
      }
    },
    owns: has,
    touches,
    flush,
    project,
  });
}
