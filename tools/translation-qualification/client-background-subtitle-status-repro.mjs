import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import { URL } from 'node:url';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { hash } from './client-background-prototype.mjs';

const directory = path.join(
  process.env.LOCALAPPDATA,
  'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0',
);
function load(file, expected) {
  const source = fs.readFileSync(path.join(directory, file), 'utf8');
  assert.equal(hash(source), expected);
  const ast = ts.createSourceFile(file, source, 99, true, ts.ScriptKind.JS);
  const functions = new Map();
  function scan(node) {
    if (
      ts.isFunctionDeclaration(node) &&
      node.name &&
      ['Hm', 'RE', 'DE', 'jm', 'CQ', 'uu', 'vQ', 'SC', 'uCe', 'Ndt', 'nd', 'R8'].includes(
        node.name.text,
      )
    ) {
      assert.equal(functions.has(node.name.text), false);
      functions.set(node.name.text, node.getText(ast));
    }
    ts.forEachChild(node, scan);
  }
  scan(ast);
  return { source, functions };
}
const content = load(
  'content_main.js',
  '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
);
const background = load(
  'background.js',
  '0200d0d6e340217beb63d9e87036418be347685af418d8297eb368de77bd4ab4',
);
assert.ok(background.source.includes('r==="updateVideoSubtitleStatus"'));
const names = ['Hm', 'RE', 'DE', 'jm', 'CQ', 'uu', 'vQ'];
const program = names
  .map((name) => {
    assert.ok(background.functions.has(name));
    return background.functions.get(name);
  })
  .join(';');
const fa = new Map(),
  messages = [],
  reports = [],
  writes = [],
  errors = [];
let now = new Date(2026, 0, 2, 12).getTime(),
  subtitlePresent = true;
class Clock extends Date {
  constructor(...args) {
    super(...(args.length ? args : [now]));
  }
  static now() {
    return now;
  }
}
const context = vm.createContext({
  fa,
  Date: Clock,
  URL,
  setTimeout() {},
  xe: async (destination, request) => {
    messages.push({
      destination: { ...destination },
      request: JSON.parse(JSON.stringify(request)),
    });
    return subtitlePresent;
  },
  Y: { tabs: { get: async () => ({ url: 'https://fixture.invalid/video' }) } },
  s5: () => 'https://report.invalid/',
  IE: (entry) => reports.push(JSON.parse(JSON.stringify(entry))),
  N: { HOST_NAME: 'fixture.invalid' },
  Um: 'synthetic-daily-statistics',
  Nt: async () => null,
  $t: async (key, value) => writes.push({ key, value: JSON.parse(JSON.stringify(value)) }),
  k: { error: (error) => errors.push(error.name) },
});
vm.runInContext(program, context);
await vm.runInContext('Hm(7,0)', context);
assert.equal(fa.size, 1);
assert.deepEqual(
  { ...fa.get(7) },
  { duration: 0, lastActiveTime: now, hostname: 'fixture.invalid', iframeId: 0 },
);
now += 2500;
await vm.runInContext('Hm(7,0)', context);
assert.equal(fa.size, 1);
assert.equal(reports.length, 0);
subtitlePresent = false;
await vm.runInContext('Hm(7,0)', context);
await Promise.resolve();
assert.equal(fa.size, 0);
assert.equal(reports.length, 1);
assert.equal(reports[0].time, 2500);
assert.equal(reports[0].page_location, 'fixture.invalid');
assert.deepEqual(
  writes.map((entry) => entry.value.time),
  [2500],
);
assert.deepEqual(errors, []);
assert.ok(
  messages.every(
    ({ request }) => request.method === 'getIsDulSubtitle' && request.data.trigger === 'shortcut',
  ),
);

const bundled = await build({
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
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const patches = module.exports.clientBackgroundPatches(content.source, 'content_main.js');
const sc = content.functions.get('SC');
const patch = patches.find((entry) => entry.before === sc);
const beforeCalls = [],
  afterCalls = [];
vm.runInNewContext(sc + ';SC()', {
  Ee: (to, payload) =>
    beforeCalls.push({ to, fields: Object.keys(payload), method: payload.method }),
});
assert.deepEqual(beforeCalls, [
  { to: 'background', fields: ['method'], method: 'updateVideoSubtitleStatus' },
]);
assert.ok(patch, 'production SC statistics scheduling patch required');
const after = vm.runInNewContext(patch.after + ';SC()', { Ee: () => afterCalls.push('request') });
assert.equal(after, undefined);
assert.deepEqual(afterCalls, []);
for (const name of ['uCe', 'Ndt', 'nd', 'R8']) {
  const original = content.functions.get(name);
  assert.ok(original);
  assert.ok(
    patches.every((entry) => !original.includes(entry.before)),
    name + ' unchanged by background patches',
  );
}
const result = {
  pass: true,
  contentSha256: hash(content.source),
  backgroundSha256: hash(background.source),
  functionDigests: Object.fromEntries(
    names.map((name) => [name, hash(background.functions.get(name))]),
  ),
  cases: [
    'mount starts duration map',
    'duplicate status preserves start',
    'unmount sends duration and removes map',
    'daily duration storage only',
    'original SC sends method without data',
    'patched SC unscheduled and no fake success',
    'original rendering and cleanup unchanged',
  ],
  consumer: 'official hostname/duration statistics only; not rendering or capability state',
  beforeCalls,
  afterCalls,
  messages: messages.length,
  reports: reports.length,
  duration: 2500,
};
fs.writeFileSync(
  'log/translation-integration-20261107/client-background-subtitle-status-repro.json',
  JSON.stringify(result, null, 2) + '\n',
);
process.stdout.write(JSON.stringify(result) + '\n');
