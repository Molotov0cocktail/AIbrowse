/* global URL, setTimeout */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { installProbeNetworkAdmission } from './probe-network-admission.cjs';

// Electron WebRequest owns one slot: every registration replaces the previous one.
function fixture() {
  let current = null,
    nativeRegistrations = 0;
  const session = {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    on() {},
    webRequest: {
      onBeforeRequest(...args) {
        nativeRegistrations++;
        const [filter, listener] = args.length === 1 ? [null, args[0]] : args;
        current = listener === null ? null : { filter, listener };
      },
    },
  };
  const report = { network: { local: 0, denied: 0, provider: 0 } };
  const local = (url) => new URL(url).origin === 'http://127.0.0.1:4242';
  const pending = (url) => {
    const replies = [];
    const protocol = new URL(url).protocol;
    const matches =
      !current?.filter ||
      current.filter.urls.some((pattern) =>
        pattern === 'file://*/*' ? protocol === 'file:' : pattern.startsWith(protocol + '//'),
      );
    if (current && matches) current.listener({ url, id: 7 }, (value) => replies.push(value));
    else replies.push({ cancel: false });
    return replies;
  };
  const request = (url) => {
    const replies = pending(url);
    assert.equal(replies.length, 1);
    return replies[0];
  };
  return { session, report, local, pending, request, registrations: () => nativeRegistrations };
}
const base = 'http://127.0.0.1:4242/fixture';
const remote = 'https://192.0.2.1/private?key=do-not-log';
const install = (f) => installProbeNetworkAdmission(f.session, f.report, { local: f.local });

test('后装file-only安全层不能覆盖HTTP准入和计数（原缺陷反例）', () => {
  const f = fixture();
  install(f);
  let fileCalls = 0;
  f.session.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, (_d, cb) => {
    fileCalls++;
    cb({ cancel: true });
  });
  assert.deepEqual(f.request(base), { cancel: false });
  assert.deepEqual(f.request(remote), { cancel: true });
  assert.deepEqual(f.request('file:///C:/fixture.txt'), { cancel: true });
  assert.equal(fileCalls, 1);
  assert.deepEqual(f.report.network, { local: 1, denied: 1, provider: 0 });
  assert.equal(f.registrations(), 1);
});

test('ui全局deny仍拦本机HTTP和未知custom；合法资源仍走原监听', () => {
  const f = fixture();
  install(f);
  let calls = 0;
  f.session.webRequest.onBeforeRequest((d, cb) => {
    calls++;
    cb({ cancel: !d.url.startsWith('aibrowse-translation-ui://client/') });
  });
  assert.deepEqual(f.request(base), { cancel: true });
  assert.deepEqual(f.request('aibrowse-translation-ui://client/options.html'), { cancel: false });
  assert.deepEqual(f.request('other://secret'), { cancel: true });
  assert.deepEqual(f.request(remote), { cancel: true });
  assert.equal(calls, 3);
  assert.deepEqual(f.report.network, { local: 1, denied: 1, provider: 0 });
});

test('后装生产listener替代旧listener，不累加安全回调', () => {
  const f = fixture();
  install(f);
  let oldCalls = 0,
    newCalls = 0;
  f.session.webRequest.onBeforeRequest((_d, cb) => {
    oldCalls++;
    cb({ cancel: true });
  });
  f.session.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, (_d, cb) => {
    newCalls++;
    cb({ cancel: true });
  });
  assert.deepEqual(f.request(base), { cancel: false });
  assert.deepEqual(f.request('file:///test'), { cancel: true });
  assert.equal(oldCalls, 0);
  assert.equal(newCalls, 1);
});

test('两种null卸载仅清生产监听，本机门永久保留', () => {
  for (const withFilter of [false, true]) {
    const f = fixture();
    install(f);
    f.session.webRequest.onBeforeRequest((_d, cb) => cb({ cancel: true }));
    if (withFilter) f.session.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, null);
    else f.session.webRequest.onBeforeRequest(null);
    assert.deepEqual(f.request(base), { cancel: false });
    assert.deepEqual(f.request(remote), { cancel: true });
    assert.deepEqual(f.request('file:///test'), { cancel: false });
    assert.deepEqual(f.report.network, { local: 1, denied: 1, provider: 0 });
  }
});

