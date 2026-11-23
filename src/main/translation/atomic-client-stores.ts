import {
  AtomicStateError,
  type AtomicStateCommit,
  type TranslationAtomicStateStore,
} from './atomic-state-store';
import {
  ClientSettingsError,
  parseClientSettings,
  type TranslationClientSettingsStore,
} from './client-settings';
import {
  GlossaryStoreError,
  glossaryHash,
  parseGlossary,
  type TranslationGlossaryStore,
} from './glossary-store';

type SettingsStore = Pick<TranslationClientSettingsStore, 'read' | 'save'>;
type GlossaryStore = Pick<
  TranslationGlossaryStore,
  'list' | 'snapshot' | 'get' | 'save' | 'delete'
>;

/** Existing consumers share one authority; legacy files are only read by kernel migration. */
export function createAtomicClientStores(
  atomic: TranslationAtomicStateStore,
  onMaintenanceFailure: () => void,
): { settings: SettingsStore; glossary: GlossaryStore } {
  let commits = 0;
  function maintenance() {
    try {
      const result = atomic.collectGarbage();
      if (result.failed > 0) onMaintenanceFailure();
    } catch {
      try {
        onMaintenanceFailure();
      } catch {
        /* A committed operation stays committed. */
      }
    }
  }
  function committed() {
    if (++commits >= 32) {
      commits = 0;
      maintenance();
    }
  }
  function commit(request: AtomicStateCommit): void {
    try {
      atomic.commit(request);
    } catch (error) {
      let committed = false;
      try {
        committed = atomic.operationStatus(request.operationId).status === 'committed';
      } catch {
        /* The outcome remains unknown. */
      }
      if (!committed) throw error;
      // Reuse the exact operation and intent; this branch verifies the published receipt.
      atomic.commit(request);
    }
  }
  function settingsCall<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      if (error instanceof ClientSettingsError) throw error;
      const code = error instanceof AtomicStateError ? error.code : 'io';
      throw new ClientSettingsError(
        ['corrupt', 'unsafe-path', 'invalid'].includes(code)
          ? (code as 'corrupt' | 'unsafe-path' | 'invalid')
          : ['conflict', 'busy', 'operation-mismatch'].includes(code)
            ? 'conflict'
            : 'io',
      );
    }
  }
  function glossaryCall<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      if (error instanceof GlossaryStoreError) throw error;
      const code = error instanceof AtomicStateError ? error.code : 'io';
      throw new GlossaryStoreError(
        ['corrupt', 'unsafe-path', 'invalid', 'budget'].includes(code)
          ? (code as 'corrupt' | 'unsafe-path' | 'invalid' | 'budget')
          : ['conflict', 'busy', 'operation-mismatch'].includes(code)
            ? 'conflict'
            : 'io',
      );
    }
  }
  const fail = (): never => {
    throw new GlossaryStoreError('invalid');
  };
  const id = (value: unknown): string =>
    typeof value === 'string' && /^(?:default|custom-[a-zA-Z0-9_-]{1,64})$/.test(value)
      ? value
      : fail();
  const hash = (value: unknown): string | null =>
    value === null
      ? null
      : typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
        ? value
        : fail();
  const settings: SettingsStore = {
    read: () => settingsCall(() => atomic.readSettings()),
    save: (expectedRevision, values) =>
      settingsCall(() => {
        const parsed = parseClientSettings(values);
        if (
          !Number.isSafeInteger(expectedRevision) ||
          expectedRevision < 0 ||
          expectedRevision >= Number.MAX_SAFE_INTEGER
        )
          throw new ClientSettingsError('invalid');
        const operation = atomic.beginOperation();
        if (operation.base.settingsRevision !== expectedRevision)
          throw new ClientSettingsError('conflict');
        commit({ ...operation, settings: parsed, touchSettings: true });
        const saved = atomic.readSettings();
        committed();
        return saved;
      }),
  };
  const glossary: GlossaryStore = {
    list: () =>
      glossaryCall(() =>
        atomic.readGlossary().terms.map((term) => {
          const metadata = { ...term };
          delete metadata.glossaries;
          return metadata;
        }),
      ),
    snapshot: () =>
      glossaryCall(() => {
        const state = atomic.readGlossary();
        return { revision: state.revision, terms: state.terms };
      }),
    get: (value) =>
      glossaryCall(() => {
        const key = id(value);
        return atomic.readGlossary().terms.find((term) => term.id === key) ?? null;
      }),
    save: (input) =>
      glossaryCall(() => {
        if (
          !input ||
          typeof input !== 'object' ||
          Array.isArray(input) ||
          ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
          Reflect.ownKeys(input).length !== 2 ||
          Reflect.ownKeys(input).some((key) => key !== 'expectedHash' && key !== 'term')
        )
          return fail();
        const termProperty = Object.getOwnPropertyDescriptor(input, 'term'),
          hashProperty = Object.getOwnPropertyDescriptor(input, 'expectedHash');
        if (
          !termProperty ||
          !('value' in termProperty) ||
          !termProperty.enumerable ||
          !hashProperty ||
          !('value' in hashProperty) ||
          !hashProperty.enumerable
        )
          return fail();
        const term = parseGlossary(termProperty.value),
          expected = hash(hashProperty.value);
        const operation = atomic.beginOperation(),
          current = atomic.readGlossary();
        const previous = current.terms.find((value) => value.id === term.id) ?? null;
        const previousHash = previous ? glossaryHash(previous) : null;
        if (previousHash !== expected)
          return { status: 'stale', term: previous, hash: previousHash };
        const next = {
          ...(term.glossaries === undefined && previous ? previous : {}),
          ...term,
          glossaries: term.glossaries ?? previous?.glossaries ?? [],
        };
        commit({
          ...operation,
          glossary: [...current.terms.filter((value) => value.id !== term.id), next],
          touchGlossaries: [term.id],
        });
        const saved = atomic.readGlossary().terms.find((value) => value.id === term.id);
        if (!saved) throw new GlossaryStoreError('corrupt');
        committed();
        return { status: 'saved', term: saved, hash: glossaryHash(saved) };
      }),
    delete: (value, expectedHash) =>
      glossaryCall(() => {
        const key = id(value),
          expected = hash(expectedHash),
          operation = atomic.beginOperation(),
          current = atomic.readGlossary();
        const previous = current.terms.find((term) => term.id === key) ?? null,
          previousHash = previous ? glossaryHash(previous) : null;
        if (!previous || previousHash !== expected)
          return { status: 'stale', term: previous, hash: previousHash };
        commit({ ...operation, glossary: current.terms.filter((term) => term.id !== key) });
        committed();
        return { status: 'deleted' };
      }),
  };
  atomic.readSettings();
  maintenance();
  return { settings, glossary };
}
