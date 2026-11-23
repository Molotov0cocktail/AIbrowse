/* global require, process, setTimeout, clearTimeout, URL, window, document, HTMLTextAreaElement, console */
/* eslint-disable @typescript-eslint/no-require-imports */
// Runs the ordinary product entry; only isolated fixtures, network admission and native input are harness-owned.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { app, BrowserWindow, dialog, webContents, ipcMain, clipboard } = require('electron');
const root = process.env.AIBROWSE_SIDE_TEXT_UI_ROOT;
assert(root && path.isAbsolute(root));
const input = JSON.parse(fs.readFileSync(path.join(root, 'input.json'), 'utf8'));
const repository = fs.realpathSync(input.repository);
const relative = path.relative(path.join(repository, 'log/translation-integration-20261107'), root);
assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
for (const [file, digest] of Object.entries(input.binding))
  assert.equal(
    createHash('sha256')
      .update(fs.readFileSync(path.join(repository, file)))
      .digest('hex'),
    digest,
  );
const profile = path.join(root, 'profile');
app.setPath('userData', profile);
app.setPath('sessionData', path.join(root, 'session'));
app.setAppPath(repository);
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
for (const key of Object.keys(process.env))
  if (key.startsWith('AIBROWSE_')) delete process.env[key];
process.env.AIBROWSE_USER_DATA_DIR = profile;
const report = {
  completed: false,
  willQuit: false,
  error: null,
  checks: {},
  network: { local: 0, denied: 0, provider: 0 },
  dialogs: [],
  captures: [],
  inputs: [],
  typedCalls: [],
  freeCalls: [],
  scenario: input.scenario,
  operations: [],
  nativeScripts: [],
  clicks: [],
  uiErrors: [],
  pausedErrors: [],
  navigations: [],
};
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2));
const handle = ipcMain.handle;
ipcMain.handle = function (channel, handler) {
  if (!channel.startsWith('translation')) return handle.call(this, channel, handler);
  return handle.call(this, channel, async (event, ...args) => {
    const method = args[0]?.method;
    const operation = {
      channel,
      method: [
        'read',
        'save',
        'command',
        'gesture',
        'sideTextBegin',
        'sideTextTranslate',
        'sideTextCancel',
        'glossary',
        'glossaryFile',
      ].includes(method)
        ? method
        : null,
    };
    if (channel === 'translation:panel-bounds') operation.bounds = args[0];
    if (channel === 'translation:panel-bounds' && win)
      operation.owner = {
        visible: win.isVisible(),
        minimized: win.isMinimized(),
        size: win.getContentSize(),
      };
    if (method === 'sideTextTranslate')
      report.typedCalls.push(JSON.parse(JSON.stringify(args[0].data)));
    const command = args[0]?.data?.name;
    if (
      ['getPageStatus', 'translatePage', 'restorePage', 'switchTranslationMode'].includes(command)
    )
      operation.command = command;
    if (method === 'glossary') operation.glossary = command;
    report.operations.push(operation);
    try {
      const result = await handler(event, ...args);
      operation.returned = true;
      operation.ok = result?.ok === true || result === true;
      if (method === 'glossaryFile') operation.fileStatus = result?.data?.status ?? null;
      return result;
    } catch (error) {
      operation.returned = false;
      throw error;
    } finally {
      persist();
    }
  });
};
app.on('web-contents-created', (_event, wc) => {
  wc.on('did-start-navigation', (details) => {
    if (
      typeof details?.url === 'string' &&
      details.url.startsWith('aibrowse-translation-ui://client/options.html')
    ) {
      report.navigations.push({
        url: details.url,
        isMainFrame: details.isMainFrame,
        isSameDocument: details.isSameDocument,
        operationIndex: report.operations.length,
      });
      persist();
    }
  });
  wc.on('console-message', (details) => {
    if (!wc.getURL().startsWith('aibrowse-translation-ui://client/')) return;
    const message = details.message ?? '';
    if (report.uiErrors.length < 50 && /Error|原版控件|未完成|失败/.test(message)) {
      report.uiErrors.push(message.replaceAll(input.sentinel, '[REDACTED]').slice(0, 500));
      persist();
    }
  });
  const execute = wc.executeJavaScriptInIsolatedWorld;
  wc.executeJavaScriptInIsolatedWorld = function (world, scripts, ...args) {
    if (world !== 2417) return execute.call(this, world, scripts, ...args);
    const code = scripts[0]?.code ?? '';
    const phase = code.includes('runContentMain')
      ? 'install'
      : code.includes('__aibrowseTranslationCommand')
        ? 'command'
        : 'bootstrap-or-read';
    const record = { phase, length: code.length };
    report.nativeScripts.push(record);
    const promise = execute.call(this, world, scripts, ...args);
    void promise.then(
      (result) => {
        record.returned = true;
        record.resultType = typeof result;
        if (typeof result === 'boolean') record.result = result;
        else if (result && typeof result === 'object') record.ok = result.ok === true;
        persist();
      },
      () => {
        record.returned = false;
        persist();
      },
    );
    return promise;
  };
});
const check = (name, value) => {
  report.checks[name] = value === true;
  persist();
  assert.equal(value, true, name);
};
const local = (url) => {
  try {
    return new URL(url).origin === input.base;
  } catch {
    return false;
  }
};
app.on('session-created', (session) => {
  session.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (details, callback) => {
      if (local(details.url)) report.network.local++;
      else report.network.denied++;
      callback({ cancel: !local(details.url) });
    },
  );
});
const nativeFetch = globalThis.fetch;
globalThis.fetch = function (resource, options) {
  const url =
    typeof resource === 'string' || resource instanceof URL ? String(resource) : resource.url;
  const parsed = new URL(url);
  if (
    [
      'https://translate-pa.googleapis.com/v1/translateHtml',
      'https://edge.microsoft.com/translate/translatetext',
    ].includes(parsed.origin + parsed.pathname)
  ) {
    assert(input.scenario === 'matrix');
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    const google = parsed.hostname === 'translate-pa.googleapis.com',
      body = JSON.parse(options.body);
    const texts = google ? body[0][0] : body,
      target = google ? body[0][2] : parsed.searchParams.get('to');
    assert(texts.every((text) => text === 'A green bicycle waits near the library.'));
    assert(report.freeCalls.length + report.network.provider < 20);
    report.freeCalls.push({ service: google ? 'google' : 'bing', target, texts });
    persist();
    return Promise.resolve(
      new globalThis.Response(
        JSON.stringify(
          google
            ? [texts.map((text) => ['合成免费译文 ' + target + ' ' + text])]
            : texts.map((text) => ({
                translations: [{ text: '合成免费译文 ' + target + ' ' + text }],
              })),
        ),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    );
  }
  if (!local(url) || new URL(url).pathname !== '/v1/chat/completions') {
    report.network.denied++;
    return Promise.reject(new Error('拒绝计划外网络'));
  }
  assert(report.freeCalls.length + report.network.provider < 20);
  report.network.provider++;
  return nativeFetch(resource, options);
};
for (const protocol of ['node:http', 'node:https']) {
  const module = require(protocol);
  for (const method of ['get', 'request'])
    module[method] = function () {
      report.network.denied++;
      throw new Error('本轮禁止Node网络');
    };
}
dialog.showMessageBoxSync = (...args) => {
  const value = args.at(-1);
  report.dialogs.push({ message: value.message, buttons: value.buttons });
  persist();
  return 0;
};
dialog.showMessageBox = async (...args) => {
  const value = args.at(-1);
  report.dialogs.push({ message: value.message, buttons: value.buttons });
  persist();
  return {
    response:
      value.title === '确认 API Key 的发送目标' && value.detail?.includes(input.base) ? 1 : 0,
    checkboxChecked: false,
  };
};
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(label, read, milliseconds = 15000) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    const result = await read();
    if (result) return result;
    await delay(80);
  }
  throw new Error(label + '超时');
}
let win;
const js = (code) => win.webContents.executeJavaScript(code, true);
const invoke = (space, method, ...args) =>
  js(
    `window.aibrowse[${JSON.stringify(space)}][${JSON.stringify(method)}](...${JSON.stringify(args)})`,
  );
