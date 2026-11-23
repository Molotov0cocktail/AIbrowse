import type { ClientEditableGuard } from './client-editable-guard';

export interface ClientInputTransport {
  begin(input: {
    operationId: string;
    purpose: 'input';
    requestedTargetLanguage: string;
  }): Promise<{
    operationId: string;
    generation: number;
    service: string;
    targetLanguages: readonly string[];
  }>;
  fetch(input: { operationId: string; generation: number; request: unknown }): Promise<unknown>;
  cancel(input: { operationId: string; generation?: number }): Promise<boolean>;
  commitTarget?(input: {
    operationId: string;
    generation: number;
    targetLanguage: string;
  }): Promise<{
    operationId: string;
    generation: number;
    targetLanguage: string;
    baseRevision: number;
    previousRevision: number;
    revision: number;
  }>;
}

/** Serialized into the isolated world. Neither tickets nor edit snapshots leave this closure. */
export function createClientInputGuard(options: {
  document: Document;
  life: { isActive(): boolean; own?(dispose: () => void): void };
  isTrustedInput(event: unknown): boolean;
  transport: ClientInputTransport;
  editable?: ClientEditableGuard;
}) {
  type ValueElement = HTMLInputElement | HTMLTextAreaElement;
  type State = {
    value: string;
    start: number | null;
    end: number | null;
    direction: string | null;
  };
  type Ticket = {
    id: string;
    element: ValueElement;
    state: State;
    cancelled: boolean;
    editing: boolean;
    generation?: number;
    target?: string;
    ready?: Promise<void>;
    topology?: Topology;
    receipt?: Receipt;
    fallback?: string;
  };
  type Topology = { nodes: Node[]; stale: boolean };
  type Receipt = {
    ticket: Ticket;
    state: State;
    hosts: Set<Element>;
    controls: Set<Element>;
    stale: boolean;
    armed: boolean;
  };
  const receipts = new WeakMap<object, Receipt>();
  let receipt: Receipt | undefined;
  const owners = new WeakMap<object, Ticket>();
  const eventContexts = new WeakMap<Event, object>();
  const captures = new WeakMap<
    object,
    {
      element: ValueElement;
      state: State;
      eventVersion: number;
      focusVersion: number;
      operationVersion: number;
      consumed: boolean;
      topology?: Topology;
    }
  >();
  const capturedEvents = new WeakMap<Event, object>();
  const eventVersions = new WeakMap<object, number>();
  const operationVersions = new WeakMap<object, number>();
  let focusVersion = 0;
  const tickets = new Set<Ticket>();
  const composing = new WeakSet<object>();
  let serial = 0;
  let disposed = false;
  const doc = options.document;
  const apply = Reflect.apply;
  const descriptor = Object.getOwnPropertyDescriptor;
  const nativeGet = (prototype: object | undefined, key: string) =>
    prototype && descriptor(prototype, key)?.get;
  const documentActive = nativeGet(
    typeof Document === 'undefined' ? undefined : Document.prototype,
    'activeElement',
  );
  const shadowActive = nativeGet(
    typeof ShadowRoot === 'undefined' ? undefined : ShadowRoot.prototype,
    'activeElement',
  );
  const shadowHost = nativeGet(
    typeof ShadowRoot === 'undefined' ? undefined : ShadowRoot.prototype,
    'host',
  );
  const parentNode = nativeGet(
    typeof Node === 'undefined' ? undefined : Node.prototype,
    'parentNode',
  );
  const shadowRoot = nativeGet(
    typeof Element === 'undefined' ? undefined : Element.prototype,
    'shadowRoot',
  );
  const composedPath = typeof Event === 'undefined' ? undefined : Event.prototype.composedPath;
  const topologyStates = new Set<Topology>();
  const elementTopologies = new WeakMap<Element, Topology>();
  const observers = new Map<Node, MutationObserver>();
  const observedEvents = new WeakSet<Event>();
  function activeLeaf(): Element | null {
    let current = documentActive ? apply(documentActive, doc, []) : doc.activeElement;
    for (let depth = 0; current && depth < 16; depth++) {
      const root = shadowRoot && apply(shadowRoot, current, []);
      if (!root) return current;
      const next = shadowActive && apply(shadowActive, root, []);
      if (!next) return current;
      current = next;
    }
    return null;
  }
  function path(event: Event): EventTarget[] {
    const route = composedPath
      ? apply(composedPath, event, [])
      : [event.target].filter((v): v is EventTarget => v !== null);
    return route.length <= 160 ? route : [];
  }
  function atElement(event: Event, element: Element): boolean {
    return !documentActive || path(event).includes(element);
  }
  function mutations(records: MutationRecord[]) {
    let count = 0;
    if (records.length > 2048) {
      for (const state of topologyStates) state.stale = true;
    } else
      for (const record of records)
        for (const removed of record.removedNodes) {
          if (++count > 1024) {
            for (const state of topologyStates) state.stale = true;
            break;
          }
          for (const state of topologyStates) if (state.nodes.includes(removed)) state.stale = true;
        }
    if (receipt?.ticket.topology?.stale) receipt.stale = true;
    for (const ticket of tickets) if (ticket.topology?.stale) revoke(ticket);
  }
  function drain() {
    for (const observer of observers.values()) mutations(observer.takeRecords());
  }
  function topology(element: Element): Topology | undefined {
    if (!parentNode || !documentActive) return undefined;
    drain();
    const old = elementTopologies.get(element);
    if (old && !old.stale && topologyStates.has(old)) return old;
    if (topologyStates.size >= 64) return fail();
    const nodes: Node[] = [];
    let current: Node | null = element;
    while (current && current !== doc && nodes.length < 128) {
      nodes.push(current);
      if (typeof ShadowRoot !== 'undefined' && current instanceof ShadowRoot) {
        if (current.mode !== 'open' || !shadowHost) return fail();
        watch(current);
        current = apply(shadowHost, current, []);
      } else current = apply(parentNode, current, []);
    }
    if (current !== doc) return fail();
    watch(doc);
    const state = { nodes, stale: false };
    topologyStates.add(state);
    elementTopologies.set(element, state);
    return state;
  }
  function watch(root: Node) {
    if (observers.has(root)) return;
    if (observers.size >= 32 || typeof MutationObserver === 'undefined') return fail();
    const observer = new MutationObserver(mutations);
    observer.observe(root, { childList: true, subtree: true });
    observers.set(root, observer);
    if (root !== doc) for (const event of events) root.addEventListener(event, observe, true);
  }
  const inputPrototype = HTMLInputElement.prototype;
  const textareaPrototype = HTMLTextAreaElement.prototype;
  const getters = (prototype: object) => {
    const get = (name: string) => {
      const fn = descriptor(prototype, name)?.get;
      if (!fn) throw Error('输入编辑环境不兼容');
      return (element: object) => apply(fn, element, []);
    };
    return {
      value: get('value'),
      start: get('selectionStart'),
      end: get('selectionEnd'),
      direction: get('selectionDirection'),
    };
  };
  const input = getters(inputPrototype),
    textarea = getters(textareaPrototype);
  const fail = (): never => {
    throw Error('输入翻译操作已失效');
  };
  function read(element: ValueElement): State {
    const get = element instanceof HTMLInputElement ? input : textarea;
    return {
      value: get.value(element),
      start: get.start(element),
      end: get.end(element),
      direction: get.direction(element),
    };
  }
  function eligible(element: Element, focus = true): element is ValueElement {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement))
      return false;
    if (
      element instanceof HTMLInputElement &&
      !['text', 'search', 'url', 'tel'].includes(element.type)
    )
      return false;
    if (
      element.disabled ||
      element.readOnly ||
      /(?:password|one-time-code|cc-|webauthn)/i.test(element.autocomplete)
    )
      return false;
    return (
      element.ownerDocument === doc && element.isConnected && (!focus || activeLeaf() === element)
    );
  }
  function revoke(ticket: Ticket) {
    if (ticket.cancelled) return;
    ticket.cancelled = true;
    tickets.delete(ticket);
    if (ticket.topology && receipt?.ticket.topology !== ticket.topology)
      topologyStates.delete(ticket.topology);
    void options.transport
      .cancel({
        operationId: ticket.id,
        ...(ticket.generation === undefined ? {} : { generation: ticket.generation }),
      })
      .catch(() => {});
  }
  function valid(ticket: Ticket, selection = true): boolean {
    drain();
    if (
      disposed ||
      !options.life.isActive() ||
      ticket.cancelled ||
      ticket.topology?.stale ||
      !eligible(ticket.element, !ticket.receipt) ||
      (ticket.receipt && !receiptFocus(ticket.receipt)) ||
      composing.has(ticket.element)
    )
      return false;
    const now = read(ticket.element),
      old = ticket.state;
    return (
      now.value === old.value &&
      (!selection ||
        (now.start === old.start && now.end === old.end && now.direction === old.direction))
    );
  }
  function checked(owner: object): Ticket {
    const ticket = owners.get(owner);
    if (!ticket || !valid(ticket)) {
      if (ticket) revoke(ticket);
      return fail();
    }
    return ticket;
  }
  function receiptFocus(value: Receipt): boolean {
    if (value.stale || receipt !== value) return false;
    const focused = activeLeaf();
    return (
      focused === value.ticket.element ||
      (value.armed && !!focused && value.controls.has(focused) && inBar(value, focused))
    );
  }
  function inBar(value: Receipt, node: Node): boolean {
    let current: Node | null = node;
    for (let count = 0; current && count < 128; count++) {
      if (value.hosts.has(current as Element)) return current.isConnected;
      if (!parentNode) return false;
      current =
        typeof ShadowRoot !== 'undefined' && current instanceof ShadowRoot && shadowHost
          ? apply(shadowHost, current, [])
          : apply(parentNode, current, []);
    }
    return false;
  }
  function receiptValid(value: Receipt): boolean {
    drain();
    const ticket = value.ticket;
    if (
      disposed ||
      !options.life.isActive() ||
      value.stale ||
      ticket.topology?.stale ||
      !eligible(ticket.element, false) ||
      composing.has(ticket.element) ||
      !receiptFocus(value)
    )
      return false;
    const state = read(ticket.element),
      expected = value.state;
    return (
      state.value === expected.value &&
      state.start === expected.start &&
      state.end === expected.end &&
      state.direction === expected.direction
    );
  }
  const observe = (event: Event) => {
    if (observedEvents.has(event)) return;
    observedEvents.add(event);
    const route = path(event);
    const target =
      route.find(
        (node) => node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement,
      ) ?? event.target;
    if (event.type === 'keydown') {
      if (
        receipt &&
        options.isTrustedInput(event) &&
        (event as KeyboardEvent).key === 'Tab' &&
        (target === receipt.ticket.element ||
          route.some((node) => receipt!.controls.has(node as Element)))
      )
        receipt.armed = true;
      return;
    }
    if (event.type === 'pointerdown' && receipt) {
      receipt.armed =
        options.isTrustedInput(event) &&
        route.some(
          (node) => receipt!.controls.has(node as Element) && inBar(receipt!, node as Node),
        );
      if (!receipt.armed) receipt.stale = true;
      return;
    }
    if (
      event.type === 'focusin' &&
      receipt &&
      target !== receipt.ticket.element &&
      !route.some((node) => receipt!.controls.has(node as Element))
    )
      receipt.stale = true;
    if (event.type === 'focusout') focusVersion++;
    if (target && (options.isTrustedInput(event) || event.type.startsWith('composition')))
      eventVersions.set(target, (eventVersions.get(target) ?? 0) + 1);
    if (event.type === 'compositionstart' && target) composing.add(target);
    if (event.type === 'compositionend' && target) composing.delete(target);
    if (receipt && target === receipt.ticket.element) {
      if (event.type === 'focusout') {
        if (!receipt.armed) receipt.stale = true;
      } else if (
        event.type !== 'focusin' &&
        ![...tickets].some((ticket) => ticket.element === target && ticket.editing) &&
        (options.isTrustedInput(event) || event.type.startsWith('composition'))
      )
        receipt.stale = true;
    }
    for (const ticket of tickets) {
      if (event.type === 'focusout' && target === ticket.element && !ticket.editing) revoke(ticket);
      else if (
        target === ticket.element &&
        (event.type === 'compositionstart' || (!ticket.editing && options.isTrustedInput(event)))
      )
        revoke(ticket);
    }
  };
  const events = [
    'input',
    'beforeinput',
    'compositionstart',
    'compositionend',
    'focusout',
    'focusin',
    'pointerdown',
    'keydown',
  ];
  // Observe before the original window capture listener, so the trigger event does not retire itself.
  const eventRoot = doc.defaultView ?? doc;
  for (const event of events) eventRoot.addEventListener(event, observe, true);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const ticket of tickets) revoke(ticket);
    for (const event of events) eventRoot.removeEventListener(event, observe, true);
    for (const [root, observer] of observers) {
      observer.disconnect();
      if (root !== doc) for (const event of events) root.removeEventListener(event, observe, true);
    }
    observers.clear();
    topologyStates.clear();
    receipt = undefined;
  };
  options.life.own?.(dispose);
  const valueGuard = Object.freeze({
    canCapture(event: Event, element: Element): boolean {
      return (
        !disposed &&
        options.life.isActive() &&
        options.isTrustedInput(event) &&
        atElement(event, element) &&
        !(event as KeyboardEvent).isComposing &&
        (event as KeyboardEvent).keyCode !== 229 &&
        !composing.has(element) &&
        eligible(element)
      );
    },
    capture(event: Event, ctx: object, element: Element): object | null {
      if (
        disposed ||
        !options.life.isActive() ||
        !options.isTrustedInput(event) ||
        !atElement(event, element) ||
        (event as KeyboardEvent).isComposing ||
        (event as KeyboardEvent).keyCode === 229 ||
        composing.has(element) ||
        !eligible(element)
      )
        return null;
      const previous = capturedEvents.get(event);
      if (previous) return previous;
      const copy = { ...ctx };
      captures.set(copy, {
        element,
        state: read(element),
        eventVersion: eventVersions.get(element) ?? 0,
        focusVersion,
        operationVersion: operationVersions.get(element) ?? 0,
        consumed: false,
        topology: topology(element),
      });
      capturedEvents.set(event, copy);
      return copy;
    },
    captured(owner: object): boolean {
      return captures.has(owner);
    },
    promote(owner: object): boolean {
      const capture = captures.get(owner);
      if (!capture || capture.consumed) return false;
      capture.consumed = true;
      drain();
      if (
        disposed ||
        !options.life.isActive() ||
        serial >= 512 ||
        tickets.size >= 32 ||
        capture.topology?.stale ||
        !eligible(capture.element) ||
        composing.has(capture.element) ||
        capture.focusVersion !== focusVersion ||
        capture.operationVersion !== (operationVersions.get(capture.element) ?? 0) ||
        capture.eventVersion !== (eventVersions.get(capture.element) ?? 0)
      )
        return false;
      const current = read(capture.element),
        previous = capture.state;
      if (
        current.value !== previous.value ||
        current.start !== previous.start ||
        current.end !== previous.end ||
        current.direction !== previous.direction
      )
        return false;
      for (const ticket of tickets) if (ticket.element === capture.element) revoke(ticket);
      if (receipt) receipt.stale = true;
      operationVersions.set(capture.element, capture.operationVersion + 1);
      const ticket: Ticket = {
        id: 'input_' + ++serial,
        element: capture.element,
        state: previous,
        cancelled: false,
        editing: false,
        topology: capture.topology,
      };
      owners.set(owner, ticket);
      tickets.add(ticket);
      return true;
    },
    begin(
      event: Event,
      ctx: object,
      element: Element,
    ): { kind: 'value'; ctx: object } | { kind: 'contenteditable-unqualified' } | null {
      if (disposed || !options.life.isActive() || !options.isTrustedInput(event)) return null;
      if (!atElement(event, element)) return null;
      if (
        (event as KeyboardEvent).isComposing ||
        (event as KeyboardEvent).keyCode === 229 ||
        composing.has(element)
      )
        return null;
      if (element instanceof HTMLElement && element.isContentEditable)
        return { kind: 'contenteditable-unqualified' };
      if (capturedEvents.has(event)) return null;
      if (!eligible(element) || serial >= 512 || tickets.size >= 32) return null;
      const existing = eventContexts.get(event);
      if (existing) return valid(owners.get(existing)!) ? { kind: 'value', ctx: existing } : null;
      for (const ticket of tickets) if (ticket.element === element) revoke(ticket);
      if (receipt) receipt.stale = true;
      operationVersions.set(element, (operationVersions.get(element) ?? 0) + 1);
      const copy = { ...ctx };
      const ticket: Ticket = {
        id: 'input_' + ++serial,
        element,
        state: read(element),
        cancelled: false,
        editing: false,
        topology: topology(element),
      };
      owners.set(copy, ticket);
      eventContexts.set(event, copy);
      tickets.add(ticket);
      return { kind: 'value', ctx: copy };
    },
    remember(owner: object): void {
      const ticket = checked(owner);
      if (!receipt || receipt.stale || receipt.ticket.element !== ticket.element) {
        if (receipt) receipt.stale = true;
        receipt = {
          ticket,
          state: read(ticket.element),
          hosts: new Set(),
          controls: new Set(),
          stale: false,
          armed: false,
        };
      } else {
        receipt.ticket = ticket;
        receipt.state = read(ticket.element);
      }
      receipts.set(owner, receipt);
    },
    bindBar(owner: object, host: Element, controls: Element[]): void {
      const value = receipts.get(owner);
      if (
        !value ||
        value !== receipt ||
        value.stale ||
        host.ownerDocument !== doc ||
        !host.isConnected ||
        controls.length > 140
      )
        return fail();
      for (const old of value.hosts) if (!old.isConnected) value.hosts.delete(old);
      if (value.hosts.size >= 2 && !value.hosts.has(host)) return fail();
      value.hosts.add(host);
      for (const control of controls) {
        if (control.ownerDocument !== doc || !control.isConnected) return fail();
        value.controls.add(control);
      }
      for (const control of value.controls)
        if (!control.isConnected) value.controls.delete(control);
      if (value.controls.size > 140) return fail();
    },
    canExpand(event: Event, owner: object): boolean {
      const value = receipts.get(owner);
      return (
        !!value &&
        options.isTrustedInput(event) &&
        receiptValid(value) &&
        path(event).some(
          (node) => value.controls.has(node as Element) && inBar(value, node as Node),
        )
      );
    },
    control(event: Event, owner: object): object | null {
      const value = receipts.get(owner);
      if (
        !value ||
        !options.isTrustedInput(event) ||
        eventContexts.has(event) ||
        !receiptValid(value) ||
        !path(event).some(
          (node) => value.controls.has(node as Element) && inBar(value, node as Node),
        ) ||
        serial >= 512 ||
        tickets.size >= 32
      )
        return null;
      for (const old of tickets) if (old.element === value.ticket.element) revoke(old);
      const ctx = { ...owner };
      const ticket: Ticket = {
        id: 'input_' + ++serial,
        element: value.ticket.element,
        state: read(value.ticket.element),
        topology: value.ticket.topology,
        receipt: value,
        cancelled: false,
        editing: false,
      };
      owners.set(ctx, ticket);
      receipts.set(ctx, value);
      eventContexts.set(event, ctx);
      tickets.add(ticket);
      operationVersions.set(ticket.element, (operationVersions.get(ticket.element) ?? 0) + 1);
      ticket.editing = true;
      try {
        ticket.element.focus();
      } finally {
        ticket.editing = false;
      }
      if (!valid(ticket)) {
        revoke(ticket);
        return null;
      }
      return ctx;
    },
    fallback(owner: object, requested: string): string {
      return checked(owner).fallback ?? requested;
    },
    async commitTarget(owner: object, targetLanguage: string): Promise<boolean> {
      try {
        const ticket = checked(owner);
        if (ticket.generation === undefined || !options.transport.commitTarget) return false;
        const result = await options.transport.commitTarget({
          operationId: ticket.id,
          generation: ticket.generation,
          targetLanguage,
        });
        return (
          valid(ticket) &&
          result.operationId === ticket.id &&
          result.generation === ticket.generation &&
          result.targetLanguage === targetLanguage
        );
      } catch {
        return false;
      }
    },
    inherit(from: object, to: object): boolean {
      const ticket = checked(from);
      const previous = owners.get(to);
      if (previous && previous !== ticket) return fail();
      owners.set(to, ticket);
      return true;
    },
    owned<T extends object>(from: object, to: T): T {
      const ticket = checked(from);
      if (owners.has(to) && owners.get(to) !== ticket) return fail();
      owners.set(to, ticket);
      return to;
    },
    has(owner: object): boolean {
      return owners.has(owner);
    },
    check(owner: object): boolean {
      try {
        checked(owner);
        return true;
      } catch {
        return false;
      }
    },
    require(owner: object): void {
      checked(owner);
    },
    element(owner: object): ValueElement {
      return checked(owner).element;
    },
    async prepare(owner: object, target: string): Promise<void> {
      const ticket = checked(owner);
      if (ticket.target !== undefined && ticket.target !== target) return fail();
      ticket.target = target;
      ticket.ready ??= options.transport
        .begin({ operationId: ticket.id, purpose: 'input', requestedTargetLanguage: target })
        .then(async (reply) => {
          if (
            reply.operationId !== ticket.id ||
            !Number.isSafeInteger(reply.generation) ||
            reply.generation < 1
          ) {
            revoke(ticket);
            return fail();
          }
          ticket.generation = reply.generation;
          ticket.fallback = reply.targetLanguages.find((language) => language !== target) ?? target;
          if (!valid(ticket)) {
            await options.transport.cancel({
              operationId: ticket.id,
              generation: reply.generation,
            });
            return fail();
          }
        });
      await ticket.ready;
      checked(owner);
    },
    async fetch(owner: object, request: unknown): Promise<unknown> {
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
    step<T>(
      owner: object,
      kind: 'observe' | 'select' | 'insert' | 'delete' | 'replace',
      action: () => T,
      text = '',
      selection?: readonly [number, number],
    ): T {
      const ticket = checked(owner),
        before = ticket.state;
      const inserted =
        ticket.element instanceof HTMLTextAreaElement
          ? text.replace(/\r\n?/g, '\n')
          : text.replace(/[\r\n]/g, '');
      const expected =
        kind === 'replace'
          ? inserted
          : kind === 'insert' || kind === 'delete'
            ? before.value.slice(0, before.start ?? 0) +
              (kind === 'insert' ? inserted : '') +
              before.value.slice(before.end ?? 0)
            : before.value;
      ticket.editing = true;
      let result: T;
      try {
        result = action();
      } finally {
        ticket.editing = false;
      }
      drain();
      if (
        ticket.cancelled ||
        disposed ||
        !options.life.isActive() ||
        !eligible(ticket.element) ||
        ticket.topology?.stale ||
        ticket.receipt?.stale ||
        composing.has(ticket.element)
      ) {
        revoke(ticket);
        return fail();
      }
      const after = read(ticket.element);
      if (selection && (after.start !== selection[0] || after.end !== selection[1])) {
        revoke(ticket);
        return fail();
      }
      // Failed native edits may retain their prior value; no unrelated edit becomes the new baseline.
      if (after.value !== expected && after.value !== before.value) {
        revoke(ticket);
        return fail();
      }
      if (
        kind === 'observe' &&
        (after.start !== before.start ||
          after.end !== before.end ||
          after.direction !== before.direction)
      ) {
        revoke(ticket);
        return fail();
      }
      ticket.state = after;
      return result;
    },
    cancel(owner: object): void {
      const ticket = owners.get(owner);
      if (ticket) revoke(ticket);
    },
    dispose,
  });
  const editable = options.editable;
  const editableElement = (element: Element) =>
    element instanceof HTMLElement && element.isContentEditable;
  const routeOwner = (owner: object) => (editable?.has(owner) ? editable : valueGuard);
  return Object.freeze({
    ...valueGuard,
    canCapture(event: Event, element: Element) {
      return editableElement(element)
        ? (editable?.canCapture(event, element) ?? false)
        : valueGuard.canCapture(event, element);
    },
    capture(event: Event, ctx: object, element: Element) {
      return editableElement(element)
        ? (editable?.capture(event, ctx, element) ?? null)
        : valueGuard.capture(event, ctx, element);
    },
    captured(owner: object) {
      return !!editable?.captured(owner) || valueGuard.captured(owner);
    },
    promote(owner: object) {
      return editable?.captured(owner) ? editable.promote(owner) : valueGuard.promote(owner);
    },
    begin(event: Event, ctx: object, element: Element) {
      return editable && editableElement(element)
        ? editable.begin(event, ctx, element)
        : valueGuard.begin(event, ctx, element);
    },
    has(owner: object) {
      return !!editable?.has(owner) || valueGuard.has(owner);
    },
    isEditable(owner: object) {
      return editable?.has(owner) ?? false;
    },
    check(owner: object) {
      return routeOwner(owner).check(owner);
    },
    require(owner: object) {
      routeOwner(owner).require(owner);
    },
    element(owner: object) {
      return routeOwner(owner).element(owner);
    },
    remember(owner: object) {
      routeOwner(owner).remember(owner);
    },
    bindBar(owner: object, host: Element, controls: Element[]) {
      routeOwner(owner).bindBar(owner, host, controls);
    },
    canExpand(event: Event, owner: object) {
      return routeOwner(owner).canExpand(event, owner);
    },
    control(event: Event, owner: object) {
      return routeOwner(owner).control(event, owner);
    },
    fallback(owner: object, requested: string) {
      return routeOwner(owner).fallback(owner, requested);
    },
    commitTarget(owner: object, target: string) {
      return routeOwner(owner).commitTarget(owner, target);
    },
    inherit(from: object, to: object) {
      return routeOwner(from).inherit(from, to);
    },
    owned<T extends object>(from: object, to: T): T {
      return routeOwner(from).owned(from, to);
    },
    prepare(owner: object, target: string) {
      return routeOwner(owner).prepare(owner, target);
    },
    fetch(owner: object, request: unknown) {
      return routeOwner(owner).fetch(owner, request);
    },
    writeEditable(owner: object, root: Node, text: string, mode: 'whole' | 'selection') {
      if (!editable?.has(owner)) return fail();
      return editable.writeEditable(owner, root, text, mode);
    },
    undoEditable(owner: object, root: Node) {
      if (!editable?.has(owner)) return fail();
      return editable.undoEditable(owner, root);
    },
    cancel(owner: object) {
      routeOwner(owner).cancel(owner);
    },
    dispose() {
      valueGuard.dispose();
      editable?.dispose();
    },
  });
}
