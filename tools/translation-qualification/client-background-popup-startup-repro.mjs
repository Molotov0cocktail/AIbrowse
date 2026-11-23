import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';

// Read only the fixed program files. No browser, profile, network or provider is used.
const directory = path.join(
  process.env.LOCALAPPDATA,
  'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0',
);
const digest = (value) => createHash('sha256').update(value).digest('hex');
function parse(file, expected) {
  const source = fs.readFileSync(path.join(directory, file), 'utf8');
  assert.equal(digest(source), expected);
  const ast = ts.createSourceFile(file, source, 99, true, ts.ScriptKind.JS);
  const nodes = [];
  function visit(node) {
    nodes.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  const one = (predicate) => {
    const found = nodes.filter(predicate);
    assert.equal(found.length, 1);
    return found[0];
  };
  const fn = (name) =>
    one((n) => ts.isFunctionDeclaration(n) && n.name?.text === name).getText(ast);
  return { source, ast, nodes, one, fn };
}
const popup = parse('popup.js', 'e7d197c2cf52d92a9a68021ae6cc04ae57eafef1514a65abcf7afdf18508d9b3');
const content = parse(
  'content_main.js',
  '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
);
const effect = popup.one(
  (n) =>
    ts.isCallExpression(n) &&
    n.expression.getText(popup.ast) === 'ce' &&
    n.arguments[0]?.getText(popup.ast).includes('key:"show_popup"'),
);
const dispatcher = popup.one(
  (n) => ts.isMethodDeclaration(n) && n.name.getText(popup.ast) === 'dispatchMessage',
);
const bundled = await build({
  stdin: {
    contents:
      "export {createTranslationUiFacade} from './src/main/translation/ui-facade';export {patchBackgroundUi,clientBackgroundPatches} from './src/main/translation/client-background-patch';",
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
const requests = [],
  promises = [],
  reports = [],
  commands = [],
  timers = [];
let gesture = false;
const facade = module.exports.createTranslationUiFacade({
  kind: 'popup',
  hasGesture: () => gesture,
  report: () => reports.push('unsupported'),
  read: async () => ({
    target: { id: 3, url: 'https://fixture.invalid/', title: 'fixture' },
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
        pcFloatBall: { enable: false },
      },
    },
  }),
  save: async () => {
    throw Error('unexpected-save');
  },
  command: async (method) => {
    commands.push(method);
    return 'Original';
  },
});
const context = vm.createContext({
  Be: facade.browser,
  Fs: () => true,
  mC: () => true,
  Ze: () => false,
  setTimeout: (callback) => {
    timers.push(callback);
  },
  g: {},
  E: 'ready',
  ye: { current: false },
  ce: (callback) => callback(),
});
vm.runInContext(
  `globalThis.transport=({${dispatcher.getText(popup.ast)}});${popup.fn('I0')}`,
  context,
);
// This is the real original transport method at its fixed tab-RPC boundary.
context.Le = async (destination, request) => {
  requests.push({ method: request.method, fields: Object.keys(request.data ?? {}).sort() });
  return context.transport.dispatchMessage(
    { type: destination.type, id: 3 },
    { payload: request },
    3,
    destination.topFrame,
  );
};
const originalSend = context.I0;
context.I0 = (...args) => {
  const pending = originalSend(...args);
  // Observe the otherwise-unhandled effect promise without changing its original result.
  promises.push(
    pending.then(
      () => ({ ok: true }),
      (error) => ({ ok: false, message: error.message }),
    ),
  );
  return pending;
};
vm.runInContext(effect.getText(popup.ast), context);
assert.deepEqual(await Promise.all(promises), [
  { ok: false, message: '原版控件暂不支持此操作：content:popupEventReport' },
]);
assert.deepEqual(requests, [{ method: 'popupEventReport', fields: ['key', 'params', 'trigger'] }]);
assert.equal(commands.length, 0);
assert.equal(timers.length, 0);
vm.runInContext(effect.getText(popup.ast), context);
assert.equal(promises.length, 1, '同实例重新渲染不应生成第二个调用');
context.E = 'boot';
context.ye.current = false;
vm.runInContext(effect.getText(popup.ast), context);
assert.equal(promises.length, 1, '未ready不调度');
await originalSend('getCurrentPageLanguage', false);
assert.equal(reports.length, 1, '非遥测已支持RPC继续成功');
const events = [];
const consumer = vm.createContext({ de: (value) => events.push(value) });
vm.runInContext(content.fn('A9e'), consumer);
consumer.A9e({ marker: 'synthetic-context' }, { key: 'show_popup', params: {}, trigger: 'popup' });
assert.equal(events.length, 1);
assert.equal(events[0].key, 'show_popup');
assert.equal(events[0].params.trigger, 'popup');
assert.equal(events[0].ctx.marker, 'synthetic-context');

// A fresh independent component has its own once-ref; this demonstrates possibility,
// not evidence that the historical native scene mounted two components.
context.E = 'ready';
context.ye = { current: false };
vm.runInContext(effect.getText(popup.ast), context);
assert.equal((await Promise.all(promises)).filter((value) => !value.ok).length, 2);
const patches = module.exports.clientBackgroundPatches(popup.source, 'popup.js');
const changed = patches.filter((patch) => patch.name.includes('skip-popup-startup-telemetry'));
assert.equal(changed.length, 1);
const patchedEffect = effect.getText(popup.ast).replace(changed[0].before, changed[0].after);
assert.notEqual(patchedEffect, effect.getText(popup.ast));
const beforeRequests = requests.length;
for (let instance = 0; instance < 3; instance++) {
  context.ye = { current: false };
  for (const phase of ['boot', 'ready', 'ready']) {
    context.E = phase;
    vm.runInContext(patchedEffect, context);
    assert.equal(context.ye.current, phase === 'ready');
  }
}
assert.equal(requests.length, beforeRequests);
await originalSend('getPageStatus', false);
assert.deepEqual(commands, ['getPageStatus']);
gesture = true;
await originalSend('translatePage', false);
await originalSend('restorePage', false);
assert.deepEqual(commands, ['getPageStatus', 'translatePage', 'restorePage']);
gesture = false;
const assembled = module.exports.patchBackgroundUi(popup.source, popup.source, 'popup.js');
new vm.Script(assembled.script);
assert.ok(assembled.script.includes(patchedEffect));
assert.equal(assembled.script.includes(effect.getText(popup.ast)), false);
assert.throws(
  () =>
    module.exports.patchBackgroundUi(popup.source + changed[0].before, popup.source, 'popup.js'),
  /不唯一/,
);
assert.throws(
  () =>
    module.exports.patchBackgroundUi(
      popup.source.replace(changed[0].before, ''),
      popup.source,
      'popup.js',
    ),
  /不唯一/,
);
process.stdout.write(
  JSON.stringify({
    status: 'PASS',
    checks: 16,
    knownDefect: 'show_popup调度未授权官方遥测RPC',
    sameInstanceRepeatRequests: 1,
    freshInstanceCanRepeat: true,
    historicalTwoErrorsAttribution: 'unknown',
    patchedStartupRequests: requests.length - beforeRequests - 3,
    mainCommands: commands.length,
    network: 0,
    provider: 0,
    originalEffectSha256: digest(effect.getText(popup.ast)),
    originalConsumerSha256: digest(content.fn('A9e')),
  }) + '\n',
);
