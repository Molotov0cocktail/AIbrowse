// Original independent-service callback against the actual UI facade; no network or native UI.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import process from 'node:process';
import console from 'node:console';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { build } from 'esbuild';

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const root = process.argv[2];
function fixed(file, expected) {
  const bytes = fs.readFileSync(path.join(root, file));
  assert.equal(hash(bytes), expected);
  return bytes.toString('utf8');
}
const source = fixed(
  'options.js',
  'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058',
);
const defaults = JSON.parse(
  fixed('default_config.json', 'f8f1452d56ab2d035072e2158f14faa88ab83eafa4f21e052ac5c950d86a2cc8'),
);
const ast = ts.createSourceFile('options.js', source, 99, true, 1);
let original, identity;
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'xa') {
    assert.equal(original, undefined);
    original = node.getText(ast);
    identity = { start: node.getStart(ast), end: node.end, sha256: hash(original) };
  }
  ts.forEachChild(node, visit);
}
visit(ast);
assert(original);
class FixedDate extends Date {
  constructor() {
    super('2026-11-07T00:00:00.000Z');
  }
}
// Original callback and facade share a realm in production; preserve descriptor checks.
const xa = new Function('Ta', 'Date', `${original};return xa;`)(() => true, FixedDate);
const bundled = await build({
  entryPoints: ['src/main/translation/ui-facade.ts'],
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
const canonical = {
  inherit: 'inherit',
  'google-free': 'google',
  'bing-free': 'bing',
  custom1: 'aibrowse-model',
};
const results = [];
function fixture(field) {
  let saved = {
    version: 2,
    revision: 1,
    values: {
      service: 'google',
      sourceLanguage: 'auto',
      targetLanguage: 'zh-CN',
      interfaceLanguage: 'zh-CN',
      translationMode: 'dual',
      translationPosition: 'after',
      translationTheme: 'none',
      pcFloatBall: { enable: true },
      [field]: 'aibrowse-model',
    },
  };
  let writes = 0;
  const facade = module.exports.createTranslationUiFacade({
    kind: 'options',
    read: async () => ({
      settings: saved,
      target: { id: 1, title: 'fixture', url: 'https://fixture.invalid' },
    }),
    save: async (revision, values) => {
      assert.equal(revision, saved.revision);
      writes++;
      saved = { version: 2, revision: revision + 1, values };
      return saved;
    },
    command: async () => true,
    hasGesture: () => true,
    report() {},
  });
  const send = async (method, data) =>
    (
      await facade.browser.runtime.sendMessage({
        payload: { method, ...(data === undefined ? {} : { data }) },
      })
    ).data;
  return { send, saved: () => saved, writes: () => writes };
}
for (const field of ['inputTranslationService', 'mouseHoverTranslationService']) {
  for (const id of Object.keys(canonical)) {
    const f = fixture(field);
    const state = await f.send('getUserConfig');
    const config = {
      ...defaults,
      ...state,
      translationServices: { ...defaults.translationServices, ...state.translationServices },
    };
    // Reproduce custom1 -> inherit explicitly: original xa deliberately keeps the custom legacy field.
    const before =
      id === 'inherit' ? xa({ state, config, serviceType: field, serviceId: 'custom1' }) : state;
    const payload = xa({ state: before, config, serviceType: field, serviceId: id });
    assert.equal(payload.translationService, state.translationService);
    assert.equal(
      payload.userTranslationServices.translationService,
      state.userTranslationServices.translationService,
    );
    assert.equal(payload.userTranslationServices[field], id);
    assert.equal(payload.translationServiceChangedbyUserAt, '2026-11-07T00:00:00.000Z');
    if (id === 'inherit') assert.equal(payload[field], before[field]);
    else assert.equal(payload[field], config.translationServices[id].type);
    let accepted = false;
    try {
      await f.send('setUserConfig', payload);
      accepted = true;
    } catch {
      /* Preserve a controlled red result. */
    }
    const value = f.saved().values;
    const reopened = await f.send('getUserConfig');
    const selectionRetained =
      reopened.userTranslationServices?.[field] === id &&
      reopened[field] === (id === 'inherit' ? 'inherit' : config.translationServices[id].type) &&
      reopened.translationService === state.translationService &&
      reopened.userTranslationServices.translationService ===
        state.userTranslationServices.translationService;
    const pass =
      accepted &&
      f.writes() === 1 &&
      value[field] === canonical[id] &&
      value.service === 'google' &&
      selectionRetained;
    results.push({
      field,
      id,
      legacy: payload[field],
      pair: payload.userTranslationServices,
      accepted,
      persisted: value[field],
      selectionRetained,
      pass,
    });
  }
  for (const kind of ['unknown-id', 'getter', 'unknown-pair-field', 'unknown-root-field']) {
    const f = fixture(field),
      state = await f.send('getUserConfig');
    const config = {
      ...defaults,
      ...state,
      translationServices: { ...defaults.translationServices, ...state.translationServices },
    };
    const payload = xa({
      state,
      config,
      serviceType: field,
      serviceId: kind === 'unknown-id' ? 'unapproved-provider' : 'bing-free',
    });
    let getterReads = 0;
    if (kind === 'getter')
      Object.defineProperty(payload.userTranslationServices, field, {
        enumerable: true,
        get() {
          getterReads++;
          return 'bing-free';
        },
      });
    if (kind === 'unknown-pair-field') payload.userTranslationServices.privateService = 'bing-free';
    if (kind === 'unknown-root-field') payload.apiKey = 'synthetic-not-a-key';
    let rejected = false;
    try {
      await f.send('setUserConfig', payload);
    } catch {
      rejected = true;
    }
    results.push({
      field,
      negative: kind,
      rejected,
      writes: f.writes(),
      getterReads,
      pass: rejected && f.writes() === 0 && getterReads === 0,
    });
  }
}
const report = {
  originalOptionsHash: hash(source),
  xa: identity,
  candidateBundleHash: hash(bundled.outputFiles[0].text),
  boundary: [
    'actual complete xa; Ta=true fixed version seam; clock frozen',
    'actual createTranslationUiFacade getUserConfig/setUserConfig; in-memory CAS port',
    'fixed original defaults + actual facade overlay; no React/DOM/native/provider/network',
    'inherit follows original custom1 selection to test retained legacy type; global pair must remain unchanged',
  ],
  results,
  pass: results.every((item) => item.pass),
};
console.log(JSON.stringify(report, null, 2));
if (!report.pass) process.exitCode = 1;
