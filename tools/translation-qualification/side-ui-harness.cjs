/* global require, process, setTimeout, clearTimeout, URL */
/* eslint-disable @typescript-eslint/no-require-imports */
// Runs the ordinary product entry; only isolated fixtures, network admission and native input are harness-owned.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { app, BrowserWindow, dialog, webContents, ipcMain } = require('electron');
const root = process.env.AIBROWSE_SIDE_UI_ROOT;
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
  if (!local(url) || new URL(url).pathname !== '/v1/chat/completions') {
    report.network.denied++;
    return Promise.reject(new Error('拒绝计划外网络'));
  }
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
  await side.executeJavaScript(
    `document.querySelector('textarea').addEventListener('input',event=>console.log('side-qualified-input:'+JSON.stringify({trusted:event.isTrusted,type:event.inputType,length:event.target.value.length})))`,
  );
  side.on('console-message', (details) => {
    if (details.message?.startsWith('side-qualified-input:')) {
      report.inputs.push(JSON.parse(details.message.slice('side-qualified-input:'.length)));
      persist();
    }
  });
  await click(side, '', 'textarea');
  await side.insertText('A green bicycle waits near the library.');
  await until('可信input', () => report.inputs.some((item) => item.trusted && item.length === 39));
  check(
    'trustedInput',
    report.inputs.some((item) => item.trusted && item.length === 39),
  );
  await choose(side, 'button.translate-button');
  await until(
    '原结果译文',
    () =>
      side.executeJavaScript(
        `[...document.querySelectorAll('pre')].some(e=>e.textContent.includes('一辆绿色自行车停在图书馆旁。'))`,
      ),
    30000,
  );
  check('originalResult', true);
  check(
    'typedModelCall',
    report.typedCalls.length > 0 &&
      report.typedCalls.every(
        (call) =>
          call.service === 'aibrowse-model' &&
          Number.isSafeInteger(call.generation) &&
          Array.isArray(call.paragraphs),
      ),
  );
  check(
    'noNativeExtension',
    side.session.extensions.getAllExtensions().length === 0 &&
      page.session.extensions.getAllExtensions().length === 0,
  );
  await capture(side, 'original-side-result');
  await capture(win.webContents, 'dock-layout');
  await click(win.webContents, '关闭', '[aria-label="关闭翻译侧栏"]');
  await until('侧栏销毁', () => side.isDestroyed());
  check('closedDestroyed', true);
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
