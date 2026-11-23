// Fixed original functions/classes only, with explicit offline host/environment ports.
import fs from 'node:fs';
import process from 'node:process';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';
import { build } from 'esbuild';
import { defaultProgramPath, CONTENT_SHA256, sha256 } from './subtitle-original.mjs';
import { loadSubtitleMediaFixture } from './subtitle-media-fixture.mjs';
import path from 'node:path';
const { AbortController, URL, TextEncoder, TextDecoder } = globalThis;
const source = fs.readFileSync(defaultProgramPath(), 'utf8');
assert.equal(sha256(source), CONTENT_SHA256);
const ast = ts.createSourceFile('original.js', source, 99, true, 1),
  pieces = new Map();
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
    contents: `export {createClientSubtitleTransport} from './src/main/translation/client-subtitle-transport';export {createFixedClientProtocol} from './src/main/translation/client-protocol';export {parseTranslationTermReferences} from './src/shared/translation-glossary';export {createTranslationSubtitleProtocol} from './src/shared/types/translation-subtitle';`,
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
const loaded = new Map(),
  hostCalls = [],
  callbacks = [],
  observed = [],
  wireRequests = [],
  missing = [],
  errors = [];
let serial = 0;
const mode = process.argv[2] ?? 'duplicate';
assert.ok(
  ['ordinary', 'duplicate', 'wrong-id', 'missing', 'late', 'transformed', 'media'].includes(mode),
);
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
if (mode === 'media') {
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
    beginSubtitle: async () => ({
      operationId: 'sub',
      generation: 1,
      service: 'aibrowse-model',
      targetLanguage: 'zh-CN',
    }),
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
  acquire: () => ({ requestId: 'r' + ++serial, release() {} }),
});
await transport.begin(input);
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
  Lze: async () => ({ serviceConfig: {}, resolvedAssistantId: null }),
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
  it: async (request) => {
    wireRequests.push(JSON.parse(JSON.stringify(request)));
    return transport.fetch({
      operationId: 'sub',
      generation: 1,
      sourceCueIds: input.cues.map((cue) => cue.id),
      request,
    });
  },
};
let service;
ports.Pze = async () => service;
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
  const C3 = scope.c3;
  service = new C3(
    {
      url: 'https://aibrowse-translation.invalid/text',
      langs: 'auto,en,zh-CN',
      maxTextLengthPerRequest: 8192,
      maxTextGroupLengthPerRequest: 32,
      concurrencyLimit: 4,
    },
    {},
    { translationService: 'custom1', usageScene: 'subtitle_file' },
    false,
  );
  await service.init();
  const originalMultiple = service.multipleTranslate.bind(service);
  service.multipleTranslate = (...args) => {
    observed.push(JSON.parse(JSON.stringify(args[0].sentences)));
    return originalMultiple(...args);
  };
  const ctx = {
    targetLanguage: 'zh-CN',
    subtitleTranslateService: 'custom1',
    state: { cache: false },
    config: {
      translationServices: {},
      enableMachineTranslateTerms: false,
      enableBatchPatternDetection: mode === 'media' ? defaults.enableBatchPatternDetection : false,
    },
    localConfig: {},
    rule: {
      excludeRegexps: mode === 'media' ? defaults.generalRule.excludeRegexps : [],
      secretRegexpsV2: mode === 'media' ? defaults.generalRule.secretRegexpsV2 : [],
      glossaries: [],
      bodyRule: { contextReqLength: 0 },
    },
  };
  let thrown = null;
  const work = scope
    .vz(
      ctx,
      input.cues.map((cue) => cue.text),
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
    await transport.cancel({ operationId: 'sub', generation: 1 });
    finishLate();
  }
  const result = await work;
  if (mode === 'ordinary' || mode === 'duplicate' || mode === 'media') {
    assert.deepEqual(
      result,
      input.cues.map((_cue, index) => '译文 ' + index),
    );
    assert.deepEqual(
      callbacks.map((p) => p.id),
      input.cues.map((_cue, index) => index),
    );
    assert.deepEqual(
      hostCalls[0].paragraphs.map((p) => p.id),
      input.cues.map((cue) => cue.id),
    );
  } else {
    assert.deepEqual(
      result,
      input.cues.map((cue) => cue.text.replace(/\n/, ' ')),
    );
    assert.equal(callbacks.length, 2);
    assert.ok(callbacks.every((value) => value.error && value.text === undefined));
  }
  assert.equal(missing.length, 0);
  assert.equal(hostCalls.length, mode === 'transformed' ? 0 : 1);
  assert.deepEqual(
    observed[0].map((p) => p.id),
    input.cues.map((_cue, index) => index),
  );
  process.stdout.write(
    JSON.stringify({
      status: 'PASS限定plain实际原链',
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
      network: 0,
      provider: 0,
    }) + '\n',
  );
} catch (error) {
  process.stdout.write(
    JSON.stringify({
      status: 'FAIL',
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
  transport.dispose();
}
