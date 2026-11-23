/* global require, process, setTimeout, clearTimeout, URL */
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { createHash, randomUUID } = require('node:crypto');
const { app, BrowserWindow, webContents, ipcMain, dialog } = require('electron');
const root = process.env.AIBROWSE_LOCAL_BACKUP_UI_ROOT;
assert(root && path.isAbsolute(root));
const input = JSON.parse(fs.readFileSync(path.join(root, 'input.json'), 'utf8'));
const repository = fs.realpathSync(input.repository);
assert(
  path
    .relative(path.join(repository, 'log/translation-integration-20261107'), root)
    .startsWith('local-backup-ui-'),
);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
for (const [file, digest] of Object.entries(input.binding))
  assert.equal(hash(fs.readFileSync(path.resolve(repository, file))), digest);
const profile = input.reopened
  ? fs.realpathSync(input.reopened.profile)
  : path.join(root, 'profile');
if (input.reopened) {
  const sourceParent = path.dirname(path.dirname(profile));
  assert.equal(
    sourceParent,
    fs.realpathSync(path.join(repository, 'log/translation-integration-20261107')),
  );
  assert.equal(path.basename(profile), 'profile');
}
app.setPath('userData', profile);
app.setPath('sessionData', path.join(root, 'session'));
app.setAppPath(repository);
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
for (const key of Object.keys(process.env))
  if (key.startsWith('AIBROWSE_')) delete process.env[key];
process.env.AIBROWSE_USER_DATA_DIR = profile;
const values = {
  service: 'google',
  sourceLanguage: 'auto',
  targetLanguage: 'zh-CN',
  interfaceLanguage: 'zh-CN',
  translationMode: 'dual',
  translationPosition: 'after',
  translationTheme: 'none',
  pcFloatBall: { enable: false },
  popupMode: 'full',
};
fs.mkdirSync(path.join(profile, 'translation'), { recursive: true });
if (!input.reopened)
  fs.writeFileSync(
    path.join(profile, 'translation/client.json'),
    JSON.stringify({ version: 2, revision: 1, values }),
    { flag: 'wx' },
  );
const sentinel = 'SYNTHETIC-KEY-DO-NOT-EXPORT';
const importFile = path.join(root, 'synthetic-import.json'),
  exportFile = path.join(root, 'synthetic-export.json');
fs.writeFileSync(
  importFile,
  JSON.stringify({
    ...values,
    service: 'bing',
    translationService: 'bing',
    targetLanguage: 'ja',
    translationServices: { secret: sentinel },
    terms: {
      version: 1,
      data: [
        {
          id: 'custom-native',
          author: 'self',
          name: '合成本机词库',
          active: true,
          glossaries: [{ k: 'nebula', v: '星云', tl: 'zh-CN' }],
        },
      ],
    },
  }),
);
const report = {
  completed: false,
  willQuit: false,
  error: null,
  checks: {},
  network: { local: 0, denied: 0 },
  clicks: [],
  operations: [],
  dialogs: [],
  captures: [],
  uiErrors: [],
};
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2));
const check = (name, value) => {
  report.checks[name] = value === true;
  persist();
  assert.equal(value, true, name);
};
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
async function until(label, read, seconds = 12) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    let timer;
    try {
      const value = await Promise.race([
        Promise.resolve().then(read),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error(label + '超时')), end - Date.now());
        }),
      ]);
      if (value) return value;
    } finally {
      clearTimeout(timer);
    }
    await delay(60);
  }
  throw Error(label + '超时');
}
const originalHandle = ipcMain.handle;
let loseNextDeleteReceipt = false;
ipcMain.handle = function (channel, handler) {
  return originalHandle.call(this, channel, async (event, ...args) => {
    if (channel !== 'translation-ui:request') {
      if (channel === 'translation:open') {
        const operation = { channel, returned: false };
        report.operations.push(operation);
        persist();
        try {
          const result = await handler(event, ...args);
          operation.returned = true;
          operation.result = result;
          return result;
        } finally {
          persist();
        }
      }
      return handler(event, ...args);
    }
    const operation = {
      method: args[0]?.method,
      action: args[0]?.data?.action ?? null,
      returned: false,
    };
    report.operations.push(operation);
    try {
      const result = await handler(event, ...args);
      operation.returned = true;
      operation.status = result?.data?.status ?? null;
      operation.ok = result?.ok === true;
      if (operation.action === 'operationStatus') operation.outcome = result?.data?.outcome ?? null;
      if (
        loseNextDeleteReceipt &&
        operation.action === 'deleteHistory' &&
        result?.data?.status === 'committed'
      ) {
        loseNextDeleteReceipt = false;
        operation.replyFixture = 'committed-replaced-with-unknown';
        persist();
        return { ...result, data: { status: 'unknown', operationId: result.data.operationId } };
      }
      return result;
    } finally {
      persist();
    }
  });
};
app.on('session-created', (session) =>
  session.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (details, done) => {
      let allowed = false;
      try {
        allowed = new URL(details.url).origin === input.base;
      } catch {
        /* Invalid URLs are denied. */
      }
      report.network[allowed ? 'local' : 'denied']++;
      done({ cancel: !allowed });
    },
  ),
);
globalThis.fetch = async () => {
  report.network.denied++;
  throw Error('本场禁止外网');
};
for (const protocol of ['node:http', 'node:https'])
  for (const method of ['request', 'get'])
    require(protocol)[method] = () => {
      report.network.denied++;
      throw Error('本场禁止Node网络');
    };
