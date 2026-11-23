/* global require, process, setTimeout, clearTimeout, URL */
/* eslint-disable @typescript-eslint/no-require-imports */
// Runs the ordinary product entry; only isolated fixtures, network admission and native input are harness-owned.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { app, dialog, webContents, ipcMain } = require('electron');
const root = process.env.AIBROWSE_GLOSSARY_CSV_UI_ROOT;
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
      method: ['read', 'save', 'command', 'gesture', 'glossary', 'glossaryFile'].includes(method)
        ? method
        : null,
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

let options;
let selected = 'create';
let releaseDialog;
const fixtures = path.join(root, 'fixtures');
fs.mkdirSync(fixtures);
const createFile = path.join(fixtures, 'csv qualification.csv');
const replaceFile = path.join(fixtures, 'replacement.csv');
const exportFile = path.join(fixtures, 'export.csv');
fs.writeFileSync(
  createFile,
  'source,target,tgt_lng\r\nnebula,星云,zh-CN\r\n=1+1,+SUM(A1),zh-CN\r\n',
);
fs.writeFileSync(replaceFile, 'source,target,tgt_lng\r\nnebula replaced,替换星云,zh-CN\r\n');
report.fileDialogs = [];
function recordDialog(kind, args) {
  const owner = args[0],
    config = args[1];
  const record = {
    kind,
    ownerId: owner?.webContents?.id ?? null,
    expectedOwner: owner?.webContents === options,
    title: config?.title,
    filters: config?.filters,
    properties: config?.properties,
    defaultPath: config?.defaultPath,
  };
  report.fileDialogs.push(record);
  persist();
  assert(record.expectedOwner, '文件对话框必须归属原options窗口');
  return record;
}
dialog.showOpenDialog = async (...args) => {
  recordDialog('open', args);
  assert.deepEqual(args[1].filters, [{ name: '术语文件', extensions: ['csv', 'txt'] }]);
  assert.deepEqual(args[1].properties, ['openFile']);
  if (selected === 'cancel') return { canceled: true, filePaths: [] };
  if (selected === 'slow')
    await new Promise((resolve) => {
      releaseDialog = resolve;
    });
  return { canceled: false, filePaths: [selected === 'create' ? createFile : replaceFile] };
};
dialog.showSaveDialog = async (...args) => {
  const record = recordDialog('save', args);
  assert.deepEqual(args[1].filters, [{ name: 'CSV 文件', extensions: ['csv'] }]);
  assert.equal(record.defaultPath, 'csv qualification_glossary.csv');
  return { canceled: false, filePath: exportFile };
};
const fileState = () => {
  const file = path.join(profile, 'translation/glossaries.json');
  if (!fs.existsSync(file)) return { revision: 0, terms: [], sha256: null };
  const bytes = fs.readFileSync(file);
  return { ...JSON.parse(bytes), sha256: createHash('sha256').update(bytes).digest('hex') };
};
const visibleEntry = (value) =>
  options.executeJavaScript(
    `[...document.querySelectorAll('table textarea')].some(e=>e.value===${JSON.stringify(value)})`,
  );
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

  await until('原列表初始化保存已结束', () =>
    report.operations.some(
      (item) =>
        item.method === 'glossary' && item.glossary === 'saveTermsIfCurrent' && item.returned,
    ),
  );
  check(
    'defaultInitialized',
    fileState().terms.some((term) => term.id === 'default'),
  );
  const before = fileState();
  await click(options, '新建术语库', 'a');
  await choose(options, 'dialog[open] a[href="#import"]');
  const imported = await until('CSV词库落盘', () =>
    fileState().terms.find((term) => term.name === 'csv qualification'),
  );
  const id = imported.id;
  await until('导入后详情路由', () => options.getURL().endsWith('#terms/' + id));
  await until('导入词条可见', () => visibleEntry('nebula'));
  check(
    'createOnce',
    fileState().revision === before.revision + 1 &&
      imported.glossaries.length === 2 &&
      imported.glossaries[0].v === '星云',
  );
  check('createRoute', options.getURL().endsWith('#terms/' + id));
  await capture(options, 'imported');
  await click(options, '导出', 'fieldset a[role="button"]');
  await until('CSV导出文件', () => fs.existsSync(exportFile));
  const exported = fs.readFileSync(exportFile, 'utf8');
  report.exported = {
    sha256: createHash('sha256').update(fs.readFileSync(exportFile)).digest('hex'),
    bytes: fs.statSync(exportFile).size,
  };
  check(
    'exportSafeBytes',
    exported.includes("'=1+1") &&
      exported.includes("'+SUM(A1)") &&
      exported.includes('nebula') &&
      exported.includes('星云'),
  );
  const original = fileState();
  selected = 'replace';
  await click(options, '导入', 'fieldset a[role="button"]');
  await until('替换词条可见', () => visibleEntry('nebula replaced'));
  const replaced = fileState(),
    newTerm = replaced.terms.find((term) => term.id === id);
  const metadata = (term) =>
    Object.fromEntries(
      Object.entries(term).filter(([key]) => !['glossaries', 'lastUserOpTime'].includes(key)),
    );
  check(
    'replaceOnce',
    replaced.revision === original.revision + 1 &&
      newTerm.glossaries.length === 1 &&
      newTerm.glossaries[0].k === 'nebula replaced',
  );
  check(
    'metadataPreserved',
    JSON.stringify(metadata(newTerm)) === JSON.stringify(metadata(imported)),
  );
  options.reload();
  await until('重载词条可见', () => !options.isLoading() && visibleEntry('nebula replaced'));
  check('reloadPersisted', true);
  selected = 'cancel';
  const cancelBefore = fileState();
  const cancelIndex = report.operations.length;
  await click(options, '导入', 'fieldset a[role="button"]');
  await until('取消返回', () =>
    report.operations
      .slice(cancelIndex)
      .some((item) => item.method === 'glossaryFile' && item.returned),
  );
  check(
    'cancelUnchanged',
    fileState().sha256 === cancelBefore.sha256 && fileState().revision === cancelBefore.revision,
  );
  await delay(1700);
  const dialogsBefore = report.fileDialogs.length;
  await options.executeJavaScript(
    `[...document.querySelectorAll('fieldset a[role="button"]')].find(e=>e.textContent.trim()==='导入').click()`,
  );
  await delay(250);
  check(
    'syntheticDenied',
    report.fileDialogs.length === dialogsBefore && fileState().sha256 === cancelBefore.sha256,
  );
  const unauthorized = await options.executeJavaScript(
    `browser.runtime.sendMessage({payload:{method:'glossaryFile',data:{kind:'replace',id:${JSON.stringify(id)}}}}).then(r=>r?.ok===false,()=>true)`,
  );
  check('unauthorizedDenied', unauthorized && report.fileDialogs.length === dialogsBefore);
  selected = 'slow';
  const slowIndex = report.operations.length;
  await click(options, '导入', 'fieldset a[role="button"]');
  await until('慢对话框已进入', () => !!releaseDialog);
  const slowBefore = fileState();
  await options.executeJavaScript(`location.hash='#terms'`);
  await until('离开详情', () => options.getURL().endsWith('#terms'));
  await options.executeJavaScript(`location.hash=${JSON.stringify('#terms/' + id)}`);
  await until('返回详情', () => options.getURL().endsWith('#terms/' + id));
  releaseDialog();
  await until('退役文件操作返回', () =>
    report.operations
      .slice(slowIndex)
      .some((item) => item.method === 'glossaryFile' && item.returned && item.ok === false),
  );
  check(
    'navigationRetired',
    fileState().sha256 === slowBefore.sha256 && fileState().revision === slowBefore.revision,
  );
  check(
    'dialogContract',
    report.fileDialogs.length === 5 && report.fileDialogs.every((item) => item.expectedOwner),
  );
  check('noNativeExtension', options.session.extensions.getAllExtensions().length === 0);
  const providers = await js('window.aibrowse.config.providers.list()');
  check(
    'noProvider',
    providers.every((value) => value.hasKey === false) &&
      report.network.provider === 0 &&
      report.network.denied === 0,
  );
  await capture(options, 'replaced');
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
