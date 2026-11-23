import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers';
import { prototype, hash } from './client-background-prototype.mjs';
import { defaultProgramPath } from './subtitle-original.mjs';
const directory = path.dirname(defaultProgramPath()),
  p = prototype(directory, 'content_main.js');
const result = await build({
  stdin: {
    contents: `export {clientBackgroundPatches} from './src/main/translation/client-background-patch';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', result.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const patches = module.exports.clientBackgroundPatches(p.source, 'content_main.js');
let source = p.source;
for (const patch of patches) {
  assert.equal(source.split(patch.before).length, 2);
  source = source.replace(patch.before, patch.after);
}
const declarations = (text) => {
  const ast = ts.createSourceFile('p.js', text, 99, true),
    map = new Map();
  function walk(node) {
    if (ts.isFunctionDeclaration(node) && node.name) map.set(node.name.text, node.getText(ast));
    ts.forEachChild(node, walk);
  }
  walk(ast);
  return map;
};
const current = declarations(source),
  checks = [];
const refs = { aL: [], sL: [], BX: [], dC: [], FX: [] };
function refsWalk(node) {
  if (ts.isIdentifier(node) && Object.hasOwn(refs, node.text)) {
    let owner = node.parent;
    while (owner && !ts.isFunctionDeclaration(owner)) owner = owner.parent;
    refs[node.text].push(owner?.name?.text ?? 'global');
  }
  ts.forEachChild(node, refsWalk);
}
refsWalk(p.ast);
assert.deepEqual(refs, {
  aL: ['aL', 'dC', 'BX', 'FX'],
  sL: ['sL', 'dC', 'BX', 'FX'],
  BX: ['BX', 'ZNe'],
  dC: ['dC', 'ua', 'Cr'],
  FX: ['FX', 'DM'],
});
assert.ok(p.declaration('DM').includes('FX(r.usageDays)'));
for (const name of ['ua', 'dC', 'FX', 'ZNe', 'fee', 'Zd', 'JNe', 'uCe', 'Ndt', 'nd', 'R8'])
  assert.equal(current.get(name), p.declaration(name), name);
checks.push({
  name: 'closed original consumers and unrelated UI/rendering functions unchanged',
  pass: true,
});
const readonlyPatch = patches.find((row) => row.name.includes('_usage-summary-readonly_'));
assert.equal(readonlyPatch.before, 'return s[r]=c,await sL(s),u}');
assert.equal(
  current.get('BX'),
  p.declaration('BX').replace(readonlyPatch.before, readonlyPatch.after),
);
const names = ['oL', 'mb', 'NX', 'aL', 'sL', 'OX', 'BX', 'ZNe', 'fee', 'Zd', 'hee', 'JNe'];
const now = new Date(2026, 10, 8, 12).getTime();
class Clock extends Date {
  constructor(...args) {
    super(...(args.length ? args : [now]));
  }
  static now() {
    return now;
  }
}
for (const count of [0, 2, 3, 4, 8]) {
  const outputs = [];
  for (const repaired of [false, true]) {
    let state = {
        text_side: {
          '2026-11-08': { count },
          '2026-11-07': { count: 2 },
          '2026-10-01': { count: 999 },
          invalid: { count: 30 },
        },
        subtitle: { '2026-11-08': { count: 88 } },
      },
      writes = 0;
    const context = vm.createContext({
      Date: Clock,
      E0: 7,
      QNe: 7,
      RX: 'feature_usage_stats',
      He: {
        local: {
          get: async () => globalThis.structuredClone(state),
          set: async (_key, value) => {
            writes++;
            state = globalThis.structuredClone(value);
          },
        },
      },
      I: {
        error() {
          throw Error('unexpected');
        },
      },
    });
    vm.runInContext(
      names.map((name) => (repaired ? current.get(name) : p.declaration(name))).join(';'),
      context,
    );
    const summaries = [];
    for (const days of [1, 7, 1])
      summaries.push(await vm.runInContext(`BX('text_side',${days},true)`, context));
    const panels = [];
    for (const entry of [undefined, 'hidden', 'hover', 'pin']) {
      context.settings =
        entry === undefined ? {} : { 'pcFloatBall.add': { sidePanelEntry: entry } };
      const value = await vm.runInContext(
        'ZNe({autoPinSidePanelUsageThreshold:3},settings,"pcFloatBall",true)',
        context,
      );
      if (entry !== undefined) assert.equal(value.derivedAutoPinSidePanelByUsage, undefined);
      panels.push(value);
    }
    assert.equal(writes, repaired ? 0 : 4);
    outputs.push(JSON.parse(JSON.stringify({ summaries, panels })));
  }
  assert.deepEqual(outputs[0], outputs[1]);
  checks.push({
    name:
      'persistent old state versus readonly repeated summaries and explicit panel entries: ' +
      count,
    pass: true,
  });
}
const scenePatch = patches.find((row) => row.name.includes('_local-usage-scene_'));
assert.ok(p.declaration('Cr').includes(scenePatch.before + ',Lm(s,t.localConfig,!1)'));
assert.equal(current.get('Cr'), p.declaration('Cr').replace(scenePatch.before, scenePatch.after));
for (const scene of [undefined, '', 'subtitle', 'subtitle_file', 'text_side']) {
  const state = new Map(),
    counted = [],
    refresh = [];
  const context = {
    u: scene,
    Cse: state,
    dC: (value) => counted.push(value),
    Lm: () => refresh.push(true),
    s: {},
    t: { localConfig: {} },
  };
  vm.runInNewContext(
    `(${scenePatch.after},Lm(s,t.localConfig,!1));(${scenePatch.after},Lm(s,t.localConfig,!1))`,
    context,
  );
  assert.deepEqual(counted, scene === 'text_side' ? ['text_side'] : []);
  assert.equal(state.has(scene), Boolean(scene));
  assert.equal(refresh.length, 2);
  checks.push({ name: 'scene dedup and refresh preserved: ' + String(scene), pass: true });
}
const bg = fs.readFileSync(path.join(directory, 'background.js'), 'utf8');
assert.equal(hash(bg), '0200d0d6e340217beb63d9e87036418be347685af418d8297eb368de77bd4ab4');
assert.ok(bg.includes('r==="updateVideoSubtitleStatus"){let a=t?.id;a&&Hm(a,t?.frameId)}'));
const background = declarations(bg),
  functions = ['Hm', 'RE', 'DE', 'jm', 'CQ', 'uu', 'vQ'];
let time = new Date(2026, 10, 8, 12).getTime(),
  present = true;
class BackgroundClock extends Date {
  constructor(...args) {
    super(...(args.length ? args : [time]));
  }
  static now() {
    return time;
  }
}
const table = new Map(),
  queries = [],
  reports = [],
  writes = [];
const ctx = vm.createContext({
  Date: BackgroundClock,
  URL: globalThis.URL,
  fa: table,
  setTimeout() {},
  xe: async (_to, request) => {
    queries.push(request);
    return present;
  },
  Y: { tabs: { get: async () => ({ url: 'https://fixture.invalid/video' }) } },
  s5: () => 'https://report.invalid/',
  IE: (entry) => reports.push(entry),
  N: { HOST_NAME: 'fixture.invalid' },
  Um: 'daily',
  Nt: async () => null,
  $t: async (key, value) => writes.push({ key, value }),
  k: {
    error() {
      throw Error('unexpected');
    },
  },
});
vm.runInContext(functions.map((name) => background.get(name)).join(';'), ctx);
await vm.runInContext('Hm(7,0)', ctx);
time += 1800;
await vm.runInContext('Hm(7,0)', ctx);
present = false;
await vm.runInContext('Hm(7,0)', ctx);
await new Promise((resolve) => setImmediate(resolve));
assert.equal(table.size, 0);
assert.equal(reports.length, 1);
assert.equal(reports[0].time, 1800);
assert.equal(writes.length, 1);
assert.ok(queries.every((q) => q.method === 'getIsDulSubtitle'));
let scheduled = 0;
const outcome = vm.runInNewContext(current.get('SC') + ';SC()', {
  Ee: () => {
    scheduled++;
    return true;
  },
});
assert.equal(outcome, undefined);
assert.equal(scheduled, 0);
checks.push({
  name: 'exact original SC consumer records duration only; production SC sends nothing and returns no success',
  pass: true,
});
process.stdout.write(
  JSON.stringify(
    {
      status: 'PASS limited original stats delta',
      checks,
      refs,
      sourceSha256: p.identity[0],
      backgroundSha256: hash(bg),
      native: 0,
      network: 0,
      provider: 0,
      limits: [
        'does not attribute historical unknown errors',
        'text_side writes remain subject to existing deny policy',
        'full autoPin and native behavior remain separate',
      ],
    },
    null,
    2,
  ) + '\n',
);
