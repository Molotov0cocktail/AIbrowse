export interface ClientHoverTransport {
  begin(input: {
    operationId: string;
    purpose: 'hover';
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

/** Private isolated-world identity. Public DOM attributes never grant an operation. */
export function createClientHoverGuard(options: {
  document: Document;
  life: { isActive(): boolean; own?(dispose: () => void): void };
  isTrustedInput(event: unknown): boolean;
  transport: ClientHoverTransport;
  inspectOriginal(node: Node): { excluded: boolean; text: string | null; replacement: boolean };
  inspectDetachedOriginal?(node: Node, expectedText: string): Node | null;
  ownsRenderedText?(node: Node, original: string): boolean;
}) {
  type Capture = {
    target: Node;
    path: Node[];
    epoch: number;
    at: number;
    sequence: number;
    x: number;
    y: number;
  };
  type Ticket = {
    id: string;
    capture: Capture;
    element: Element;
    path: Node[];
    texts: Map<Node, string>;
    targets: Map<Node, Node[]>;
    loading: Set<Node>;
    stale: boolean;
    generation?: number;
    ready?: Promise<void>;
    target?: string;
  };
  const doc = options.document;
  const owners = new WeakMap<object, Ticket>();
  const captures = new WeakMap<object, Capture>();
  const events = new WeakMap<object, Capture>();
  const consumed = new WeakSet<object>();
  let epoch = 0,
    serial = 0,
    eventSequence = 0,
    committedSequence = 0,
    disposed = false;
  let current: Ticket | undefined;
  let lastCapture: Capture | undefined;
  let pointerTarget: Node | undefined;
  let pointerPoint: { x: number; y: number } | undefined;
  let lastTarget: EventTarget | null = null,
    lastX = 0,
    lastY = 0;
  const apply = Reflect.apply;
  const removeChild = Node.prototype.removeChild;
  const getter = (key: string) => {
    const get = Object.getOwnPropertyDescriptor(Node.prototype, key)?.get;
    if (!get) throw Error('悬停节点环境不兼容');
    return (node: Node): unknown => apply(get, node, []);
  };
  const parent = getter('parentNode'),
    owner = getter('ownerDocument'),
    connected = getter('isConnected');
  const value = getter('nodeValue'),
    children = getter('childNodes'),
    kind = getter('nodeType');
  const active = () => !disposed && options.life.isActive();
  const fail = (): never => {
    throw Error('悬停翻译操作已失效');
  };
  function path(node: Node): Node[] {
    const out: Node[] = [];
    for (let n: Node | null = node; n && out.length < 160; n = parent(n) as Node | null) {
      out.push(n);
      if (n === doc) return out;
    }
    return [];
  }
  function revoke(ticket: Ticket | undefined) {
    if (ticket && !ticket.stale) {
      ticket.stale = true;
      for (const node of ticket.loading) {
        try {
          const container = parent(node) as Node | null;
          if (container && owner(node) === doc) apply(removeChild, container, [node]);
        } catch {
          /* The page may already have removed this exact generated node. */
        }
      }
      ticket.loading.clear();
      void options.transport
        .cancel({
          operationId: ticket.id,
          ...(ticket.generation === undefined ? {} : { generation: ticket.generation }),
        })
        .catch(() => {});
    }
  }
  function retire() {
    epoch++;
    revoke(current);
  }
  function mutations(records: MutationRecord[]) {
    if (lastCapture && (!current || current.stale))
      for (const record of records)
        for (const removed of record.removedNodes) {
          if (lastCapture.path.includes(removed)) {
            retire();
            lastCapture = undefined;
            return;
          }
        }
    if (!current || current.stale) return;
    if (records.length > 2048) {
      retire();
      return;
    }
    for (const record of records) {
      if (record.type === 'characterData' && current.texts.has(record.target)) {
        const expected = current.texts.get(record.target)!;
        const projected = options.inspectOriginal(record.target);
        // Only the ledger's exact private write record can distinguish renderer writes from ABA.
        if (
          options.ownsRenderedText?.(record.target, expected) !== true ||
          projected.excluded ||
          projected.replacement ||
          projected.text !== expected
        ) {
          retire();
          return;
        }
      }
      if (record.type === 'childList') {
        for (const added of record.addedNodes) {
          if (
            path(record.target).includes(current.element) &&
            !options.inspectOriginal(added).excluded
          ) {
            retire();
            return;
          }
        }
        for (const removed of record.removedNodes) {
          for (const targetPath of current.targets.values())
            if (targetPath.includes(removed)) {
              retire();
              return;
            }
          if (current.path.includes(removed)) {
            retire();
            return;
          }
          for (const [text, expected] of current.texts)
            if (text === removed || path(text).includes(removed)) {
              const target = options.inspectDetachedOriginal?.(text, expected);
              if (!target) {
                retire();
                return;
              }
              current.targets.set(target, path(target));
            }
        }
      }
    }
  }
  const observer = new MutationObserver(mutations);
  observer.observe(doc, { subtree: true, childList: true, characterData: true });
  const drain = () => mutations(observer.takeRecords());
  function samePath(node: Node, expected: Node[]) {
    const now = path(node);
    return now.length === expected.length && now.every((part, index) => part === expected[index]);
  }
  function valid(ticket: Ticket): boolean {
    drain();
    if (
      !active() ||
      current !== ticket ||
      ticket.stale ||
      ticket.capture.epoch !== epoch ||
      Date.now() - ticket.capture.at > 30000 ||
      owner(ticket.element) !== doc ||
      connected(ticket.element) !== true ||
      !samePath(ticket.element, ticket.path)
    )
      return false;
    for (const [node, text] of ticket.texts) {
      const original = options.inspectOriginal(node);
      if (original.excluded || original.replacement || original.text !== text) return false;
      if (connected(node) !== true) {
        const target = options.inspectDetachedOriginal?.(node, text);
        if (!target || connected(target) !== true || owner(target) !== doc) return false;
        const prior = ticket.targets.get(target);
        if (prior && !samePath(target, prior)) return false;
        ticket.targets.set(target, path(target));
      }
    }
    for (const [target, targetPath] of ticket.targets)
      if (!samePath(target, targetPath)) return false;
    return true;
  }
  function checked(context: object): Ticket {
    const ticket = owners.get(context);
    if (!ticket || !valid(ticket)) return fail();
    return ticket;
  }
  function observe(event: Event) {
    if (!active() || !options.isTrustedInput(event)) return;
    if (event.type === 'blur' || event.type === 'pagehide') {
      retire();
      return;
    }
    const target = event.target;
    if (!(target instanceof Node) || owner(target) !== doc || connected(target) !== true) return;
    const mouse = event as MouseEvent;
    if (
      event.type !== 'mousemove' ||
      target !== lastTarget ||
      Math.abs(mouse.clientX - lastX) + Math.abs(mouse.clientY - lastY) > 3
    )
      retire();
    if (event.type === 'mousemove' || event.type === 'mousedown') {
      // Keyboard events have no pointer coordinates and may target a different focused node.
      // Keep the movement baseline tied to the last actual pointer event.
      lastTarget = target;
      lastX = mouse.clientX;
      lastY = mouse.clientY;
      if (!Number.isFinite(mouse.clientX) || !Number.isFinite(mouse.clientY)) {
        pointerTarget = undefined;
        pointerPoint = undefined;
        return;
      }
      pointerTarget = target;
      pointerPoint = { x: mouse.clientX, y: mouse.clientY };
    }
    const selectedTarget =
      event.type === 'keydown' || event.type === 'keyup' ? pointerTarget : target;
    if (
      !selectedTarget ||
      !pointerPoint ||
      owner(selectedTarget) !== doc ||
      connected(selectedTarget) !== true
    )
      return;
    const route = path(selectedTarget);
    if (!route.length) return;
    if (eventSequence >= Number.MAX_SAFE_INTEGER) {
      dispose();
      return;
    }
    lastCapture = {
      target: selectedTarget,
      path: route,
      epoch,
      at: Date.now(),
      sequence: ++eventSequence,
      x: pointerPoint.x,
      y: pointerPoint.y,
    };
    events.set(event, lastCapture);
  }
  const names = ['mousemove', 'mousedown', 'keydown', 'keyup', 'blur', 'pagehide'];
  for (const name of names) doc.addEventListener(name, observe, true);
  function dispose() {
    if (disposed) return;
    retire();
    disposed = true;
    observer.disconnect();
    for (const name of names) doc.removeEventListener(name, observe, true);
  }
  options.life.own?.(dispose);
  return Object.freeze({
    trusted(event: Event): boolean {
      const capture = events.get(event);
      return active() && options.isTrustedInput(event) && !!capture && capture.epoch === epoch;
    },
    admit(context: object): boolean {
      drain();
      const ticket = owners.get(context);
      if (ticket) return valid(ticket);
      const capture = captures.get(context);
      return (
        !!capture &&
        active() &&
        capture.epoch === epoch &&
        capture.sequence > committedSequence &&
        Date.now() - capture.at <= 30000 &&
        samePath(capture.target, capture.path)
      );
    },
    point(context: object): { x: number; y: number } | null {
      if (!this.admit(context)) return null;
      const capture = owners.get(context)?.capture ?? captures.get(context);
      return capture ? { x: capture.x, y: capture.y } : null;
    },
    capture(event: Event, context: object): object | null {
      drain();
      const capture = events.get(event);
      if (
        !capture ||
        consumed.has(event) ||
        !active() ||
        !options.isTrustedInput(event) ||
        capture.epoch !== epoch ||
        capture.sequence <= committedSequence ||
        !samePath(capture.target, capture.path)
      )
        return null;
      consumed.add(event);
      const result = { ...context };
      captures.set(result, capture);
      return result;
    },
    begin(context: object, element: Element): object | null {
      if (owners.has(context)) return this.check(context) ? context : null;
      const capture = captures.get(context);
      drain();
      if (
        !capture ||
        !active() ||
        capture.epoch !== epoch ||
        capture.sequence <= committedSequence ||
        Date.now() - capture.at > 30000 ||
        owner(element) !== doc ||
        connected(element) !== true ||
        !capture.path.includes(element) ||
        !samePath(capture.target, capture.path)
      )
        return null;
      const texts = new Map<Node, string>();
      const pending: Node[] = [element];
      for (let i = 0; i < pending.length; i++) {
        if (pending.length > 20000) return null;
        const node = pending[i],
          original = options.inspectOriginal(node);
        if (original.excluded || original.replacement) return null;
        if (kind(node) === 3) {
          const text = value(node) as string;
          if (text !== original.text) return null;
          texts.set(node, text);
        }
        pending.push(...Array.from(children(node) as NodeList));
      }
      if (!texts.size) return null;
      captures.delete(context);
      const result = { ...context };
      revoke(current);
      committedSequence = capture.sequence;
      current = {
        id: 'hover-' + ++serial,
        capture,
        element,
        path: path(element),
        texts,
        targets: new Map(),
        loading: new Set(),
        stale: false,
      };
      owners.set(result, current);
      return result;
    },
    check(context: object): boolean {
      const ticket = owners.get(context);
      return !!ticket && valid(ticket);
    },
    require(context: object): void {
      checked(context);
    },
    hasOwner(context: object): boolean {
      return owners.has(context);
    },
    trackLoading(context: object, node: Node): void {
      const ticket = checked(context);
      if (
        owner(node) !== doc ||
        connected(node) ||
        kind(node) !== 1 ||
        ticket.loading.size >= 20000
      )
        return fail();
      ticket.loading.add(node);
    },
    owned<T extends object>(context: object, target: T): T {
      owners.set(target, checked(context));
      return target;
    },
    inherit(context: object, target: object): void {
      owners.set(target, checked(context));
    },
    async prepare(context: object, target: string): Promise<void> {
      const ticket = checked(context);
      if (ticket.target !== undefined && ticket.target !== target) return fail();
      ticket.target = target;
      ticket.ready ??= options.transport
        .begin({ operationId: ticket.id, purpose: 'hover', requestedTargetLanguage: target })
        .then(async (grant) => {
          if (
            grant.operationId !== ticket.id ||
            !Number.isSafeInteger(grant.generation) ||
            grant.generation < 1 ||
            !grant.targetLanguages.includes(target)
          ) {
            retire();
            return fail();
          }
          ticket.generation = grant.generation;
          if (!valid(ticket)) {
            await options.transport.cancel({
              operationId: ticket.id,
              generation: grant.generation,
            });
            return fail();
          }
        });
      await ticket.ready;
      checked(context);
    },
    async fetch(context: object, request: unknown): Promise<unknown> {
      const ticket = checked(context);
      if (!ticket.ready) return fail();
      await ticket.ready;
      checked(context);
      if (ticket.generation === undefined) return fail();
      const result = await options.transport.fetch({
        operationId: ticket.id,
        generation: ticket.generation,
        request,
      });
      checked(context);
      return result;
    },
    retire,
    dispose,
  });
}
