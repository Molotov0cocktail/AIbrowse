/* global require, process, setTimeout, clearTimeout, URL */
/* eslint-disable @typescript-eslint/no-require-imports */
// Runs the ordinary product entry; only isolated fixtures, network admission and native input are harness-owned.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { app, dialog, webContents, ipcMain } = require('electron');
const root = process.env.AIBROWSE_GLOSSARY_UI_ROOT;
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
      method: ['read', 'save', 'command', 'gesture', 'glossary'].includes(method) ? method : null,
    };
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
globalThis.fetch = async () => {
  report.network.denied++;
  throw new Error('本轮禁止主进程外部网络');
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
  return { response: 0, checkboxChecked: false };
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
async function type(wc, selector, value) {
  const token = 'native-input:' + randomUUID() + ':';
  let seen = null;
  let beforeInput = null;
  const observe = (details) => {
    if (details.message?.startsWith(token)) {
      const value = JSON.parse(details.message.slice(token.length));
      if (value.event === 'beforeinput') beforeInput = value;
      else seen = value;
    }
  };
  wc.on('console-message', observe);
  await wc.executeJavaScript(
    `for(const event of ['beforeinput','input'])window.addEventListener(event,e=>console.log(${JSON.stringify(token)}+JSON.stringify({event,trusted:e.isTrusted,match:e.target.matches(${JSON.stringify(selector)}),inputType:e.inputType})),{once:true,capture:true})`,
  );
  const point = await until('文本输入位置', () =>
    wc.executeJavaScript(
      `(async()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled)return null;e.scrollIntoView({block:'center',behavior:'instant'});await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));const r=e.getBoundingClientRect();const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);const hit=document.elementFromPoint(x,y);return r.width&&(hit===e||e.contains(hit))?{x,y}:null})()`,
    ),
  );
  wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
  wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
  const focused = await wc.executeJavaScript(
    `!!document.activeElement?.matches(${JSON.stringify(selector)})`,
  );
  report.inputTargets ??= [];
  report.inputTargets.push({ selector, point, focused });
  persist();
  assert(focused, '真实点击必须聚焦原输入控件');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'A', modifiers: ['control'] });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'A', modifiers: ['control'] });
  await wc.insertText(value);
  await delay(150);
  wc.removeListener('console-message', observe);
  report.inputs ??= [];
  report.inputs.push({
    selector,
    trusted: seen?.trusted === true,
    match: seen?.match === true,
    beforeInput,
  });
  persist();
  assert(seen?.trusted === true && seen?.match === true, '原文本控件必须收到可信输入');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
}
let options;
function checkpoint(stage) {
  const bytes = fs.readFileSync(path.join(profile, 'translation/glossaries.json'));
  const file = path.join(root, 'glossaries-' + stage + '.json');
  fs.writeFileSync(file, bytes);
  report.glossarySnapshots ??= [];
  report.glossarySnapshots.push({
    stage,
    file,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  persist();
}
const disk = () => {
  const file = path.join(profile, 'translation/glossaries.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).terms : [];
};
async function run() {
  await until('产品bridge', async () => (await invoke('tabs', 'list')).length > 0);
  await until('产品存储', () =>
    js(`window.aibrowse.getConversationStorageStatus().then(s=>s.state==='ready')`),
  );
  check('ordinaryEntry', app.getPath('userData') === profile && !app.isPackaged);
  const tab = await invoke('tabs', 'create', input.base + '/fixture');
  await invoke('tabs', 'activate', tab.id);
  await until('用户页面', () =>
    webContents
      .getAllWebContents()
      .some((wc) => wc.getURL() === input.base + '/fixture' && !wc.isLoading()),
  );
  const ui = await popup();
  await until('原popup内容', async () => (await text(ui)).includes('翻译服务'));
  await click(ui, '设置');
  options = await until('原options', () =>
    webContents
      .getAllWebContents()
      .find(
        (wc) =>
          wc.getURL().startsWith('aibrowse-translation-ui://client/options.html') &&
          !wc.isLoading(),
      ),
  );
  await choose(options, 'a[href="#terms"]');
  await until(
    '原术语内容',
    async () => options.getURL().endsWith('#terms') && (await text(options)).includes('新建术语库'),
  );
  await until('原术语设置加载', () =>
    options.executeJavaScript(`!!document.getElementById('showArticleTerminologyHighlights')`),
  );
  check('originalTerms', true);
  report.termControls = await options.executeJavaScript(
    `[...document.querySelectorAll('input')].map(e=>({type:e.type,id:e.id,name:e.name,checked:e.checked}))`,
  );
  persist();
  await capture(options, 'terms-list');
  await click(options, '新建术语库', 'a');
  await choose(options, 'dialog[open] a[href="#create"]');
  const id = await until(
    '空库创建落盘',
    () => disk().find((term) => term.id.startsWith('custom-'))?.id,
  );
  await until('原详情路由', () => options.getURL().endsWith('#terms/' + id));
  check('created', disk().find((term) => term.id === id)?.glossaries.length === 0);
  await type(
    options,
    'fieldset input:not([type]),fieldset input[type="text"]',
    'qualification glossary',
  );
  await until(
    '改名落盘',
    () =>
      disk().find((term) => term.id === id)?.name === 'qualification glossary' ||
      Object.values(disk().find((term) => term.id === id)?.i18ns ?? {}).some(
        (value) => value.name === 'qualification glossary',
      ),
  );
  check('renamed', true);
  await click(options, '添加', 'fieldset a[role="button"]');
  await type(options, 'dialog[open] input[placeholder="请输入术语"]', 'nebula');
  await type(options, 'dialog[open] input[placeholder="输入译文(可选)"]', '星云');
  await click(options, '保存', 'dialog[open] a');
  await until('词条落盘', () =>
    disk()
      .find((term) => term.id === id)
      ?.glossaries.some((entry) => entry.k === 'nebula' && entry.v === '星云'),
  );
  check('entrySaved', true);
  checkpoint('entry-saved');
  await capture(options, 'terms-edited');
  options.reload();
  await until('重载详情', () => !options.isLoading());
  await until('重载词条', () =>
    options.executeJavaScript(
      `[...document.querySelectorAll('textarea')].some(e=>e.value==='nebula')`,
    ),
  );
  check('reloadPersisted', true);
  await type(options, 'table tbody textarea', 'nebula edited');
  await until('编辑落盘', () =>
    disk()
      .find((term) => term.id === id)
      ?.glossaries.some((entry) => entry.k === 'nebula edited'),
  );
  check('entryEdited', true);
  checkpoint('entry-edited');
  await choose(options, 'table tbody a[title]');
  await until('删除词条落盘', () => disk().find((term) => term.id === id)?.glossaries.length === 0);
  check('entryDeleted', true);
  await click(options, '删除术语库', 'a');
  await until('删除词库落盘', () => !disk().some((term) => term.id === id));
  check('glossaryDeleted', true);
  await choose(options, 'a[href="#services"]');
  report.serviceControls = await options.executeJavaScript(
    `({inputs:[...document.querySelectorAll('input')].map(e=>({type:e.type,name:e.name,id:e.id,placeholder:e.placeholder})),links:[...document.querySelectorAll('a')].filter(e=>e.getAttribute('href')?.includes('services')).map(e=>({href:e.getAttribute('href'),text:e.textContent.trim()})).slice(0,40)})`,
  );
  persist();
  await choose(options, 'a[href="#services/openai-custom"]');
  const credential = await options.executeJavaScript(
    `(()=>{const e=document.querySelector('input[type=password]');return e?{selector:e.type==='password'?'input[type=password]':'input[type=text]',before:e.value}:null})()`,
  );
  assert(credential, '原服务设置缺少待验证的凭据文本控件');
  await options.executeJavaScript(
    `document.querySelector(${JSON.stringify(credential.selector)}).focus()`,
  );
  await options.insertText('synthetic-blocked-key');
  check(
    'credentialInputBlocked',
    await options.executeJavaScript(
      `document.querySelector(${JSON.stringify(credential.selector)}).value===${JSON.stringify(credential.before)}`,
    ),
  );
  check('noNativeExtension', options.session.extensions.getAllExtensions().length === 0);
  const providers = await js('window.aibrowse.config.providers.list()');
  report.providerState = {
    listReceived: Array.isArray(providers),
    hasKey: Array.isArray(providers) ? providers.map((value) => value.hasKey) : null,
  };
  check(
    'noProvider',
    Array.isArray(providers) && providers.every((value) => value.hasKey === false),
  );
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
    if (options && !options.isDestroyed()) {
      try {
        report.failureDom = await options.executeJavaScript(
          `({url:location.href,text:document.body.innerText.slice(0,6000),inputs:[...document.querySelectorAll('input,textarea')].map(e=>({tag:e.tagName,type:e.type,id:e.id,class:e.className,placeholder:e.placeholder}))})`,
        );
        await capture(options, 'failure');
      } catch {
        /* Preserve the original failure when diagnostic DOM is unavailable. */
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