async function click(
  wc,
  text,
  selector = 'button,a,.footer-link-btn,[role="option"],[role="menuitem"]',
) {
  const clickToken = 'qualification-click:' + randomUUID() + ':';
  let actual = null;
  const observeClick = (details) => {
    if (!details.message?.startsWith(clickToken)) return;
    try {
      actual = JSON.parse(details.message.slice(clickToken.length));
    } catch {
      /* Malformed diagnostic events are not evidence. */
    }
  };
  wc.on('console-message', observeClick);
  await wc.executeJavaScript(
    `window.addEventListener('click',event=>{console.log(${JSON.stringify(clickToken)}+JSON.stringify({trusted:event.isTrusted,expected:event.target.closest(${JSON.stringify(selector)})?.textContent.trim()===${JSON.stringify(text)},tag:event.target.tagName,button:event.target.closest('button')?.id??null,clientX:event.clientX,clientY:event.clientY,scrollY,innerWidth,innerHeight,devicePixelRatio}));},{capture:true,once:true})`,
  );
  const point = await until('原控件:' + text, () =>
    wc.executeJavaScript(
      `(async()=>{const es=[...document.querySelectorAll(${JSON.stringify(selector)})].filter(e=>e.textContent.trim()===${JSON.stringify(text)}&&e.getBoundingClientRect().width>0);for(const e of es){e.scrollIntoView({block:'center',behavior:'instant'});await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));const r=e.getBoundingClientRect();const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);const hit=document.elementFromPoint(x,y);if(hit===e||e.contains(hit))return {x,y};}globalThis.__qualificationHitTargets=es.map(e=>{const r=e.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {id:e.id,disabled:e.disabled,visibility:getComputedStyle(e).visibility,pointerEvents:getComputedStyle(e).pointerEvents,rect:{x:r.x,y:r.y,width:r.width,height:r.height},hit:{tag:hit?.tagName,id:hit?.id,class:hit?.className}}});return null})()`,
    ),
  );
  const before = await wc.executeJavaScript(
    `(()=>{const e=document.elementFromPoint(${point.x},${point.y});const b=document.getElementById('translate-button');const r=b?.getBoundingClientRect();return {hit:e?.tagName,button:e?.closest('button')?.id??null,scrollY,rect:r?{x:r.x,y:r.y,width:r.width,height:r.height}:null}})()`,
  );
  wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
  wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
  try {
    await until('原控件可信点击事件', () => actual, 3000);
  } finally {
    wc.removeListener('console-message', observeClick);
  }
  report.clicks.push({
    label: text,
    point,
    before,
    zoom: wc.isDestroyed() ? null : wc.getZoomFactor(),
    actual,
  });
  persist();
  assert(actual?.expected === true && actual.trusted === true, '原控件可信点击未命中');
}
const text = (wc) => wc.executeJavaScript('document.body.innerText');
async function capture(wc, name) {
  const data = (await wc.capturePage()).toPNG();
  assert(data.length > 1000);
  const file = path.join(root, 'captures', name + '.png');
  fs.writeFileSync(file, data);
  report.captures.push({ name, file, sha256: createHash('sha256').update(data).digest('hex') });
}
async function popup() {
  await js(`document.querySelector('[aria-label="沉浸式翻译"]').click()`);
  return until('原popup', () =>
    webContents
      .getAllWebContents()
      .find(
        (wc) => wc.getURL() === 'aibrowse-translation-ui://client/popup.html' && !wc.isLoading(),
      ),
  );
}
async function choose(wc, selector) {
  const control = await until('原控件' + selector, () =>
    wc.executeJavaScript(
      `(()=>{const e=document.querySelector(${JSON.stringify(selector)});return e?{label:e.textContent.trim()}:null})()`,
    ),
  );
  await click(wc, control.label, selector);
}

