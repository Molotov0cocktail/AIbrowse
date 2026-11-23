/// <reference lib="dom" />

export type SourceStructureNode =
  | { kind: 'text'; text: string; visible: boolean }
  | {
      kind: 'element';
      tag: string;
      role: string;
      href: string;
      visible: boolean;
      block: boolean;
      children: SourceStructureNode[];
    };

/** A per-document ledger of original nodes; no HTML or form values cross this boundary. */
export function createSourceStructureLedger(
  doc: Document,
  inspectOriginal?: (node: Node) => {
    excluded: boolean;
    text: string | null;
    replacement: boolean;
  },
) {
  const apply = Reflect.apply,
    descriptor = Object.getOwnPropertyDescriptor;
  const getter = (prototype: object, name: string) => {
    const fn = descriptor(prototype, name)?.get;
    if (!fn) throw Error('原文结构环境不兼容');
    return (node: object): unknown => apply(fn, node, []);
  };
  const children = getter(Node.prototype, 'childNodes'),
    owner = getter(Node.prototype, 'ownerDocument'),
    connected = getter(Node.prototype, 'isConnected'),
    parent = getter(Node.prototype, 'parentNode'),
    parentElement = getter(Node.prototype, 'parentElement'),
    kind = getter(Node.prototype, 'nodeType'),
    value = getter(Node.prototype, 'nodeValue'),
    tag = getter(Element.prototype, 'tagName'),
    href = getter(HTMLAnchorElement.prototype, 'href'),
    length = getter(NodeList.prototype, 'length');
  const item = NodeList.prototype.item,
    attribute = Element.prototype.getAttribute,
    rects = Element.prototype.getClientRects;
  const rectLength = getter(DOMRectList.prototype, 'length'),
    styleValue = CSSStyleDeclaration.prototype.getPropertyValue;
  const styleGetter = getter(HTMLElement.prototype, 'style'),
    styleLength = getter(CSSStyleDeclaration.prototype, 'length'),
    styleItem = CSSStyleDeclaration.prototype.item,
    stylePriority = CSSStyleDeclaration.prototype.getPropertyPriority;
  const mutationType = getter(MutationRecord.prototype, 'type'),
    mutationTarget = getter(MutationRecord.prototype, 'target'),
    mutationName = getter(MutationRecord.prototype, 'attributeName'),
    removedNodes = getter(MutationRecord.prototype, 'removedNodes');
  const contains = Node.prototype.contains;
  const computed = getComputedStyle.bind(globalThis),
    observe = MutationObserver.prototype.observe,
    disconnect = MutationObserver.prototype.disconnect,
    take = MutationObserver.prototype.takeRecords;
  const WeakMapConstructor = WeakMap,
    weakGet = WeakMap.prototype.get,
    weakSet = WeakMap.prototype.set;
  const ObserverConstructor = MutationObserver,
    regexTest = RegExp.prototype.test;
  const forbidden = /^(INPUT|TEXTAREA|SELECT|OPTION|SCRIPT|STYLE|NOSCRIPT|TEMPLATE|IFRAME|SVG)$/;
  const roles = /^(table|row|gridcell|columnheader|button)$/;
  const controls = /^(INPUT|TEXTAREA|SELECT)$/;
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
  ]);
  const allowedTag = tags.has.bind(tags);
  const records: RecordState[] = [];
  let metadataNodes = 0;
  let active = true;
  let targetObserver: MutationObserver | undefined;
  type RecordState = {
    roots: Node[];
    target: Node | null;
    invalid: boolean;
    retired: boolean;
    metadata: WeakMap<Node, { visible: boolean; block: boolean }>;
    observer: MutationObserver;
    nodes: number;
    interactionInvalid: boolean;
    targetPath: Node[];
  };
  const targetMutations = (mutations: MutationRecord[]) => {
    const removed = new Set<Node>();
    let exhausted = mutations.length > 2048;
    if (!exhausted)
      for (const mutation of mutations) {
        const nodes = removedNodes(mutation) as NodeList;
        const count = length(nodes) as number;
        if (removed.size + count > 20000) {
          exhausted = true;
          break;
        }
        for (let i = 0; i < count; i++) removed.add(apply(item, nodes, [i]) as Node);
      }
    for (const record of records) {
      if (record.retired || !record.target) continue;
      if (exhausted || record.targetPath.some((node) => removed.has(node)))
        record.interactionInvalid = true;
    }
  };
  const reconcileTargets = () => {
    if (targetObserver) targetMutations(apply(take, targetObserver, []) as MutationRecord[]);
  };
  const targetPath = (node: Node) => {
    const result: Node[] = [];
    for (
      let current: Node | null = node;
      current && result.length < 160;
      current = parent(current) as Node | null
    ) {
      result.push(current);
      if (current === doc) return result;
    }
    return [];
  };
  const retire = (record: RecordState) => {
    if (record.retired) return;
    record.retired = true;
    metadataNodes -= record.nodes;
    apply(disconnect, record.observer, []);
  };
  const reconcile = (record: RecordState) => {
    if ((apply(take, record.observer, []) as MutationRecord[]).length) record.invalid = true;
  };
  // Use the captured getter directly; Function.call and DOM prototypes are not trusted later.
  const childCount = (node: Node) => length(children(node) as NodeList) as number;
  const childAt = (node: Node, index: number) => apply(item, children(node), [index]) as Node;
  const collectMetadata = (
    root: Node,
    metadata: RecordState['metadata'],
    budget: { nodes: number; characters: number },
    depth = 0,
  ) => {
    if (++budget.nodes > 20000 || depth >= 128) throw Error('原文结构节点预算耗尽');
    if (owner(root) !== doc) throw Error('原文结构文档身份无效');
    const nodeKind = kind(root) as number;
    if (nodeKind === 3) {
      budget.characters += ((value(root) as string | null) ?? '').length;
      if (budget.characters > 100000) throw Error('原文结构字符预算耗尽');
      const p = parentElement(root) as Element | null;
      const visible =
        !!p &&
        apply(styleValue, computed(p), ['visibility']) === 'visible' &&
        (rectLength(apply(rects, p, []) as DOMRectList) as number) > 0;
      apply(weakSet, metadata, [root, { visible, block: false }]);
      return;
    }
    if (nodeKind !== 1) return;
    const element = root as Element;
    const style = computed(element);
    const hidden =
      apply(attribute, element, ['hidden']) !== null ||
      apply(attribute, element, ['aria-hidden']) === 'true';
    const visible =
      !hidden &&
      apply(styleValue, style, ['visibility']) === 'visible' &&
      apply(styleValue, style, ['display']) !== 'none' &&
      (rectLength(apply(rects, element, []) as DOMRectList) as number) > 0;
    apply(weakSet, metadata, [
      root,
      {
        visible,
        block:
          apply(styleValue, style, ['display']) !== 'inline' &&
          apply(styleValue, style, ['display']) !== 'inline-block' &&
          apply(styleValue, style, ['display']) !== 'contents',
      },
    ]);
    const name = tag(root) as string;
    if (apply(regexTest, forbidden, [name])) return;
    for (let i = 0; i < childCount(root); i++)
      collectMetadata(childAt(root, i), metadata, budget, depth + 1);
  };
  const serialize = (
    node: Node,
    record: RecordState,
    budget: { nodes: number; characters: number },
    depth = 0,
  ): SourceStructureNode | null => {
    if (++budget.nodes > 20000 || depth >= 128) throw Error('原文结构节点预算耗尽');
    if (owner(node) !== doc) throw Error('原文结构文档身份已变化');
    if (kind(node) !== 1 && kind(node) !== 3) return null;
    const original = inspectOriginal?.(node);
    if (original?.excluded) return null;
    if (original?.replacement) throw Error('原文结构存在未映射替换节点');
    const meta = apply(weakGet, record.metadata, [node]) as
      { visible: boolean; block: boolean } | undefined;
    if (!meta) throw Error('原文结构原节点已变化');
    if (kind(node) === 3) {
      const text = original ? (original.text ?? '') : ((value(node) as string | null) ?? '');
      budget.characters += text.length;
      if (budget.characters > 100000) throw Error('原文结构字符预算耗尽');
      return { kind: 'text', text, visible: meta.visible };
    }
    if (kind(node) !== 1) return null;
    const name = tag(node) as string;
    if (apply(regexTest, controls, [name]))
      return {
        kind: 'element',
        tag: name,
        role: '',
        href: '',
        visible: meta.visible,
        block: false,
        children: [],
      };
    if (apply(regexTest, forbidden, [name])) return null;
    const roleValue = apply(attribute, node, ['role']) as string | null;
    const role = roleValue && apply(regexTest, roles, [roleValue]) ? roleValue : '';
    const link = name === 'A' ? (href(node) as string) : '';
    if (link.length > 2000) throw Error('原文链接预算耗尽');
    budget.characters += link.length;
    if (budget.characters > 100000) throw Error('原文结构字符预算耗尽');
    const out: SourceStructureNode[] = [];
    for (let i = 0; i < childCount(node); i++) {
      const child = serialize(childAt(node, i), record, budget, depth + 1);
      if (child) out[out.length] = child;
    }
    return {
      kind: 'element',
      tag: allowedTag(name) ? name : 'SPAN',
      role,
      href: link,
      visible: meta.visible,
      block: meta.block,
      children: out,
    };
  };
  const allConnected = (roots: readonly Node[]) => {
    for (let i = 0; i < roots.length; i++) if (!connected(roots[i])) return false;
    return true;
  };
  const originalOwns = (record: RecordState, node: Node) => {
    for (let i = 0; i < record.roots.length; i++)
      if (record.roots[i] === node || apply(contains, record.roots[i], [node])) return true;
    return false;
  };
  const displayState = (
    node: Node,
  ): { other: string[]; display: string; priority: string; deferred: string | null } | null => {
    try {
      const name = tag(node);
      if (name !== 'FONT' && name !== 'SPAN' && name !== 'DIV') return null;
      if (apply(attribute, node, ['is']) !== null) return null;
      const style = styleGetter(node) as CSSStyleDeclaration,
        count = styleLength(style) as number;
      if (count > 256) return null;
      const other: string[] = [];
      let characters = 0;
      for (let i = 0; i < count; i++) {
        const key = apply(styleItem, style, [i]) as string;
        if (key === 'display') continue;
        const value = apply(styleValue, style, [key]) as string,
          priority = apply(stylePriority, style, [key]) as string;
        characters += key.length + value.length + priority.length;
        if (characters > 8192) return null;
        other[other.length] = key;
        other[other.length] = value;
        other[other.length] = priority;
      }
      return {
        other,
        display: apply(styleValue, style, ['display']) as string,
        priority: apply(stylePriority, style, ['display']) as string,
        deferred: apply(attribute, node, ['data-imt-deferred-display']) as string | null,
      };
    } catch {
      return null;
    }
  };
  return Object.freeze({
    inspectDetachedOriginal(node: Node, expectedText: string): Node | null {
      if (!active || owner(node) !== doc || connected(node) || kind(node) !== 3) return null;
      reconcileTargets();
      for (const record of records) {
        if (record.retired) continue;
        reconcile(record);
        if (
          record.invalid ||
          record.interactionInvalid ||
          !record.target ||
          !connected(record.target) ||
          owner(record.target) !== doc ||
          !record.targetPath.length ||
          allConnected(record.roots) ||
          !apply(weakGet, record.metadata, [node]) ||
          !originalOwns(record, node)
        )
          continue;
        const now = targetPath(record.target);
        if (
          now.length !== record.targetPath.length ||
          now.some((part, i) => part !== record.targetPath[i])
        )
          continue;
        const original = inspectOriginal?.(node);
        if (original?.excluded || original?.replacement) return null;
        const text = original ? original.text : value(node);
        return text === expectedText ? record.target : null;
      }
      return null;
    },
    trustedTextMutation<T>(node: Node, operation: () => T): T {
      for (let i = 0; i < records.length; i++) if (!records[i].retired) reconcile(records[i]);
      try {
        return operation();
      } finally {
        for (let i = 0; i < records.length; i++) {
          const record = records[i];
          if (record.retired) continue;
          const mutations = apply(take, record.observer, []) as MutationRecord[];
          if (mutations.length > 1 || !originalOwns(record, node)) {
            if (mutations.length) record.invalid = true;
            continue;
          }
          for (let j = 0; j < mutations.length; j++)
            if (
              mutationType(mutations[j]) !== 'characterData' ||
              mutationTarget(mutations[j]) !== node
            )
              record.invalid = true;
        }
      }
    },
    trustedDisplayMutation<T>(node: Node, operation: () => T): T {
      for (let i = 0; i < records.length; i++) if (!records[i].retired) reconcile(records[i]);
      const before = displayState(node);
      try {
        return operation();
      } finally {
        const after = displayState(node);
        let valid =
          !!before &&
          !!after &&
          before.display === 'none' &&
          before.deferred !== null &&
          after.deferred === null &&
          after.display === before.deferred &&
          after.priority === '';
        if (before && after) {
          if (before.other.length !== after.other.length) valid = false;
          else
            for (let i = 0; i < before.other.length; i++)
              if (before.other[i] !== after.other[i]) valid = false;
        }
        for (let i = 0; i < records.length; i++) {
          const record = records[i];
          if (record.retired) continue;
          const mutations = apply(take, record.observer, []) as MutationRecord[];
          if (!mutations.length) continue;
          let style = 0,
            deferred = 0;
          for (let j = 0; j < mutations.length; j++) {
            const mutation = mutations[j];
            if (mutationType(mutation) !== 'attributes' || mutationTarget(mutation) !== node) {
              record.invalid = true;
              continue;
            }
            const name = mutationName(mutation);
            if (name === 'style') style++;
            else if (name === 'data-imt-deferred-display') deferred++;
            else record.invalid = true;
          }
          if (
            record.target !== node ||
            !valid ||
            mutations.length > 2 ||
            deferred !== 1 ||
            style > 1
          )
            record.invalid = true;
        }
      }
    },
    prepare(roots: readonly Node[]): RecordState | null {
      if (!active) return null;
      if (!roots.length || roots.length > 128) return null;
      if (!targetObserver) {
        targetObserver = new ObserverConstructor(targetMutations);
        apply(observe, targetObserver, [doc, { childList: true, subtree: true }]);
      }
      reconcileTargets();
      for (let i = 0; i < records.length; i++) {
        const record = records[i];
        if (record.retired) continue;
        reconcile(record);
        if (record.roots.length !== roots.length) continue;
        let equal = true;
        for (let j = 0; j < roots.length; j++) if (record.roots[j] !== roots[j]) equal = false;
        if (equal) {
          if (!allConnected(roots)) return record;
          retire(record);
        }
      }
      const retained: RecordState[] = [];
      for (let i = 0; i < records.length; i++)
        if (!records[i].retired) retained[retained.length] = records[i];
      records.length = 0;
      for (let i = 0; i < retained.length; i++) records[i] = retained[i];
      if (records.length >= 256) return null;
      for (let i = 0; i < roots.length; i++)
        if (owner(roots[i]) !== doc || !connected(roots[i])) return null;
      const metadata = new WeakMapConstructor<Node, { visible: boolean; block: boolean }>(),
        budget = { nodes: metadataNodes, characters: 0 };
      try {
        for (let i = 0; i < roots.length; i++) collectMetadata(roots[i], metadata, budget);
      } catch {
        return null;
      }
      const copy: Node[] = [];
      for (let i = 0; i < roots.length; i++) copy[i] = roots[i];
      const record: RecordState = {
        roots: copy,
        target: null,
        invalid: false,
        retired: false,
        metadata,
        nodes: budget.nodes - metadataNodes,
        interactionInvalid: false,
        targetPath: [],
        observer: new ObserverConstructor(() => {
          record.invalid = true;
        }),
      };
      metadataNodes += record.nodes;
      for (let i = 0; i < roots.length; i++)
        apply(observe, record.observer, [
          roots[i],
          { subtree: true, childList: true, characterData: true, attributes: true },
        ]);
      records[records.length] = record;
      return record;
    },
    attach(record: RecordState | null, targets: readonly Node[]): void {
      if (!record || record.retired) return;
      reconcileTargets();
      reconcile(record);
      if (allConnected(record.roots)) {
        retire(record);
        return;
      }
      let target: Node | null = null;
      for (let i = 0; i < targets.length; i++)
        if (owner(targets[i]) === doc && connected(targets[i])) {
          target = targets[i];
          break;
        }
      if (!target) {
        retire(record);
        return;
      }
      record.target = target;
      record.targetPath = targetPath(target);
      apply(observe, record.observer, [
        target,
        { subtree: true, childList: true, characterData: true, attributes: true },
      ]);
    },
    project(): { target: Node; forest: SourceStructureNode[] | null }[] {
      if (!active) throw Error('原文结构账本已撤销');
      const output: { target: Node; forest: SourceStructureNode[] | null }[] = [],
        budget = { nodes: 0, characters: 0 };
      for (let i = 0; i < records.length; i++) {
        const record = records[i];
        if (record.retired) continue;
        reconcile(record);
        if (!record.target || !connected(record.target) || allConnected(record.roots)) {
          retire(record);
          continue;
        }
        const forest: SourceStructureNode[] = [];
        if (!record.invalid)
          for (let j = 0; j < record.roots.length; j++) {
            const node = serialize(record.roots[j], record, budget);
            if (node) forest[forest.length] = node;
          }
        output[output.length] = { target: record.target, forest: record.invalid ? null : forest };
      }
      return output;
    },
    dispose(): void {
      active = false;
      if (targetObserver) apply(disconnect, targetObserver, []);
      for (let i = 0; i < records.length; i++) retire(records[i]);
      records.length = 0;
    },
  });
}
