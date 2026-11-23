/// <reference lib="dom" />

/** Qualification kernel only. Install before third-party code, inside its isolated world. */
export function createSourceProjectionLedger(doc: Document) {
  const apply = Reflect.apply;
  const descriptor = Object.getOwnPropertyDescriptor;
  const get = (name: string) => {
    const getter = descriptor(Node.prototype, name)?.get;
    if (!getter) throw new Error('原文投影环境不兼容');
    return (node: Node): unknown => apply(getter, node, []);
  };
  const value = get('nodeValue');
  const children = get('childNodes');
  const connected = get('isConnected');
  const owner = get('ownerDocument');
  const kind = get('nodeType');
  const setter = descriptor(Node.prototype, 'nodeValue')?.set;
  if (!setter) throw new Error('原文投影环境不兼容');
  const item = NodeList.prototype.item;
  const size = descriptor(NodeList.prototype, 'length')?.get;
  if (!size) throw new Error('原文投影环境不兼容');
  const replace = Node.prototype.replaceChild;
  const records = new WeakMap<Node, { original: string; rendered: string }>();
  const read = records.get.bind(records);
  const save = records.set.bind(records);
  const forget = records.delete.bind(records);
  const mutationType = descriptor(MutationRecord.prototype, 'type')?.get;
  const mutationTarget = descriptor(MutationRecord.prototype, 'target')?.get;
  if (!mutationType || !mutationTarget) throw new Error('原文投影观察器不兼容');
  const invalidate = (mutations: MutationRecord[]) => {
    for (let i = 0; i < mutations.length; i++) {
      const mutation = mutations[i];
      const target = apply(mutationTarget, mutation, []) as Node;
      if (apply(mutationType, mutation, []) === 'characterData') forget(target);
      let node: Node | null = target;
      while (node) {
        forgetReplacement(node);
        node = parent(node) as Node | null;
      }
    }
  };
  const observer = new MutationObserver(invalidate);
  observer.observe(doc, { subtree: true, childList: true, characterData: true });
  const observeNode = observer.observe.bind(observer);
  const observed = new WeakSet<Node>();
  const wasObserved = observed.has.bind(observed),
    rememberObserved = observed.add.bind(observed);
  let observedCount = 0,
    observationExhausted = false;
  const drain = observer.takeRecords.bind(observer);
  const disconnect = observer.disconnect.bind(observer);
  const reconcile = () => {
    invalidate(drain());
  };
  const generated = new WeakSet<Node>();
  const hasGenerated = generated.has.bind(generated);
  const addGenerated = generated.add.bind(generated);
  const replacements = new WeakMap<Node, Node>();
  const originalNode = replacements.get.bind(replacements);
  const saveReplacement = replacements.set.bind(replacements);
  const forgetReplacement = replacements.delete.bind(replacements);
  const parent = get('parentNode');
  const SetConstructor = WeakSet;
  const setHas = WeakSet.prototype.has;
  const setAdd = WeakSet.prototype.add;
  const reaches = (source: Node, target: Node): boolean => {
    const pending = [source];
    const seen = new SetConstructor<Node>();
    let index = 0;
    while (index < pending.length) {
      if (pending.length > 20000) throw new Error('原文投影节点预算耗尽');
      const node = pending[index++];
      if (node === target) return true;
      if (apply(setHas, seen, [node])) continue;
      apply(setAdd, seen, [node]);
      const mapped = originalNode(node);
      if (mapped) pending[pending.length] = mapped;
      const list = children(node) as NodeList;
      const length = apply(size, list, []) as number;
      if (pending.length + length > 20000) throw new Error('原文投影节点预算耗尽');
      for (let i = 0; i < length; i++) pending[pending.length] = apply(item, list, [i]) as Node;
    }
    return false;
  };
  let active = true;
  const text = (node: Node): string => (value(node) as string | null) ?? '';
  const valid = (node: Node) => active && owner(node) === doc && connected(node) === true;
  const assert = (node: Node) => {
    if (!valid(node)) throw new Error('原文投影文档或节点已失效');
  };
  return Object.freeze({
    ownsRenderedText(node: Node, original: string): boolean {
      if (!active || owner(node) !== doc || kind(node) !== 3) return false;
      reconcile();
      const entry = read(node);
      return !!entry && entry.original === original && entry.rendered === text(node);
    },
    inspectOriginal(node: Node): { excluded: boolean; text: string | null; replacement: boolean } {
      if (!active || owner(node) !== doc) throw new Error('原文投影文档或节点已失效');
      if (observationExhausted) throw new Error('原文观察节点预算耗尽');
      reconcile();
      const current = kind(node) === 3 ? text(node) : null;
      const entry = read(node);
      return {
        excluded: hasGenerated(node),
        text: current !== null && entry?.rendered === current ? entry.original : current,
        replacement: originalNode(node) !== undefined,
      };
    },
    writeText(node: Text, target: string): void {
      reconcile();
      assert(node);
      if (kind(node) !== 3 || target.length > 100000) throw new Error('原文投影写入越界');
      const current = text(node);
      const previous = read(node);
      const original = previous?.rendered === current ? previous.original : current;
      apply(setter, node, [target]);
      drain();
      if (!wasObserved(node)) {
        if (observedCount >= 20000) observationExhausted = true;
        else {
          observeNode(node, { characterData: true });
          rememberObserved(node);
          observedCount++;
        }
      }
      save(node, { original, rendered: target });
    },
    markGenerated(node: Node): void {
      assert(node);
      addGenerated(node);
    },
    registerGeneratedTree(root: Node): void {
      if (!active || owner(root) !== doc) throw new Error('生成节点不属于当前文档');
      const nodes = [root];
      for (let index = 0; index < nodes.length; index++) {
        const node = nodes[index];
        if (owner(node) !== doc) throw new Error('生成节点不属于当前文档');
        const list = children(node) as NodeList;
        const length = apply(size, list, []) as number;
        if (nodes.length + length > 20000) throw new Error('生成节点预算耗尽');
        for (let i = 0; i < length; i++) nodes[nodes.length] = apply(item, list, [i]) as Node;
      }
      for (let i = 0; i < nodes.length; i++) addGenerated(nodes[i]);
    },
    replaceNode(source: Node, target: Node): void {
      reconcile();
      assert(source);
      if (owner(target) !== doc || connected(target)) throw new Error('替换节点必须脱离文档');
      if (reaches(source, target)) throw new Error('原文投影禁止循环替换，请使用还原操作');
      const container = parent(source) as Node | null;
      if (!container) throw new Error('原文节点缺少父节点');
      apply(replace, container, [target, source]);
      saveReplacement(target, source);
    },
    restoreNode(target: Node): boolean {
      reconcile();
      assert(target);
      const source = originalNode(target);
      const container = parent(target) as Node | null;
      if (!source || !container || connected(source)) return false;
      apply(replace, container, [source, target]);
      forgetReplacement(target);
      return true;
    },
    restoreText(node: Text): boolean {
      reconcile();
      assert(node);
      if (observationExhausted) return false;
      const previous = read(node);
      if (!previous) return false;
      forget(node);
      if (text(node) !== previous.rendered) return false;
      apply(setter, node, [previous.original]);
      drain();
      return true;
    },
    project(): { path: number[]; text: string; mode: 'text' | 'exclude' | 'replacement' }[] {
      if (!active) throw new Error('原文投影已撤销');
      if (observationExhausted) throw new Error('原文观察节点预算耗尽');
      reconcile();
      const out: { path: number[]; text: string; mode: 'text' | 'exclude' | 'replacement' }[] = [];
      let visited = 0;
      let characters = 0;
      let sourceCharacters = 0;
      const ancestors: Node[] = [];
      const sourceText = (node: Node): string => {
        if (++visited > 20000) throw new Error('原文投影节点预算耗尽');
        if (ancestors.length >= 256) throw new Error('原文投影层级预算耗尽');
        for (let i = 0; i < ancestors.length; i++) {
          if (ancestors[i] === node) throw new Error('原文投影存在循环映射');
        }
        ancestors[ancestors.length] = node;
        try {
          if (hasGenerated(node)) return '';
          const source = originalNode(node);
          if (source) return sourceText(source);
          if (kind(node) === 3) {
            const current = text(node);
            const entry = read(node);
            const projected = entry?.rendered === current ? entry.original : current;
            sourceCharacters += projected.length;
            if (sourceCharacters > 100000) throw new Error('原文投影字符预算耗尽');
            return projected;
          }
          let result = '';
          const list = children(node) as NodeList;
          const length = apply(size, list, []) as number;
          for (let i = 0; i < length; i++) result += sourceText(apply(item, list, [i]) as Node);
          if (result.length > 100000) throw new Error('原文投影字符预算耗尽');
          return result;
        } finally {
          ancestors.length--;
        }
      };
      const walk = (node: Node, path: number[]): void => {
        if (++visited > 20000) throw new Error('原文投影节点预算耗尽');
        if (path.length >= 256) throw new Error('原文投影层级预算耗尽');
        const source = originalNode(node);
        const entry = read(node);
        const excluded = hasGenerated(node);
        if (source || excluded || entry) {
          const projected = sourceText(node);
          characters += projected.length;
          if (characters > 100000 || out.length >= 5000) throw new Error('原文投影输出预算耗尽');
          out[out.length] = {
            path,
            text: projected,
            mode: excluded ? 'exclude' : source ? 'replacement' : 'text',
          };
          return;
        }
        const list = children(node) as NodeList;
        const length = apply(size, list, []) as number;
        for (let i = 0; i < length; i++) {
          const next: number[] = [];
          for (let j = 0; j < path.length; j++) next[j] = path[j];
          next[next.length] = i;
          walk(apply(item, list, [i]) as Node, next);
        }
      };
      walk(doc, []);
      return out;
    },
    revoke(): void {
      active = false;
      disconnect();
    },
  });
}