let nextImport = 'cancel';
dialog.showOpenDialog = async (owner, options) => {
  assert.equal(options.title, '导入本机翻译备份');
  const selection = nextImport;
  report.dialogs.push({
    kind: 'open',
    selection,
    owner: owner.webContents.id,
    route: owner.webContents.getURL(),
  });
  persist();
  return {
    canceled: selection === 'cancel',
    filePaths: selection === 'cancel' ? [] : [importFile],
  };
};
dialog.showSaveDialog = async (owner, options) => {
  assert.equal(options.title, '导出本机翻译备份');
  report.dialogs.push({
    kind: 'save',
    owner: owner.webContents.id,
    route: owner.webContents.getURL(),
  });
  persist();
  return { canceled: false, filePath: exportFile };
};
dialog.showMessageBox = async (...args) => {
  const options = args.at(-1);
  report.dialogs.push({ kind: 'message', title: options?.title, message: options?.message });
  persist();
  return { response: 0 };
};
dialog.showMessageBoxSync = () => 0;
app.on('web-contents-created', (_event, wc) =>
  wc.on('console-message', (details) => {
    if (
      wc.getURL().startsWith('aibrowse-translation-ui:') &&
      /Error|失败|未完成/.test(details.message ?? '') &&
      report.uiErrors.length < 20
    ) {
      report.uiErrors.push(
        (details.message ?? '').replaceAll(sentinel, '[REDACTED]').slice(0, 300),
      );
      persist();
    }
  }),
);
let main;
const js = (code) => main.webContents.executeJavaScript(code, true);
const invoke = (group, method, ...args) =>
  js(
    `window.aibrowse[${JSON.stringify(group)}][${JSON.stringify(method)}](...${JSON.stringify(args)})`,
  );
