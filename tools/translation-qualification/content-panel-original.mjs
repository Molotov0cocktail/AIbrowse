import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import process from 'node:process';
import console from 'node:console';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import ts from 'typescript';
import { build } from 'esbuild';

const source = fs.readFileSync(process.argv[2], 'utf8');
const sourceSha256 = createHash('sha256').update(source).digest('hex');
if (sourceSha256 !== '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e')
  throw Error('原content身份不符');
const original = process.argv.includes('--original');
let code = source;
let api;
let assembledSha256;
let zltLocations;
if (!original) {
  const bundle = await build({
    entryPoints: ['src/main/translation/client-panel-patch.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  });
  api = await import(
    'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')
  );
  for (const patch of api.CLIENT_PANEL_PATCHES) {
    if (code.split(patch.before).length !== 2) throw Error('原接点不唯一：' + patch.name);
    code = code.replace(patch.before, patch.after);
  }
  const assembled = await build({
    entryPoints: ['src/main/translation/client-script.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  });
  const scriptApi = await import(
    'data:text/javascript;base64,' + Buffer.from(assembled.outputFiles[0].text).toString('base64')
  );
  const assets = Object.fromEntries(
    ['content_main.js', 'default_config.content.json', 'manifest.json'].map((name) => [
      name,
      fs.readFileSync(path.join(path.dirname(process.argv[2]), name), 'utf8'),
    ]),
  );
  const prepared = scriptApi.buildClientScript(assets);
  zltLocations = createRequire(import.meta.url)('./content-panel-zlt-diagnostic.cjs').locateZlt(
    prepared.script,
  );
  new vm.Script(prepared.script);
  assembledSha256 = prepared.sha256;
}
new vm.Script(code.replace('export{nor as runContentMain};', ''));
const ast = ts.createSourceFile('content.js', code, ts.ScriptTarget.Latest, true);
const find = (node, predicate) => {
  if (predicate(node)) return node;
  let result;
  ts.forEachChild(node, (child) => {
    if (!result) result = find(child, predicate);
  });
  return result;
};
const fn = (name) =>
  find(ast, (node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
const ball = find(
  fn('tut'),
  (node) => ts.isPropertyAssignment(node) && node.name.getText(ast) === 'onClick',
).initializer.getText(ast);
const menu = find(
  fn('$A'),
  (node) => ts.isVariableDeclaration(node) && node.name.getText(ast) === 'Y',
).initializer.getText(ast);
const results = [];
for (const [name, callback] of [
  ['ball', ball],
  ['menu', menu],
]) {
  for (const [trusted, initial] of [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ]) {
    let opened = initial,
      legacyCalls = 0,
      active = true;
    const event = {};
    const panel = api?.createClientPanelActions(
      { isActive: () => active },
      (e) => trusted && e === event,
      {
        query: async () => opened,
        set: async (value) => {
          opened = value;
          return true;
        },
      },
    );
    const context = vm.createContext({
      __aibrowsePanel: panel,
      c() {},
      m: { current: false },
      Wd: async () => opened,
      u() {},
      yee: () => false,
      h: 'pin',
      t: {},
      e: {},
      l() {},
      ua() {
        legacyCalls++;
      },
      b: false,
      G: async () => {
        legacyCalls++;
      },
      i: { current: { onClose() {} } },
      y() {},
    });
    const run = vm.runInContext('(' + callback + ')', context);
    await run(event);
    const first = opened;
    await run(event);
    const replayUnchanged = opened === first;
    active = false;
    await run({});
    results.push({ name, trusted, initial, opened, legacyCalls, replayUnchanged });
  }
}
const settingResults = [];
const elt = find(
  fn('Elt'),
  (node) => ts.isVariableDeclaration(node) && node.name.getText(ast) === 'y',
).initializer.arguments[0].getText(ast);
const jlt = find(
  fn('Jlt'),
  (node) => ts.isVariableDeclaration(node) && node.name.getText(ast) === 'u',
).initializer.arguments[0].getText(ast);
const qm = fn('QM').getText(ast);
for (const trusted of [false, true])
  for (const saved of [false, true]) {
    let writes = 0,
      legacyWrites = 0,
      override = 'hidden',
      canonical;
    const event = {};
    const panel = api?.createClientPanelActions(
      { isActive: () => true },
      (e) => trusted && e === event,
      {
        query: async () => false,
        set: async () => false,
        readEntry: () => canonical,
        saveEntry: async (entry) => {
          writes++;
          if (saved) canonical = entry;
          return saved;
        },
      },
    );
    const parent = vm.createContext({
      __aibrowsePanel: panel,
      __aibrowseEntryEpoch: { current: 0 },
      e: {
        ctx: {},
        setSidePanelEntryOverride: (value) => {
          override = typeof value === 'function' ? value(override) : value;
        },
      },
      s: {},
      l: {},
      $M() {},
      i: async () => {
        legacyWrites++;
        return false;
      },
      sl() {},
      Promise,
    });
    const confirm = vm.runInContext('(' + jlt + ')', parent);
    const child = vm.createContext({ __aibrowsePanel: panel, u() {}, e: { onConfirm: confirm } });
    const change = vm.runInContext('(' + elt + ')', child);
    const toggle = vm.runInNewContext(qm + ';QM({checked:false,onChange:change})', {
      change,
      Wn: 'fixture',
      d: (_tag, props) => props,
    });
    toggle.onClick(event);
    for (let turn = 0; turn < 6; turn++) await Promise.resolve();
    const expected = trusted && saved ? 'hover' : trusted ? undefined : 'hidden';
    settingResults.push({
      trusted,
      saved,
      writes,
      legacyWrites,
      override: override ?? null,
      pass: writes === (trusted ? 1 : 0) && legacyWrites === 0 && override === expected,
    });
  }
const pass =
  settingResults.every((r) => r.pass) &&
  results.every(
    (r) =>
      r.opened === (r.trusted ? !r.initial : r.initial) && r.legacyCalls === 0 && r.replayUnchanged,
  );
console.log(
  JSON.stringify(
    { sourceSha256, assembledSha256, zltLocations, original, pass, results, settingResults },
    null,
    2,
  ),
);
if (!pass) process.exitCode = 1;
