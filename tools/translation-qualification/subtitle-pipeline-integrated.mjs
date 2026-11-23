// Current fully assembled Cr/Pze/Bt chain with production guard, transport and facade service projection.
import fs from 'node:fs';
import process from 'node:process';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';
import { build } from 'esbuild';
import { Buffer } from 'node:buffer';
import { defaultProgramPath, CONTENT_SHA256, sha256 } from './subtitle-original.mjs';
import { loadSubtitleMediaFixture } from './subtitle-media-fixture.mjs';
import path from 'node:path';
const { AbortController, URL, TextEncoder, TextDecoder, Event } = globalThis;
let source = fs.readFileSync(defaultProgramPath(), 'utf8');
assert.equal(sha256(source), CONTENT_SHA256);
let ast = ts.createSourceFile('original.js', source, 99, true, 1);
const pieces = new Map();
function inert(node) {
  if (
    ts.isStringLiteral(node) ||
    ts.isRegularExpressionLiteral(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  )
    return true;
  if (ts.isPrefixUnaryExpression(node)) return inert(node.operand);
  if (ts.isBinaryExpression(node)) return inert(node.left) && inert(node.right);
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(inert);
  if (ts.isObjectLiteralExpression(node))
    return node.properties.every((p) => ts.isPropertyAssignment(p) && inert(p.initializer));
  return false;
}
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name && !pieces.has(node.name.text))
    pieces.set(node.name.text, node.getText(ast));
  if (
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    node.initializer &&
    (ts.isFunctionExpression(node.initializer) ||
      ts.isArrowFunction(node.initializer) ||
      ts.isClassExpression(node.initializer) ||
      inert(node.initializer)) &&
    !pieces.has(node.name.text)
  )
    pieces.set(node.name.text, node.initializer.getText(ast));
  if (
    ts.isBinaryExpression(node) &&
    ts.isIdentifier(node.left) &&
    (ts.isClassExpression(node.right) ||
      ts.isArrowFunction(node.right) ||
      ts.isFunctionExpression(node.right))
  )
    pieces.set(node.left.text, node.right.getText(ast));
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(node.left) &&
    ts.isNewExpression(node.right) &&
    ['Map', 'Set', 'WeakMap', 'WeakSet'].includes(node.right.expression.getText(ast))
  )
    pieces.set(node.left.text, node.right.getText(ast));
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(node.left) &&
    inert(node.right)
  )
    pieces.set(node.left.text, node.right.getText(ast));
  ts.forEachChild(node, visit);
}
visit(ast);
const bundled = await build({
  stdin: {
    contents: `export {createClientSubtitleTransport} from './src/main/translation/client-subtitle-transport';export {createFixedClientProtocol} from './src/main/translation/client-protocol';export {parseTranslationTermReferences} from './src/shared/translation-glossary';export {createTranslationSubtitleProtocol} from './src/shared/types/translation-subtitle';export {buildClientScript} from './src/main/translation/client-script';export {readClientAssets} from './src/main/translation/client-assets';export {createTranslationClientFacade} from './src/main/translation/client-facade';export {createClientLifecycle} from './src/main/translation/client-lifecycle';export {addClientTermReferences} from './src/main/translation/client-glossary-patch';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const assembly = module.exports.buildClientScript(
  module.exports.readClientAssets(path.dirname(defaultProgramPath())),
);
source = assembly.script;
ast = ts.createSourceFile('actual-assembly.js', source, 99, true, 1);
pieces.clear();
visit(ast);
const modelSource = fs.readFileSync(
  'tools/translation-qualification/subtitle-guard-model.mjs',
  'utf8',
);
const cut = modelSource.indexOf('\n{\n  const f = fixture();');
assert.ok(cut > 0);
let modelSetup = modelSource
  .slice(0, cut)
  .replace("from 'esbuild'", 'from ' + JSON.stringify(import.meta.resolve('esbuild')))
  .replace('return this.start + 2;', 'return this.end ?? this.start + 2;');
const guardModule = await import(
  'data:text/javascript;base64,' +
    Buffer.from(modelSetup + '\nexport {fixture,NativeVTT};').toString('base64')
);
const f = guardModule.fixture();
const begins = [],
  flow = [];
const guard = new Proxy(
  {},
  {
    get(_target, name) {
      const value = f.guard[name];
      if (typeof value !== 'function') return value;
      return (...args) => {
        if (['prepare', 'multipleTranslate', 'inherit', 'fetch', 'bindSentences'].includes(name))
          flow.push({
            kind: name,
            owned: !!args[0] && f.guard.hasOwner(args[0]),
            ...(name === 'fetch'
              ? {
                  termRefsPresent: Object.hasOwn(JSON.parse(args[1].body), 'termRefs'),
                  termRefCount: JSON.parse(args[1].body).termRefs?.length ?? null,
                }
              : {}),
          });
        return Reflect.apply(value, f.guard, args);
      };
    },
  },
);
const loaded = new Map(),
  hostCalls = [],
  callbacks = [],
  observed = [],
  wireRequests = [],
  missing = [],
  errors = [];
let facade,
  releases = 0;
const mode = process.argv[2] ?? 'duplicate';
assert.ok(
  [
    'ordinary',
    'duplicate',
    'wrong-id',
    'missing',
    'late',
    'transformed',
    'media',
    'nonempty',
  ].includes(mode),
);
const usesMedia = ['media', 'wrong-id', 'missing', 'late', 'nonempty'].includes(mode);
let finishLate;
const input = {
  operationId: 'sub',
  mediaId: 'media',
  trackId: 'track',
  trackRevision: 1,
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  cues: [
    {
      id: 'cue_first',
      start: 0.5,
      end: 2,
      text:
        mode === 'transformed'
          ? 'Ada\ncounted 17 stars.'
          : mode === 'duplicate'
            ? 'Same sentence.'
            : 'Ada counted 17 stars.',
    },
    {
      id: 'cue_second',
      start: 4,
      end: 5,
      text: mode === 'duplicate' ? 'Same sentence.' : 'The signal is steady.',
    },
  ],
};
let mediaIdentity = null;
const defaults = JSON.parse(
  fs.readFileSync(
    path.join(path.dirname(defaultProgramPath()), 'default_config.content.json'),
    'utf8',
  ),
);
if (usesMedia) {
  const root = process.argv[3];
  assert.ok(root, '媒体资格需要显式固定根目录');
  const fixture = loadSubtitleMediaFixture(root);
  input.cues = fixture.manifest.tracks
    .find((track) => track.name === 'track-a.vtt')
    .cues.map((cue) => ({ ...cue }));
  mediaIdentity = {
    root,
    manifest: sha256(fs.readFileSync(path.join(root, 'manifest.json'))),
    cues: input.cues,
  };
}
const transport = module.exports.createClientSubtitleTransport({
  host: {
    beginSubtitle: async (value) => {
      begins.push(value);
      return {
        operationId: value.operationId,
        generation: 1,
        service: 'aibrowse-model',
        targetLanguage: 'zh-CN',
      };
    },
    cancelSubtitle: async () => true,
    translate: async (value) => {
      hostCalls.push(value);
      const translations = value.paragraphs.map((p, index) => ({
        id: mode === 'wrong-id' && index === 0 ? 'foreign' : p.id,
        text: '译文' + index,
      }));
      if (mode === 'missing') translations.pop();
      if (mode === 'late')
        return new Promise((resolve) => {
          finishLate = () => resolve({ ok: true, translations });
        });
      return { ok: true, translations };
    },
  },
  protocol: module.exports.createFixedClientProtocol(module.exports.parseTranslationTermReferences),
  subtitleProtocol: module.exports.createTranslationSubtitleProtocol(),
  isActive: () => true,
  acquire: () => {
    const permit = facade.acquireSubtitleRequest();
    return {
      requestId: permit.requestId,
      release() {
        releases++;
        permit.release();
      },
    };
  },
});
f.options.transport = transport;
const no = () => {},
  asyncNo = async () => {};
class QualifiedError extends Error {
  constructor(name, message) {
    super(message ?? name);
    this.name = name;
  }
  initNetWork() {
    return this;
  }
  initData() {
    return this;
  }
  initInternalMessage() {
    return this;
  }
}
const ports = {
  Object,
  Array,
  String,
  Number,
  Boolean,
  Promise,
  Map,
  Set,
  WeakMap,
  WeakSet,
  RegExp,
  Date,
  Math,
  Symbol,
  JSON,
  Reflect,
  Error,
  TypeError,
  AbortController,
  URL,
  TextEncoder,
  TextDecoder,
  performance,
  globalThis: {},
  Cn: { IMMERSIVE_TRANSLATE_USERSCRIPT: '0' },
  undefined,
  NaN,
  Infinity,
  parseInt,
  parseFloat,
  isNaN,
  I: {
    debug: no,
    warn: (...args) => errors.push(args.map(String)),
    error: (...args) => errors.push(args.map(String)),
  },
  ye: QualifiedError,
  pp: () => null,
  ar: () => 1,
  Eze: (_ctx, value) => value,
  Dh: (value) => value,
  Cse: new Map(),
  dC: no,
  Lm: no,
  Te: { getUserToken: async () => null },
  qa: async () => false,
  cR: async (_ctx, service) => service,
  Gze: asyncNo,
  _ze: (items) => items[0].from,
  Dze: async () => '',
  Lze: async ({ ctx, translationService }) => ({
    serviceConfig: ctx.config.translationServices[translationService],
    resolvedAssistantId: null,
  }),
  Mze: () => null,
  zze: async () => [],
  w3: {},
  xse: () => ({}),
  Tse: () => ({}),
  yse: () => ({}),
  _o: () => ['{{', '}}'],
  HV: (value) => value,
  NC: [],
  lx: () => false,
  Ese: () => [],
  wze: () => null,
  rre: () => ({ eligible: false }),
  yh: () => false,
  pJ: () => false,
  Rze: asyncNo,
  GX: no,
  Hze: asyncNo,
  AR: () => false,
  Rse: asyncNo,
  Nze: () => true,
  yK: no,
  Hy: () => false,
  Gm: async () => 0,
  dn: asyncNo,
  Ee: async () => null,
  Xe: () => false,
  om: ['{{', '}}'],
  g7: '[imt-ctx-divider]',
  __aibrowseSubtitle: guard,
  __aibrowseAddTermReferences: (request, glossaries) =>
    module.exports.addClientTermReferences(
      request,
      mode === 'nonempty'
        ? [{ articleTerminologyIdentity: { glossaryId: 'default', entryIndex: 0 } }]
        : glossaries,
    ),
  __aibrowseLife: module.exports.createClientLifecycle(),
  __aibrowseInput: {
    inherit: (_ctx, value) => value,
    require() {
      throw Error('wrong purpose');
    },
  },
  __aibrowseHover: {
    inherit: (_ctx, value) => value,
    require() {
      throw Error('wrong purpose');
    },
  },
  it: async (request) => {
    wireRequests.push(request);
    throw Error('ordinary request denied in subtitle proof');
  },
};

const scope = new Proxy(ports, {
  has: () => true,
  get(target, name) {
    if (name === Symbol.unscopables) return undefined;
    if (Reflect.has(target, name)) return Reflect.get(target, name);
    if (typeof name !== 'string' || !pieces.has(name)) {
      missing.push(String(name));
      throw Error('缺少固定只读环境端口:' + String(name));
    }
    if (loaded.size >= 256) throw Error('原函数提取预算耗尽');
    const text = pieces.get(name);
    // Only declarations, classes and inert initializers were admitted by the AST extractor.
    loaded.set(name, { sha256: sha256(text), bytes: text.length });
    const result = new Function('scope', 'with(scope){return (' + text + ')}')(scope);
    target[name] = result;
    return result;
  },
});
try {
  ports.vp = { custom: { class: scope.c3 } };
  facade = module.exports.createTranslationClientFacade({
    settings: {
      version: 2,
      revision: 1,
      values: {
        service: 'aibrowse-model',
        sourceLanguage: 'auto',
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'zh-CN',
        translationMode: 'dual',
        translationPosition: 'after',
        translationTheme: 'none',
        pcFloatBall: { enable: true },
        generalRule: { enableSubtitle: true },
      },
    },
    manifest: {},
    documentUrl: 'https://fixture.test/',
    host: {
      translate: async () => {
        throw Error('ordinary purpose forbidden');
      },
      cancel: async () => true,
    },
    getControlledConfig: async (_url, value) => value,
  });
  const user = (await facade.browser.storage.local.get('fullLocalUserConfig')).fullLocalUserConfig;
  const ctx = {
    targetLanguage: 'zh-CN',
    subtitleTranslateService: 'custom1',
    state: { cache: false },
    config: {
      translationServices: user.translationServices,
      enableMachineTranslateTerms: false,
      enableBatchPatternDetection: usesMedia ? defaults.enableBatchPatternDetection : false,
    },
    localConfig: {},
    rule: {
      enableSubtitle: true,
      subtitleRule: { ...defaults.generalRule.subtitleRule, autoEnableSubtitle: true },
      excludeRegexps: usesMedia ? defaults.generalRule.excludeRegexps : [],
      secretRegexpsV2: usesMedia ? defaults.generalRule.secretRegexpsV2 : [],
      glossaries: [],
      bodyRule: { contextReqLength: 0 },
    },
  };
  Object.assign(f.ctx, ctx);
  f.track.nativeCues = input.cues.map((cue) => {
    const native = new guardModule.NativeVTT(cue.text, cue.start);
    native.end = cue.end;
    return native;
  });
  f.guard.start();
  assert.ok(f.props);
  const selected = f.props.subtitleItems.slice(
    0,
    process.argv.includes('--first') ? 1 : input.cues.length,
  );
  const request = f.guard.request(f.props, selected);
  let thrown = null;
  const work = guard
    .callVz(
      request,
      scope.vz,
      f.props.ctx,
      selected.map((cue) => cue.text),
      'en',
      false,
      (error, translated, original) => {
        callbacks.push({ error: !!error, text: translated?.text, id: original?.id });
      },
    )
    .catch((error) => {
      thrown = error.message;
      return [];
    });
  if (mode === 'late') {
    for (let index = 0; index < 100 && !finishLate; index++) await Promise.resolve();
    assert.equal(typeof finishLate, 'function');
    f.video.dispatchEvent(new Event('seeking'));
    assert.equal(
      releases,
      0,
      'pending main promise retains its physical permit after cancellation',
    );
    finishLate();
  }
  const result = await work;
  observed.push(...flow);
  assert.equal(missing.length, 0);
  assert.equal(begins.length, mode === 'transformed' ? 0 : 1);
  assert.equal(hostCalls.length, ['nonempty', 'transformed'].includes(mode) ? 0 : 1);
  assert.equal(wireRequests.length, 0, 'owned subtitle never falls back to ordinary transport');
  if (['ordinary', 'duplicate', 'media'].includes(mode)) {
    assert.deepEqual(
      result,
      selected.map((_cue, index) => '译文 ' + index),
    );
    assert.deepEqual(
      callbacks.map((value) => ({ id: value.id, error: value.error })),
      selected.map((_cue, id) => ({ id, error: false })),
    );
    assert.deepEqual(
      hostCalls[0].paragraphs,
      begins[0].cues.slice(0, selected.length).map(({ id, text }) => ({ id, text })),
    );
    assert.ok(!Object.hasOwn(hostCalls[0], 'termRefs'));
  } else if (mode === 'late') {
    assert.deepEqual(result, []);
    assert.equal(callbacks.length, 0);
    assert.equal(releases, 1);
    assert.ok(thrown);
  } else if (mode === 'transformed') {
    assert.deepEqual(result, []);
    assert.equal(callbacks.length, 0);
    assert.ok(thrown);
  } else {
    assert.deepEqual(
      result,
      selected.map((cue) => cue.text),
    );
    assert.equal(callbacks.length, selected.length);
    assert.ok(callbacks.every((value) => value.error && value.text === undefined));
  }
  process.stdout.write(
    JSON.stringify({
      status: 'PASS限定fully-patched-owned-original-pipeline',
      assemblySha256: assembly.sha256,
      begins: begins.length,
      flow,
      source: CONTENT_SHA256,
      tool: sha256(fs.readFileSync(new URL(import.meta.url))),
      transportSource: sha256(fs.readFileSync('src/main/translation/client-subtitle-transport.ts')),
      helperBundle: sha256(bundled.outputFiles[0].text),
      loaded: Object.fromEntries(loaded),
      ports: Object.keys(ports).filter((name) => !loaded.has(name)),
      mode,
      mediaIdentity,
      wireRequests,
      thrown,
      hostCalls: hostCalls.length,
      observed,
      callbacks,
      result,
      releases,
      boundary:
        '当前完整整装vz/Edt/Cr/Pze/Bt/c3/up及glossary patch，生产guard/transport/lifecycle/facade服务投影；原环境、账号预检、规则与术语选择等有显式离线ports。非空场仅控制helper输入，不声称手工术语选择UI/全部实际native ctx合格。无直接typed绕路，原codec/raw与私有ID门保持。',
      network: 0,
      provider: 0,
    }) + '\n',
  );
} catch (error) {
  process.stdout.write(
    JSON.stringify({
      status: 'FAIL',
      assemblySha256: assembly.sha256,
      begins: begins.length,
      flow,
      error: error.message,
      stack: error.stack,
      loaded: Object.fromEntries(loaded),
      hostCalls: hostCalls.length,
      observed,
      callbacks,
      wireRequests,
      missing,
      errors,
    }) + '\n',
  );
  process.exitCode = 1;
} finally {
  f.guard.dispose();
  transport.dispose();
}
