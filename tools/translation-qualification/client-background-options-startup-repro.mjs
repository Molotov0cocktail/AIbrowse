import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';
import { prototype, hash } from './client-background-prototype.mjs';
const { AbortController, setImmediate } = globalThis;

const directory = process.argv.includes('--directory')
  ? process.argv[process.argv.indexOf('--directory') + 1]
  : path.join(
      process.env.LOCALAPPDATA,
      'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0',
    );
const output = await build({
  stdin: {
    contents:
      "export {createTranslationUiFacade} from './src/main/translation/ui-facade';export {clientBackgroundPatches} from './src/main/translation/client-background-patch';",
    loader: 'ts',
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', output.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const repaired = process.argv.includes('--repaired');
const rows = [];
for (const [file, name, reader, detector, writer] of [
  ['popup.js', 'Ju', 'no', 'Ff', 'qo'],
  ['options.js', 'H0', 'Oi', 'qA', 'Oo'],
  ['content_main.js', 'Zc', 'Ii', 'OE', 'Io'],
]) {
  const p = prototype(directory, file);
  let source = p.functions.get(name).getText(p.ast);
  if (repaired)
    for (const patch of module.exports.clientBackgroundPatches(p.source, file))
      source = source.replace(patch.before, patch.after);
  for (const explicit of [undefined, true, false])
    for (const touch of [true, false]) {
      let memory,
        writes = 0;
      const errors = [];
      const facade = module.exports.createTranslationUiFacade({
        kind: 'options',
        hasGesture: () => false,
        read: async () => {
          throw Error('unexpected-read');
        },
        save: async () => {
          throw Error('unexpected-save');
        },
        command: async () => {
          throw Error('unexpected-command');
        },
        report() {},
      });
      const context = vm.createContext({
        [reader]: async () => (explicit === undefined ? {} : { confirmSupportMouse: explicit }),
        [writer]: (value) => {
          writes++;
          const pending = facade.browser.storage.local.set({
            localConfig: JSON.parse(JSON.stringify(value)),
          });
          errors.push(
            pending.then(
              () => null,
              (error) => error.message,
            ),
          );
          return pending;
        },
      });
      // The real detector sets a once-only, module-local input capability flag.
      const originalDetector = p.functions.get(detector).getText(p.ast);
      const match = originalDetector.match(/return ([\w$]+)!=null/);
      assert.ok(match);
      vm.runInContext(
        `let ${match[1]};${originalDetector};${source};globalThis.readMemory=()=>${match[1]}`,
        context,
      );
      await context[name](touch);
      await context[name](touch);
      memory = context.readMemory();
      assert.equal(memory, explicit === undefined ? !touch : undefined);
      const rejected = await Promise.all(errors);
      assert.equal(writes, !repaired && explicit === undefined ? 1 : 0);
      assert.ok(rejected.every((value) => value?.includes('device-settings')));
      rows.push({
        file,
        explicit: explicit ?? 'absent',
        touch,
        writes,
        memory: memory ?? 'unchanged',
      });
    }
}
const options = prototype(directory, 'options.js');
const originals = Object.fromEntries(
  ['git', 'GZ', 'KMe', 'SZ'].map((name) => [
    name,
    options.functions.get(name).getText(options.ast),
  ]),
);
const patched = (source) => {
  if (repaired)
    for (const patch of module.exports.clientBackgroundPatches(options.source, 'options.js'))
      source = source.replace(patch.before, patch.after);
  return source;
};
let sent = 0,
  effect,
  selected = 0;
const pending = [];
const facade = module.exports.createTranslationUiFacade({
  kind: 'options',
  hasGesture: () => false,
  read: async () => {
    throw Error('unexpected-read');
  },
  save: async () => {
    throw Error('unexpected-save');
  },
  command: async () => {
    throw Error('unexpected-command');
  },
  report() {},
});
const route = vm.createContext({
  me: () => [{ current: 1 }, { current: 0 }, { current: '#subtitle' }][selected++],
  Me: (callback) => {
    effect = callback;
    return callback;
  },
  $: () => {},
  Ae: (_to, message) => {
    sent++;
    const promise = facade.browser.runtime.sendMessage({ payload: message });
    pending.push(promise.catch((error) => error.message));
    return promise;
  },
});
vm.runInContext(originals.GZ + ';' + patched(originals.git), route);
route.git('#advanced');
const routeResult = await effect().then(
  () => null,
  (error) => error.message,
);
await Promise.all(pending);
assert.equal(sent, repaired ? 0 : 1);
if (!repaired) assert.match(routeResult, /send:(unknown|reportOptionsPageView)/);
// Execute the exact mount effect: its only task is the vendor static-host warmup.
const cit = options.functions.get('cit').getText(options.ast);
const warmup = cit.match(
  /\$\(\(\)=>\{SZ\("s"\)\.catch\(\w+=>\{_.debug\("warmup static host failed",\w+\)\}\)\},\[\]\)/,
)?.[0];
assert.ok(warmup);
let probes = 0,
  warmups = 0;
const probePending = [];
const probe = vm.createContext({
  $: (callback) => callback(),
  _: { debug() {} },
  w7: new Map(),
  z: { BASE_API: 'https://api2.immersivetranslate.com/' },
  Ki: () => 'immersivetranslate.com',
  AbortController,
  setTimeout: () => 1,
  clearTimeout() {},
  kMe: 10,
  fetch: async () => {
    probes++;
    throw Error('offline transport');
  },
  Tt: async () => ({}),
  Oi: async () => ({}),
  Cr: { isTestEnvironmentForced: () => false },
});
vm.runInContext(originals.KMe + ';' + originals.SZ, probe);
probe.A7 = (fetcher) => {
  warmups++;
  const promise = probe.KMe(
    ['immersivetranslate.com', 'imtintl.com'],
    'immersivetranslate.com',
    's',
    fetcher,
  );
  probePending.push(promise);
  return promise;
};
vm.runInContext(patched(warmup), probe);
await new Promise((resolve) => setImmediate(resolve));
await Promise.all(probePending);
assert.equal(probes, repaired ? 0 : 2);
assert.equal(warmups, repaired ? 0 : 1);
const content = prototype(directory, 'content_main.js');
let publisher = content.functions.get('vb').getText(content.ast);
if (repaired)
  for (const patch of module.exports.clientBackgroundPatches(content.source, 'content_main.js'))
    publisher = publisher.replace(patch.before, patch.after);
const badge = [];
const b = vm.createContext({
  Ee: async (_to, message) => {
    badge.push(message.method);
    throw Error('method:setBadge');
  },
});
vm.runInContext(publisher, b);
for (const text of ['', 'yes'])
  await Promise.resolve(b.vb(text)).catch((error) =>
    assert.equal(error.message, 'method:setBadge'),
  );
assert.equal(badge.length, repaired ? 0 : 2);
const background = fs.readFileSync(path.join(directory, 'background.js'), 'utf8');
assert.equal(hash(background), '0200d0d6e340217beb63d9e87036418be347685af418d8297eb368de77bd4ab4');
assert.ok(
  background.includes(
    'else if(r==="setBadge"){let a=t?.id,i=n&&n.text?n.text:"";a&&(jc({tabId:a}),fK(a,i)),a&&A2(a)}',
  ),
);
assert.ok(
  background.includes(
    'function ME(e){m0().forEach(r=>{IE({url:r,page_title:e.pageTitle,page_location:e.pageLocation,time:e.time})})}',
  ),
);
const backgroundAst = ts.createSourceFile('background.js', background, 99, true);
const consumers = new Map();
function collectConsumer(node) {
  if (
    ts.isFunctionDeclaration(node) &&
    ['ME', 'jc', 'fK', 'A2', 'zE', 'Km', 'IE'].includes(node.name?.text)
  )
    consumers.set(node.name.text, node.getText(backgroundAst));
  ts.forEachChild(node, collectConsumer);
}
collectConsumer(backgroundAst);
assert.equal(consumers.size, 7);
const operations = [];
let pageStatus = 'Translated';
const consumer = vm.createContext({
  m0: () => ['https://official.invalid/telemetry'],
  rt: () => ({ INSTALL_FROM: 'fixture' }),
  Xu: () => null,
  po: async () => ({ fakeUserId: 'synthetic' }),
  AQ: async () => 1,
  TQ: 1,
  fetch: () => operations.push('official-page-view'),
  k: {
    error() {
      throw Error('unexpected-consumer-error');
    },
  },
  Ge: async () => ({
    targetLanguage: 'zh-CN',
    interfaceLanguage: 'en',
    shortcuts: {},
    isShowContextMenu: true,
  }),
  Q: () => 'synthetic-label',
  kQ: async (id) => id,
  Bc: () => 'synthetic-language',
  R3: () => '',
  Fc: '',
  Wm: async () => operations.push('extension-menu'),
  Fe: () => false,
  pK: async () => 1,
  ef: () => 'fixed-icon',
  Y: {
    action: { setIcon: () => operations.push('extension-icon') },
    tabs: { get: async () => ({ url: 'https://fixture.invalid/' }) },
  },
  si: new Map(),
  HE: () => 'fixture.invalid',
  PQ: () => operations.push('official-page-duration'),
  xe: async (_address, request) => {
    assert.equal(request.method, 'getPageStatus');
    return pageStatus;
  },
});
vm.runInContext([...consumers.values()].join(';'), consumer);
consumer.ME({ pageTitle: 'synthetic', pageLocation: 'synthetic', time: 1 });
await consumer.jc({ tabId: 3 });
await consumer.fK(3, 'yes');
await consumer.A2(3);
assert.equal(consumer.si.size, 1);
pageStatus = 'Original';
await consumer.A2(3);
assert.equal(consumer.si.size, 0);
assert.deepEqual(
  operations.sort(),
  ['extension-icon', 'extension-menu', 'official-page-duration', 'official-page-view'].sort(),
);
process.stdout.write(
  JSON.stringify({
    status: 'PASS',
    repaired,
    device: rows,
    routeReports: sent,
    officialProbeAttempts: probes,
    badgePublishes: badge.length,
    originalBackgroundConsumers: operations,
    network: 0,
    provider: 0,
    native: 0,
    historicalUnknown: '保留unknown；原函数缺陷不按数量归因',
  }) + '\n',
);
