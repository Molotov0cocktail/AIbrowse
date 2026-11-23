import { randomUUID } from 'node:crypto';
import type { WebContents, WebFrameMain } from 'electron';

/** Main-process capabilities only; never serialize these bindings into IPC. */
export interface UserDocumentIdentity {
  readonly tabId: string;
  readonly webContentsId: number;
  readonly generation: number;
  readonly navigationSerial: number;
  readonly loadSerial: number;
}
export interface UserDocumentBinding {
  readonly identity: UserDocumentIdentity;
  readonly webContents: WebContents;
  readonly mainFrame: WebFrameMain;
  readonly signal: AbortSignal;
  isCurrent(): boolean;
  release(): void;
}
export interface UserDocumentPort {
  observeUserDocument(tabId: string): UserDocumentBinding | null;
}
export interface DocumentLease {
  readonly id: string;
  readonly identity: UserDocumentIdentity;
  readonly signal: AbortSignal;
}
export type DocumentChallenge = DocumentLease;
interface RecordEntry {
  lease: DocumentLease;
  nonce: string;
  binding: UserDocumentBinding;
  controller: AbortController;
  onAbort: () => void;
}
interface PendingEntry {
  challenge: DocumentChallenge;
  binding: UserDocumentBinding;
  controller: AbortController;
  onAbort: () => void;
  timer: ReturnType<typeof setTimeout>;
  expiresAt: number;
}
let nextId = 0n;
const processId = randomUUID();
const MAX_CAPABILITIES = 64;
const CHALLENGE_TTL = 10000;
const sameIdentity = (a: UserDocumentIdentity, b: UserDocumentIdentity): boolean =>
  a.tabId === b.tabId &&
  a.webContentsId === b.webContentsId &&
  a.generation === b.generation &&
  a.navigationSerial === b.navigationSerial &&
  a.loadSerial === b.loadSerial;

export class DocumentLeases {
  private readonly entries = new Map<string, RecordEntry>();
  private readonly pending = new Map<string, PendingEntry>();
  private enabled = true;
  private disposed = false;
  constructor(private readonly port: UserDocumentPort) {}

  /** Only the trusted main/UI grant path can issue a challenge to a frozen document. */
  prepare(tabId: string): DocumentChallenge | null {
    if (!this.enabled || this.disposed || this.entries.size + this.pending.size >= MAX_CAPABILITIES)
      return null;
    const binding = this.port.observeUserDocument(tabId);
    if (!binding) return null;
    if (binding.signal.aborted || !binding.isCurrent()) {
      binding.release();
      return null;
    }
    const id = `${randomUUID()}:${processId}:${++nextId}`;
    const controller = new AbortController();
    const challenge = Object.freeze({
      id,
      identity: Object.freeze({ ...binding.identity }),
      signal: controller.signal,
    });
    const onAbort = (): void => this.revoke(id);
    const timer = setTimeout(onAbort, CHALLENGE_TTL);
    timer.unref();
    this.pending.set(id, {
      challenge,
      binding,
      controller,
      onAbort,
      timer,
      expiresAt: performance.now() + CHALLENGE_TTL,
    });
    binding.signal.addEventListener('abort', onAbort, { once: true });
    if (binding.signal.aborted) {
      this.revoke(id);
      return null;
    }
    return challenge;
  }

  acquire(
    challengeId: string,
    nonce: string,
    sender: WebContents,
    frame: WebFrameMain,
  ): DocumentLease | null {
    const pending = this.pending.get(challengeId);
    if (!pending || !this.enabled || this.disposed) return null;
    const { binding } = pending;
    if (
      typeof nonce !== 'string' ||
      !/^[a-zA-Z0-9_-]{32,128}$/.test(nonce) ||
      performance.now() >= pending.expiresAt ||
      binding.signal.aborted ||
      !binding.isCurrent() ||
      !sameIdentity(binding.identity, pending.challenge.identity) ||
      binding.webContents !== sender ||
      binding.mainFrame !== frame
    ) {
      this.revoke(challengeId);
      return null;
    }
    // Transfer ownership without releasing the native binding or aborting its signal.
    this.pending.delete(challengeId);
    clearTimeout(pending.timer);
    binding.signal.removeEventListener('abort', pending.onAbort);
    const id = `${processId}:${++nextId}`;
    const lease = Object.freeze({
      id,
      identity: pending.challenge.identity,
      signal: pending.controller.signal,
    });
    const onAbort = (): void => this.revoke(id);
    this.entries.set(id, { lease, nonce, binding, controller: pending.controller, onAbort });
    binding.signal.addEventListener('abort', onAbort, { once: true });
    if (binding.signal.aborted) {
      this.revoke(id);
      return null;
    }
    return lease;
  }

  validate(
    id: string,
    nonce: string,
    sender: WebContents,
    frame: WebFrameMain,
  ): DocumentLease | null {
    const entry = this.entries.get(id);
    if (!entry || !this.enabled || this.disposed) return null;
    if (
      entry.binding.signal.aborted ||
      !entry.binding.isCurrent() ||
      !sameIdentity(entry.binding.identity, entry.lease.identity)
    ) {
      this.revoke(id);
      return null;
    }
    return entry.nonce === nonce &&
      entry.binding.webContents === sender &&
      entry.binding.mainFrame === frame
      ? entry.lease
      : null;
  }

  revoke(id: string): void {
    const pending = this.pending.get(id);
    if (pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.binding.signal.removeEventListener('abort', pending.onAbort);
      pending.binding.release();
      pending.controller.abort();
      return;
    }
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    entry.binding.signal.removeEventListener('abort', entry.onAbort);
    entry.binding.release();
    entry.controller.abort();
  }
  disable(): void {
    this.enabled = false;
    for (const id of this.pending.keys()) this.revoke(id);
    for (const id of this.entries.keys()) this.revoke(id);
  }
  enable(): void {
    if (!this.disposed) this.enabled = true;
  }
  dispose(): void {
    this.disposed = true;
    this.disable();
  }
}
