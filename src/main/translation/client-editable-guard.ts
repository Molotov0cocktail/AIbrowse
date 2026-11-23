import type { ClientInputTransport } from './client-input-guard';

/** Private editable ownership. DOM, original nodes and receipts never cross the transport. */
export function createClientEditableGuard(options: {
  document: Document;
  life: { isActive(): boolean; own?(dispose: () => void): void };
  isTrustedInput(event: unknown): boolean;
  transport: ClientInputTransport;
  markEditing(root: Node): void;
}) {
  type Bounds = { start: Node; startOffset: number; end: Node; endOffset: number };
  type NodeState = {
    node: Node;
    parent: Node | null;
    children: Node[];
    text: string | null;
    attributes: string[];
  };
  type State = {
    root: HTMLElement;
    nodes: NodeState[];
    topology: Node[];
    bounds: Bounds | null;
    stale: boolean;
  };
  type Receipt = {
    original: State;
    written: State;
    detached: NodeState[];
    range: Bounds;
    originalRange: Bounds;
    hosts: Set<Element>;
    controls: Set<Element>;
    stale: boolean;
    armed: boolean;
  };
  type Ticket = {
    id: string;
    state: State;
    receipt?: Receipt;
    cancelled: boolean;
    generation?: number;
    target?: string;
    fallback?: string;
    ready?: Promise<void>;
  };
  const doc = options.document,
    apply = Reflect.apply;
  const getter = (prototype: object, key: string) => {
    for (
      let current: object | null = prototype;
      current;
      current = Object.getPrototypeOf(current) as object | null
    ) {
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (descriptor?.get) return (node: object): unknown => apply(descriptor.get!, node, []);
    }
    throw Error('富文本原生环境不兼容');
  };
  const parent = getter(Node.prototype, 'parentNode'),
    children = getter(Node.prototype, 'childNodes'),
    value = getter(Node.prototype, 'nodeValue'),
    connected = getter(Node.prototype, 'isConnected'),
    owner = getter(Node.prototype, 'ownerDocument');
  const start = getter(Range.prototype, 'startContainer'),
    end = getter(Range.prototype, 'endContainer'),
    startOffset = getter(Range.prototype, 'startOffset'),
    endOffset = getter(Range.prototype, 'endOffset');
  const activeElement = getter(Document.prototype, 'activeElement'),
    shadowActive = getter(ShadowRoot.prototype, 'activeElement'),
    shadowHost = getter(ShadowRoot.prototype, 'host');
  const nativeEditable = getter(HTMLElement.prototype, 'isContentEditable');
  const cloneNode = Node.prototype.cloneNode,
    removeChild = Node.prototype.removeChild,
    appendChild = Node.prototype.appendChild,
    insertBefore = Node.prototype.insertBefore;
  const setValue = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeValue')!.set!;
  const setStart = Range.prototype.setStart,
    setEnd = Range.prototype.setEnd,
    deleteContents = Range.prototype.deleteContents,
    insertNode = Range.prototype.insertNode;
  const createRange = Document.prototype.createRange,
    getSelection = Document.prototype.getSelection,
    selectRange = Selection.prototype.addRange,
    removeRanges = Selection.prototype.removeAllRanges;
  const getRange = Selection.prototype.getRangeAt,
    rangeCount = getter(Selection.prototype, 'rangeCount');
  const dispatch = EventTarget.prototype.dispatchEvent,
    focus = HTMLElement.prototype.focus,
    composedPath = Event.prototype.composedPath;
  const getAttributeNames = Element.prototype.getAttributeNames,
    getAttribute = Element.prototype.getAttribute;
  const allowed = new Set([
    'DIV',
    'P',
    'SPAN',
    'B',
    'I',
    'U',
    'EM',
    'STRONG',
    'S',
    'STRIKE',
    'SMALL',
    'MARK',
    'SUB',
    'SUP',
    'CODE',
    'BR',
    'A',
    'BLOCKQUOTE',
    'PRE',
  ]);
  const owners = new WeakMap<object, Ticket>(),
    captures = new WeakMap<object, { state: State; version: number; used: boolean }>(),
    eventOwners = new WeakMap<Event, object>();
  const tickets = new Set<Ticket>(),
    states = new Set<State>(),
    observed = new WeakSet<Node>(),
    ownEvents = new WeakSet<Event>(),
    composing = new WeakSet<Node>(),
    handledEvents = new WeakSet<Event>(),
    shadowEventRoots = new Set<ShadowRoot>();
  const versions = new WeakMap<Node, number>(),
    receiptOwners = new WeakMap<object, Receipt>();
  let lastReceipt: Receipt | undefined,
    serial = 0,
    observedCount = 0,
    disposed = false;
  const fail = (): never => {
    throw Error('富文本输入操作或结构收据已失效');
  };
  const active = () => !disposed && options.life.isActive();
  const list = (node: Node) => Array.from(children(node) as NodeList);
  const attrs = (node: Node): string[] =>
    node instanceof Element
      ? (apply(getAttributeNames, node, []) as string[])
          .sort()
          .flatMap((name) => [name, apply(getAttribute, node, [name]) as string])
      : [];
  const topologyParent = (node: Node): Node | null =>
    (parent(node) as Node | null) ||
    (node instanceof ShadowRoot ? (shadowHost(node) as Node) : null);
  const activeLeaf = (): Element | null => {
    let node = activeElement(doc) as Element | null;
    for (let depth = 0; node?.shadowRoot && depth < 16; depth++) {
      const next = shadowActive(node.shadowRoot) as Element | null;
      if (!next) break;
      node = next;
    }
    return node;
  };
  const bounds = (): Bounds | null => {
    const selection = apply(getSelection, doc, []) as Selection | null;
    if (!selection || rangeCount(selection) !== 1) return null;
    const range = apply(getRange, selection, [0]) as Range;
    return {
      start: start(range) as Node,
      end: end(range) as Node,
      startOffset: startOffset(range) as number,
      endOffset: endOffset(range) as number,
    };
  };
  const sameBounds = (a: Bounds | null, b: Bounds | null) =>
    a === b ||
    (!!a &&
      !!b &&
      a.start === b.start &&
      a.end === b.end &&
      a.startOffset === b.startOffset &&
      a.endOffset === b.endOffset);
  const inside = (root: Node, node: Node) => {
    for (let current: Node | null = node; current; current = parent(current) as Node | null)
      if (current === root) return true;
    return false;
  };
  const rangeFor = (b: Bounds): Range => {
    const range = apply(createRange, doc, []) as Range;
    apply(setStart, range, [b.start, b.startOffset]);
    apply(setEnd, range, [b.end, b.endOffset]);
    return range;
  };
  const select = (b: Bounds) => {
    const selection = apply(getSelection, doc, []) as Selection | null;
    if (!selection) return fail();
    apply(removeRanges, selection, []);
    apply(selectRange, selection, [rangeFor(b)]);
  };
  function rootOf(element: Element): HTMLElement | null {
    if (
      !(element instanceof HTMLElement) ||
      nativeEditable(element) !== true ||
      owner(element) !== doc ||
      connected(element) !== true
    )
      return null;
    let root = element;
    while (root.parentElement instanceof HTMLElement && nativeEditable(root.parentElement) === true)
      root = root.parentElement;
    return root;
  }
  function nodeState(node: Node): NodeState {
    return {
      node,
      parent: parent(node) as Node | null,
      children: list(node),
      text: value(node) as string | null,
      attributes: attrs(node),
    };
  }
  function tree(root: HTMLElement): NodeState[] {
    const queue: Node[] = [root],
      out: NodeState[] = [];
    let characters = 0;
    for (let index = 0; index < queue.length; index++) {
      if (queue.length > 20000) return fail();
      const node = queue[index];
      if (
        owner(node) !== doc ||
        (node.nodeType !== Node.TEXT_NODE &&
          !(
            node instanceof HTMLElement &&
            allowed.has(node.tagName) &&
            !node.hasAttribute('is') &&
            nativeEditable(node) === true &&
            !node.shadowRoot
          ))
      )
        return fail();
      const state = nodeState(node);
      characters += state.text?.length ?? 0;
      if (characters > 100000) return fail();
      out.push(state);
      queue.push(...state.children);
    }
    return out;
  }
  function observeNode(node: Node) {
    if (observed.has(node)) return;
    if (++observedCount > 40000) return fail();
    observer.observe(node, { childList: true, characterData: true, attributes: true });
    observed.add(node);
  }
  function snapshot(root: HTMLElement, selected = bounds()): State {
    for (const old of states)
      if (old.root === root || old.stale) {
        old.stale = true;
        states.delete(old);
      }
    if (states.size >= 64) return fail();
    const nodes = tree(root),
      topology: Node[] = [];
    for (let node: Node | null = root; node && node !== doc; node = topologyParent(node)) {
      if (topology.length >= 160) return fail();
      if (node instanceof ShadowRoot) {
        if (node.mode !== 'open') return fail();
        if (!shadowEventRoots.has(node)) {
          if (shadowEventRoots.size >= 32) return fail();
          shadowEventRoots.add(node);
          for (const name of events) node.addEventListener(name, handler, true);
        }
      }
      topology.push(node);
    }
    if (topologyParent(topology.at(-1)!) !== doc) return fail();
    if (selected && (!inside(root, selected.start) || !inside(root, selected.end))) selected = null;
    for (const state of nodes) observeNode(state.node);
    for (const node of topology) observeNode(node);
    const state = { root, nodes, topology, bounds: selected, stale: false };
    states.add(state);
    return state;
  }
  const equalNode = (state: NodeState, checkParent = true) =>
    (!checkParent || parent(state.node) === state.parent) &&
    value(state.node) === state.text &&
    JSON.stringify(attrs(state.node)) === JSON.stringify(state.attributes) &&
    list(state.node).length === state.children.length &&
    list(state.node).every((child, index) => child === state.children[index]);
  function revoke(ticket: Ticket) {
    if (ticket.cancelled) return;
    ticket.cancelled = true;
    tickets.delete(ticket);
    void options.transport
      .cancel({
        operationId: ticket.id,
        ...(ticket.generation === undefined ? {} : { generation: ticket.generation }),
      })
      .catch(() => {});
  }
  function mutations(records: MutationRecord[]) {
    for (const state of states) {
      if (state.stale) continue;
      if (
        records.length > 4096 ||
        records.some(
          (record) =>
            state.nodes.some((n) => n.node === record.target) ||
            (state.topology.includes(record.target) && record.type === 'attributes') ||
            Array.from(record.removedNodes).some((node) => state.topology.includes(node)),
        )
      )
        state.stale = true;
    }
    if (
      lastReceipt &&
      (lastReceipt.written.stale ||
        records.some((record) => lastReceipt!.detached.some((n) => n.node === record.target)))
    )
      lastReceipt.stale = true;
    for (const ticket of tickets) if (ticket.state.stale || ticket.receipt?.stale) revoke(ticket);
  }
  const observer = new MutationObserver(mutations);
  const drain = () => mutations(observer.takeRecords());
  const stable = (state: State) =>
    !state.stale &&
    rootOf(state.root) === state.root &&
    state.nodes.every((n) => equalNode(n)) &&
    state.topology.every(
      (node, i) =>
        connected(node) === true && topologyParent(node) === (state.topology[i + 1] ?? doc),
    );
  function inBar(receipt: Receipt, node: Node) {
    return [...receipt.hosts].some((host) => host.isConnected && inside(host, node));
  }
  function current(ticket: Ticket, selection = true) {
    drain();
    const receipt = ticket.receipt,
      focused = activeLeaf();
    return (
      active() &&
      !ticket.cancelled &&
      !composing.has(ticket.state.root) &&
      stable(ticket.state) &&
      (!receipt || (!receipt.stale && receipt.detached.every((n) => equalNode(n)))) &&
      (focused === ticket.state.root ||
        (!!receipt?.armed &&
          !!focused &&
          receipt.controls.has(focused) &&
          inBar(receipt, focused))) &&
      (!selection || !!receipt?.armed || sameBounds(bounds(), ticket.state.bounds))
    );
  }
  function checked(owner: object, selection = true): Ticket {
    const ticket = owners.get(owner);
    if (!ticket || !current(ticket, selection)) {
      if (ticket) revoke(ticket);
      return fail();
    }
    return ticket;
  }
  const route = (event: Event) => apply(composedPath, event, []) as EventTarget[];
  function eligibleEvent(event: Event, element: Element) {
    const root = rootOf(element);
    return root &&
      active() &&
      options.isTrustedInput(event) &&
      !(event as KeyboardEvent).isComposing &&
      (event as KeyboardEvent).keyCode !== 229 &&
      !composing.has(root) &&
      activeLeaf() === root &&
      route(event).includes(root)
      ? root
      : null;
  }
  const handler = (event: Event) => {
    if (ownEvents.has(event) || handledEvents.has(event)) return;
    handledEvents.add(event);
    const path = route(event),
      root = path.find((node) => node instanceof HTMLElement && rootOf(node) === node) as
        HTMLElement | undefined;
    if (event.type === 'pointerdown' && lastReceipt) {
      lastReceipt.armed =
        options.isTrustedInput(event) &&
        path.some(
          (node) => lastReceipt!.controls.has(node as Element) && inBar(lastReceipt!, node as Node),
        );
      if (!lastReceipt.armed) lastReceipt.stale = true;
    }
    if (
      event.type === 'keydown' &&
      (event as KeyboardEvent).key === 'Tab' &&
      lastReceipt &&
      options.isTrustedInput(event) &&
      (path.includes(lastReceipt.written.root) ||
        path.some((node) => lastReceipt!.controls.has(node as Element)))
    )
      lastReceipt.armed = true;
    if (event.type === 'compositionstart' && root) composing.add(root);
    if (event.type === 'compositionend' && root) composing.delete(root);
    if (root && ['input', 'beforeinput', 'compositionstart', 'focusout'].includes(event.type)) {
      versions.set(root, (versions.get(root) ?? 0) + 1);
      if (lastReceipt?.written.root === root && !(event.type === 'focusout' && lastReceipt.armed))
        lastReceipt.stale = true;
      for (const ticket of tickets)
        if (ticket.state.root === root && !(event.type === 'focusout' && ticket.receipt?.armed))
          revoke(ticket);
    }
    if (
      event.type === 'focusin' &&
      lastReceipt &&
      !path.includes(lastReceipt.written.root) &&
      !path.some((node) => lastReceipt!.controls.has(node as Element))
    )
      lastReceipt.stale = true;
  };
  const events = [
    'input',
    'beforeinput',
    'compositionstart',
    'compositionend',
    'pointerdown',
    'keydown',
    'focusin',
    'focusout',
  ];
  const eventRoot = doc.defaultView ?? doc;
  for (const name of events) eventRoot.addEventListener(name, handler, true);
  function newTicket(owner: object, state: State, receipt?: Receipt) {
    if (!active() || serial >= 512 || tickets.size >= 16) return fail();
    for (const ticket of tickets) if (ticket.state.root === state.root) revoke(ticket);
    const ticket: Ticket = { id: 'editable_' + ++serial, state, receipt, cancelled: false };
    owners.set(owner, ticket);
    tickets.add(ticket);
    return ticket;
  }
  function fragment(text: string) {
    const out = doc.createDocumentFragment();
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (i) apply(appendChild, out, [doc.createElement('br')]);
      apply(appendChild, out, [doc.createTextNode(lines[i])]);
    }
    return out;
  }
  function prepareWrite(state: State, selected: Bounds, text: string) {
    // Every newline adds one BR and another Text node; reject before allocating the plan.
    if (text.replace(/\r\n?/g, '\n').split('\n').length * 2 > 20000) return fail();
    const mirror = apply(cloneNode, state.root, [true]) as HTMLElement;
    const mirrors = new Map<Node, Node>(),
      originalByMirror = new Map<Node, Node>();
    const queue: [Node, Node][] = [[state.root, mirror]];
    for (const [original, copy] of queue) {
      mirrors.set(original, copy);
      originalByMirror.set(copy, original);
      const a = list(original),
        b = list(copy);
      if (a.length !== b.length) return fail();
      a.forEach((node, i) => queue.push([node, b[i]]));
    }
    const range = rangeFor({
      ...selected,
      start: mirrors.get(selected.start)!,
      end: mirrors.get(selected.end)!,
    });
    apply(deleteContents, range, []);
    apply(insertNode, range, [fragment(text)]);
    return { mirror, originalByMirror };
  }
  function validatePlan(mirror: Node, origins: Map<Node, Node>): void {
    const queue: Node[] = [mirror];
    let characters = 0,
      additional = 0;
    for (let index = 0; index < queue.length; index++) {
      if (queue.length > 20000) return fail();
      const node = queue[index],
        origin = origins.get(node);
      characters += (value(node) as string | null)?.length ?? 0;
      if (!origin || !observed.has(origin)) additional++;
      if (characters > 100000 || observedCount + additional > 40000) return fail();
      queue.push(...list(node));
    }
  }
  function matchesPlan(
    real: Node,
    mirror: Node,
    origins: Map<Node, Node>,
    before: Set<Node>,
  ): boolean {
    const queue: [Node, Node][] = [[real, mirror]];
    for (let index = 0; index < queue.length; index++) {
      if (queue.length > 20000) return false;
      const [actual, planned] = queue[index],
        origin = origins.get(planned);
      if (
        (origin ? actual !== origin : before.has(actual)) ||
        actual.nodeType !== planned.nodeType ||
        actual.nodeName !== planned.nodeName ||
        value(actual) !== value(planned) ||
        JSON.stringify(attrs(actual)) !== JSON.stringify(attrs(planned))
      )
        return false;
      const a = list(actual),
        b = list(planned);
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) queue.push([a[i], b[i]]);
    }
    return true;
  }
  function beforeCommit(ticket: Ticket, text: string) {
    checkedByTicket(ticket);
    try {
      options.markEditing(ticket.state.root);
    } catch {
      revoke(ticket);
      return fail();
    }
    checkedByTicket(ticket);
    const event = new InputEvent('beforeinput', {
      inputType: 'insertReplacementText',
      data: text,
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    ownEvents.add(event);
    apply(dispatch, ticket.state.root, [event]);
    checkedByTicket(ticket);
    if (event.defaultPrevented) return false;
    return true;
  }
  function checkedByTicket(ticket: Ticket) {
    if (!current(ticket)) {
      revoke(ticket);
      return fail();
    }
  }
  function finishCommit(ticket: Ticket, state: State) {
    ticket.state = state;
    const event = new InputEvent('input', {
      inputType: 'insertReplacementText',
      bubbles: true,
      composed: true,
    });
    ownEvents.add(event);
    apply(dispatch, state.root, [event]);
    checkedByTicket(ticket);
  }
  const api = {
    canCapture(event: Event, element: Element) {
      try {
        return !!eligibleEvent(event, element);
      } catch {
        return false;
      }
    },
    capture(event: Event, ctx: object, element: Element): object | null {
      try {
        const root = eligibleEvent(event, element);
        if (!root || eventOwners.has(event)) return null;
        const copy = { ...ctx },
          state = snapshot(root);
        captures.set(copy, { state, version: versions.get(root) ?? 0, used: false });
        eventOwners.set(event, copy);
        return copy;
      } catch {
        return null;
      }
    },
    captured(owner: object) {
      return captures.has(owner);
    },
    promote(owner: object) {
      try {
        const capture = captures.get(owner);
        if (!capture || capture.used) return false;
        capture.used = true;
        drain();
        if (
          !stable(capture.state) ||
          activeLeaf() !== capture.state.root ||
          !sameBounds(bounds(), capture.state.bounds) ||
          capture.version !== (versions.get(capture.state.root) ?? 0)
        )
          return false;
        if (lastReceipt) lastReceipt.stale = true;
        newTicket(owner, capture.state);
        return true;
      } catch {
        return false;
      }
    },
    begin(event: Event, ctx: object, element: Element): { kind: 'editable'; ctx: object } | null {
      const copy = this.capture(event, ctx, element);
      return copy && this.promote(copy) ? { kind: 'editable', ctx: copy } : null;
    },
    has(owner: object) {
      return owners.has(owner);
    },
    isEditable(owner: object) {
      return owners.has(owner);
    },
    check(owner: object) {
      try {
        checked(owner);
        return true;
      } catch {
        return false;
      }
    },
    require(owner: object) {
      checked(owner);
    },
    element(owner: object) {
      return checked(owner).state.root;
    },
    owned<T extends object>(from: object, to: T): T {
      const ticket = checked(from);
      if (owners.has(to) && owners.get(to) !== ticket) return fail();
      owners.set(to, ticket);
      return to;
    },
    inherit(from: object, to: object) {
      this.owned(from, to);
      return true;
    },
    fallback(owner: object, requested: string) {
      return checked(owner).fallback ?? requested;
    },
    async prepare(owner: object, target: string) {
      const ticket = checked(owner);
      if (ticket.target !== undefined && ticket.target !== target) return fail();
      ticket.target = target;
      ticket.ready ??= options.transport
        .begin({ operationId: ticket.id, purpose: 'input', requestedTargetLanguage: target })
        .then(async (grant) => {
          if (
            grant.operationId !== ticket.id ||
            !Number.isSafeInteger(grant.generation) ||
            grant.generation < 1
          ) {
            revoke(ticket);
            return fail();
          }
          ticket.generation = grant.generation;
          ticket.fallback = grant.targetLanguages.find((code) => code !== target) ?? target;
          if (!current(ticket)) {
            await options.transport.cancel({
              operationId: ticket.id,
              generation: ticket.generation,
            });
            return fail();
          }
        });
      await ticket.ready;
      checked(owner);
    },
    async fetch(owner: object, request: unknown) {
      const ticket = checked(owner);
      if (!ticket.ready) return fail();
      await ticket.ready;
      checked(owner);
      if (ticket.generation === undefined) return fail();
      const result = await options.transport.fetch({
        operationId: ticket.id,
        generation: ticket.generation,
        request,
      });
      checked(owner);
      return result;
    },
    async commitTarget(owner: object, targetLanguage: string) {
      try {
        const ticket = checked(owner);
        if (ticket.generation === undefined || !options.transport.commitTarget) return false;
        const result = await options.transport.commitTarget({
          operationId: ticket.id,
          generation: ticket.generation,
          targetLanguage,
        });
        return (
          current(ticket) &&
          result.operationId === ticket.id &&
          result.generation === ticket.generation &&
          result.targetLanguage === targetLanguage
        );
      } catch {
        return false;
      }
    },
    writeEditable(owner: object, root: Node, text: string, mode: 'whole' | 'selection'): boolean {
      const ticket = checked(owner),
        old = ticket.state,
        receipt = ticket.receipt;
      if (root !== old.root || typeof text !== 'string' || text.length > 100000) return fail();
      const selected =
        receipt?.range ??
        (mode === 'whole'
          ? { start: root, startOffset: 0, end: root, endOffset: list(root).length }
          : old.bounds);
      if (!selected || !inside(root, selected.start) || !inside(root, selected.end)) return fail();
      const plan = prepareWrite(old, selected, text);
      validatePlan(plan.mirror, plan.originalByMirror);
      const target = fragment(text),
        inserted = list(target);
      if (!beforeCommit(ticket, text)) return false;
      const range = rangeFor(selected);
      try {
        apply(deleteContents, range, []);
        apply(insertNode, range, [target]);
        observer.takeRecords();
        if (
          !matchesPlan(
            root,
            plan.mirror,
            plan.originalByMirror,
            new Set(old.nodes.map((n) => n.node)),
          )
        )
          return fail();
        const first = inserted[0],
          last = inserted.at(-1)!;
        const writtenRange = {
          start: parent(first) as Node,
          startOffset: list(parent(first) as Node).indexOf(first),
          end: parent(last) as Node,
          endOffset: list(parent(last) as Node).indexOf(last) + 1,
        };
        select({
          start: writtenRange.end,
          startOffset: writtenRange.endOffset,
          end: writtenRange.end,
          endOffset: writtenRange.endOffset,
        });
        const written = snapshot(old.root);
        old.stale = true;
        states.delete(old);
        const original = receipt?.original ?? old;
        const detached = original.nodes
          .filter((n) => !inside(root, n.node))
          .map((n) => nodeState(n.node));
        const next: Receipt = receipt ?? {
          original,
          written,
          detached,
          range: writtenRange,
          originalRange: selected,
          hosts: new Set(),
          controls: new Set(),
          stale: false,
          armed: false,
        };
        next.written = written;
        next.detached = detached;
        next.range = writtenRange;
        next.armed = false;
        if (lastReceipt && lastReceipt !== next) lastReceipt.stale = true;
        lastReceipt = next;
        ticket.receipt = next;
        receiptOwners.set(owner, next);
        finishCommit(ticket, written);
        return true;
      } catch {
        revoke(ticket);
        if (lastReceipt) lastReceipt.stale = true;
        return false;
      }
    },
    undoEditable(owner: object, root: Node): boolean {
      const ticket = checked(owner),
        receipt = ticket.receipt;
      if (!receipt || root !== ticket.state.root || !receipt.detached.every((n) => equalNode(n)))
        return false;
      if (!beforeCommit(ticket, '')) return false;
      try {
        for (const original of receipt.original.nodes) {
          for (const child of list(original.node))
            if (!original.children.includes(child)) apply(removeChild, original.node, [child]);
          for (let i = 0; i < original.children.length; i++)
            if (list(original.node)[i] !== original.children[i])
              apply(insertBefore, original.node, [
                original.children[i],
                list(original.node)[i] ?? null,
              ]);
          if (value(original.node) !== original.text)
            apply(setValue, original.node, [original.text]);
        }
        observer.takeRecords();
        if (!receipt.original.nodes.every((n) => equalNode(n))) return fail();
        if (receipt.original.bounds) select(receipt.original.bounds);
        const restored = snapshot(ticket.state.root);
        ticket.state.stale = true;
        states.delete(ticket.state);
        receipt.written = restored;
        receipt.detached = [];
        receipt.range = receipt.originalRange;
        receipt.armed = false;
        finishCommit(ticket, restored);
        return true;
      } catch {
        revoke(ticket);
        receipt.stale = true;
        return false;
      }
    },
    remember(owner: object) {
      const ticket = checked(owner);
      if (!ticket.receipt) return;
      receiptOwners.set(owner, ticket.receipt);
    },
    bindBar(owner: object, host: Element, controls: Element[]) {
      const receipt = receiptOwners.get(owner) ?? checked(owner).receipt;
      if (
        !receipt ||
        receipt.stale ||
        host.ownerDocument !== doc ||
        !host.isConnected ||
        controls.length > 140
      )
        return fail();
      for (const old of receipt.hosts) if (!old.isConnected) receipt.hosts.delete(old);
      if (receipt.hosts.size >= 2 && !receipt.hosts.has(host)) return fail();
      receipt.hosts.add(host);
      for (const control of controls) {
        if (control.ownerDocument !== doc || !control.isConnected) return fail();
        receipt.controls.add(control);
      }
      for (const control of receipt.controls)
        if (!control.isConnected) receipt.controls.delete(control);
      if (receipt.controls.size > 140) return fail();
      receiptOwners.set(owner, receipt);
    },
    canExpand(event: Event, owner: object) {
      const receipt = receiptOwners.get(owner);
      try {
        return (
          !!receipt &&
          !receipt.stale &&
          options.isTrustedInput(event) &&
          active() &&
          stable(receipt.written) &&
          receipt.detached.every((n) => equalNode(n)) &&
          (activeLeaf() === receipt.written.root ||
            (receipt.armed && !!activeLeaf() && receipt.controls.has(activeLeaf()!))) &&
          route(event).some(
            (node) => receipt.controls.has(node as Element) && inBar(receipt, node as Node),
          )
        );
      } catch {
        return false;
      }
    },
    control(event: Event, owner: object): object | null {
      try {
        const receipt = receiptOwners.get(owner);
        if (
          !receipt ||
          receipt.stale ||
          eventOwners.has(event) ||
          !options.isTrustedInput(event) ||
          !route(event).some(
            (node) => receipt.controls.has(node as Element) && inBar(receipt, node as Node),
          )
        )
          return null;
        drain();
        if (!stable(receipt.written) || !receipt.detached.every((n) => equalNode(n))) return null;
        const focused = activeLeaf();
        if (
          focused !== receipt.written.root &&
          (!receipt.armed || !focused || !receipt.controls.has(focused))
        )
          return null;
        const copy = { ...owner },
          ticket = newTicket(copy, receipt.written, receipt);
        receiptOwners.set(copy, receipt);
        eventOwners.set(event, copy);
        apply(focus, receipt.written.root, []);
        if (!current(ticket, false)) {
          revoke(ticket);
          return null;
        }
        select(receipt.written.bounds!);
        // The control may move focus, but it cannot waive subsequent range revalidation.
        receipt.armed = false;
        if (!current(ticket)) {
          revoke(ticket);
          return null;
        }
        return copy;
      } catch {
        return null;
      }
    },
    cancel(owner: object) {
      const ticket = owners.get(owner);
      if (ticket) revoke(ticket);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const ticket of tickets) revoke(ticket);
      observer.disconnect();
      states.clear();
      if (lastReceipt) lastReceipt.stale = true;
      lastReceipt = undefined;
      for (const name of events) eventRoot.removeEventListener(name, handler, true);
      for (const root of shadowEventRoots)
        for (const name of events) root.removeEventListener(name, handler, true);
      shadowEventRoots.clear();
    },
  };
  options.life.own?.(() => api.dispose());
  return Object.freeze(api);
}

export type ClientEditableGuard = ReturnType<typeof createClientEditableGuard>;