test('HTTP(S)/WS(S)远程IP、不同端口和同名后缀均拒绝，custom/data不计网络', () => {
  const f = fixture();
  install(f);
  for (const url of [
    'http://192.0.2.1/',
    remote,
    'ws://192.0.2.1/',
    'wss://192.0.2.1/',
    'http://127.0.0.1:4243/',
    'http://127.0.0.1.example:4242/',
  ])
    assert.deepEqual(f.request(url), { cancel: true });
  for (const url of [
    'data:text/plain,fixture',
    'about:blank',
    'aibrowse-translation-ui://client/popup.html',
    'file:///test',
  ])
    assert.deepEqual(f.request(url), { cancel: false });
  assert.deepEqual(f.report.network, { local: 0, denied: 6, provider: 0 });
});

test('本机WS仅按显式local谓词允许且尊重当前生产拒绝', () => {
  const f = fixture();
  f.local = (url) => ['http://127.0.0.1:4242', 'ws://127.0.0.1:4242'].includes(new URL(url).origin);
  install(f);
  assert.deepEqual(f.request('ws://127.0.0.1:4242/socket'), { cancel: false });
  f.session.webRequest.onBeforeRequest((_d, cb) => cb({ cancel: true }));
  assert.deepEqual(f.request('ws://127.0.0.1:4242/socket'), { cancel: true });
  assert.equal(f.report.network.local, 2);
});

test('未知filter受控抛错并拒绝全部，后继合法登记恢复', () => {
  for (const filter of [
    { urls: ['<all_urls>'] },
    { urls: ['https://*/*'] },
    { urls: ['file://*/*'], extra: true },
    { urls: [] },
    null,
  ]) {
    const f = fixture();
    install(f);
    assert.throws(
      () => f.session.webRequest.onBeforeRequest(filter, (_d, cb) => cb({ cancel: false })),
      /网络采集器/,
    );
    assert.deepEqual(f.request(base), { cancel: true });
    assert.deepEqual(f.request('data:text/plain,fixture'), { cancel: true });
    f.session.webRequest.onBeforeRequest(null);
    assert.deepEqual(f.request(base), { cancel: false });
    assert.deepEqual(f.request(remote), { cancel: true });
  }
});

test('访问器filter和坏listener不执行输入getter，不能破坏准入', () => {
  const f = fixture();
  install(f);
  let calls = 0;
  assert.throws(
    () =>
      f.session.webRequest.onBeforeRequest(
        {
          get urls() {
            calls++;
            return ['file://*/*'];
          },
        },
        () => {},
      ),
    /网络采集器/,
  );
  assert.equal(calls, 0);
  for (const args of [[], [undefined], [false], [{ urls: ['file://*/*'] }, undefined]])
    assert.throws(() => f.session.webRequest.onBeforeRequest(...args), /网络采集器/);
  assert.deepEqual(f.request(remote), { cancel: true });
});

test('生产异步callback保持，重复callback和随后throw只回一次', async () => {
  const f = fixture();
  install(f);
  let complete;
  f.session.webRequest.onBeforeRequest((_d, cb) => {
    complete = cb;
  });
  const replies = f.pending(base);
  assert.equal(replies.length, 0);
  complete({ cancel: true });
  complete({ cancel: false });
  assert.deepEqual(replies, [{ cancel: true }]);
  f.session.webRequest.onBeforeRequest((_d, cb) => {
    cb({ cancel: false });
    throw Error('private body');
  });
  assert.deepEqual(f.request(base), { cancel: false });
  f.session.webRequest.onBeforeRequest(async () => {
    throw Error('private body');
  });
  const rejected = f.pending(base);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(rejected, [{ cancel: true }]);
});

test('生产异常/错误回执拒绝；不保存私有异常、URL或正文', () => {
  const f = fixture();
  install(f);
  f.session.webRequest.onBeforeRequest(() => {
    throw Error('do-not-log');
  });
  assert.deepEqual(f.request(base), { cancel: true });
  for (const response of [
    undefined,
    null,
    'allow',
    { cancel: 'false' },
    { redirectURL: remote },
    { cancel: false, extra: 'do-not-log' },
  ]) {
    f.session.webRequest.onBeforeRequest((_d, cb) => cb(response));
    assert.deepEqual(f.request(base), { cancel: true });
  }
  f.request(remote);
  assert(!JSON.stringify(f.report).includes('do-not-log'));
  assert(!JSON.stringify(f.report).includes('127.0.0.1'));
  assert(!JSON.stringify(f.report).includes('private'));
});

