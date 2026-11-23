import type {
  DocumentLease,
  DocumentLeases,
  UserDocumentBinding,
  UserDocumentIdentity,
  UserDocumentPort,
} from './document-leases';

export const TRANSLATION_WORLD_ID = 2417;
const MAX_PENDING_EXECUTIONS = 8;
let pendingExecutions = 0;

/** This world must be initialized by the host before loading any third-party module. */
function initializeDocumentGuard(): string | null {
  const scope = globalThis as typeof globalThis & {
    __aibrowseTranslationDocumentGuard?: () => string | null;
    __aibrowseReadTrustedSourceProjection?: () => unknown;
  };
  if (scope.__aibrowseTranslationDocumentGuard) return scope.__aibrowseTranslationDocumentGuard();
  const doc = document;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let nonce = '';
  for (let i = 0; i < bytes.length; i++) nonce += bytes[i].toString(16).padStart(2, '0');
  const guard = () => (document === doc ? nonce : null);
  const descriptor = Object.getOwnPropertyDescriptor;
  const readProjection = (): unknown => {
    if (document !== doc) return null;
    const property = descriptor(scope, '__aibrowseReadSourceProjection');
    if (
      !property ||
      property.writable !== false ||
      property.configurable !== false ||
      typeof property.value !== 'function'
    )
      return null;
    return property.value();
  };
  Object.defineProperty(scope, '__aibrowseReadTrustedSourceProjection', {
    value: readProjection,
    writable: false,
    configurable: false,
    enumerable: false,
  });
  Object.defineProperty(scope, '__aibrowseTranslationDocumentGuard', {
    value: guard,
    writable: false,
    configurable: false,
    enumerable: false,
  });
  return guard();
}

export const DOCUMENT_BOOTSTRAP_SCRIPT = `(${initializeDocumentGuard.toString()})()`;
export const DOCUMENT_GUARD_READ_SCRIPT = `typeof globalThis.__aibrowseTranslationDocumentGuard === 'function' ? globalThis.__aibrowseTranslationDocumentGuard() : null`;

/** Main-process result only; do not put the nonce in renderer/shared state. */
export interface BootstrappedDocument {
  readonly lease: DocumentLease;
  readonly nonce: string;
}

const sameIdentity = (a: UserDocumentIdentity, b: UserDocumentIdentity) =>
  a.tabId === b.tabId &&
  a.webContentsId === b.webContentsId &&
  a.generation === b.generation &&
  a.navigationSerial === b.navigationSerial &&
  a.loadSerial === b.loadSerial;

export class DocumentBootstrap {
  private disposed = false;
  private readonly cancel = new Set<() => void>();
  constructor(
    private readonly port: UserDocumentPort,
    private readonly leases: DocumentLeases,
  ) {}

  bootstrap(tabId: string): Promise<BootstrappedDocument | null> {
    if (this.disposed || pendingExecutions >= MAX_PENDING_EXECUTIONS) return Promise.resolve(null);
    let challenge;
    try {
      challenge = this.leases.prepare(tabId);
    } catch {
      return Promise.resolve(null);
    }
    if (!challenge) return Promise.resolve(null);
    let binding: UserDocumentBinding | null = null;
    try {
      binding = this.port.observeUserDocument(tabId);
    } catch {
      /* Fail closed without page error text. */
    }
    if (!binding) {
      this.leases.revoke(challenge.id);
      return Promise.resolve(null);
    }
    const frozenBinding = binding;
    const sender = binding.webContents;
    const frame = binding.mainFrame;
    const identity = Object.freeze({ ...binding.identity });
    const current = () => {
      try {
        return (
          !this.disposed &&
          !challenge.signal.aborted &&
          !frozenBinding.signal.aborted &&
          frozenBinding.isCurrent() &&
          sameIdentity(identity, challenge.identity) &&
          sameIdentity(identity, frozenBinding.identity) &&
          frozenBinding.webContents === sender &&
          frozenBinding.mainFrame === frame
        );
      } catch {
        return false;
      }
    };
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        try {
          frozenBinding.release();
        } catch {
          /* Release is best-effort after revocation. */
        }
      }
    };
    if (!current()) {
      release();
      this.leases.revoke(challenge.id);
      return Promise.resolve(null);
    }
    pendingExecutions++;
    return new Promise((resolve) => {
      let finished = false;
      const finish = (result: BootstrappedDocument | null) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        challenge.signal.removeEventListener('abort', abort);
        frozenBinding.signal.removeEventListener('abort', abort);
        this.cancel.delete(abort);
        release();
        if (!result) this.leases.revoke(challenge.id);
        resolve(result);
      };
      const abort = () => finish(null);
      const timer = setTimeout(abort, 10000);
      timer.unref();
      this.cancel.add(abort);
      challenge.signal.addEventListener('abort', abort, { once: true });
      frozenBinding.signal.addEventListener('abort', abort, { once: true });
      if (!current()) {
        pendingExecutions--;
        finish(null);
        return;
      }
      let execution: Promise<unknown>;
      try {
        execution = sender.executeJavaScriptInIsolatedWorld(TRANSLATION_WORLD_ID, [
          { code: DOCUMENT_BOOTSTRAP_SCRIPT },
        ]);
      } catch {
        pendingExecutions--;
        finish(null);
        return;
      }
      // A timed-out caller does not release capacity until the actual platform promise settles.
      void execution.then(
        (nonce) => {
          pendingExecutions--;
          if (finished) return;
          if (!current() || typeof nonce !== 'string' || !/^[a-f0-9]{32}$/.test(nonce)) {
            finish(null);
            return;
          }
          try {
            const lease = this.leases.acquire(challenge.id, nonce, sender, frame);
            finish(lease ? Object.freeze({ lease, nonce }) : null);
          } catch {
            finish(null);
          }
        },
        () => {
          pendingExecutions--;
          finish(null);
        },
      );
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const abort of this.cancel) abort();
  }
}
