// Explicit native API model. This exercises production snapshot/race logic, not Chromium trust.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import process from 'node:process';
import vm from 'node:vm';
import { setTimeout, setImmediate } from 'node:timers';
const built = await build({
  entryPoints: ['src/main/translation/client-selection-guard.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const context = {
  module: { exports: {} },
  exports: {},
  setTimeout,
  WeakMap,
  WeakSet,
  Map,
  Set,
  Reflect,
  Object,
  Array,
  Promise,
  Error,
};
context.exports = context.module.exports;
vm.createContext(context);
vm.runInContext(built.outputFiles[0].text, context);
const fixture = () => {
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
      for (let n = this.target; n; n = n.parent) out.push(n);
      return out;
    }
  }
  let records = [],
    generatedRecords = [],
    observerSerial = 0;
  const marked = new WeakSet();
  let revoked = 0,
    markFailure = false;
  class Observer {
    constructor() {
      this.index = observerSerial++;
    }
    observe() {}
    disconnect() {}
    takeRecords() {
      if (this.index === 0) {
        const out = generatedRecords;
        generatedRecords = [];
        return out;
      }
      const out = records;
      records = [];
      return out;
    }
  }
  Object.assign(context, { Node, Range, Event, ShadowRoot: Shadow, MutationObserver: Observer });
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
    revoked: () => revoked,
    failMark: () => {
      markFailure = true;
    },
    generatedMutation: (target, added, removed = []) =>
      generatedRecords.push({
        type: 'childList',
        target,
        addedNodes: added,
        removedNodes: removed,
      }),
    mutate: (target, removed = []) =>
      records.push({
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
let f = fixture();
f.emit('mouseup', f.first, false);
assert.equal(f.guard.claim(f.select()), false);
f = fixture();
f.emit();
let selection = f.select();
assert.equal(f.guard.claim(selection), true);
const old = await f.guard.open(selection, { targetLanguage: 'zh-CN' });
f.move();
f.emit('selectionchange', f.doc);
assert.equal(f.guard.check(old), false);
f.emit();
const next = await f.guard.open(f.select(), { targetLanguage: 'zh-CN' });
assert.equal(f.guard.check(next), true);
f = fixture();
f.emit();
const aba = await f.guard.open(f.select(), { targetLanguage: 'zh-CN' });
f.mutate(f.paragraph, [f.first]);
assert.equal(f.guard.check(aba), false);
f = fixture();
f.emit();
const ctx = await f.guard.open(f.select(), { targetLanguage: 'zh-CN' });
const pending = f.guard.fetch(ctx, {});
await new Promise(setImmediate);
f.guard.retire();
f.complete({ text: 'old' });
await assert.rejects(pending, /失效/);
f = fixture();
f.emit();
const frozen = f.select();
assert.equal(f.guard.claim(frozen), true);
frozen.range.begin = 1;
f.mutate(f.first);
assert.equal(f.guard.claim(frozen), false);
f = fixture();
f.emit();
selection = f.select();
await f.guard.open(selection, { targetLanguage: 'zh-CN' });
await assert.rejects(f.guard.open(selection, { targetLanguage: 'zh-CN' }), /失效/);
f = fixture();
f.emit();
const switching = await f.guard.open(f.select(), { targetLanguage: 'zh-CN' }),
  modal = new f.Node();
modal.parent = f.doc;
f.guard.bindModal(switching, modal);
assert.equal(f.emit('click', modal, false).stopped, true);
await assert.rejects(f.guard.switchService(switching, 'bing'), /失效/);
f.emit('click', modal);
const switched = await f.guard.switchService(switching, 'bing');
assert.equal(f.guard.service(switched), 'bing');
assert.equal(f.guard.check(switching), false);
assert.deepEqual(f.timeline, ['begin:google', 'commit:bing', 'cancel', 'begin:bing']);
f = fixture();
f.emit();
const collapsing = await f.guard.open(f.select(), { targetLanguage: 'zh-CN' });
f.collapse();
f.emit('selectionchange', f.doc);
assert.equal(f.guard.check(collapsing), false);
f = fixture();
f.doc.activeElement = { tagName: 'INPUT' };
f.emit();
assert.equal(f.guard.claim(f.select()), false);
f = fixture();
f.emit();
const lifetime = await f.guard.open(f.select(), { targetLanguage: 'zh-CN' });
f.guard.dispose();
assert.equal(f.guard.check(lifetime), false);
f = fixture();
const shadowHost = new f.Node();
shadowHost.parent = f.doc;
const shadow = new f.Shadow(shadowHost);
f.first.parent = shadow;
shadow.list = [f.first];
f.emit();
const shadowCtx = await f.guard.open(f.select(), { targetLanguage: 'zh-CN' });
assert.equal(f.guard.check(shadowCtx), true);
f.mutate(f.doc, [shadowHost]);
assert.equal(f.guard.check(shadowCtx), false);
f = fixture();
f.emit();
selection = f.select();
assert.equal(f.guard.claim(selection), true);
const icon = new f.Node();
icon.parent = f.doc;
f.guard.bindControl(selection, icon);
f.emit('mousedown', icon);
f.collapse();
f.emit('selectionchange', f.doc);
const click = f.emit('click', icon);
assert.equal(f.guard.control(click, selection), true);
assert.ok(await f.guard.open(selection, { targetLanguage: 'zh-CN' }));
f = fixture();
f.emit();
const generatedCtx = await f.guard.open(f.select(), { targetLanguage: 'zh-CN' }),
  root = new f.Node(),
  late = new f.Node('translated'),
  moved = new f.Node('nested');
root.parent = f.doc;
late.parent = f.doc;
moved.parent = f.doc;
f.guard.bindModal(generatedCtx, root);
f.generatedMutation(root, [late], [moved]);
f.guard.flushGenerated();
assert.equal(f.marked.has(late), true);
assert.equal(f.marked.has(moved), true);
f.mutate(f.doc, [root]);
assert.equal(f.guard.check(generatedCtx), false);
f = fixture();
f.emit();
const failureCtx = await f.guard.open(f.select(), { targetLanguage: 'zh-CN' });
f.failMark();
f.generatedMutation(f.doc, [new f.Node()]);
f.guard.flushGenerated();
assert.equal(f.revoked(), 1);
assert.equal(f.guard.check(failureCtx), false);
for (const kind of ['modal', 'control']) {
  f = fixture();
  f.emit();
  const selected = f.select();
  assert.equal(f.guard.claim(selected), true);
  const owner = kind === 'modal' ? await f.guard.open(selected, { targetLanguage: 'zh-CN' }) : null;
  const node = new f.Node();
  node.parent = f.doc;
  f.failMark();
  assert.throws(() =>
    kind === 'modal' ? f.guard.bindModal(owner, node) : f.guard.bindControl(selected, node),
  );
  assert.equal(f.revoked(), 1, kind + ': initial registration must revoke projection');
  assert.equal(owner ? f.guard.check(owner) : f.guard.claim(selected), false);
}
f = fixture();
const removed = [];
for (let i = 0; i < 128; i++) {
  f.emit();
  const selected = f.select(),
    icon = new f.Node();
  icon.parent = f.doc;
  assert.equal(f.guard.claim(selected), true);
  f.guard.bindControl(selected, icon);
  const added = new f.Node('same-task generated'),
    moved = new f.Node('moved generated');
  f.generatedMutation(icon, [added], [moved]);
  icon.parent = null;
  f.mutate(f.doc, [icon]);
  f.guard.claim(selected);
  assert.equal(f.marked.has(added) && f.marked.has(moved), true);
  removed.push(icon);
}
assert.equal(f.timeline.length, 0, 'icon-only path must not begin a request');
assert.equal(
  removed.every((node) => f.strongMaps.every((map) => !map.has(node))),
  true,
  'removed roots must leave strong ownership maps',
);
const asynchronous = new f.Node('late detached generated');
f.generatedMutation(removed[0], [asynchronous]);
f.guard.flushGenerated();
assert.equal(
  f.marked.has(asynchronous),
  true,
  'root cleanup must preserve late generated provenance',
);
process.stdout.write(
  JSON.stringify({ ok: true, cases: 17, scope: '生产guard模型反例，无native/网络' }) + '\n',
);