test('local异常或非布尔true拒绝，谓词每次HTTP只执行一次', () => {
  for (const value of [false, 'true', 1]) {
    const f = fixture();
    let count = 0;
    f.local = () => {
      count++;
      return value;
    };
    install(f);
    assert.deepEqual(f.request(base), { cancel: true });
    assert.equal(count, 1);
  }
  const f = fixture();
  f.local = () => {
    throw Error('private-url');
  };
  install(f);
  assert.deepEqual(f.request(base), { cancel: true });
  assert.equal(f.report.network.denied, 1);
});

test('同Session幂等安装不叠监听，不同owner拒绝；多Session互不替换', () => {
  const a = fixture(),
    b = fixture();
  install(a);
  install(b);
  install(a);
  assert.equal(a.registrations(), 1);
  assert.throws(
    () => installProbeNetworkAdmission(a.session, a.report, { local: () => true }),
    /网络采集器/,
  );
  a.session.webRequest.onBeforeRequest((_d, cb) => cb({ cancel: true }));
  assert.deepEqual(a.request(base), { cancel: true });
  assert.deepEqual(b.request(base), { cancel: false });
  assert.deepEqual(b.request(remote), { cancel: true });
});

function loadProductTs(file, cache = new Map()) {
  const resolved = path.resolve(file);
  if (cache.has(resolved)) return cache.get(resolved);
  const module = { exports: {} };
  cache.set(resolved, module.exports);
  const code = ts.transpileModule(fs.readFileSync(resolved, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const nativeRequire = createRequire(import.meta.url);
  const require = (name) => {
    if (name === '../logger') return { logWarn() {} };
    return name.startsWith('.')
      ? loadProductTs(path.resolve(path.dirname(resolved), name + '.ts'), cache)
      : nativeRequire(name);
  };
  new Function('require', 'module', 'exports', code)(require, module, module.exports);
  cache.set(resolved, module.exports);
  return module.exports;
}

test('实际installSessionSecurity后置file注册保留本机统计和远程IP拒绝', () => {
  const { installSessionSecurity } = loadProductTs('src/main/security/session-security.ts');
  const f = fixture();
  install(f);
  installSessionSecurity(f.session);
  assert.deepEqual(f.request(base), { cancel: false });
  assert.deepEqual(f.request(remote), { cancel: true });
  assert.deepEqual(f.request('file:///private'), { cancel: true });
  assert.deepEqual(f.report.network, { local: 1, denied: 1, provider: 0 });
  assert.equal(f.report.networkAdmission.productionDenials, 1);
});

test('实际ui-host回调和生产resourceName：本机HTTP仍拒绝，原资产精确放行', () => {
  const { translationUiResourceName } = loadProductTs('src/main/translation/ui-assets.ts');
  const source = fs.readFileSync('src/main/translation/ui-host.ts', 'utf8');
  const ast = ts.createSourceFile('ui-host.ts', source, ts.ScriptTarget.Latest, true);
  const callbacks = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(ast) === 'isolated.webRequest.onBeforeRequest'
    ) {
      assert.equal(node.arguments.length, 1);
      callbacks.push(node.arguments[0].getText(ast));
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.equal(callbacks.length, 1);
  const callback = new Function('translationUiResourceName', 'return (' + callbacks[0] + ')')(
    translationUiResourceName,
  );
  const f = fixture();
  install(f);
  f.session.webRequest.onBeforeRequest(callback);
  assert.deepEqual(f.request('aibrowse-translation-ui://client/options.html'), { cancel: false });
  for (const url of [
    base,
    'aibrowse-translation-ui://client/options.html?private=1',
    'aibrowse-translation-ui://client/unknown.html',
    'data:text/plain,private',
  ])
    assert.deepEqual(f.request(url), { cancel: true });
  assert.deepEqual(f.request(remote), { cancel: true });
  assert.deepEqual(f.report.network, { local: 1, denied: 1, provider: 0 });
  assert.equal(f.report.networkAdmission.productionDenials, 4);
});