/** Keep this gate exclusively in PageReader's world, separate from the ledger world. */
export function createSourceProjectionEpoch(doc: Document) {
  let revision = 0;
  let active = true;
  const apply = Reflect.apply;
  const getter = (prototype: object, name: string) => {
    let current: object | null = prototype;
    for (let depth = 0; current && depth < 8; depth++) {
      const fn = Object.getOwnPropertyDescriptor(current, name)?.get;
      if (fn) return (target: object): unknown => apply(fn, target, []);
      current = Object.getPrototypeOf(current) as object | null;
    }
    throw Error('原文读取门环境不兼容');
  };
  const children = getter(Node.prototype, 'childNodes'),
    kind = getter(Node.prototype, 'nodeType'),
    shadow = getter(Element.prototype, 'shadowRoot'),
    size = getter(NodeList.prototype, 'length'),
    anchor = getter(Selection.prototype, 'anchorNode'),
    focus = getter(Selection.prototype, 'focusNode'),
    anchorOffset = getter(Selection.prototype, 'anchorOffset'),
    focusOffset = getter(Selection.prototype, 'focusOffset'),
    rangeCount = getter(Selection.prototype, 'rangeCount');
  const staticStart = getter(StaticRange.prototype, 'startContainer'),
    staticEnd = getter(StaticRange.prototype, 'endContainer'),
    staticStartOffset = getter(StaticRange.prototype, 'startOffset'),
    staticEndOffset = getter(StaticRange.prototype, 'endOffset');
  const item = NodeList.prototype.item,
    nativeSelection = Document.prototype.getSelection,
    composedRanges = Selection.prototype.getComposedRanges,
    selectionText = Selection.prototype.toString;
  const observer = new MutationObserver(() => {
    revision++;
  });
  observer.observe(doc, { subtree: true, childList: true, characterData: true, attributes: true });
  const drain = observer.takeRecords.bind(observer);
  const observe = observer.observe.bind(observer);
  const observed = new WeakSet<ShadowRoot>();
  let observedCount = 0;
  let previousRoots: ShadowRoot[] = [];
  let previousSelection: unknown[] = [];
  const reconcileContext = () => {
    const nodes: Node[] = [doc],
      roots: ShadowRoot[] = [];
    for (let index = 0; index < nodes.length; index++) {
      if (nodes.length > 20000) throw Error('原文读取门节点预算耗尽');
      const node = nodes[index],
        list = children(node) as NodeList;
      const length = size(list) as number;
      if (nodes.length + length > 20000) throw Error('原文读取门节点预算耗尽');
      for (let i = 0; i < length; i++) nodes.push(apply(item, list, [i]) as Node);
      if (kind(node) === 1) {
        const root = shadow(node) as ShadowRoot | null;
        if (root) {
          roots.push(root);
          nodes.push(root);
          if (!observed.has(root)) {
            if (++observedCount > 20000) throw Error('原文读取门观察预算耗尽');
            observe(root, {
              subtree: true,
              childList: true,
              characterData: true,
              attributes: true,
            });
            observed.add(root);
          }
        }
      }
    }
    if (
      roots.length !== previousRoots.length ||
      roots.some((root, index) => root !== previousRoots[index])
    )
      revision++;
    previousRoots = roots;
    const selection = apply(nativeSelection, doc, []) as Selection | null;
    const current = selection
      ? [
          anchor(selection),
          anchorOffset(selection),
          focus(selection),
          focusOffset(selection),
          rangeCount(selection),
        ]
      : [];
    if (selection) {
      current.push((apply(selectionText, selection, []) as string).slice(0, 10001));
      if (composedRanges) {
        const ranges = apply(composedRanges, selection, [{ shadowRoots: roots }]) as StaticRange[];
        if (ranges.length > 32) throw Error('原文读取门选区预算耗尽');
        for (const range of ranges)
          current.push(
            staticStart(range),
            staticStartOffset(range),
            staticEnd(range),
            staticEndOffset(range),
          );
      }
    }
    if (
      current.length !== previousSelection.length ||
      current.some((value, index) => value !== previousSelection[index])
    )
      revision++;
    previousSelection = current;
  };
  const bytes = crypto.getRandomValues(new Uint32Array(4));
  const token = `${bytes[0]}-${bytes[1]}-${bytes[2]}-${bytes[3]}`;
  const checkpoint = () => {
    if (!active) throw new Error('原文投影读取门已撤销');
    reconcileContext();
    if (drain().length) revision++;
    return `${token}:${revision}`;
  };
  return Object.freeze({
    checkpoint,
    verify(expected: string): boolean {
      return active && checkpoint() === expected;
    },
    dispose(): void {
      active = false;
      observer.disconnect();
      revision++;
    },
  });
}