function snapshot() {
  const directory = path.join(profile, 'translation/atomic-state-v1');
  const bytes = fs.readFileSync(path.join(directory, 'manifest.json'));
  const manifest = JSON.parse(bytes);
  const read = (ref) => {
    assert(/^[a-zA-Z]+-[a-f0-9-]{36}-[a-f0-9]{64}\.json$/.test(ref.name));
    const body = fs.readFileSync(path.join(directory, 'blocks', ref.name));
    assert.equal(hash(body), ref.sha256);
    return JSON.parse(body).state;
  };
  return {
    generation: manifest.generation,
    settings: read(manifest.settings),
    glossary: read(manifest.glossary),
    settingsHistory: read(manifest.settingsHistory),
    termHistory: read(manifest.termHistory),
  };
}
async function click(
  wc,
  label,
  selector = 'button,a,[role="button"],.footer-link-btn',
  shadow = false,
) {
  const token = 'backup-click:' + randomUUID() + ':';
  const key = '__backupClick' + randomUUID().replaceAll('-', '');
  let actual = false;
  const observe = (details) => {
    if (details.message?.startsWith(token)) {
      const event = JSON.parse(details.message.slice(token.length));
      report.clicks.push({ label, ...event });
      if (event.trusted && event.expected) actual = true;
      persist();
    }
  };
  wc.on('console-message', observe);
  let attached = false;
  try {
    await wc.executeJavaScript(
      `(()=>{const handler=event=>{const expected=event.composedPath().some(node=>node instanceof Element&&node.matches(${JSON.stringify(selector)})&&node.textContent.trim()===${JSON.stringify(label)});console.log(${JSON.stringify(token)}+JSON.stringify({trusted:event.isTrusted,expected,x:event.clientX,y:event.clientY}))};window.addEventListener('click',handler,true);globalThis[${JSON.stringify(key)}]=()=>window.removeEventListener('click',handler,true)})()`,
    );
    const owner = BrowserWindow.fromWebContents(wc);
    owner?.show();
    owner?.focus();
    wc.focus();
    await until(
      label + '实际焦点',
      () => wc.isFocused() && wc.executeJavaScript('document.hasFocus()'),
    );
    let previous = null;
    const geometry = await until(label + '稳定可见命中', async () => {
      const candidate = await wc.executeJavaScript(
        `(()=>{const roots=[document];${shadow ? 'for(const e of document.querySelectorAll("*"))if(e.shadowRoot)roots.push(e.shadowRoot)' : ''};for(const scope of roots){for(const e of scope.querySelectorAll(${JSON.stringify(selector)})){if(e.textContent.trim()!==${JSON.stringify(label)})continue;e.scrollIntoView({block:'center',behavior:'instant'});const r=e.getBoundingClientRect(),s=getComputedStyle(e);if(r.width<=0||r.height<=0||s.visibility==='hidden'||s.display==='none')continue;const p={x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};if(p.x<0||p.y<0||p.x>=innerWidth||p.y>=innerHeight)continue;const hit=scope.elementFromPoint(p.x,p.y);if(hit===e||e.contains(hit))return p}}return null})()`,
      );
      const stable = candidate && previous?.x === candidate.x && previous.y === candidate.y;
      previous = candidate;
      return stable ? candidate : null;
    });
    (report.clickAttempts ??= []).push({ label, geometry, pageId: wc.id });
    persist();
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach('1.3');
      attached = true;
    }
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type,
        ...geometry,
        button: type === 'mouseMoved' ? 'none' : 'left',
        buttons: type === 'mousePressed' ? 1 : 0,
        clickCount: type === 'mouseMoved' ? 0 : 1,
      });
      await delay(35);
    }
    await until(label + '可信点击', () => actual, 3);
  } finally {
    if (!wc.isDestroyed())
      await wc
        .executeJavaScript(
          `globalThis[${JSON.stringify(key)}]?.();delete globalThis[${JSON.stringify(key)}]`,
        )
        .catch(() => undefined);
    if (attached && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
    wc.removeListener('console-message', observe);
  }
}
async function run() {
  await until('产品ready', async () => (await invoke('tabs', 'list')).length > 0);
  await until('存储ready', () =>
    js(`window.aibrowse.getConversationStorageStatus().then(s=>s.state==='ready')`),
  );
  check('ordinaryEntry', app.getPath('userData') === profile && !app.isPackaged);
  const tab = await invoke('tabs', 'create', input.base + '/fixture');
  await invoke('tabs', 'activate', tab.id);
  await until('合成普通页加载完成', () =>
    webContents
      .getAllWebContents()
      .some((wc) => wc.getURL() === input.base + '/fixture' && !wc.isLoading()),
  );
  const toolbarLabel = await until('翻译工具栏', () =>
    js(`document.querySelector('[aria-label="沉浸式翻译"]')?.textContent.trim()`),
  );
  await click(main.webContents, toolbarLabel, '[aria-label="沉浸式翻译"]');
  const popup = await until('原popup', () =>
    webContents
      .getAllWebContents()
      .find(
        (wc) => wc.getURL() === 'aibrowse-translation-ui://client/popup.html' && !wc.isLoading(),
      ),
  );
  await click(popup, '设置', '.footer-link-btn');
  const options = await until('原设置', () =>
    webContents
      .getAllWebContents()
      .find(
        (wc) =>
          wc.getURL().startsWith('aibrowse-translation-ui://client/options.html') &&
          !wc.isLoading(),
      ),
  );
  check('originalSettings', true);
  const route = await until('原备份路由链接', () =>
    options.executeJavaScript(
      `document.querySelector('a[href="#import_export"]')?.textContent.trim()`,
    ),
  );
  await click(options, route, 'a[href="#import_export"]');
  await until('原本机页', () =>
    options.executeJavaScript(
      `location.hash==='#import_export'&&!!document.querySelector('#includeTermsCheckbox')`,
    ),
  );
  check('originalBackupRoute', true);
  if (input.reopened) {
    const current = snapshot(),
      expected = input.reopened.expected;
    check('reopenedState', JSON.stringify(current) === JSON.stringify(expected));
    const settingsRoot = '[data-aibrowse-local-history="settings"] > details:nth-of-type(2)',
      glossaryRoot = '[data-aibrowse-local-history="glossary"]';
    const label = await until('原当前配置展开', () =>
      options.executeJavaScript(
        `document.querySelector('[data-aibrowse-local-history="settings"] > details:first-of-type > summary')?.textContent.trim()`,
      ),
    );
    await click(
      options,
      label,
      '[data-aibrowse-local-history="settings"] > details:first-of-type > summary',
    );
    await until('重开原当前JSON', () =>
      options.executeJavaScript(
        `(()=>{const code=document.querySelector('[data-aibrowse-local-history="settings"] > details:first-of-type code');try{return JSON.stringify(JSON.parse(code.textContent))===${JSON.stringify(JSON.stringify(expected.settings.values))}}catch{return false}})()`,
      ),
    );
    const settingsLabel = await until('重开设置历史', () =>
      options.executeJavaScript(
        `document.querySelector(${JSON.stringify(settingsRoot + ' > summary')})?.textContent.trim()`,
      ),
    );
    await click(options, settingsLabel, settingsRoot + ' > summary');
    const glossaryLabel = await until('重开词库历史', () =>
      options.executeJavaScript(
        `document.querySelector(${JSON.stringify(glossaryRoot + ' > summary')})?.textContent.trim()`,
      ),
    );
    await click(options, glossaryLabel, glossaryRoot + ' > summary');
    const termCount = expected.termHistory.batches.reduce(
      (sum, batch) => sum + batch.items.length,
      0,
    );
    await until('原重开历史条数', () =>
      options.executeJavaScript(
        `document.querySelectorAll(${JSON.stringify(settingsRoot + ' > ul > li')}).length===${expected.settingsHistory.entries.length}&&document.querySelectorAll(${JSON.stringify(glossaryRoot + ' > ul > li')}).length===${termCount}`,
      ),
    );
    check('reopenedHistory', true);
    await delay(200);
    check(
      'reopenedReadOnly',
      hash(fs.readFileSync(path.join(profile, 'translation/atomic-state-v1/manifest.json'))) ===
        input.reopened.manifestSha &&
        snapshot().generation === expected.generation &&
        !report.operations.some(
          (operation) =>
            operation.ok &&
            (operation.method === 'save' || ['commit', 'deleteHistory'].includes(operation.action)),
        ),
    );
    const png = (await options.capturePage()).toPNG();
    fs.writeFileSync(path.join(root, 'captures/original-reopened-backup.png'), png);
    report.captures.push({ name: 'original-reopened-backup', sha256: hash(png) });
    report.reopenedState = current;
    check('noNativeExtension', options.session.extensions.getAllExtensions().length === 0);
    report.completed = true;
    persist();
    app.quit();
    return;
  }
  const before = snapshot();
  report.before = before;
  const actionLabel = async (index) =>
    options.executeJavaScript(
      `document.querySelector('#includeTermsCheckbox').closest('fieldset').nextElementSibling.querySelectorAll('a')[${index}].textContent.trim()`,
    );
  const importLabel = await actionLabel(0),
    exportLabel = await actionLabel(1);
  await click(options, importLabel, 'a[role="button"]');
  await until('取消结果', () =>
    report.operations.some(
      (operation) => operation.action === 'prepareImport' && operation.status === 'cancelled',
    ),
  );
  check('cancelUnchanged', snapshot().generation === before.generation);
  nextImport = 'file';
  await click(options, importLabel, 'a[role="button"]');
  await click(options, '使用当前设置', 'button', true);
  await until('保持当前', () =>
    report.operations.some(
      (operation) => operation.action === 'commit' && operation.status === 'unchanged',
    ),
  );
  check('keepCurrentUnchanged', snapshot().generation === before.generation);
  await click(options, importLabel, 'a[role="button"]');
  await click(options, '使用导入设置', 'button', true);
  await until('原子导入', () =>
    report.operations.some(
      (operation) => operation.action === 'commit' && operation.status === 'committed',
    ),
  );
  const after = snapshot();
  report.after = after;
  check(
    'atomicImport',
    after.generation === before.generation + 1 &&
      after.settings.values.targetLanguage === 'ja' &&
      after.settings.values.service === 'bing' &&
      after.glossary.terms.some(
        (term) => term.id === 'custom-native' && term.glossaries?.[0]?.v === '星云',
      ),
  );
  await click(options, exportLabel, 'a[role="button"]');
  await until(
    '真实导出',
    () =>
      fs.existsSync(exportFile) &&
      report.operations.some(
        (operation) => operation.action === 'export' && operation.status === 'exported',
      ),
  );
  const exported = fs.readFileSync(exportFile, 'utf8'),
    data = JSON.parse(exported);
  check(
    'safeExport',
    !exported.includes(sentinel) &&
      !Object.hasOwn(data, 'translationServices') &&
      data.service === 'bing' &&
      data.targetLanguage === 'ja' &&
      data.terms.data[0].id === 'custom-native' &&
      data.aibrowseBackup.version === 1,
  );
  if (input.history) {
    const latestStatus = (action) =>
      report.operations
        .filter((operation) => operation.action === action && operation.returned)
        .at(-1)?.status;
    const readLabel = (selector) =>
      options.executeJavaScript(
        `document.querySelector(${JSON.stringify(selector)})?.textContent.trim()`,
      );
    const settingsRoot = '[data-aibrowse-local-history="settings"] > details:nth-of-type(2)';
    const glossaryRoot = '[data-aibrowse-local-history="glossary"]';
    const clickSelector = async (selector) => {
      report.historyLocator = selector;
      persist();
      return click(options, await until('原历史控件文字', () => readLabel(selector)), selector);
    };
    const chooseImport = () => click(options, '使用导入设置', 'button', true);
    const waitCommitted = async (action, beforeCount) =>
      until(
        '本机操作提交',
        () =>
          report.operations.filter(
            (operation) => operation.action === action && operation.status === 'committed',
          ).length > beforeCount,
      );
    const doRestore = async (selector, checkName, assertState) => {
      const before = snapshot(),
        count = report.operations.filter(
          (operation) => operation.action === 'commit' && operation.status === 'committed',
        ).length;
      await clickSelector(selector);
      await chooseImport();
      await waitCommitted('commit', count);
      const after = snapshot();
      check(checkName, after.generation === before.generation + 1 && assertState(before, after));
    };
    fs.writeFileSync(
      importFile,
      JSON.stringify({
        ...values,
        service: 'bing',
        translationService: 'bing',
        targetLanguage: 'en',
        terms: {
          version: 1,
          data: [
            {
              id: 'custom-native',
              author: 'self',
              name: '合成本机词库',
              active: true,
              glossaries: [{ k: 'nebula', v: '星云二', tl: 'zh-CN' }],
            },
          ],
        },
      }),
    );
    let before = snapshot(),
      count = report.operations.filter(
        (operation) => operation.action === 'commit' && operation.status === 'committed',
      ).length;
    await click(options, importLabel, 'a[role="button"]');
    await chooseImport();
    await waitCommitted('commit', count);
    check(
      'historySecondImport',
      snapshot().generation === before.generation + 1 &&
        snapshot().settings.values.targetLanguage === 'en' &&
        snapshot().termHistory.batches.length === 1,
    );
    await clickSelector(settingsRoot + ' > summary');
    await clickSelector(settingsRoot + ' li:first-child span:first-child');
    await until('原设置历史JSON', () =>
      options.executeJavaScript(
        `(()=>{const code=document.querySelector(${JSON.stringify(settingsRoot + ' li:first-child pre code')});if(!code)return false;try{return JSON.parse(code.textContent).targetLanguage==='ja'}catch{return false}})()`,
      ),
    );
    check('settingsHistoryPreview', true);
    await doRestore(
      settingsRoot + ' li:first-child a[role="button"]',
      'settingsHistoryRestore',
      (_before, after) =>
        after.settings.values.targetLanguage === 'ja' &&
        after.glossary.terms[0].glossaries[0].v === '星云二',
    );
    await until('原词库历史出现', () => readLabel(glossaryRoot + ' > summary'));
    await clickSelector(glossaryRoot + ' > summary');
    await clickSelector(glossaryRoot + ' li:first-child > div > span:first-child > a');
    const search = '[id$="-modal-overlay"] input[type="search"]';
    await until('原术语历史详情', () =>
      options.executeJavaScript(
        `document.querySelector('[id$="-modal-overlay"] tbody')?.textContent.includes('星云')`,
      ),
    );
    await click(options, '', search);
    await options.insertText('nebula');
    await until('历史搜索结果与焦点保持', () =>
      options.executeJavaScript(
        `(()=>{const input=document.querySelector(${JSON.stringify(search)});return input?.value==='nebula'&&document.activeElement===input&&document.querySelector('[id$="-modal-overlay"] tbody')?.textContent.includes('星云')})()`,
      ),
    );
    check('glossaryHistoryPreview', true);
    await click(options, '', '[id$="-modal-overlay"] > div > div:first-child');
    await doRestore(
      glossaryRoot + ' li:first-child a[role="button"]',
      'glossaryHistoryRestore',
      (_before, after) =>
        after.settings.values.targetLanguage === 'ja' &&
        after.glossary.terms[0].glossaries[0].v === '星云',
    );
    await until('恢复前副本显示', () =>
      options.executeJavaScript(
        `document.querySelectorAll(${JSON.stringify(glossaryRoot + ' li')}).length===2`,
      ),
    );
    before = snapshot();
    count = report.operations.filter(
      (operation) => operation.action === 'deleteHistory' && operation.status === 'committed',
    ).length;
    await clickSelector(glossaryRoot + ' li:first-child a:not([role="button"]):last-child');
    await waitCommitted('deleteHistory', count);
    check(
      'historyDelete',
      snapshot().generation === before.generation + 1 &&
        JSON.stringify(snapshot().glossary) === JSON.stringify(before.glossary) &&
        snapshot().termHistory.batches.reduce((sum, batch) => sum + batch.items.length, 0) === 1,
    );
    report.dialogs.push({ kind: 'confirm', answer: 'fixture-accepted', physical: false });
    persist();
    await options.executeJavaScript(`window.confirm=()=>true;void 0`);
    const resetLabel = await actionLabel(2);
    before = snapshot();
    count = report.operations.filter(
      (operation) => operation.action === 'commit' && operation.status === 'committed',
    ).length;
    await click(options, resetLabel, 'a');
    await chooseImport();
    await waitCommitted('commit', count);
    check(
      'resetSettings',
      snapshot().generation === before.generation + 1 &&
        snapshot().settings.values.targetLanguage === 'zh-CN' &&
        snapshot().settings.values.service === 'google' &&
        JSON.stringify(snapshot().glossary) === JSON.stringify(before.glossary),
    );
    await until('设置恢复前副本已显示', () =>
      options.executeJavaScript(
        `document.querySelectorAll(${JSON.stringify(settingsRoot + ' li')}).length>=3`,
      ),
    );
    before = snapshot();
    count = report.operations.filter(
      (operation) => operation.action === 'deleteHistory' && operation.status === 'committed',
    ).length;
    loseNextDeleteReceipt = true;
    await clickSelector(settingsRoot + ' li:first-child a:not([role="button"]):last-child');
    await waitCommitted('deleteHistory', count);
    await until('原操作未知结果提示', () =>
      options.executeJavaScript(`document.body.textContent.includes('提交结果尚未确认')`),
    );
    const queryGeneration = snapshot().generation;
    await click(options, '查询结果', 'button');
    await until(
      '同操作查询已提交',
      () =>
        latestStatus('operationStatus') === 'operation' &&
        report.operations.filter((operation) => operation.action === 'operationStatus').at(-1)
          ?.outcome === 'committed',
    );
    await until('原未知提示转真实成功', () =>
      options.executeJavaScript(`document.body.textContent.includes('本机操作已提交。')`),
    );
    check(
      'unknownReceiptUi',
      queryGeneration === before.generation + 1 &&
        snapshot().generation === queryGeneration &&
        report.operations.filter(
          (operation) => operation.action === 'deleteHistory' && operation.replyFixture,
        ).length === 1,
    );
    report.historyFinal = snapshot();
    persist();
  }
  report.exported = { sha256: hash(exported), bytes: Buffer.byteLength(exported) };
  const png = (await options.capturePage()).toPNG();
  fs.writeFileSync(path.join(root, 'captures/original-local-backup.png'), png);
  report.captures.push({ name: 'original-local-backup', sha256: hash(png) });
  check('noNativeExtension', options.session.extensions.getAllExtensions().length === 0);
  report.completed = true;
  persist();
  app.quit();
}
app.on('will-quit', () => {
  report.willQuit = true;
  persist();
});
require(path.join(repository, 'out/main/index.js'));
app.whenReady().then(async () => {
  main = await until('主窗口', () =>
    BrowserWindow.getAllWindows().find((window) => !window.isDestroyed()),
  );
  main.show();
  main.focus();
  void run().catch(async (error) => {
    report.error = String(error);
    persist();
    report.failureWindows = webContents
      .getAllWebContents()
      .map((wc) => ({ id: wc.id, url: wc.getURL(), loading: wc.isLoading() }));
    persist();
    for (const wc of webContents.getAllWebContents())
      if (wc.getURL().endsWith('#import_export')) {
        try {
          report.failureHistoryDom = await wc.executeJavaScript(
            `(()=>{const root=document.querySelector('[data-aibrowse-local-history="settings"]');return {settings:root?.outerHTML.slice(0,16000),glossary:document.querySelector('[data-aibrowse-local-history="glossary"]')?.outerHTML.slice(0,12000)}})()`,
          );
          persist();
        } catch {
          /* Keep the original error. */
        }
      }
    try {
      fs.writeFileSync(
        path.join(root, 'captures/failure-main.png'),
        (await main.capturePage()).toPNG(),
      );
      for (const wc of webContents.getAllWebContents())
        if (wc.getURL().startsWith('aibrowse-translation-ui:'))
          fs.writeFileSync(
            path.join(root, 'captures', 'failure-ui-' + wc.id + '.png'),
            (await wc.capturePage()).toPNG(),
          );
    } catch {
      /* Capture failure does not replace the original scenario error. */
    }
    app.quit();
  });
});
