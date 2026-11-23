import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { prototype, hash } from './client-background-prototype.mjs';
const original = prototype(
  path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0',
  ),
  'content_main.js',
);
const fn = (name) => original.functions.get(name).getText(original.ast);
const bundle = await build({
  stdin: {
    contents:
      "export {clientBackgroundPatches} from './src/main/translation/client-background-patch';",
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const patches = module.exports.clientBackgroundPatches(original.source, 'content_main.js');
const readonly = patches.find((patch) => patch.name.includes('_usage-summary-readonly_'));
const localScene = patches.find((patch) => patch.name.includes('_local-usage-scene_'));
assert.ok(readonly);
assert.ok(localScene);
const references = { dC: [], BX: [], FX: [] };
function scan(node) {
  if (ts.isIdentifier(node) && Object.hasOwn(references, node.text)) {
    let owner = node.parent;
    while (owner && !ts.isFunctionDeclaration(owner)) owner = owner.parent;
    references[node.text].push({ owner: owner?.name?.text, kind: ts.SyntaxKind[node.parent.kind] });
  }
  ts.forEachChild(node, scan);
}
scan(original.ast);
assert.deepEqual(
  references.dC.map((row) => row.owner),
  ['dC', 'ua', 'Cr'],
);
assert.deepEqual(
  references.BX.map((row) => row.owner),
  ['BX', 'ZNe'],
);
assert.deepEqual(
  references.FX.map((row) => row.owner),
  ['FX', 'DM'],
);
const now = new Date(2026, 0, 12, 12).getTime();
class Clock extends Date {
  constructor(...args) {
    super(...(args.length ? args : [now]));
  }
  static now() {
    return now;
  }
}
const names = ['oL', 'mb', 'NX', 'aL', 'sL', 'OX', 'BX', 'ZNe', 'fee', 'Zd', 'hee', 'JNe'];
const base = names.map(fn).join(';');
const matrices = [];
for (const state of [
  {},
  { text_side: { '2026-01-12': { count: 3 } } },
  { text_side: { '2026-01-12': { count: 4 }, '2026-01-11': { count: 2 } } },
  {
    text_side: {
      '2026-01-01': { count: 99 },
      '2026-01-13': { count: 7 },
      invalid: { count: 10 },
      '2026-01-12': { count: 1 },
    },
  },
]) {
  for (const days of [1, 7, 99])
    for (const includeToday of [false, true]) {
      const outputs = [];
      for (const repaired of [false, true]) {
        let writes = 0;
        const context = vm.createContext({
          Date: Clock,
          RX: 'feature_usage_stats',
          E0: 7,
          QNe: 7,
          He: {
            local: {
              get: async () => globalThis.structuredClone(state),
              set: async () => {
                writes++;
              },
            },
          },
          I: {
            error() {
              throw Error('unexpected error');
            },
          },
        });
        vm.runInContext(repaired ? base.replace(readonly.before, readonly.after) : base, context);
        const summary = await vm.runInContext(`BX('text_side',${days},${includeToday})`, context);
        const pin = await vm.runInContext(
          'ZNe({autoPinSidePanelUsageThreshold:3},{},"pcFloatBall",true)',
          context,
        );
        outputs.push(JSON.parse(JSON.stringify({ summary, pin })));
        assert.equal(writes, repaired ? 0 : 2);
      }
      assert.deepEqual(outputs[0], outputs[1]);
      matrices.push({ days, includeToday, result: outputs[1] });
    }
}
const sceneCases = [];
for (const scene of [undefined, '', 'subtitle', 'subtitle_file', 'text_side']) {
  const state = new Map(),
    counted = [],
    refreshed = [];
  const context = vm.createContext({
    u: scene,
    Cse: state,
    dC: (value) => counted.push(value),
    Lm: (...args) => refreshed.push(args),
    s: {},
    t: { localConfig: {} },
  });
  // The exact original call expression and following Lm remain in order.
  const expression = `(${localScene.after},Lm(s,t.localConfig,!1))`;
  vm.runInContext(expression, context);
  vm.runInContext(expression, context);
  assert.deepEqual(counted, scene === 'text_side' ? ['text_side'] : []);
  assert.equal(state.has(scene), Boolean(scene));
  assert.equal(refreshed.length, 2);
  sceneCases.push({
    scene: scene ?? 'undefined',
    counts: counted.length,
    deduplicated: state.has(scene),
    refreshes: refreshed.length,
  });
}
assert.ok(fn('Cr').includes(localScene.before + ',Lm(s,t.localConfig,!1)'));
assert.ok(fn('ua').includes('t==="float_ball"&&u&&dC("text_side")'));
assert.ok(fn('DM').includes('FX(r.usageDays)'));
const result = {
  pass: true,
  sourceSha256: hash(original.source),
  references,
  matrices,
  sceneCases,
  preserved: [
    'BX summary/pruning/date-window outputs',
    'autoPin below/equal/above threshold',
    'text_side count/dedup',
    'all Cse scene bookkeeping',
    'all Lm refreshes',
    'original ua entry bytewise',
  ],
  historicalUnknown: 'unchanged; no attribution by event count',
};
fs.writeFileSync(
  'log/translation-integration-20261107/client-background-usage-repair.json',
  JSON.stringify(result, null, 2) + '\n',
);
process.stdout.write(
  JSON.stringify({ pass: true, summaryCases: matrices.length, sceneCases: sceneCases.length }) +
    '\n',
);
