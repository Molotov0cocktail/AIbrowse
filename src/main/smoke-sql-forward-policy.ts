// This classifies only the reviewed Watch driver forwarding statements, not arbitrary SQL.
export function isWatchDriverSqlForward(relativePath: string, line: string): boolean {
  return (
    relativePath.replace(/\\/g, '/') === 'main/watch/db/watch-driver.ts' &&
    /^(?:const statement = actual\.prepare\(sql\);|actual\.exec\(sql\);)$/.test(line.trim())
  );
}

// Exact reviewed modules, not a directory exemption. Repository scanners use compiled
// statements/parameters; storage modules own fixed PRAGMAs, catalogs and migrations.
const TRANSFER_SQL_LOCATIONS = new Set([
  'main/browser-library/browser-library-repository.ts',
  'main/browser-library/browser-library-store.ts',
  'main/research/repository/research-transfer-validation.ts',
  'main/sources/repository/source-transfer-validation.ts',
  'main/watch/repository/watch-transfer-validation.ts',
  'main/watch/repository/watch-source-transfer-validation.ts',
  'main/storage/staging-sqlite.ts',
  'main/storage/startup-probe.ts',
  'main/storage/transfer-pipeline.ts',
  'main/storage/transfer-schema.ts',
]);

// Exact non-SQL expressions in the reviewed translation host. Keep the entire
// statement comparison so a real database call appended to the line is still rejected.
const TRANSLATION_NON_SQL_STATEMENTS = new Map<string, readonly string[]>([
  [
    'main/translation/client-event-policy.ts',
    [String.raw`const match = /^\s*([a-z-]+)\s*:\s*([^:;]+?)\s*$/i.` + 'exec(declaration);'],
  ],
  [
    'main/translation/render-gate.ts',
    [String.raw`const match = /^\s*([a-z-]+)\s*:\s*(.*?)\s*$/iu.` + 'exec(declaration);'],
  ],
  [
    'main/translation/client-script.ts',
    ['Nde', 'c1'].map(
      (name) =>
        `function ${name}(e,t,n){const capture=__aibrowseStructure.` +
        `prepare(t.rootNodes||[]);const result=__aibrowseRaw${name}(e,t,n);__aibrowseStructure.attach(capture,t.targetNodes||[]);__aibrowseTrack(t);__aibrowseMark(t.targetNodes);return result}`,
    ),
  ],
  [
    'main/translation/content-bridge.ts',
    ['void this.' + 'prepare(activation, adapter, input, hover, selection, subtitle);'],
  ],
  ['main/translation/document-bootstrap.ts', ['challenge = this.leases.' + 'prepare(tabId);']],
  [
    'main/translation/client-coordinator.ts',
    [
      'return this.' + 'prepare(identity);',
      'if (!this.versionsCurrent(record)) return this.' + 'prepare(identity);',
    ],
  ],
  [
    'main/translation/feature.ts',
    ['await runtime.client.' + 'prepare(preparation.binding.identity);'],
  ],
  [
    'main/translation/client-input-guard.ts',
    ['return routeOwner(owner).' + 'prepare(owner, target);'],
  ],
  [
    'main/translation/client-input-patch.ts',
    ["'async function Bme(e){' + quiet + 'await __aibrowseInput." + "prepare(e,e.targetLang);',"],
  ],
  [
    'main/translation/client-hover-patch.ts',
    [
      '\'if(t.usageScene==="mouse_hover")await __aibrowseHover.' +
        "prepare(t,t.targetLanguage);let a=pp()??null;',",
    ],
  ],
  [
    'main/translation/client-subtitle-patch.ts',
    [
      "'if(__aibrowseSubtitle.hasOwner(t)){__aibrowseSubtitle.bindSentences(t,e.sentences);await __aibrowseSubtitle." +
        "prepare(t,t.targetLanguage)}let a=pp()??null;',",
    ],
  ],
  [
    'main/translation/atomic-state-store.ts',
    [
      'const match = BLOCK_RE.' + 'exec(raw.name);',
      'const match = OP_RE.' + 'exec(id);',
      'const match = BLOCK_RE.' + 'exec(name);',
    ],
  ],
  [
    'main/translation/local-backup-schema.ts',
    [
      String.raw`const match = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.` +
        'exec(',
    ],
  ],
  [
    'main/translation/subtitle-markup.ts',
    [
      String.raw`const close = /^\/(b|i|u|ruby|rt|c|v|lang)$/i.`,
      String.raw`const standard = /^(b|i|u|ruby|rt)$/i.`,
      String.raw`const classes = /^c((?:\.[a-zA-Z0-9_-]{1,64}){0,8})$/.`,
      String.raw`const voice = /^v[ \t]+([^<>\r\n]{1,128})$/.`,
      String.raw`const language = /^lang[ \t]+([a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.`,
      String.raw`const timestamp = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/.`,
    ].map((prefix) => prefix + 'exec(token);'),
  ],
]);

export function isReviewedTransferSqlLocation(relativePath: string, line: string): boolean {
  const path = relativePath.replace(/\\/g, '/');
  if (TRANSFER_SQL_LOCATIONS.has(path)) return true;
  // These exact orchestration calls prepare ownership/metadata, never SQL.
  const statement = line.trim();
  if (TRANSLATION_NON_SQL_STATEMENTS.get(path)?.includes(statement)) return true;
  if (path === 'main/userscripts-qualified/feature.ts')
    return statement === ['event.returnValue = runtime.', 'prepare(event, payload);'].join('');
  if (path === 'main/index.ts')
    return [
      ['const startupState = await datasetStartup.', 'prepare(requireNodeDataRoot());'].join(''),
      ['const prepared = await startupPreparation.', 'prepare({'].join(''),
    ].includes(statement);
  return (
    path === 'main/storage/recovery-transfer-runtime.ts' &&
    statement === ['await replacement.', 'prepare();'].join('')
  );
}
