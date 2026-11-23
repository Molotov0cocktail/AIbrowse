import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';
import ts from 'typescript';
import { performance } from 'node:perf_hooks';

const source = fs.readFileSync('tools/translation-qualification/input-ui-harness.cjs', 'utf8');
const ast = ts.createSourceFile(
  'harness.cjs',
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.JS,
);
let wrapper;
function visit(node) {
  if (
    ts.isBinaryExpression(node) &&
    node.left.getText(ast) === 'ipcMain.handle' &&
    ts.isFunctionExpression(node.right)
  )
    wrapper = node.right.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert(wrapper, '实际IPC观察包装器缺失');
const authorityFactory = ast.statements.find(
  (node) =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'createSubtitleAuthorityObservation',
);
assert(authorityFactory, '实际私有授权关联观察器缺失');
const createObservation = () => vm.runInNewContext('(' + authorityFactory.getText(ast) + ')()');

function register(
  channel,
  handler,
  sender = {},
  observeSubtitleAuthority = createObservation(),
  senderFrame,
) {
  const report = { typedCalls: [], subtitleBegins: [], subtitleCancels: [], operations: [] };
  let invoke;
  const install = vm.runInNewContext('(' + wrapper + ')', {
    report,
    persist() {},
    win: undefined,
    observeSubtitleAuthority,
    probePerformance: performance,
    handle: function (name, callback) {
      assert.equal(name, channel);
      invoke = callback;
    },
  });
  install(channel, handler);
  return { report, invoke: (payload) => invoke({ sender, senderFrame }, payload) };
}
const copy = (value) => JSON.parse(JSON.stringify(value));

test('实际begin观察保留grant语义，认证信息仅交产品handler', async () => {
  const grant = {
    operationId: 'subtitle1',
    generation: 1,
    service: 'aibrowse-model',
    targetLanguage: 'zh-CN',
  };
  const payload = {
    leaseId: 'private-lease-sentinel',
    nonce: 'private-nonce-sentinel',
    operationId: 'subtitle1',
    mediaId: 'media1',
    trackId: 'track1',
    trackRevision: 1,
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    cues: [{ id: 'cue1', start: 0.5, end: 1.2, text: 'Ada counted ' }],
  };
  const { report, invoke } = register('translation-content:begin-subtitle', (_event, received) => {
    assert.equal(received, payload);
    return grant;
  });
  assert.equal(await invoke(payload), grant);
  assert.deepEqual(copy(report.subtitleBegins), [
    {
      authority: 1,
      payload: Object.fromEntries(
        Object.entries(payload).filter(([key]) => !['leaseId', 'nonce'].includes(key)),
      ),
      returned: true,
      grant,
    },
  ]);
  assert.equal(Object.hasOwn(report.operations[0], 'ok'), false, 'grant不应被误记为ok=false');
  assert(!JSON.stringify(report).includes('private-'));
});

test('cancel观察区分真实false与true，并保留抛错事实', async () => {
  for (const result of [true, false]) {
    const { report, invoke } = register('translation-content:cancel-subtitle', () => result);
    assert.equal(
      await invoke({
        leaseId: 'private-lease',
        nonce: 'private-nonce',
        operationId: 'subtitle1',
        generation: 1,
      }),
      result,
    );
    assert.deepEqual(copy(report.subtitleCancels), [
      {
        authority: 1,
        payload: { operationId: 'subtitle1', generation: 1 },
        returned: true,
        result,
      },
    ]);
    assert.equal(report.operations[0].ok, result);
    assert(!JSON.stringify(report).includes('private-'));
  }
  const { report, invoke } = register('translation-content:begin-subtitle', () => {
    throw Error('controlled');
  });
  await assert.rejects(invoke({ operationId: 'subtitle1' }), /controlled/);
  assert.equal(report.subtitleBegins[0].returned, false);
  assert.equal(Object.hasOwn(report.subtitleBegins[0], 'grant'), false);
});

test('subtitle typed批次记真实媒体采样，失败不伪造零时刻', async () => {
  const payload = {
    requestId: 'request1',
    leaseId: 'private-lease',
    nonce: 'private-nonce',
    subtitleOperation: { operationId: 'subtitle1', generation: 1 },
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    paragraphs: [{ id: 'cue1', text: 'Ada counted ' }],
  };
  for (const fails of [false, true]) {
    const order = [];
    const { report, invoke } = register(
      'translation-content:translate',
      () => {
        order.push('product');
        return { ok: true };
      },
      {
        async executeJavaScript(code) {
          assert(code.includes("HTMLMediaElement.prototype,'currentTime'"));
          order.push('media-sample');
          if (fails) throw Error('document-gone');
          return 0.75;
        },
      },
    );
    await invoke(payload);
    assert.deepEqual(order, ['media-sample', 'product']);
    assert.deepEqual(copy(report.typedCalls), [
      {
        requestId: payload.requestId,
        subtitleOperation: payload.subtitleOperation,
        authority: 1,
        sourceLanguage: payload.sourceLanguage,
        targetLanguage: payload.targetLanguage,
        paragraphs: payload.paragraphs,
        mediaTime: fails ? null : 0.75,
      },
    ]);
    assert(!JSON.stringify(report).includes('private-'));
  }
});

test('设置重装可重置局部ID，观察器以私有授权配对关联且不导出秘密', async () => {
  const observe = createObservation();
  const first = { leaseId: 'private-first', nonce: 'private-one' };
  const second = { leaseId: 'private-second', nonce: 'private-two' };
  assert.equal(observe(first), 1);
  assert.equal(observe({ ...first }), 1);
  assert.equal(observe(second), 2);
  assert.equal(observe({ ...first, nonce: 'private-renewed' }), 3);
  assert.equal(observe({ leaseId: 'missing' }), null);
  assert.equal(
    observe({
      get leaseId() {
        throw Error('getter must not run');
      },
      nonce: 'n',
    }),
    null,
  );
  const begin = register('translation-content:begin-subtitle', () => null, {}, observe);
  const translate = register(
    'translation-content:translate',
    () => ({ ok: false }),
    {
      executeJavaScript: async () => 0.75,
    },
    observe,
  );
  for (const auth of [first, second]) {
    await begin.invoke({ ...auth, operationId: 'subtitle8' });
    await translate.invoke({
      ...auth,
      requestId: 'client_1',
      subtitleOperation: {
        operationId: 'subtitle8',
        generation: 1,
      },
    });
  }
  assert.deepEqual(
    begin.report.subtitleBegins.map((x) => x.authority),
    [1, 2],
  );
  assert.deepEqual(
    translate.report.typedCalls.map((x) => x.authority),
    [1, 2],
  );
  assert.equal(JSON.stringify([begin.report, translate.report]).includes('private-'), false);
});

test('授权关联观测的容量耗尽不捏造新身份，已知配对保持', () => {
  const observe = createObservation();
  for (let i = 0; i < 1024; i++) assert.equal(observe({ leaseId: 'l' + i, nonce: 'n' }), i + 1);
  assert.equal(observe({ leaseId: 'overflow', nonce: 'n' }), null);
  assert.equal(observe({ leaseId: 'l0', nonce: 'n' }), 1);
});

test('BYOK实际handler观察保留主frame和返回语义，不记录payload或未审核路由', async () => {
  const route = 'aibrowse-translation-ui://client/options.html#services/custom1';
  for (const [method, result, wanted, ok] of [
    ['byokOpen', { ok: true, data: true }, true, true],
    ['byokOpen', { ok: true, data: false }, false, false],
    ['byokState', { ok: true, data: { hasKey: false } }, false, true],
    ['byokState', { ok: true, data: { hasKey: true } }, true, true],
    ['byokState', { ok: true, data: { hasKey: true, extra: 'private-extra' } }, null, false],
    ['byokOpen', true, null, false],
    ['byokState', { hasKey: true }, null, false],
    ['byokOpen', { ok: false, error: 'private-error' }, null, false],
  ]) {
    const frame = { url: route },
      sender = { id: 17, mainFrame: frame };
    const { report, invoke } = register(
      'translation-ui:request',
      () => result,
      sender,
      createObservation(),
      frame,
    );
    await invoke({ method, data: { secret: 'private-payload' } });
    const row = report.byokRequests[0];
    assert.equal(row.senderId, 17);
    assert.equal(row.frameUrl, route);
    assert.equal(row.mainFrame, true);
    assert.equal(row.returned, true);
    assert.equal(row.ok, ok);
    assert.equal(row.result, wanted);
    assert(row.returnedAtMs >= row.receivedAtMs && row.receivedAtMs >= 0);
    assert.equal(JSON.stringify(report).includes('private-'), false);
  }
  const child = { url: 'aibrowse-translation-ui://client/options.html#private-key' };
  const failed = register(
    'translation-ui:request',
    () => {
      throw Error('private-error');
    },
    { id: 19, mainFrame: {} },
    createObservation(),
    child,
  );
  await assert.rejects(failed.invoke({ method: 'byokOpen', data: {} }), /private-error/);
  const row = failed.report.byokRequests[0];
  assert.equal(row.frameUrl, null);
  assert.equal(row.mainFrame, false);
  assert.equal(row.returned, false);
  assert.equal(row.ok, false);
  assert.equal(row.result, null);
  assert(row.returnedAtMs >= row.receivedAtMs);
  assert.equal(JSON.stringify(failed.report).includes('private-'), false);
  const wrongChannel = register('translation-content:translate', () => true);
  await wrongChannel.invoke({ method: 'byokOpen' });
  assert.equal(wrongChannel.report.byokRequests, undefined);
});

test('实际UIHost注册回调与观测器整装解包，成功/无Key/拒绝不混淆', async () => {
  const hostSource = fs.readFileSync('src/main/translation/ui-host.ts', 'utf8');
  const hostAst = ts.createSourceFile('ui-host.ts', hostSource, ts.ScriptTarget.Latest, true);
  let registration;
  function visitHost(node) {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(hostAst) === 'ipc.handle' &&
      node.arguments[0]?.getText(hostAst) === 'TRANSLATION_UI_CHANNEL'
    )
      registration = node.getText(hostAst);
    ts.forEachChild(node, visitHost);
  }
  visitHost(hostAst);
  assert(registration);
  const script = ts.transpileModule(registration, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const [method, data, wanted] of [
    ['byokOpen', true, true],
    ['byokState', { hasKey: true }, true],
    ['byokState', { hasKey: false }, false],
    ['byokOpen', null, null],
  ]) {
    const frame = { url: 'aibrowse-translation-ui://client/options.html#services/custom1' };
    const sender = { id: 29, mainFrame: frame };
    let observed;
    const context = vm.createContext({
      ipc: {
        handle(channel, handler) {
          observed = register(channel, handler, sender, createObservation(), frame);
        },
      },
      TRANSLATION_UI_CHANNEL: 'translation-ui:request',
      authority: {
        handle: async () => {
          if (data === null) throw Error('private-denial');
          return data;
        },
      },
    });
    vm.runInContext(script, context);
    await observed.invoke({ method, data: {} });
    const receipt = observed.report.byokRequests[0];
    assert.equal(receipt.returned, true);
    assert.equal(receipt.ok, wanted !== null);
    assert.equal(receipt.result, wanted);
    assert.equal(JSON.stringify(observed.report).includes('private-'), false);
  }
});

