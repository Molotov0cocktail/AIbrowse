/* global module */
// Independent native API model with explicit observer scope; no Chromium qualification.
module.exports = (context) => {
  const listeners = new Map();
  let doc;
  class Node {
    constructor(text = null) {
      this.parent = null;
      this.list = [];
      this.text = text;
    }
    get ownerDocument() {
      return doc;
    }
    get parentNode() {
      return this.parent;
    }
    get nodeValue() {
      return this.text;
    }
    get childNodes() {
      return this.list;
    }
    get isConnected() {
      return this === doc || !!this.parent?.isConnected || !!this.hostNode?.isConnected;
    }
    addEventListener(name, fn) {
      listeners.set(name, fn);
    }
    removeEventListener(name) {
      listeners.delete(name);
    }
  }
  class AbstractRange {
    constructor(node) {
      this.node = node;
      this.begin = 0;
      this.finish = node.text.length;
    }
    get startContainer() {
      return this.node;
    }
    get endContainer() {
      return this.node;
    }
    get startOffset() {
      return this.begin;
    }
    get endOffset() {
      return this.finish;
    }
  }
  class Range extends AbstractRange {
    get commonAncestorContainer() {
      return this.node;
    }
    toString() {
      return this.node.text.slice(this.begin, this.finish);
    }
    intersectsNode(node) {
      return node === this.node;
    }
  }
  class Shadow extends Node {
    constructor(host) {
      super();
      this.hostNode = host;
    }
    get host() {
      return this.hostNode;
    }
    get isConnected() {
      return this.hostNode.isConnected;
    }
  }
  class Event {
    constructor(type, target, trusted = true) {
      this.type = type;
      this.target = target;
      this.trusted = trusted;
      this.stopped = false;
    }
    stopImmediatePropagation() {
      this.stopped = true;
    }
    preventDefault() {}
    composedPath() {
      const out = [];
      for (let n = this.target; n; n = n.parent || n.hostNode) out.push(n);
      return out;
    }
  }
  const marked = new WeakSet();
  let revoked = 0,
    markFailure = false;

  const observers = [];
  function routeMutation(record) {
    for (const observer of observers) {
      const matches = [...observer.targets].some(([target, options]) => {
        if (!options[record.type]) return false;
        // Native subtree does not cross a ShadowRoot's host boundary.
        for (let n = record.target; n; n = options.subtree ? n.parent : null)
          if (n === target) return true;
        return false;
      });
      if (matches) observer.queue.push(record);
    }
  }
  class Observer {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Map();
      this.queue = [];
      observers.push(this);
    }
    observe(target, options) {
      this.targets.set(target, options);
    }
    disconnect() {
      this.targets.clear();
      this.queue = [];
    }
    takeRecords() {
      const records = this.queue;
      this.queue = [];
      return records;
    }
  }

  Object.defineProperty(Node.prototype, 'shadowRoot', {
    get() {
      return this.openRoot || null;
    },
  });
  Object.assign(context, {
    Node,
    Element: Node,
    Range,
    Event,
    ShadowRoot: Shadow,
    MutationObserver: Observer,
  });
  doc = new Node();
  const paragraph = new Node(),
    first = new Node('same text'),
    second = new Node('same text');
  paragraph.parent = doc;
  doc.list = [paragraph];
  paragraph.list = [first, second];
  first.parent = paragraph;
  second.parent = paragraph;
  let range = new Range(first),
    collapsed = false;
  doc.getSelection = () => ({ rangeCount: 1, isCollapsed: collapsed, getRangeAt: () => range });
  const requests = [],
    cancels = [],
    timeline = [];
  let resolveFetch,
    service = 'google';
  const transport = {
    begin: async (input) => (
      timeline.push('begin:' + service),
      { operationId: input.operationId, generation: 1, service, targetLanguages: ['zh-CN'] }
    ),
    commitService: async (input) => (
      timeline.push('commit:' + input.service),
      (service = input.service),
      {
        ...input,
        baseRevision: 1,
        previousRevision: 1,
        revision: 2,
        preferences: { inputTargetLanguage: 'en', selectionService: service },
      }
    ),
    fetch: (input) => (
      requests.push(input),
      new Promise((resolve) => {
        resolveFetch = resolve;
      })
    ),
    cancel: async (input) => (timeline.push('cancel'), cancels.push(input), true),
  };
  const strongMaps = [];
  context.Map = class extends Map {
    constructor(...args) {
      super(...args);
      strongMaps.push(this);
    }
  };
  const guard = context.module.exports.createClientSelectionGuard({
    document: doc,
    life: { isActive: () => true },
    isTrustedInput: (event) => event?.trusted === true,
    inspectOriginal: (node) => ({ excluded: false, replacement: false, text: node.text }),
    transport,
    registerGenerated(node) {
      if (markFailure) throw Error('mark failed');
      const pending = [node];
      for (const n of pending) {
        marked.add(n);
        pending.push(...n.list);
      }
    },
    revokeProjection() {
      revoked++;
    },
  });
  context.Map = Map;
  const emit = (type = 'mouseup', target = first, trusted = true) => {
    const event = new Event(type, target, trusted);
    listeners.get(type)?.(event);
    return event;
  };
  const select = () => ({ text: range.toString(), range });
  return {
    guard,
    first,
    second,
    paragraph,
    doc,
    emit,
    select,
    requests,
    cancels,
    timeline,
    Node,
    Range,
    Shadow,
    marked,
    strongMaps,
    observers,
    routeMutation,
    revoked: () => revoked,
    failMark: () => {
      markFailure = true;
    },
    generatedMutation: (target, added, removed = []) =>
      routeMutation({
        type: 'childList',
        target,
        addedNodes: added,
        removedNodes: removed,
      }),
    mutate: (target, removed = []) =>
      routeMutation({
        type: removed.length ? 'childList' : 'characterData',
        target,
        removedNodes: removed,
        addedNodes: [],
      }),
    move: () => {
      range = new Range(second);
    },
    collapse: () => {
      collapsed = true;
    },
    complete: (value) => resolveFetch(value),
  };
};
