export interface ClientSelectionTransport {
  commitService?(input: {
    operationId: string;
    generation: number;
    service: 'google' | 'bing' | 'aibrowse-model';
  }): Promise<{
    operationId: string;
    generation: number;
    service: 'google' | 'bing' | 'aibrowse-model';
    baseRevision: number;
    previousRevision: number;
    revision: number;
    preferences: {
      inputTargetLanguage: string;
      selectionService: 'google' | 'bing' | 'aibrowse-model';
    };
  }>;
  begin(input: {
    operationId: string;
    purpose: 'selection';
    requestedTargetLanguage: string;
  }): Promise<{
    operationId: string;
    generation: number;
    service: string;
    targetLanguages: readonly string[];
  }>;
  fetch(input: { operationId: string; generation: number; request: unknown }): Promise<unknown>;
  cancel(input: { operationId: string; generation?: number }): Promise<boolean>;
}

/** Selection identity is an immutable node/offset snapshot, never a live Range clone. */
export function createClientSelectionGuard(options: {
  document: Document;
  life: { isActive(): boolean; own?(dispose: () => void): void };
  isTrustedInput(event: unknown): boolean;
  inspectOriginal(node: Node): { excluded: boolean; text: string | null; replacement: boolean };
  transport: ClientSelectionTransport;
  registerGenerated(node: Node): void;
  revokeProjection(): void;
}) {
  type Snapshot = {
    start: Node;
    end: Node;
    startOffset: number;
    endOffset: number;
    text: string;
    regions: Set<Node>;
    nodes: Map<Node, { parent: Node | null; text: string | null }>;
    stale: boolean;
    epoch: number;
  };
  type Ticket = {
    id: string;
    snapshot: Snapshot;
    generation?: number;
    service?: string;
    ready?: Promise<void>;
    target?: string;
    stale: boolean;
    selection: { text: string; range?: Range | null };
    modal?: Node;
  };
  type ControlRoot = {
    node: Node;
    host: Node;
    path: Node[];
    snapshot: Snapshot;
    stale: boolean;
    topology: Map<
      Node,
      {
        parent: Node | null;
        text: string | null;
        children: Node[];
        shadow: ShadowRoot | null;
      }
    >;
  };
  const doc = options.document,
    owners = new WeakMap<object, Ticket>(),
    selections = new WeakMap<object, Snapshot>(),
    controls = new WeakMap<Node, Snapshot>();
  const listeners = new Set<(detail: unknown) => void>();
  const modals = new WeakMap<Node, Ticket>();
  const eventSnapshots = new WeakMap<Event, Snapshot>(),
    opened = new WeakSet<Snapshot>(),
    permits = new WeakSet<Snapshot>();
  const controlRoots = new WeakMap<object, ControlRoot>();
  let controlActivation: { selection: object; root: ControlRoot } | undefined;
  let activation: Ticket | undefined;
  let modalRoot: Node | undefined;
  let allowCollapse = false;
  let pending: Snapshot | undefined,
    current: Ticket | undefined,
    epoch = 0,
    serial = 0,
    disposed = false;
  const observed = new WeakSet<Node>();
  const ownedRoots = new Map<Node, { path: Node[]; control?: ControlRoot }>();
  let observedCount = 0;
  const apply = Reflect.apply;
  const read = (prototype: object, key: string) => {
    // WebIDL places Range boundary accessors on AbstractRange in Chromium.
    // Resolve only the captured native prototype chain, never an instance property.
    let current: object | null = prototype;
    for (let depth = 0; current && depth < 8; depth++) {
      const getter = Object.getOwnPropertyDescriptor(current, key)?.get;
      if (getter) return (target: object): unknown => apply(getter, target, []);
      current = Object.getPrototypeOf(current) as object | null;
    }
    throw Error('划词原生环境不兼容');
  };
  const parent = read(Node.prototype, 'parentNode'),
    owner = read(Node.prototype, 'ownerDocument'),
    connected = read(Node.prototype, 'isConnected'),
    value = read(Node.prototype, 'nodeValue'),
    children = read(Node.prototype, 'childNodes');
  const start = read(Range.prototype, 'startContainer'),
    end = read(Range.prototype, 'endContainer'),
    startOffset = read(Range.prototype, 'startOffset'),
    endOffset = read(Range.prototype, 'endOffset'),
    ancestor = read(Range.prototype, 'commonAncestorContainer');
  const rangeText = Range.prototype.toString,
    intersects = Range.prototype.intersectsNode;
  const nativeSelection =
    typeof Document === 'undefined' ? undefined : Document.prototype.getSelection;
  const nativeActive =
    typeof Document === 'undefined' ? undefined : read(Document.prototype, 'activeElement');
  const nativeCount =
    typeof Selection === 'undefined' ? undefined : read(Selection.prototype, 'rangeCount');
  const nativeCollapsed =
    typeof Selection === 'undefined' ? undefined : read(Selection.prototype, 'isCollapsed');
  const nativeRange = typeof Selection === 'undefined' ? undefined : Selection.prototype.getRangeAt;
  const shadowHost =
    typeof ShadowRoot === 'undefined' ? undefined : read(ShadowRoot.prototype, 'host');
  const elementShadow =
    typeof Element === 'undefined' ? undefined : read(Element.prototype, 'shadowRoot');
  const readShadow = (node: Node) =>
    elementShadow && node instanceof Element ? (elementShadow(node) as ShadowRoot | null) : null;
  const topologyParent = (node: Node): Node | null =>
    (parent(node) as Node | null) ||
    (shadowHost && node instanceof ShadowRoot ? (shadowHost(node) as Node) : null);
  const fail = (): never => {
    throw Error('划词翻译选区或操作已失效');
  };
  const active = () => !disposed && options.life.isActive();
  function revokeGenerated() {
    try {
      options.revokeProjection();
    } finally {
      retire();
    }
  }
  function generated(records: MutationRecord[]) {
    try {
      for (const record of records)
        for (const node of [...record.addedNodes, ...record.removedNodes])
          options.registerGenerated(node);
    } catch {
      revokeGenerated();
    }
  }
  const generatedObserver = new MutationObserver(generated);
  const flushGenerated = () => generated(generatedObserver.takeRecords());
  function rootPath(node: Node) {
    const result: Node[] = [];
    for (let n: Node | null = node; n && n !== doc; n = topologyParent(n)) {
      if (result.length >= 160) return [];
      result.push(n);
    }
    return result;
  }
  function ownRoot(node: Node, revokeOnFailure = true) {
    try {
      options.registerGenerated(node);
      generatedObserver.observe(node, { subtree: true, childList: true });
      ownedRoots.set(node, { path: rootPath(node) });
    } catch {
      if (revokeOnFailure) revokeGenerated();
      fail();
    }
  }
  function captureControl(node: Node, host: Node, snapshot: Snapshot): ControlRoot {
    const path = rootPath(node);
    if (!path.includes(host) || owner(host) !== doc || connected(host) !== true) return fail();
    const topology: ControlRoot['topology'] = new Map();
    const queue = [host];
    for (let index = 0; index < queue.length; index++) {
      if (queue.length > 20000) return fail();
      const current = queue[index];
      if (topology.has(current)) return fail();
      const childNodes = Array.from(children(current) as NodeList),
        shadow = readShadow(current);
      topology.set(current, {
        parent: topologyParent(current),
        text: value(current) as string | null,
        children: childNodes,
        shadow,
      });
      queue.push(...childNodes, ...(shadow ? [shadow] : []));
    }
    // Document subtree observation never crosses a shadow boundary. Register each captured
    // node with the same observer, including detached targets, so an ABA remains observable.
    for (const current of topology.keys()) {
      if (observed.has(current)) continue;
      if (++observedCount > 20000) return fail();
      observed.add(current);
      observer.observe(current, { childList: true, characterData: true });
    }
    return { node, host, path, snapshot, topology, stale: false };
  }
  function controlUnchanged(root: ControlRoot, detached: boolean): boolean {
    if (root.stale) return false;
    if (!detached) {
      const path = rootPath(root.node);
      if (path.length !== root.path.length || path.some((node, index) => node !== root.path[index]))
        return false;
    }
    for (const [node, state] of root.topology) {
      const childNodes = Array.from(children(node) as NodeList);
      if (
        owner(node) !== doc ||
        connected(node) !== !detached ||
        topologyParent(node) !== (detached && node === root.host ? null : state.parent) ||
        value(node) !== state.text ||
        readShadow(node) !== state.shadow ||
        childNodes.length !== state.children.length ||
        childNodes.some((child, index) => child !== state.children[index])
      )
        return false;
    }
    return true;
  }
  function retire() {
    epoch++;
    controlActivation = undefined;
    if (pending) pending.stale = true;
    if (current && !current.stale) {
      current.stale = true;
      void options.transport
        .cancel({
          operationId: current.id,
          ...(current.generation === undefined ? {} : { generation: current.generation }),
        })
        .catch(() => {});
    }
  }
  function mutations(records: MutationRecord[]) {
    flushGenerated();
    for (const record of records)
      for (const root of ownedRoots.values())
        if (root.control?.topology.has(record.target)) root.control.stale = true;
    for (const record of records)
      for (const removed of record.removedNodes) {
        for (const [node, root] of ownedRoots)
          if (root.path.includes(removed)) {
            // Native observer targets are weak. Keep provenance observation for roots
            // still held by client callbacks, while releasing our strong ownership.
            ownedRoots.delete(node);
            if (modalRoot === node) modalRoot = undefined;
            if (current?.modal === node) current.modal = undefined;
            retire();
          }
      }
    const snapshots = new Set([pending, current?.snapshot]);
    for (const snapshot of snapshots) {
      if (!snapshot || snapshot.stale) continue;
      for (const record of records) {
        if (record.type === 'characterData' && snapshot.nodes.has(record.target)) {
          snapshot.stale = true;
          break;
        }
        if (
          record.type === 'childList' &&
          (snapshot.regions.has(record.target) ||
            Array.from(record.removedNodes).some((node) => snapshot.nodes.has(node)))
        ) {
          snapshot.stale = true;
          break;
        }
      }
    }
  }
  const observer = new MutationObserver(mutations);
  observer.observe(doc, { subtree: true, childList: true, characterData: true });
  function valid(snapshot: Snapshot) {
    mutations(observer.takeRecords());
    if (!active() || snapshot.stale || snapshot.epoch !== epoch) return false;
    for (const [node, state] of snapshot.nodes) {
      if (
        owner(node) !== doc ||
        connected(node) !== true ||
        topologyParent(node) !== state.parent ||
        value(node) !== state.text
      )
        return false;
      const original = options.inspectOriginal(node);
      if (
        original.excluded ||
        original.replacement ||
        (state.text !== null && original.text !== state.text)
      )
        return false;
    }
    return true;
  }
  function snapshot(): Snapshot | null {
    flushGenerated();
    let focused = (nativeActive ? nativeActive(doc) : doc.activeElement) as Element | null;
    for (let depth = 0; focused?.shadowRoot?.activeElement && depth < 16; depth++)
      focused = focused.shadowRoot.activeElement;
    if (
      focused &&
      (focused.tagName === 'INPUT' ||
        focused.tagName === 'TEXTAREA' ||
        (focused as HTMLElement).isContentEditable)
    )
      return null;
    const selection = (
      nativeSelection ? apply(nativeSelection, doc, []) : doc.getSelection()
    ) as Selection | null;
    if (
      !selection ||
      (nativeCount ? nativeCount(selection) : selection.rangeCount) !== 1 ||
      (nativeCollapsed ? nativeCollapsed(selection) : selection.isCollapsed)
    )
      return null;
    const range = nativeRange
        ? (apply(nativeRange, selection, [0]) as Range)
        : selection.getRangeAt(0),
      text = apply(rangeText, range, []) as string;
    if (!text.trim() || text.length > 32768) return null;
    const result: Snapshot = {
      start: start(range) as Node,
      end: end(range) as Node,
      startOffset: startOffset(range) as number,
      endOffset: endOffset(range) as number,
      text,
      regions: new Set(),
      nodes: new Map(),
      stale: false,
      epoch,
    };
    const queue = [ancestor(range) as Node];
    for (let index = 0; index < queue.length; index++) {
      if (queue.length > 20000) return null;
      const node = queue[index];
      if (!apply(intersects, range, [node])) continue;
      const text = value(node) as string | null,
        original = options.inspectOriginal(node);
      if (original.excluded || original.replacement || (text !== null && original.text !== text))
        return null;
      result.regions.add(node);
      result.nodes.set(node, { parent: topologyParent(node), text });
      queue.push(...Array.from(children(node) as NodeList));
    }
    for (const first of [result.start, result.end]) {
      let node: Node | null = first;
      for (
        let depth = 0;
        node && node !== doc && depth < 160;
        depth++, node = topologyParent(node)
      ) {
        if (owner(node) !== doc || connected(node) !== true) return null;
        result.nodes.set(node, {
          parent: topologyParent(node),
          text: value(node) as string | null,
        });
      }
      if (node !== doc) return null;
    }
    for (const node of result.nodes.keys()) {
      if (!observed.has(node)) {
        if (++observedCount > 20000) return null;
        observed.add(node);
        observer.observe(node, { childList: true, characterData: true });
      }
    }
    return result;
  }
  const same = (a: Snapshot, b: Snapshot) =>
    a.start === b.start &&
    a.end === b.end &&
    a.startOffset === b.startOffset &&
    a.endOffset === b.endOffset &&
    a.text === b.text;
  function event(event: Event) {
    if (!active()) return;
    if (event.type === 'pagehide') {
      retire();
      return;
    }
    const path = apply(Event.prototype.composedPath, event, []) as EventTarget[];
    const modal = path.map((node) => modals.get(node as Node)).find(Boolean);
    if (!options.isTrustedInput(event)) {
      if (modal) {
        event.stopImmediatePropagation();
        event.preventDefault();
      }
      return;
    }
    if (modal) {
      if (event.type === 'click' && current === modal && !modal.stale) {
        activation = modal;
        setTimeout(() => {
          if (activation === modal) activation = undefined;
        }, 0);
      }
      return;
    }
    if (path.some((node) => controls.has(node as Node))) {
      allowCollapse = true;
      return;
    }
    if (event.type === 'selectionchange') {
      const next = snapshot();
      if (!next && !allowCollapse) {
        retire();
        return;
      }
      if (next && pending && !same(next, pending)) retire();
      return;
    }
    if (!['mouseup', 'keyup', 'mousedown'].includes(event.type)) return;
    allowCollapse = false;
    retire();
    pending = snapshot() ?? undefined;
    if (pending) eventSnapshots.set(event, pending);
  }
  const names = [
    'mouseup',
    'keyup',
    'keydown',
    'click',
    'change',
    'input',
    'mouseover',
    'pointerdown',
    'mousedown',
    'selectionchange',
    'pagehide',
  ];
  for (const name of names) doc.addEventListener(name, event, true);
  function checked(context: object) {
    const ticket = owners.get(context);
    if (!ticket || ticket.stale || current !== ticket || !valid(ticket.snapshot)) return fail();
    return ticket;
  }
  function dispose() {
    if (disposed) return;
    retire();
    disposed = true;
    observer.disconnect();
    flushGenerated();
    generatedObserver.disconnect();
    ownedRoots.clear();
    listeners.clear();
    for (const name of names) doc.removeEventListener(name, event, true);
  }
  options.life.own?.(dispose);
  return Object.freeze({
    bindModal(context: object, node: Node | null) {
      if (!node) return fail();
      const ticket = checked(context);
      ownRoot(node);
      ticket.modal = node;
      modalRoot = node;
      modals.set(node, ticket);
    },
    trusted(event: Event) {
      return active() && options.isTrustedInput(event);
    },
    intent(event: Event, selection: { text: string; range?: Range | null }): boolean {
      const captured = eventSnapshots.get(event);
      if (
        !captured ||
        !valid(captured) ||
        !selection.range ||
        selection.text !== captured.text ||
        start(selection.range) !== captured.start ||
        end(selection.range) !== captured.end ||
        startOffset(selection.range) !== captured.startOffset ||
        endOffset(selection.range) !== captured.endOffset
      )
        return false;
      selections.set(selection, captured);
      permits.add(captured);
      return true;
    },
    action(context: object): boolean {
      const ticket = owners.get(context);
      if (!ticket || activation !== ticket || !this.check(context)) return false;
      activation = undefined;
      return true;
    },
    claim(selection: { text: string; range?: Range | null }): boolean {
      if (selections.has(selection)) return valid(selections.get(selection)!);
      if (!pending || !valid(pending) || selection.text !== pending.text || !selection.range)
        return false;
      if (
        start(selection.range) !== pending.start ||
        end(selection.range) !== pending.end ||
        startOffset(selection.range) !== pending.startOffset ||
        endOffset(selection.range) !== pending.endOffset
      )
        return false;
      selections.set(selection, pending);
      return true;
    },
    bindControl(selection: object, node: Node, host: Node = node) {
      try {
        const snapshot = selections.get(selection);
        if (!snapshot || !valid(snapshot)) return fail();
        const root = captureControl(node, host, snapshot);
        ownRoot(node, false);
        const owned = ownedRoots.get(node);
        if (!owned) return fail();
        owned.control = root;
        controls.set(node, snapshot);
        controlRoots.set(selection, root);
      } catch {
        // The original control already exists. Registration failure cannot leave it readable
        // as source, including capture/observer budget failures before ownRoot() is reached.
        try {
          revokeGenerated();
        } finally {
          fail();
        }
      }
    },
    control(event: Event, selection: object): boolean {
      controlActivation = undefined;
      const snapshot = selections.get(selection);
      if (!snapshot || !valid(snapshot) || !options.isTrustedInput(event)) return false;
      const allowed = (apply(Event.prototype.composedPath, event, []) as Node[]).some(
        (node) => controls.get(node) === snapshot,
      );
      if (allowed) {
        permits.add(snapshot);
        const root = controlRoots.get(selection);
        if (root && root.snapshot === snapshot && controlUnchanged(root, false)) {
          const activation = { selection, root };
          controlActivation = activation;
          void Promise.resolve().then(() => {
            if (controlActivation === activation) controlActivation = undefined;
          });
        }
      }
      return allowed;
    },
    retireIcon(selection: object, close: () => void): boolean {
      const activation = controlActivation,
        root = controlRoots.get(selection);
      controlActivation = undefined;
      if (
        !activation ||
        activation.selection !== selection ||
        activation.root !== root ||
        !root ||
        !permits.has(root.snapshot) ||
        !valid(root.snapshot) ||
        !controlUnchanged(root, false)
      )
        return false;
      const originalParent = parent(root.host) as Node | null;
      try {
        const result: unknown = close();
        const records = observer.takeRecords();
        const removed = records[0];
        // Only the original synchronous w1() removal of this exact registered host is exempt.
        // Observe retained detached roots as before; every other topology/mutation still retires.
        if (
          result !== undefined ||
          records.length !== 1 ||
          removed.type !== 'childList' ||
          removed.target !== originalParent ||
          removed.addedNodes.length !== 0 ||
          removed.removedNodes.length !== 1 ||
          removed.removedNodes[0] !== root.host ||
          !controlUnchanged(root, true)
        ) {
          mutations(records);
          retire();
          return false;
        }
        ownedRoots.delete(root.node);
        controls.delete(root.node);
        controlRoots.delete(selection);
        return valid(root.snapshot);
      } catch {
        retire();
        return false;
      }
    },
    async open(
      selection: { text: string; range?: Range | null },
      context: { targetLanguage: string },
    ): Promise<object> {
      if (!this.claim(selection)) return fail();
      const selected = selections.get(selection)!;
      if (opened.has(selected) && !permits.has(selected)) return fail();
      opened.add(selected);
      permits.delete(selected);
      if (current && !current.stale) {
        current.stale = true;
        void options.transport
          .cancel({ operationId: current.id, generation: current.generation })
          .catch(() => {});
      }
      const ticket: Ticket = {
        id: 'selection-' + ++serial,
        snapshot: selected,
        stale: false,
        target: context.targetLanguage,
        selection,
      };
      current = ticket;
      const clone = { ...context };
      owners.set(clone, ticket);
      ticket.ready = options.transport
        .begin({
          operationId: ticket.id,
          purpose: 'selection',
          requestedTargetLanguage: context.targetLanguage,
        })
        .then(async (grant) => {
          if (
            grant.operationId !== ticket.id ||
            !Number.isSafeInteger(grant.generation) ||
            grant.generation < 1 ||
            !['google', 'bing', 'aibrowse-model'].includes(grant.service) ||
            grant.targetLanguages.length !== 1 ||
            !grant.targetLanguages.includes(context.targetLanguage)
          )
            return fail();
          ticket.generation = grant.generation;
          ticket.service = grant.service;
          if (!this.check(clone)) {
            await options.transport.cancel({
              operationId: ticket.id,
              generation: grant.generation,
            });
            return fail();
          }
        });
      await ticket.ready;
      checked(clone);
      return clone;
    },
    async switchService(context: object, service: string): Promise<object> {
      const ticket = checked(context);
      if (
        !this.action(context) ||
        ticket.generation === undefined ||
        !options.transport.commitService
      )
        return fail();
      const canonical = service === 'custom1' ? 'aibrowse-model' : service;
      if (canonical !== 'google' && canonical !== 'bing' && canonical !== 'aibrowse-model')
        return fail();
      const result = await options.transport.commitService({
        operationId: ticket.id,
        generation: ticket.generation,
        service: canonical,
      });
      checked(context);
      if (
        result.operationId !== ticket.id ||
        result.generation !== ticket.generation ||
        result.service !== canonical
      )
        return fail();
      ticket.stale = true;
      await options.transport.cancel({ operationId: ticket.id, generation: ticket.generation });
      if (!valid(ticket.snapshot)) return fail();
      permits.add(ticket.snapshot);
      const next = await this.open(ticket.selection, {
        ...(context as { targetLanguage: string }),
      });
      if (ticket.modal) this.bindModal(next, ticket.modal);
      return next;
    },
    check(context: object) {
      try {
        checked(context);
        return true;
      } catch {
        return false;
      }
    },
    has(context: object) {
      return owners.has(context);
    },
    owned<T extends object>(context: object, target: T): T {
      owners.set(target, checked(context));
      return target;
    },
    service(context: object): string {
      const ticket = checked(context);
      return ticket.service === 'aibrowse-model' ? 'custom1' : (ticket.service ?? fail());
    },
    async fetch(context: object, request: unknown): Promise<unknown> {
      const ticket = checked(context);
      await ticket.ready;
      checked(context);
      if (ticket.generation === undefined) return fail();
      const reply = await options.transport.fetch({
        operationId: ticket.id,
        generation: ticket.generation,
        request,
      });
      checked(context);
      return reply;
    },
    subscribe(listener: (event: { detail: unknown }) => void) {
      const wrapped = (detail: unknown) => listener({ detail });
      listeners.add(wrapped);
      return () => listeners.delete(wrapped);
    },
    publish(context: object, detail: unknown) {
      checked(context);
      if (modalRoot) this.bindModal(context, modalRoot);
      for (const listener of listeners) listener(detail);
    },
    retire,
    dispose,
    flushGenerated,
  });
}