test('原生确认观测记录真正代答选择，目标不匹配仍保留旧选择语义', async () => {
  const functions = {};
  function collect(node) {
    if (
      ts.isBinaryExpression(node) &&
      ['dialog.showMessageBox', 'dialog.showMessageBoxSync'].includes(node.left.getText(ast))
    )
      functions[node.left.getText(ast)] = node.right.getText(ast);
    ts.forEachChild(node, collect);
  }
  collect(ast);
  const report = { dialogs: [] };
  const context = { report, persist() {}, input: { base: 'http://127.0.0.1:9' } };
  const asyncDialog = vm.runInNewContext('(' + functions['dialog.showMessageBox'] + ')', context);
  const syncDialog = vm.runInNewContext(
    '(' + functions['dialog.showMessageBoxSync'] + ')',
    context,
  );
  for (const [title, detail, response] of [
    ['确认 API Key 的发送目标', 'http://127.0.0.1:9/v1', 1],
    ['确认 API Key 的发送目标', 'private-detail', 0],
    ['其他', 'http://127.0.0.1:9', 0],
  ]) {
    const actual = await asyncDialog({
      title,
      detail,
      message: '确认目标',
      buttons: ['取消', '确认'],
    });
    assert.equal(actual.response, response);
    assert.equal(report.dialogs.at(-1).selectedResponse, actual.response);
  }
  assert.equal(syncDialog({ message: '同步', buttons: ['确定'] }), 0);
  assert.equal(report.dialogs.at(-1).selectedResponse, 0);
  assert.equal(JSON.stringify(report).includes('private-detail'), false);
});

