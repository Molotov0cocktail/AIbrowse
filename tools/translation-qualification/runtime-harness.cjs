/* global require, process, setTimeout, clearTimeout, URL */
/* eslint-disable @typescript-eslint/no-require-imports */
// Runs the ordinary product entry; only isolated fixtures, network admission and native input are harness-owned.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { app, BrowserWindow, dialog, webContents, ipcMain } = require('electron');
const root = process.env.AIBROWSE_TRANSLATION_RUNTIME_ROOT;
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
if (input.glossarySource) {
  const source = input.glossarySource;
  const file = path.resolve(source.file);
  const relativeSource = path.relative(
    path.join(repository, 'log/translation-integration-20261107'),
    file,
  );
  assert(/^glossary-ui-[a-f0-9-]+[\\/]glossaries-entry-(saved|edited)\.json$/.test(relativeSource));
  assert.equal(fs.realpathSync(file), file);
  const bytes = fs.readFileSync(file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), source.sha256);
  for (const [name, key] of [
    ['result.json', 'reportSha256'],
    ['summary.json', 'summarySha256'],
    ['input.json', 'inputSha256'],
  ])
    assert.equal(
      createHash('sha256')
        .update(fs.readFileSync(path.join(path.dirname(file), name)))
        .digest('hex'),
      source[key],
    );
  const translation = path.join(profile, 'translation');
  assert(!fs.existsSync(translation));
  fs.mkdirSync(translation);
  fs.writeFileSync(path.join(translation, 'glossaries.json'), bytes, { flag: 'wx' });
}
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
  operations: [],
  nativeScripts: [],
  clicks: [],
  uiErrors: [],
  pausedErrors: [],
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
      method: ['read', 'save', 'command', 'gesture'].includes(method) ? method : null,
    };
    const command = args[0]?.data?.name;
    if (
      ['getPageStatus', 'translatePage', 'restorePage', 'switchTranslationMode'].includes(command)
    )
      operation.command = command;
    report.operations.push(operation);
    try {
      const result = await handler(event, ...args);
      operation.returned = true;
      operation.ok = result?.ok === true || result === true;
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
      throw new Error('本轮不允许其他 Node 网络请求');
    };
}
dialog.showMessageBox = async (...args) => {
  const options = args.at(-1);
  report.dialogs.push({ title: options.title, message: options.message });
  persist();
  if (options.title === '确认 API Key 的发送目标' && options.detail.includes(input.base))
    return { response: 1, checkboxChecked: false };
  throw new Error('出现计划外对话框');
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
async function translate(popupWc) {
  const label = await until('原翻译按钮', () =>
    popupWc.executeJavaScript(
      `[...document.querySelectorAll('button')].map(e=>e.innerText.trim()).find(t=>t==='翻译'||t.startsWith('翻译 (')||t.startsWith('翻译此'))`,
    ),
  );
  await click(popupWc, label);
}
async function run() {
  await until('产品bridge', async () => (await invoke('tabs', 'list')).length > 0);
  await until('产品存储', () =>
    js(`window.aibrowse.getConversationStorageStatus().then(s=>s.state==='ready')`),
  );
  check('ordinaryEntry', app.getPath('userData') === profile && !app.isPackaged);
  if (input.glossarySource)
    check(
      'glossarySeedBound',
      createHash('sha256')
        .update(fs.readFileSync(path.join(profile, 'translation/glossaries.json')))
        .digest('hex') === input.glossarySource.sha256,
    );
  const configured = await js(
    `(async()=>{const p=window.aibrowse.config.providers;return await p.setKey('openai-compatible',${JSON.stringify(input.sentinel)})&&await p.set({providerId:'openai-compatible',baseUrl:${JSON.stringify(input.base + '/v1')},model:'translation-fixture'})})()`,
  );
  check('providerConfigured', configured);
  const tab = await invoke('tabs', 'create', input.base + '/fixture');
  assert(tab);
  await invoke('tabs', 'activate', tab.id);
  const page = await until('普通用户页面', () =>
    webContents
      .getAllWebContents()
      .find((wc) => wc.getURL() === input.base + '/fixture' && !wc.isLoadingMainFrame()),
  );
  check(
    'pageBridgeHidden',
    await page.executeJavaScript(
      `typeof window.aibrowse==='undefined'&&typeof window.__aibrowseTranslationBridge==='undefined'&&typeof require==='undefined'`,
    ),
  );
  let ui = await popup();
  await until('原UI内容', async () => (await text(ui)).includes('翻译服务'));
  check('originalPopup', (await text(ui)).includes('翻译服务'));
  await ui.executeJavaScript(
    `window.addEventListener('unhandledrejection', e=>console.error('qualification-unhandled',String(e.reason?.stack??e.reason).slice(0,800)));window.addEventListener('error',e=>console.error('qualification-error',String(e.error?.stack??e.message).slice(0,800)))`,
  );
  const selected = await until('原服务选择', () =>
    ui.executeJavaScript(
      `document.querySelector('#translation-service-select')?.textContent.trim()`,
    ),
  );
  await click(ui, selected, '#translation-service-select');
  report.serviceMenu = await ui.executeJavaScript(
    `Array.from(document.querySelectorAll('.custom-select-item')).slice(0,40).map(e=>({value:e.getAttribute('value'),label:e.textContent.trim().slice(0,120),className:e.className,width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height}))`,
  );
  await capture(ui, 'service-menu');
  persist();
  const modelOption = '.custom-select-item[value="custom1"]:not(.default)';
  const modelLabel = await until('原模型服务选项', () =>
    ui.executeJavaScript(
      `document.querySelector(${JSON.stringify(modelOption)})?.textContent.trim()`,
    ),
  );
  if (input.diagnosticPauses) {
    const debugUi = ui;
    debugUi.debugger.attach('1.3');
    debugUi.debugger.on('message', async (_event, method, params) => {
      if (method !== 'Debugger.paused') return;
      try {
        if (report.pausedErrors.length < 30) {
          const frames = [];
          for (const frame of params.callFrames.slice(0, 8)) {
            const observed = await debugUi.debugger.sendCommand('Debugger.evaluateOnCallFrame', {
              callFrameId: frame.callFrameId,
              expression: `typeof method==='string'&&/^[a-zA-Z_]{1,64}$/.test(method)?method:null`,
              returnByValue: true,
              silent: true,
            });
            frames.push({
              name: frame.functionName,
              location: frame.location,
              method: observed.result?.value ?? null,
            });
          }
          report.pausedErrors.push({ reason: params.reason, frames });
          persist();
        }
      } finally {
        await debugUi.debugger.sendCommand('Debugger.resume').catch(() => undefined);
      }
    });
    await debugUi.debugger.sendCommand('Debugger.enable');
    await debugUi.debugger.sendCommand('Debugger.setPauseOnExceptions', { state: 'all' });
  }
  await click(ui, modelLabel, modelOption);
  await until('原服务持久化', () => {
    const file = path.join(profile, 'translation/client.json');
    return (
      fs.existsSync(file) &&
      JSON.parse(fs.readFileSync(file, 'utf8')).values.service === 'aibrowse-model'
    );
  });
  await until('原服务选择显示', () =>
    ui.executeJavaScript(
      `document.querySelector('#translation-service-select')?.textContent.trim()==='AIbrowse 模型服务'`,
    ),
  );
  check('originalServiceSelection', true);
  if (ui.debugger.isAttached()) ui.debugger.detach();
  check(
    'noNativeExtension',
    page.session.extensions.getAllExtensions().length === 0 &&
      ui.session.extensions.getAllExtensions().length === 0,
  );
  await ui.executeJavaScript('window.scrollTo({top:0,behavior:"instant"})');
  await delay(500);
  await capture(ui, 'original-popup');
  await translate(ui);
  await until(
    '实际双语译文',
    async () => (await text(page)).includes('红狐狸走过安静的森林。'),
    30000,
  );
  const dual = await text(page);
  if (input.glossarySource) {
    const expected =
      input.glossarySource.stage === 'entry-saved'
        ? '我们通过望远镜观察到一个星云。'
        : '未采用术语';
    await until('术语双语效果', async () => (await text(page)).includes(expected));
    const actual = await text(page);
    check(
      'glossaryDualEffect',
      actual.includes('We observed a nebula through the telescope.') &&
        actual.includes(expected) &&
        (input.glossarySource.stage !== 'entry-saved' || !actual.includes('未采用术语')),
    );
  }
  check(
    'translated',
    dual.includes('The red fox walks through the quiet forest.') &&
      dual.includes('红狐狸走过安静的森林。'),
  );
  await capture(page, 'dual');
  const source = await invoke('page', 'snapshot', tab.id);
  if (input.glossarySource)
    check(
      'glossaryDualSource',
      JSON.stringify(source).includes('We observed a nebula through the telescope.') &&
        !JSON.stringify(source).includes('星云') &&
        !JSON.stringify(source).includes('未采用术语'),
    );
  check(
    'sourceEvidence',
    JSON.stringify(source).includes('The red fox walks through the quiet forest.') &&
      !JSON.stringify(source).includes('红狐狸') &&
      source.links.some(
        (link) => link.text === 'blue notebook' && link.href === input.base + '/reference',
      ),
  );
  await page.executeJavaScript(
    `(()=>{const p=document.createElement('p');p.id='dynamic-fixture';p.textContent='A green bicycle waits near the library.';document.querySelector('article').append(p)})()`,
  );
  await until('动态段落译文', async () => (await text(page)).includes('一辆绿色自行车'), 30000);
  check(
    'dynamicTranslation',
    (await text(page)).includes('A green bicycle waits near the library.'),
  );
  const dynamicSource = JSON.stringify(await invoke('page', 'snapshot', tab.id));
  check(
    'dynamicSourceEvidence',
    dynamicSource.includes('A green bicycle waits near the library.') &&
      !dynamicSource.includes('一辆绿色自行车'),
  );
  if (!ui.isDestroyed()) BrowserWindow.fromWebContents(ui).destroy();
  ui = await popup();
  const restore = await until('原还原按钮', () =>
    ui.executeJavaScript(
      `[...document.querySelectorAll('button')].map(e=>e.innerText.trim()).find(t=>t.includes('原文')||t.includes('还原'))`,
    ),
  );
  await click(ui, restore);
  await until('还原', async () => !(await text(page)).includes('红狐狸'));
  check('restored', (await text(page)).includes('The red fox walks through the quiet forest.'));
  await page.executeJavaScript(`history.pushState({},'', '/next')`);
  await until('SPA提交', async () =>
    (await invoke('tabs', 'list')).some(
      (item) => item.id === tab.id && item.url === input.base + '/next',
    ),
  );
  check('spaDocument', page.getURL() === input.base + '/next');
  if (!ui.isDestroyed()) BrowserWindow.fromWebContents(ui).destroy();
  ui = await popup();
  await click(ui, '设置');
  const options = await until('原options', () =>
    webContents
      .getAllWebContents()
      .find(
        (wc) =>
          wc.getURL().startsWith('aibrowse-translation-ui://client/options.html') &&
          !wc.isLoading(),
      ),
  );
  await until('原设置内容', async () => (await text(options)).includes('基本设置'));
  check('options', (await text(options)).includes('基本设置'));
  await click(options, '双语对照');
  await click(options, '仅译文');
  await until('配置保存', () => {
    const file = path.join(profile, 'translation/client.json');
    return (
      fs.existsSync(file) &&
      JSON.parse(fs.readFileSync(file, 'utf8')).values.translationMode === 'translation'
    );
  });
  check('settingSaved', true);
  await capture(options, 'original-options');
  BrowserWindow.fromWebContents(options).destroy();
  ui = await popup();
  await translate(ui);
  await until('实际仅译文', async () => (await text(page)).includes('红狐狸'), 30000);
  const only = await text(page);
  if (input.glossarySource) {
    const expected =
      input.glossarySource.stage === 'entry-saved'
        ? '我们通过望远镜观察到一个星云。'
        : '未采用术语';
    await until('术语仅译文效果', async () => (await text(page)).includes(expected));
    const actual = await text(page);
    check(
      'glossaryOnlyEffect',
      actual.includes(expected) &&
        !actual.includes('We observed a nebula through the telescope.') &&
        (input.glossarySource.stage !== 'entry-saved' || !actual.includes('未采用术语')),
    );
  }
  check(
    'onlyTranslation',
    only.includes('红狐狸') && !only.includes('The red fox walks through the quiet forest.'),
  );
  const original = await invoke('page', 'snapshot', tab.id);
  if (input.glossarySource)
    check(
      'glossaryOnlySource',
      JSON.stringify(original).includes('We observed a nebula through the telescope.') &&
        !JSON.stringify(original).includes('星云') &&
        !JSON.stringify(original).includes('未采用术语'),
    );
  check(
    'onlySourceEvidence',
    JSON.stringify(original).includes('The red fox walks through the quiet forest.') &&
      !JSON.stringify(original).includes('红狐狸') &&
      original.links.some(
        (link) => link.text === 'blue notebook' && link.href === input.base + '/reference',
      ),
  );
  await capture(page, 'only-translation');
  ui = await popup();
  await until('凭据检查原UI', async () => (await text(ui)).includes('翻译服务'));
  const serialized =
    JSON.stringify(await js('window.aibrowse.config.providers.list()')) +
    (await text(ui)) +
    (await text(page));
  check('credentialAbsent', !serialized.includes(input.sentinel));
  assert.equal(report.network.denied, 0);
  report.completed = true;
  persist();
  app.quit();
}
let started = false;
app.on('browser-window-created', (_event, value) => {
  if (started) return;
  started = true;
  win = value;
  void run().catch((error) => {
    report.error = String(error.stack ?? error).replaceAll(input.sentinel, '[REDACTED]');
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