async function chooseLabel(
  wc,
  pattern,
  selector = 'button,a,[role="button"],.more-settings-action-button',
) {
  const label = await until('原入口:' + pattern, () =>
    wc.executeJavaScript(
      `(()=>{const re=new RegExp(${JSON.stringify(pattern)});return [...document.querySelectorAll(${JSON.stringify(selector)})].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.textContent.trim()).find(s=>re.test(s))})()`,
    ),
  );
  await click(wc, label, selector);
}
async function run() {
  await until('产品bridge', async () => (await invoke('tabs', 'list')).length > 0);
  await until('产品存储', () =>
    js(`window.aibrowse.getConversationStorageStatus().then(s=>s.state==='ready')`),
  );
  check('ordinaryEntry', app.getPath('userData') === profile && !app.isPackaged);
  // Native layout is only meaningful in a visible owner; automated startup may precede first paint.
  report.ownerBeforeShow = { visible: win.isVisible(), minimized: win.isMinimized() };
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  await until('测试主窗可见', () => win.isVisible() && !win.isMinimized());
  const configured = await js(
    `(async()=>{const p=window.aibrowse.config.providers;return await p.setKey('openai-compatible',${JSON.stringify(input.sentinel)})&&await p.set({providerId:'openai-compatible',baseUrl:${JSON.stringify(input.base + '/v1')},model:'translation-fixture'})})()`,
  );
  check('providerConfigured', configured);
  const tab = await invoke('tabs', 'create', input.base + '/fixture');
  await invoke('tabs', 'activate', tab.id);
  const page = await until('用户页面', () =>
    webContents
      .getAllWebContents()
      .find((wc) => wc.getURL() === input.base + '/fixture' && !wc.isLoading()),
  );
  const ui = await popup();
  await until('原popup', async () => (await text(ui)).includes('翻译服务'));
  await choose(ui, '#translation-service-select');
  await choose(ui, '.custom-select-item[value="custom1"]:not(.default)');
  await until('模型服务显示', () =>
    ui.executeJavaScript(
      `document.querySelector('#translation-service-select')?.textContent.trim()==='AIbrowse 模型服务'`,
    ),
  );
  report.popupControls = await ui.executeJavaScript(
    `[...document.querySelectorAll('button,a,[role="button"]')].map(e=>({text:e.textContent.trim(),title:e.title,aria:e.getAttribute('aria-label'),class:e.className})).slice(0,80)`,
  );
  persist();
  await chooseLabel(
    ui,
    '更多功能|More Features',
    '.footer-link-btn-right,.popup-footer .setting[title]',
  );
  await chooseLabel(ui, '开启侧边栏|Open Side Panel', '.more-settings-action-button');
  const side = await until('原side视图', () =>
    webContents
      .getAllWebContents()
      .find(
        (wc) =>
          wc.getURL() === 'aibrowse-translation-ui://client/side-panel.html' && !wc.isLoading(),
      ),
  );
  await until('原textarea', () => side.executeJavaScript(`!!document.querySelector('textarea')`));
  check(
    'originalSide',
    await side.executeJavaScript(
      `document.querySelectorAll('script[src*="side-panel.js"]').length===1`,
    ),
  );
  const view = win.contentView.children.find((child) => child.webContents === side);
  const pageView = win.contentView.children.find((child) => child.webContents === page);
  check(
    'nativeOwnedView',
    !!view &&
      !!pageView &&
      !BrowserWindow.getAllWindows().some((value) => value !== win && value.webContents === side),
  );
  report.bounds = await until('实际停靠', async () => {
    const expected = await js(
      `(()=>{const r=document.querySelector('.translation-panel-body')?.getBoundingClientRect();return r?{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)}:null})()`,
    );
    const actual = view.getBounds(),
      user = pageView.getBounds();
    report.lastBounds = {
      expected,
      actual,
      user,
      owner: { visible: win.isVisible(), minimized: win.isMinimized(), size: win.getContentSize() },
    };
    persist();
    if (
      !expected ||
      expected.width < 100 ||
      expected.height < 100 ||
      !Object.keys(expected).every((key) => Math.abs(expected[key] - actual[key]) <= 1)
    )
      return null;
    return { expected, actual, user };
  });
  const { actual: a, user: b } = report.bounds;
  check(
    'boundsAndNoOverlap',
    a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y,
  );
  check(
    'singleInstance',
    webContents
      .getAllWebContents()
      .filter((wc) => wc.getURL() === 'aibrowse-translation-ui://client/side-panel.html').length ===
      1,
  );
  await runScenario(side, page);
  report.completed = true;
  persist();
  app.quit();
}
let started = false;
app.on('browser-window-created', (_event, value) => {
  if (started) return;
  started = true;
  win = value;
  void run().catch(async (error) => {
    report.error = String(error.stack ?? error).replaceAll(input.sentinel, '[REDACTED]');
    report.failureUi = [];
    try {
      await capture(win.webContents, 'failure-main');
    } catch {
      /* Keep other diagnostics if capture is unavailable. */
    }
    for (const wc of webContents.getAllWebContents()) {
      if (!wc.getURL().startsWith('aibrowse-translation-ui://client/')) continue;
      try {
        report.failureUi.push({
          url: wc.getURL(),
          controls: await wc.executeJavaScript(
            `[...document.querySelectorAll('button,a,textarea,[role="button"],[title],.footer-link-btn,.more-settings-action-button')].map(e=>({tag:e.tagName,text:e.textContent.trim().slice(0,120),title:e.title,class:e.className,rect:e.getBoundingClientRect().toJSON()})).slice(0,100)`,
          ),
        });
        await capture(wc, 'failure-' + wc.id);
      } catch {
        /* A closing original view is represented by its lifecycle evidence. */
      }
    }
    persist();
    app.quit();
  });
});
const timer = setTimeout(() => {
  report.error = '180秒预算耗尽';
  persist();
  app.exit(1);
}, 175000);
app.on('will-quit', () => {
  report.willQuit = true;
  clearTimeout(timer);
  persist();
});
process.on('exit', persist);
persist();
require(path.join(repository, 'out/main/index.js'));
async function runScenario(side, page) {
  report.events = [];
  report.controls = [];
  side.on('console-message', (details) => {
    if (details.message?.startsWith('side-text-event:')) {
      report.events.push(JSON.parse(details.message.slice(16)));
      persist();
    }
  });
  await side.executeJavaScript(`(${observeSideTextInput.toString()})()`);
  const value = () => side.executeJavaScript(`document.querySelector('textarea').value`);
  const results = () =>
    side.executeJavaScript(
      `[...document.querySelectorAll('pre')].map(e=>e.textContent).join('\\n')`,
    );
  async function waitTextCompletion(kind, synthetic) {
    const expected = '合成译文 zh-CN ' + synthetic;
    const observed = await until(
      '原合成译文:' + kind,
      async () => {
        const call = report.typedCalls.find(
          (candidate) =>
            candidate.service === 'aibrowse-model' &&
            candidate.targetLanguage === 'zh-CN' &&
            candidate.paragraphs?.length === 1 &&
            candidate.paragraphs[0].id === 'p0' &&
            candidate.paragraphs[0].text === synthetic,
        );
        const rendered = (await results()).trim();
        return call && rendered === expected ? { kind, input: synthetic, call, rendered } : null;
      },
      30000,
    );
    (report.textCompletions ??= []).push(observed);
    check(kind === 'paste' ? 'pasteResult' : kind === 'ime' ? 'imeResult' : 'enterResult', true);
  }
  const fill = async (text) => {
    await click(side, '', 'textarea');
    side.sendInputEvent({ type: 'keyDown', keyCode: 'A', modifiers: ['control'] });
    side.sendInputEvent({ type: 'keyUp', keyCode: 'A', modifiers: ['control'] });
    await side.insertText(text);
    await until('原输入实际值', async () => (await value()) === text);
  };
  const enter = async (shift = false) => {
    side.sendInputEvent({ type: 'keyDown', keyCode: 'Return', modifiers: shift ? ['shift'] : [] });
    if (shift) side.sendInputEvent({ type: 'char', keyCode: '\r', modifiers: ['shift'] });
    side.sendInputEvent({ type: 'keyUp', keyCode: 'Return', modifiers: shift ? ['shift'] : [] });
    await delay(250);
  };
  const close = async () => {
    await click(win.webContents, '关闭', '[aria-label="关闭翻译侧栏"]');
    await until('owned view销毁', () => side.isDestroyed());
    check('closedDestroyed', true);
  };
  const live = () =>
    fs.existsSync(path.join(root, 'live-accounting.json'))
      ? JSON.parse(fs.readFileSync(path.join(root, 'live-accounting.json'), 'utf8'))
      : { batches: [], aborted: [] };
  async function menuChoice(container, desired) {
    await choose(side, container);
    const rows = await side.executeJavaScript(
      `[...document.querySelectorAll('.imt-dropdown[aria-hidden="false"] [role="option"]')].map(e=>({value:e.querySelector('label')?.getAttribute('value'),label:e.textContent.trim(),selected:e.getAttribute('aria-selected')}))`,
    );
    report.controls.push({ container, rows });
    persist();
    const row = rows.find((r) => desired.includes(r.value));
    assert(row, '固定原选项必须实际存在');
    if (row.selected !== 'true')
      await click(
        side,
        row.label,
        `.imt-dropdown[aria-hidden="false"] [role="option"]:has(label[value=${JSON.stringify(row.value)}])`,
      );
    await choose(side, container);
  }
  if (input.scenario === 'matrix') {
    if (input.protocolDiagnostic) await observeProtocolRejections(side);
    await menuChoice('.translate-header-service .select-services-box', ['google', 'google-free']);
    await menuChoice('.target-languages', ['ja']);
    await fill('A green bicycle waits near the library.');
    await choose(side, 'button.translate-button');
    await until(
      '原四组结果',
      async () => {
        const out = await results();
        return (
          report.typedCalls.length >= 4 &&
          out.includes('合成免费译文 ja') &&
          out.includes('合成免费译文 zh-CN') &&
          out.includes('合成译文 ja') &&
          out.includes('合成译文 zh-CN')
        );
      },
      30000,
    );
    const pairs = report.typedCalls.map((c) => c.service + '/' + c.targetLanguage).sort();
    check(
      'matrixFour',
      JSON.stringify(pairs) ===
        JSON.stringify(
          ['google/ja', 'google/zh-CN', 'aibrowse-model/ja', 'aibrowse-model/zh-CN'].sort(),
        ),
    );
    check('freeSyntheticOnly', report.freeCalls.length === 2 && report.network.denied === 0);
    await capture(side, 'matrix-original-results');
    await close();
  } else if (input.scenario === 'lifecycle') {
    await fill('Hold old synthetic sentence.');
    await choose(side, 'button.translate-button');
    await until('旧请求实际进入Provider', () => live().batches.length === 1);
    await click(side, '', '.delete-button');
    await until('clear取消socket', () => live().aborted.includes(0));
    fs.writeFileSync(path.join(root, 'release-0'), 'release');
    await delay(150);
    check('clearNoLateResult', (await value()) === '' && !(await results()).includes('Hold old'));
    await fill('Hold replacement synthetic sentence.');
    await choose(side, 'button.translate-button');
    await until('次旧请求进入Provider', () => live().batches.length === 2);
    await fill('New synthetic sentence.');
    await choose(side, 'button.translate-button');
    await until('新世代socket撤销旧代', () => live().aborted.includes(1));
    fs.writeFileSync(path.join(root, 'release-1'), 'release');
    await until('仅新代结果', async () => (await results()).includes('New synthetic sentence.'));
    check(
      'newGenerationNoLateResult',
      !(await results()).includes('Hold ') &&
        report.typedCalls[2].generation > report.typedCalls[1].generation,
    );
    await fill('Hold close synthetic sentence.');
    await choose(side, 'button.translate-button');
    await until('待关闭请求进入Provider', () => live().batches.length === 4);
    await close();
    await until('关闭取消socket', () => live().aborted.includes(3));
    fs.writeFileSync(path.join(root, 'release-3'), 'release');
    check('closeSocketAborted', true);
  } else if (input.scenario === 'paste') {
    const formats = clipboard.availableFormats();
    if (formats.length > 1 || (formats.length === 1 && formats[0] !== 'text/plain')) {
      report.notRun = ['paste：剪贴板包含未知或多格式，未读取或修改正文'];
      persist();
      throw Error('NOT RUN：剪贴板格式不符合安全最小资格');
    }
    const previous = formats.length === 0 ? '' : clipboard.readText();
    if (previous.length > 1048576) {
      report.notRun = ['paste：现有纯文本超出1Mi字符预算，未修改'];
      persist();
      throw Error('NOT RUN：剪贴板文本超过备份预算');
    }
    const synthetic = 'A green bicycle waits near the library.';
    let restored = false;
    try {
      clipboard.writeText(synthetic);
      await click(side, '', 'textarea');
      side.paste();
      await until('原paste可信事件', () =>
        report.events.some((e) => e.type === 'paste' && e.trusted),
      );
      await until('paste自动翻译', () => report.typedCalls.length > 0);
      check('pasteValue', (await value()) === synthetic);
      await waitTextCompletion('paste', synthetic);
      check('nativePaste', true);
      await capture(side, 'native-paste-result');
    } finally {
      const currentFormats = clipboard.availableFormats();
      if (
        currentFormats.length !== 1 ||
        currentFormats[0] !== 'text/plain' ||
        clipboard.readText() !== synthetic
      ) {
        report.notRun = ['paste恢复：检测到剪贴板并发变化，保留最新内容，不覆盖'];
        persist();
      } else {
        if (formats.length === 0) clipboard.clear();
        else clipboard.writeText(previous);
        restored =
          formats.length === 0
            ? clipboard.availableFormats().length === 0
            : clipboard.availableFormats().length === 1 &&
              clipboard.availableFormats()[0] === 'text/plain' &&
              clipboard.readText() === previous;
      }
    }
    check('clipboardRestored', restored);
    await close();
  } else {
    await fill('A green bicycle waits near the library.');
    const before = report.typedCalls.length;
    await enter(true);
    await delay(300);
    check(
      'shiftEnterNoSubmit',
      (await value()).includes('\n') && report.typedCalls.length === before,
    );
    await enter();
    await until('Enter实际提交', () => report.typedCalls.length > before);
    check('enterSubmit', true);
    await waitTextCompletion('enter', 'A green bicycle waits near the library.');
    await capture(side, 'native-enter-result');
    await click(side, '', '.delete-button');
    await click(side, '', 'textarea');
    const composingBefore = report.typedCalls.length;
    report.imeEvidence = {
      kind: 'CDP_COMPOSITION_PARTIAL',
      physicalOsIme: false,
      fullInput: 'NOT_PROVEN',
      eventStart: report.events.length,
      callsBefore: composingBefore,
      boundedObservationMs: 500,
    };
    report.imeFocus = { before: side.isFocused(), after: false };
    // sendInputEvent targets a WebContents directly; it does not establish native view focus.
    side.focus();
    report.imeFocus.after = side.isFocused();
    check('imeViewFocused', report.imeFocus.after);
    side.debugger.attach('1.3');
    try {
      await side.debugger.sendCommand('Input.imeSetComposition', {
        text: '合成',
        selectionStart: 2,
        selectionEnd: 2,
      });
      await until('Chromium composition开始', () =>
        report.events
          .slice(report.imeEvidence.eventStart)
          .some((e) => e.type === 'compositionstart' && e.trusted),
      );
      check('imeCompositionStarted', true);
      await enter();
      await delay(300);
      report.imeEvidence.callsAfterConfirm = report.typedCalls.length;
      check('imeEnterNoEarlySubmit', report.typedCalls.length === composingBefore);
      await side.debugger.sendCommand('Input.insertText', { text: '合成输入' });
      report.imeCommitMethod = 'focused WebContents + Chromium ImeCommitText';
      // The current Chromium CDP commit emits an untrusted end, which preload rejects.
      // Absence at this observer is not a native observation of the rejected event's brand.
      await delay(report.imeEvidence.boundedObservationMs);
      report.imeValue = await value();
      report.imeEvidence.eventEnd = report.events.length;
      report.imeEvidence.callsAfterCommit = report.typedCalls.length;
      const compositionEvents = report.events.slice(report.imeEvidence.eventStart);
      check(
        'imeCdpCommitObserved',
        report.imeValue === '合成输入' &&
          compositionEvents.some(
            (e) =>
              e.type === 'input' && e.trusted === true && e.composing === true && e.length === 4,
          ),
      );
      check('imeNoDeliveredEnd', !compositionEvents.some((e) => e.type === 'compositionend'));
      check('imeCommitNoSubmit', report.typedCalls.length === composingBefore);
      report.imeEvidence.endDelivery = 'NOT_OBSERVED';
      persist();
    } finally {
      if (side.debugger.isAttached()) side.debugger.detach();
    }
    await capture(side, 'native-input-state');
    await close();
  }
  check('noNativeExtension', page.session.extensions.getAllExtensions().length === 0);
}
function observeSideTextInput() {
  const nodes = new WeakMap();
  let next = 0;
  // Observe replacements without filtering event brands; preload runs first and remains intact.
  for (const type of [
    'beforeinput',
    'input',
    'keydown',
    'compositionstart',
    'compositionupdate',
    'compositionend',
    'paste',
  ])
    window.addEventListener(
      type,
      (event) => {
        const target = event.target;
        if (!(target instanceof HTMLTextAreaElement) || !target.closest('.translate-main')) return;
        if (!nodes.has(target)) nodes.set(target, ++next);
        console.log(
          'side-text-event:' +
            JSON.stringify({
              type,
              trusted: event.isTrusted,
              key: event.key,
              code: event.code,
              composing: event.isComposing,
              shift: event.shiftKey,
              length: target.value.length,
              node: nodes.get(target),
              current: document.querySelector('.translate-main textarea') === target,
              connected: target.isConnected,
              active: document.activeElement === target,
            }),
        );
      },
      true,
    );
}
async function observeProtocolRejections(side) {
  report.protocolRejections = [];
  const diagnostic = `(()=>{
    const fixture='A green bicycle waits near the library.';
    const serviceName=typeof service==='string'?service:typeof input==='object'&&input?input.service:null;
    const request=typeof data==='object'&&data&&typeof data.url==='string'?data:typeof input==='object'&&input?input.request:null;
    if(!request||typeof request.body!=='string'||request.body.length>8192||!['google','google-free'].includes(serviceName))return null;
    let body;try{body=JSON.parse(request.body)}catch{return null}
    const texts=Array.isArray(body)&&Array.isArray(body[0])?body[0][0]:body?.text_list;
    if(!Array.isArray(texts)||texts.length!==1||texts[0]!==fixture)return null;
    const header=request.headers;
    const language=value=>typeof value==='string'&&/^[a-zA-Z-]{2,20}$/.test(value)?value:null;
    return {service:serviceName,source:typeof approved==='object'&&approved?language(approved.sourceLanguage):null,target:typeof approved==='object'&&approved?language(approved.targetLanguage):null,url:typeof request.url==='string'&&request.url.length<200?request.url:null,fields:Object.keys(request),headerFields:header&&typeof header==='object'?Object.keys(header):[],publicKeyMatches:header?.['x-goog-api-key']==='aibrowse-public-client',retry:typeof request.retry==='number'?request.retry:null,timeout:typeof request.timeout==='number'?request.timeout:null,requestType:['json','urlSearchParams'].includes(request.requestType)?request.requestType:null,credentials:['omit','include','same-origin'].includes(request.credentials)?request.credentials:null,bodyKind:Array.isArray(body)?'array':'record',wireSource:language(Array.isArray(body)?body[0][1]:body.source_lang),wireTarget:language(Array.isArray(body)?body[0][2]:body.target_lang),exactSyntheticText:true};
  })()`;
  side.debugger.attach('1.3');
  let pauses = 0;
  side.debugger.on('message', async (_event, method, params) => {
    if (method !== 'Debugger.paused') return;
    pauses++;
    try {
      if (report.protocolRejections.length < 6) {
        for (const frame of params.callFrames.slice(0, 8)) {
          if (!/^(?:parse|fetch)\d*$/.test(frame.functionName)) continue;
          const observed = await side.debugger.sendCommand('Debugger.evaluateOnCallFrame', {
            callFrameId: frame.callFrameId,
            expression: diagnostic,
            returnByValue: true,
            silent: true,
          });
          if (observed.result?.value) {
            report.protocolRejections.push({
              function: frame.functionName,
              request: observed.result.value,
            });
            persist();
            break;
          }
        }
      }
      if (report.protocolRejections.length >= 6 || pauses >= 100)
        await side.debugger.sendCommand('Debugger.setPauseOnExceptions', { state: 'none' });
    } finally {
      if (side.debugger.isAttached())
        await side.debugger.sendCommand('Debugger.resume').catch(() => undefined);
    }
  });
  await side.debugger.sendCommand('Debugger.enable');
  await side.debugger.sendCommand('Debugger.setPauseOnExceptions', { state: 'all' });
}
