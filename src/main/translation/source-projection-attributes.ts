/// <reference lib="dom" />

/** Private native-node ownership for the two page properties written by fixed client hooks. */
export function createSourceAttributeLedger(doc: Document) {
  const apply = Reflect.apply,
    descriptor = Object.getOwnPropertyDescriptor;
  const getter = (prototype: object, name: string) => {
    const fn = descriptor(prototype, name)?.get;
    if (!fn) throw Error('原文属性环境不兼容');
    return (node: object): unknown => apply(fn, node, []);
  };
  const owner = getter(Node.prototype, 'ownerDocument'),
    connected = getter(Node.prototype, 'isConnected'),
    children = getter(Node.prototype, 'childNodes'),
    parent = getter(Node.prototype, 'parentNode'),
    size = getter(NodeList.prototype, 'length'),
    tag = getter(Element.prototype, 'tagName'),
    namespace = getter(Element.prototype, 'namespaceURI'),
    title = getter(Document.prototype, 'title');
  const titleSetter = descriptor(Document.prototype, 'title')?.set;
  if (!titleSetter) throw Error('原文标题环境不兼容');
  const item = NodeList.prototype.item,
    getAttribute = Element.prototype.getAttribute,
    setAttribute = Element.prototype.setAttribute,
    removeAttribute = Element.prototype.removeAttribute,
    findTitles = Document.prototype.getElementsByTagName,
    collectionItem = HTMLCollection.prototype.item,
    collectionSize = getter(HTMLCollection.prototype, 'length');
  const mutationType = getter(MutationRecord.prototype, 'type'),
    mutationTarget = getter(MutationRecord.prototype, 'target'),
    mutationName = getter(MutationRecord.prototype, 'attributeName');
  type RecordState = { name: 'title' | 'placeholder'; original: string | null; rendered: string };
  const records = new WeakMap<Node, RecordState>(),
    blocked = new WeakSet<Node>();
  const read = records.get.bind(records),
    save = records.set.bind(records),
    forget = records.delete.bind(records),
    isBlocked = blocked.has.bind(blocked),
    block = blocked.add.bind(blocked),
    unblock = blocked.delete.bind(blocked);
  const nativeTake = MutationObserver.prototype.takeRecords,
    nativeObserve = MutationObserver.prototype.observe;
  const invalidate = (mutations: MutationRecord[]) => {
    for (let i = 0; i < mutations.length; i++) {
      const mutation = mutations[i],
        target = mutationTarget(mutation) as Node;
      if (mutationType(mutation) === 'attributes' && mutationName(mutation) === 'placeholder') {
        const name = tag(target);
        if (name === 'INPUT' || name === 'TEXTAREA') {
          if (read(target)?.name === 'placeholder') forget(target);
          unblock(target);
        }
      }
      if (mutationType(mutation) !== 'attributes')
        for (let node: Node | null = target; node; node = parent(node) as Node | null) {
          if (read(node)?.name === 'title') {
            forget(node);
            unblock(node);
          }
        }
    }
  };
  const observer = new MutationObserver(invalidate);
  const observed = new WeakSet<Node>();
  const wasObserved = observed.has.bind(observed),
    rememberObserved = observed.add.bind(observed);
  let observationCount = 0,
    observationExhausted = false;
  const track = (node: Node) => {
    if (wasObserved(node)) return;
    if (observationCount >= 5000) {
      observationExhausted = true;
      return;
    }
    apply(nativeObserve, observer, [
      node,
      { subtree: true, childList: true, characterData: true, attributes: true },
    ]);
    rememberObserved(node);
    observationCount++;
  };
  apply(nativeObserve, observer, [
    doc,
    { subtree: true, childList: true, characterData: true, attributes: true },
  ]);
  const take = () => apply(nativeTake, observer, []) as MutationRecord[];
  const reconcile = () => invalidate(take());
  const assert = (node: Node) => {
    if (owner(node) !== doc || !connected(node)) throw Error('原文属性节点已失效');
  };
  const titleNode = (): Element | null => {
    const list = apply(findTitles, doc, ['title']) as HTMLCollection;
    const count = collectionSize(list) as number;
    if (count > 1000) throw Error('原文标题节点预算耗尽');
    for (let i = 0; i < count; i++) {
      const node = apply(collectionItem, list, [i]) as Element;
      if (namespace(node) === 'http://www.w3.org/1999/xhtml') return node;
    }
    return null;
  };
  const attributeValue = (node: Node) =>
    apply(getAttribute, node, ['placeholder']) as string | null;
  return Object.freeze({
    writeTitle(target: string): void {
      reconcile();
      if (target.length > 100000) throw Error('原文标题字符预算耗尽');
      const previousNode = titleNode(),
        current = title(doc) as string;
      const previous = previousNode ? read(previousNode) : undefined;
      const original = previous?.rendered === current ? previous.original : current;
      apply(titleSetter, doc, [target]);
      take();
      const node = titleNode();
      if (!node) throw Error('原文标题写入缺少实际节点');
      track(node);
      save(node, { name: 'title', original, rendered: title(doc) as string });
    },
    restoreTitle(): boolean {
      reconcile();
      if (observationExhausted) return false;
      const node = titleNode(),
        record = node ? read(node) : undefined;
      if (!node || !record || record.name !== 'title' || record.rendered !== title(doc))
        return false;
      forget(node);
      apply(titleSetter, doc, [record.original ?? '']);
      take();
      return true;
    },
    writePlaceholder(node: Element, target: string): void {
      reconcile();
      assert(node);
      if (target.length > 100000) throw Error('原文提示字符预算耗尽');
      const current = attributeValue(node),
        previous = read(node);
      const original = previous?.rendered === current ? previous.original : current;
      const name = tag(node);
      const supported =
        namespace(node) === 'http://www.w3.org/1999/xhtml' &&
        (name === 'INPUT' || name === 'TEXTAREA') &&
        apply(getAttribute, node, ['is']) === null;
      apply(setAttribute, node, ['placeholder', target]);
      const mutations = take();
      let writes = 0;
      for (let i = 0; i < mutations.length; i++) {
        const mutation = mutations[i];
        if (
          mutationType(mutation) === 'attributes' &&
          mutationTarget(mutation) === node &&
          mutationName(mutation) === 'placeholder'
        )
          writes++;
        else invalidate([mutation]);
      }
      if (supported && writes === 1 && attributeValue(node) === target) {
        track(node);
        unblock(node);
        save(node, { name: 'placeholder', original, rendered: target });
      } else if (name === 'INPUT' || name === 'TEXTAREA') {
        forget(node);
        block(node);
      }
    },
    restorePlaceholder(node: Element): boolean {
      reconcile();
      assert(node);
      if (observationExhausted) return false;
      const record = read(node);
      if (!record || record.name !== 'placeholder' || record.rendered !== attributeValue(node))
        return false;
      forget(node);
      if (record.original === null) apply(removeAttribute, node, ['placeholder']);
      else apply(setAttribute, node, ['placeholder', record.original]);
      take();
      return true;
    },
    project(): {
      path: number[];
      text: string;
      mode: 'attribute';
      name: 'title' | 'placeholder';
    }[] {
      reconcile();
      if (observationExhausted) throw Error('原文属性观察预算耗尽');
      const result: {
        path: number[];
        text: string;
        mode: 'attribute';
        name: 'title' | 'placeholder';
      }[] = [];
      let visited = 0,
        characters = 0;
      const walk = (node: Node, path: number[]) => {
        if (++visited > 20000 || path.length >= 256) throw Error('原文属性节点预算耗尽');
        if (isBlocked(node)) throw Error('原文属性写入归属不可验证');
        const record = read(node);
        if (record) {
          const text = record.original ?? '';
          characters += text.length;
          if (characters > 100000 || result.length >= 5000) throw Error('原文属性输出预算耗尽');
          result[result.length] = { path, text, mode: 'attribute', name: record.name };
        }
        const list = children(node) as NodeList,
          count = size(list) as number;
        for (let i = 0; i < count; i++) {
          const next: number[] = [];
          for (let j = 0; j < path.length; j++) next[j] = path[j];
          next[next.length] = i;
          walk(apply(item, list, [i]) as Node, next);
        }
      };
      walk(doc, []);
      return result;
    },
  });
}