test('旧purpose与无purpose调用维持原观察语义', async () => {
  for (const purpose of ['inputOperation', 'hoverOperation', 'selectionOperation', null]) {
    let samples = 0;
    const { report, invoke } = register('translation-content:translate', () => ({ ok: true }), {
      executeJavaScript() {
        samples++;
        throw Error('不应采样');
      },
    });
    const payload = {
      requestId: 'request1',
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      paragraphs: [{ id: 'p0', text: 'Original.' }],
      ...(purpose ? { [purpose]: { operationId: 'operation1', generation: 1 } } : {}),
    };
    await invoke(payload);
    assert.equal(samples, 0);
    assert.deepEqual(copy(report.typedCalls), purpose ? [payload] : []);
    assert.equal(report.operations[0].ok, true);
  }
});

test('真实console观察同时覆盖用户页字幕异常与原UI，普通信息和应用根页分开', () => {
  let consoleObserver;
  function findObserver(node) {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(ast) === 'wc.on' &&
      node.arguments[0]?.getText(ast) === "'console-message'" &&
      node.arguments[1]?.getText(ast).includes('report.pageErrors')
    )
      consoleObserver = node.arguments[1].getText(ast);
    ts.forEachChild(node, findObserver);
  }
  findObserver(ast);
  assert(consoleObserver, '真实用户页异常观察器缺失');
  const report = {
    pageErrors: [],
    uiErrors: [],
    pageErrorsOverflow: false,
    uiErrorsOverflow: false,
  };
  let url = 'http://127.0.0.1:31415/fixture';
  const observe = vm.runInNewContext('(' + consoleObserver + ')', {
    report,
    input: { sentinel: 'sentinel-private' },
    wc: { id: 7, getURL: () => url },
    documentGeneration: 1,
    local: (value) => value.startsWith('http://127.0.0.1:31415/'),
    persist() {},
  });
  observe({ message: 'ordinary progress', level: 'info' });
  assert.equal(report.pageErrors.length, 0);
  observe({ message: 'caption sentinel-private failure', level: 'error' });
  assert.deepEqual(copy(report.pageErrors), [
    { message: 'caption [REDACTED] failure', level: 'error', pageId: 7, documentGeneration: 1 },
  ]);
  observe({ message: 'Uncaught (in promise) Error: caption source failed', level: 'info' });
  assert.equal(report.pageErrors.length, 2);
  url = 'aibrowse-translation-ui://client/popup.html';
  observe({ message: 'Original UI Error', level: 'error' });
  assert.deepEqual(copy(report.uiErrors), ['Original UI Error']);
  assert.equal(report.pageErrors.length, 2);
  url = 'file:///application/root.html';
  observe({ message: 'Application root Error', level: 'error' });
  assert.equal(report.uiErrors.length, 1);
  assert.equal(report.pageErrors.length, 2);
  assert(!JSON.stringify(report).includes('sentinel-private'));
  url = 'aibrowse-translation-ui://client/popup.html';
  observe({ message: 'plain unknown fault', level: 'error' });
  assert.equal(report.uiErrors.at(-1), 'plain unknown fault');
  for (let index = 0; index < 49; index++) observe({ message: 'Error: bounded', level: 'error' });
  assert.equal(report.uiErrors.length, 50);
  assert.equal(report.uiErrorsOverflow, true);
  url = 'http://127.0.0.1:31415/fixture';
  for (let index = 0; index < 49; index++) observe({ message: 'Error: bounded', level: 'error' });
  assert.equal(report.pageErrors.length, 50);
  assert.equal(report.pageErrorsOverflow, true);
});
