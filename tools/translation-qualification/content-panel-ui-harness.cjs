/* global require, process, setTimeout, clearTimeout, URL, window, document, getComputedStyle, innerWidth, innerHeight, devicePixelRatio, console, performance */
/* eslint-disable @typescript-eslint/no-require-imports */
// Runs the ordinary product entry; only isolated fixtures, network admission and native input are harness-owned.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { app, BrowserWindow, dialog, webContents, ipcMain } = require('electron');
// Serialized read-only observer. Node identity is private to the diagnostic, never a product grant.
function installHoverObservation(key, prefix) {
  const ids = new WeakMap();
  let serial = 0,
    count = 0;
  const id = (node) => {
    if (!node || typeof node !== 'object') return null;
    if (!ids.has(node)) ids.set(node, ++serial);
    return ids.get(node);
  };
  const all = () => {
    const result = [];
    const visit = (root) => {
      for (const element of root.querySelectorAll('*')) {
        result.push(element);
        if (element.shadowRoot) visit(element.shadowRoot);
      }
    };
    visit(document);
    return result;
  };
  const find = (elements, name) => elements.find((element) => element.classList.contains(name));
  const registered = find(all(), 'imt-fb-btn-content');
  const shape = (element) => {
    if (!element) return null;
    const rect = element.getBoundingClientRect(),
      style = getComputedStyle(element);
    return {
      id: id(element),
      connected: element.isConnected,
      hovered: element.matches(':hover'),
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      pointerEvents: style.pointerEvents,
      opacity: style.opacity,
      visibility: style.visibility,
      display: style.display,
    };
  };
  const snapshot = (at) => {
    const elements = all(),
      ball = find(elements, 'imt-fb-btn-content');
    const rect = ball?.getBoundingClientRect();
    const point =
      at ??
      (rect
        ? { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }
        : null);
    let hit = point && document.elementFromPoint(point.x, point.y),
      depth = 0;
    while (hit?.shadowRoot && depth++ < 16) {
      const next = hit.shadowRoot.elementFromPoint(point.x, point.y);
      if (!next || next === hit) break;
      hit = next;
    }
    return {
      point,
      registeredId: id(registered),
      registeredConnected: registered?.isConnected === true,
      sameRegistered: ball === registered,
      ball: shape(ball),
      container: shape(find(elements, 'imt-fb-container')),
      side: shape(find(elements, 'imt-fb-side')),
      guide: shape(find(elements, 'imt-fb-guide-container')),
      hitId: id(hit),
      hitBall: !!ball && (hit === ball || ball.contains(hit)),
      focus: document.hasFocus(),
      visibility: document.visibilityState,
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
    };
  };
  const types = ['mouseover', 'mouseout', 'mousemove'];
  const observe = (event) => {
    if (count >= 20) return;
    const ball = find(all(), 'imt-fb-btn-content'),
      route = event.composedPath();
    console.log(
      prefix +
        JSON.stringify({
          index: ++count,
          type: event.type,
          trusted: event.isTrusted,
          x: event.clientX,
          y: event.clientY,
          time: performance.now(),
          targetId: id(event.target),
          currentBallId: id(ball),
          registeredId: id(registered),
          registeredConnected: registered?.isConnected === true,
          sameRegistered: ball === registered,
          currentBallInPath: !!ball && route.includes(ball),
          registeredBallInPath: !!registered && route.includes(registered),
        }),
    );
  };
  for (const type of types) window.addEventListener(type, observe, true);
  globalThis[key] = {
    snapshot,
    dispose() {
      for (const type of types) window.removeEventListener(type, observe, true);
      delete globalThis[key];
    },
  };
  return snapshot();
}
const root = process.env.AIBROWSE_CONTENT_PANEL_UI_ROOT;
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
  mode: input.mode,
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
  panelCalls: [],
  negativeProbes: [],
  panelCycles: [],
};
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2));
const handle = ipcMain.handle;
ipcMain.handle = function (channel, handler) {
  if (!channel.startsWith('translation')) return handle.call(this, channel, handler);
  return handle.call(this, channel, async (event, ...args) => {
    const method = args[0]?.method;
    const panel =
      channel === 'translation-content:set-panel' ||
      channel === 'translation-content:query-panel' ||
      channel === 'translation-content:set-panel-entry'
        ? {
            channel,
            sender: event.sender.id,
            frame: event.senderFrame?.routingId,
            open: args[0]?.open,
            entry: args[0]?.entry,
            expectedRevision: args[0]?.expectedRevision,
          }
        : null;
    if (panel) report.panelCalls.push(panel);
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
      if (panel)
        panel.result =
          channel === 'translation-content:set-panel-entry'
            ? result
              ? { revision: result.revision, entry: result.entry }
              : null
            : result === true;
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
    const record = {
      pageId: wc.id,
      observedAt: Date.now(),
      phase,
      world,
      length: code.length,
      sourceSha256: createHash('sha256').update(code).digest('hex'),
    };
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
  const owner =
    BrowserWindow.fromWebContents(wc) ??
    BrowserWindow.getAllWindows().find((w) =>
      w.contentView.children.some((v) => v.webContents === wc),
    );
  assert(owner, '原控件宿主缺失');
  const view = owner.contentView.children.find((v) => v.webContents === wc);
  const focus = () => ({
    ownerFocused: owner.isFocused(),
    webContentsFocused: wc.isFocused(),
    ownerVisible: owner.isVisible(),
    ownerBounds: owner.getBounds(),
    contentBounds: owner.getContentBounds(),
    viewBounds: view?.getBounds() ?? null,
  });
  const setup = {
    label: text,
    targetId: wc.id,
    before: focus(),
    after: null,
    point: null,
    beforeTarget: null,
    sent: false,
    actual: null,
  };
  (report.clickSetups ??= []).push(setup);
  persist();
  owner.show();
  owner.focus();
  wc.focus();
  setup.after = focus();
  persist();
  assert(setup.after.ownerFocused && setup.after.webContentsFocused, '原控件显式焦点前置未建立');
  const clickToken = 'qualification-click:' + randomUUID() + ':';
  let actual = null;
  const observeClick = (details) => {
    if (!details.message?.startsWith(clickToken)) return;
    try {
      actual = JSON.parse(details.message.slice(clickToken.length));
      setup.actual = actual;
      persist();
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
      `(async()=>{const es=[...document.querySelectorAll(${JSON.stringify(selector)})].filter(e=>e.textContent.trim()===${JSON.stringify(text)}&&e.getBoundingClientRect().width>0);for(const e of es){if(e.disabled===true)continue;e.scrollIntoView({block:'center',behavior:'instant'});await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));const r=e.getBoundingClientRect();const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);const hit=document.elementFromPoint(x,y);if(hit===e||e.contains(hit))return {x,y};}globalThis.__qualificationHitTargets=es.map(e=>{const r=e.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {id:e.id,disabled:e.disabled,visibility:getComputedStyle(e).visibility,pointerEvents:getComputedStyle(e).pointerEvents,rect:{x:r.x,y:r.y,width:r.width,height:r.height},hit:{tag:hit?.tagName,id:hit?.id,class:hit?.className}}});return null})()`,
    ),
  );
  const before = await wc.executeJavaScript(
    `(()=>{const e=document.elementFromPoint(${point.x},${point.y});const target=e?.closest(${JSON.stringify(selector)});const b=document.getElementById('translate-button');const r=b?.getBoundingClientRect();return {hit:e?.tagName,hitMatches:target?.textContent.trim()===${JSON.stringify(text)},disabled:target?.disabled===true,button:e?.closest('button')?.id??null,scrollY,rect:r?{x:r.x,y:r.y,width:r.width,height:r.height}:null}})()`,
  );
  setup.point = point;
  setup.beforeTarget = before;
  setup.after = focus();
  persist();
  assert(
    before.hitMatches &&
      !before.disabled &&
      setup.after.ownerFocused &&
      setup.after.webContentsFocused,
    '原控件发送前命中/焦点变化',
  );
  setup.sent = true;
  persist();
  wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
  wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
  try {
    await until('原控件可信点击事件', () => actual, 3000);
  } finally {
    wc.removeListener('console-message', observeClick);
    setup.actual = actual;
    persist();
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
  const attempt = { name, destroyedBefore: wc.isDestroyed(), status: 'pending', bytes: null };
  (report.captureAttempts ??= []).push(attempt);
  try {
    const data = (await wc.capturePage()).toPNG();
    attempt.bytes = data.length;
    assert(data.length > 1000);
    const file = path.join(root, 'captures', name + '.png');
    fs.writeFileSync(file, data);
    report.captures.push({ name, file, sha256: createHash('sha256').update(data).digest('hex') });
    attempt.status = 'saved';
  } catch (error) {
    attempt.status = attempt.bytes !== null ? 'png-too-small-or-write-failed' : 'capture-rejected';
    attempt.errorKind = ['Error', 'TypeError', 'AssertionError'].includes(error?.name)
      ? error.name
      : 'Other';
    attempt.destroyedAfter = wc.isDestroyed();
    throw error;
  } finally {
    persist();
  }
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

async function run() {
  await until('产品bridge', async () => (await invoke('tabs', 'list')).length > 0);
  await until('产品存储', () =>
    js(`window.aibrowse.getConversationStorageStatus().then(s=>s.state==='ready')`),
  );
  report.ownerBeforeShow = { visible: win.isVisible(), minimized: win.isMinimized() };
  win.show();
  win.focus();
  check('ownerShown', win.isVisible() && !win.isMinimized());
  check('ordinaryEntry', app.getPath('userData') === profile && !app.isPackaged);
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
  const translateLabel = await until('原翻译按钮', () =>
    ui.executeJavaScript(
      `[...document.querySelectorAll('button')].map(e=>e.innerText.trim()).find(t=>t==='翻译'||t.startsWith('翻译 (')||t.startsWith('翻译此'))`,
    ),
  );
  await click(ui, translateLabel);
  await until(
    '原content翻译效果',
    () =>
      page.executeJavaScript(
        `document.querySelectorAll('.immersive-translate-target-inner').length>0&&document.body.textContent.includes('一辆绿色自行车停在图书馆旁。')`,
      ),
    30000,
  );
  check(
    'contentActivated',
    report.nativeScripts.some((r) => r.phase === 'install' && r.returned),
  );
  check('translatedFixture', true);
  const deep = `(()=>{const out=[];const visit=root=>{for(const e of root.querySelectorAll('*')){out.push(e);if(e.shadowRoot)visit(e.shadowRoot)}};visit(document);return out})()`;
  const ball = `${deep}.find(e=>e.classList.contains('imt-fb-btn-content'))`;
  const sideButton = `${deep}.find(e=>e.classList.contains('imt-fb-side'))`;
  const gear = `${deep}.find(e=>e.classList.contains('imt-fb-round-button'))`;
  const more = `${deep}.find(e=>e.classList.contains('footer-link-btn')&&e.textContent.trim()==='更多功能')`;
  const menu = (label) =>
    `${deep}.find(e=>e.classList.contains('more-settings-action-button')&&e.textContent.trim()===${JSON.stringify(label)})`;
  const state = () => invoke('translation', 'getPanelState');
  const sides = () =>
    webContents
      .getAllWebContents()
      .filter((w) => w.getURL() === 'aibrowse-translation-ui://client/side-panel.html');
  const noMock = () =>
    page.executeJavaScript(
      `${deep}.every(e=>!e.classList.contains('imt-side-panel-container')&&!e.classList.contains('imt-side-panel'))`,
    );
  const setCalls = () =>
    report.panelCalls.filter((x) => x.channel === 'translation-content:set-panel').length;
  const point = (locator) =>
    page.executeJavaScript(
      `(()=>{const e=${locator};if(!e)return null;const r=e.getBoundingClientRect(),style=getComputedStyle(e);return r.width>0&&r.height>0&&style.pointerEvents!=='none'&&style.visibility!=='hidden'&&Number(style.opacity)>0?{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}:null})()`,
    );
  const hoverOnly = input.mode === 'hover-diagnostic';
  if (hoverOnly)
    report.hoverDiagnostic = {
      status: 'DIAGNOSTIC_ONLY',
      scope: 'current-document-hover',
      maxPhases: 3,
      pageId: page.id,
      phases: [],
      complete: false,
      stopReason: null,
      cleanup: [],
    };
  const installCount = () =>
    report.nativeScripts.filter((record) => record.pageId === page.id && record.phase === 'install')
      .length;
  async function diagnosticHover(label) {
    const trace = report.hoverDiagnostic;
    assert(trace.phases.length < 3, '悬停诊断次数预算耗尽');
    const key = '__qualificationHover_' + randomUUID().replaceAll('-', '');
    const prefix = 'content-hover:' + randomUUID() + ':';
    const phase = {
      label,
      events: [],
      snapshots: [],
      moves: [],
      installsBefore: installCount(),
      classification: null,
      cleanup: false,
      captureAttempt: false,
    };
    trace.phases.push(phase);
    persist();
    const listener = (details) => {
      if (!details.message?.startsWith(prefix) || phase.events.length >= 20) return;
      try {
        phase.events.push(JSON.parse(details.message.slice(prefix.length)));
        persist();
      } catch {
        phase.observationError = true;
      }
    };
    page.on('console-message', listener);
    const snapshot = async (name, at) => {
      const dom = await page.executeJavaScript(
        `globalThis[${JSON.stringify(key)}].snapshot(${JSON.stringify(at ?? null)})`,
      );
      const view = win.contentView.children.find((child) => child.webContents === page);
      const sample = {
        name,
        dom,
        ownerFocused: win.isFocused(),
        pageFocused: page.isFocused(),
        view: view?.getBounds() ?? null,
        window: win.getContentBounds(),
        zoom: page.getZoomFactor(),
        installs: installCount(),
        observedAt: Date.now(),
      };
      phase.snapshots.push(sample);
      persist();
      return sample;
    };
    try {
      win.show();
      win.focus();
      page.focus();
      await page.executeJavaScript(
        `(${installHoverObservation.toString()})(${JSON.stringify(key)},${JSON.stringify(prefix)})`,
      );
      await snapshot('registered');
      const outside = { x: 10, y: 10 };
      phase.moves.push({ kind: 'outside', point: outside });
      page.sendInputEvent({ type: 'mouseMove', ...outside });
      await delay(30);
      await page.executeJavaScript(
        'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
      );
      const before = await snapshot('before-inside');
      if (
        before.dom.point &&
        before.dom.ball?.connected &&
        before.dom.hitBall &&
        before.dom.sameRegistered &&
        before.installs === phase.installsBefore
      ) {
        phase.moves.push({ kind: 'inside', point: before.dom.point });
        page.sendInputEvent({ type: 'mouseMove', ...before.dom.point });
      }
      await delay(60);
      await snapshot('inside-60ms', before.dom.point);
      await delay(640);
      await snapshot('inside-700ms', before.dom.point);
    } catch {
      phase.observationError = true;
      try {
        await snapshot('failure');
      } catch {
        phase.failureSnapshotRejected = true;
      }
    } finally {
      phase.installsAfter = installCount();
      // Capture before debugger/listener teardown; a rejected capture remains explicit evidence.
      phase.captureAttempt = true;
      try {
        await capture(page, 'hover-' + label);
      } catch {
        phase.captureFailed = true;
      }
      try {
        await page.executeJavaScript(`globalThis[${JSON.stringify(key)}]?.dispose()`);
        phase.cleanup = true;
      } catch {
        phase.cleanup = page.isDestroyed();
      }
      page.removeListener('console-message', listener);
      const { classifyContentHoverPhase } = await import('./content-panel-ui-result.mjs');
      phase.classification = classifyContentHoverPhase(phase);
      persist();
    }
    return phase;
  }
  function finishHoverDiagnostic(reason) {
    report.hoverDiagnostic.stopReason = reason;
    report.hoverDiagnostic.complete = true;
    report.completed = true;
    persist();
  }
  async function hover() {
    win.show();
    win.focus();
    page.focus();
    const p = await until('浮球挂载', () => point(ball));
    const token = 'content-panel-hover:' + randomUUID() + ':';
    const evidence = { outside: { x: 10, y: 10 }, inside: p, event: null };
    (report.hovers ??= []).push(evidence);
    const listener = (details) => {
      if (details.message?.startsWith(token)) {
        evidence.event = JSON.parse(details.message.slice(token.length));
        persist();
      }
    };
    page.on('console-message', listener);
    try {
      await page.executeJavaScript(
        `(()=>{const ball=${ball};const seen=e=>{if(!e.composedPath().includes(ball))return;console.log(${JSON.stringify(token)}+JSON.stringify({type:e.type,trusted:e.isTrusted,expected:true}));window.removeEventListener('mouseover',seen,true)};window.addEventListener('mouseover',seen,true)})()`,
      );
      page.sendInputEvent({ type: 'mouseMove', ...evidence.outside });
      await delay(30);
      page.sendInputEvent({ type: 'mouseMove', ...p });
      await until('原浮球实际鼠标进入', () => evidence.event?.trusted === true, 3000);
      await delay(650);
    } finally {
      page.removeListener('console-message', listener);
      persist();
    }
  }
  async function native(locator, label) {
    const token = 'content-panel-click:' + randomUUID() + ':';
    let actual = null;
    const entry = {
      label,
      point: null,
      actual: null,
      before: { ownerFocused: win.isFocused(), pageFocused: page.isFocused(), hit: false },
    };
    report.clicks.push(entry);
    persist();
    const listener = (details) => {
      if (details.message?.startsWith(token)) {
        actual = JSON.parse(details.message.slice(token.length));
        entry.actual = actual;
        persist();
      }
    };
    page.on('console-message', listener);
    try {
      await page.executeJavaScript(
        `(()=>{const e=${locator};document.addEventListener('click',event=>console.log(${JSON.stringify(token)}+JSON.stringify({trusted:event.isTrusted,expected:event.composedPath().includes(e)})),{capture:true,once:true})})()`,
      );
      const p = await until('原控件:' + label, () => point(locator));
      entry.point = p;
      persist();
      page.sendInputEvent({ type: 'mouseMove', ...p });
      await delay(200);
      const hit = await page.executeJavaScript(
        `(()=>{const e=${locator};let hit=document.elementFromPoint(${p.x},${p.y});while(hit?.shadowRoot){const next=hit.shadowRoot.elementFromPoint(${p.x},${p.y});if(!next||next===hit)break;hit=next}return !!e&&(e===hit||e.contains(hit))})()`,
      );
      entry.before = { ownerFocused: win.isFocused(), pageFocused: page.isFocused(), hit };
      persist();
      assert(hit, '原控件坐标未命中');
      page.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...p });
      page.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...p });
      await until('可信点击:' + label, () => actual, 3000);
      entry.actual = actual;
      persist();
      assert(actual.trusted && actual.expected);
    } finally {
      page.removeListener('console-message', listener);
      entry.actual = actual;
      persist();
    }
  }
  async function readyMenu(label) {
    const evidence = { label, visible: false, hit: false, point: null };
    (report.menuReadiness ??= []).push(evidence);
    await until('原更多功能菜单可见并命中:' + label, async () => {
      const sample = await page.executeJavaScript(
        `(()=>{const e=${menu(label)};if(!e)return {visible:false,hit:false,point:null};const r=e.getBoundingClientRect(),s=getComputedStyle(e),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);let hit=document.elementFromPoint(x,y);while(hit?.shadowRoot){const next=hit.shadowRoot.elementFromPoint(x,y);if(!next||next===hit)break;hit=next}return {visible:r.width>0&&r.height>0&&x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&s.visibility!=='hidden'&&s.pointerEvents!=='none'&&Number(s.opacity)>0,hit:e===hit||e.contains(hit),point:{x,y}}})()`,
      );
      Object.assign(evidence, sample);
      persist();
      return evidence.visible && evidence.hit;
    });
  }
  async function synthetic(locator) {
    const count = setCalls();
    await page.executeJavaScript(
      `Promise.all(Array.from({length:8},()=>Promise.resolve().then(()=>{const e=${locator};if(!e)throw Error('原目标缺失');e.dispatchEvent(new MouseEvent('click',{bubbles:true,composed:true,cancelable:true}))})))`,
    );
    await delay(350);
    report.negativeProbes.push({ dispatched: 8, before: count, after: setCalls() });
    persist();
    return setCalls() === count;
  }
  async function opened(label) {
    const panel = await until('原owned侧栏', () => sides().find((w) => !w.isLoading()));
    await until('原侧栏初始化', () =>
      panel.executeJavaScript(`!!document.querySelector('textarea')`),
    );
    const st = await until('主UI侧栏状态', async () => {
      const v = await state();
      return v.token ? v : null;
    });
    const view = win.contentView.children.find((v) => v.webContents === panel);
    const pageView = win.contentView.children.find((v) => v.webContents === page);
    assert(
      view &&
        pageView &&
        !BrowserWindow.getAllWindows().some((w) => w !== win && w.webContents === panel),
    );
    await until('侧栏布局', () => view.getBounds().width > 100);
    const a = view.getBounds(),
      b = pageView.getBounds();
    assert(
      a.x + a.width <= b.x ||
        b.x + b.width <= a.x ||
        a.y + a.height <= b.y ||
        b.y + b.height <= a.y,
    );
    assert.equal(sides().length, 1);
    assert(await noMock());
    assert(
      await panel.executeJavaScript(
        `document.querySelectorAll('script[src*="side-panel.js"]').length===1`,
      ),
    );
    report.panelCycles.push({
      label,
      panelId: panel.id,
      pageId: page.id,
      token: st.token,
      sequence: st.sequence,
      bounds: a,
    });
    persist();
    return panel;
  }
  report.contentConfig = await page.executeJavaScriptInIsolatedWorld(2417, [
    {
      code: `(async()=>{const reply=await browser.runtime.sendMessage({from:'content:main',to:'background:main',payload:{method:'getConfig'}});const c=reply.data;return {pcFloatBall:c.pcFloatBall,rawFloat:c.rawUserConfig?.['pcFloatBall.add'],ua:navigator.userAgent,platform:navigator.platform,touch:navigator.maxTouchPoints,viewport:{width:innerWidth,height:innerHeight}}})()`,
    },
  ]);
  persist();
  if (input.mode === 'mouse-diagnostic') {
    const guide = `${deep}.find(e=>e.classList.contains('imt-fb-guide-dismiss'))`;
    await require('./content-panel-mouse-diagnostic.cjs')({
      page,
      win,
      report,
      persist,
      deep,
      ball,
      guide,
      point,
      native,
      capture,
    });
    report.completed = true;
    persist();
    app.quit();
    return;
  }
  assert(!page.debugger.isAttached(), '本场不得抢占其它debugger');
  page.debugger.attach('1.3');
  let disposeZlt;
  try {
    const guide = `${deep}.find(e=>e.classList.contains('imt-fb-guide-dismiss'))`;
    if (hoverOnly) {
      // Keep the original guide close action as an explicit prerequisite, without an extra hover.
      report.hoverDiagnostic.guideDismissedBeforeFirst = !!(await point(guide));
      if (report.hoverDiagnostic.guideDismissedBeforeFirst)
        await native(guide, '诊断关闭原浮球引导');
      const phase = await diagnosticHover('initial');
      if (phase.classification !== 'hover-observed') {
        finishHoverDiagnostic(phase.classification);
        return;
      }
    } else await hover();
    check(
      'defaultEntryHidden',
      report.contentConfig.pcFloatBall.enableSidePanel === false && !(await point(sideButton)),
    );
    if (!hoverOnly && (await point(guide))) {
      await native(guide, '关闭原浮球引导');
      await hover();
    }
    await native(`${deep}.find(e=>e.classList.contains('imt-fb-close-button'))`, '原浮球设置入口');
    const entryToggle = `${deep}.find(e=>String(e.className).endsWith('-setting-action-row')&&e.textContent.trim()==='显示侧边栏')?.querySelector('[class*="-toggle"]')`;
    await until('原显示侧边栏开关', () => point(entryToggle));
    const entryCalls = () =>
      report.panelCalls.filter((c) => c.channel === 'translation-content:set-panel-entry').length;
    const beforeEntry = entryCalls();
    const file = path.join(profile, 'translation/client.json');
    const before = JSON.parse(fs.readFileSync(file, 'utf8'));
    await page.executeJavaScript(`(${entryToggle}).click()`);
    await delay(250);
    check(
      'syntheticEntryDenied',
      entryCalls() === beforeEntry &&
        JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8'))) === JSON.stringify(before),
    );
    const installsBeforeEntry = report.nativeScripts.filter(
      (r) => r.phase === 'install' && r.returned,
    ).length;
    await native(entryToggle, '真实启用显示侧边栏');
    const after = await until('入口设置持久化', () => {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      return value.values.pcFloatBall.sidePanelEntry === 'hover' ? value : null;
    });
    report.entrySave = { before, after };
    persist();
    check(
      'entrySavedOnce',
      after.revision === before.revision + 1 && entryCalls() === beforeEntry + 1,
    );
    await until('设置重装后的当前原实例就绪', async () => {
      const after = report.nativeScripts.filter((r) => r.phase === 'install' && r.returned).length;
      const oldSettingsAbsent = await page.executeJavaScript(
        `!${deep}.some(e=>String(e.className).endsWith('-setting-title')&&e.textContent.trim()==='悬浮球设置')`,
      );
      report.entryRefresh = { before: installsBeforeEntry, after, oldSettingsAbsent };
      persist();
      return after > installsBeforeEntry && oldSettingsAbsent && point(ball);
    });
    if (hoverOnly) {
      const phase = await diagnosticHover('after-settings');
      if (phase.classification !== 'hover-observed') {
        finishHoverDiagnostic(phase.classification);
        return;
      }
      report.hoverDiagnostic.sideReadyAfterSettings = !!(await point(sideButton));
      if (!report.hoverDiagnostic.sideReadyAfterSettings) {
        finishHoverDiagnostic('side-not-interactive-after-settings');
        return;
      }
    } else {
      await hover();
      await until(
        '重装后原侧栏按钮可交互且已关闭引导不重现',
        async () => {
          report.postEntryUi = await page.executeJavaScript(
            `(()=>{const e=${sideButton},guide=${guide};const s=e&&getComputedStyle(e),g=guide&&getComputedStyle(guide);return {sideMounted:!!e,sidePointerEvents:s?.pointerEvents??null,sideOpacity:s?.opacity??null,guideVisible:!!guide&&guide.getBoundingClientRect().width>0&&g.visibility!=='hidden'&&Number(g.opacity)>0}})()`,
          );
          persist();
          return !report.postEntryUi.guideVisible && point(sideButton);
        },
        15000,
      );
    }
    check('syntheticBallDenied', (await synthetic(sideButton)) && (await state()).token === null);
    await native(sideButton, '浮球侧栏打开');
    let panel = await opened('ball');
    await capture(win.webContents, 'ball-open-dock');
    // Same-document activate reuses the first script's factory, even after later install commands.
    const installed = report.nativeScripts.find(
      (record) =>
        record.pageId === page.id &&
        record.phase === 'install' &&
        record.returned &&
        record.result === true,
    );
    assert(installed?.sourceSha256, '当前文档原函数代码所有者缺失');
    if (hoverOnly) report.hoverDiagnostic.codeOwnerSha256 = installed.sourceSha256;
    disposeZlt = await require('./content-panel-zlt-diagnostic.cjs').attachZltTrace(
      page,
      report,
      persist,
      installed.sourceSha256,
    );
    if (hoverOnly) {
      const phase = await diagnosticHover('after-open');
      finishHoverDiagnostic(phase.classification);
      return;
    }
    await hover();
    await native(sideButton, '浮球侧栏关闭');
    await until('浮球关闭销毁', () => panel.isDestroyed());
    check('ballOpenClose', (await state()).token === null);
    await hover();
    await native(gear, '齿轮菜单');
    await native(more, '原更多功能开启入口');
    await readyMenu('开启侧边栏');
    check(
      'syntheticMenuDenied',
      (await synthetic(menu('开启侧边栏'))) && (await state()).token === null,
    );
    await native(menu('开启侧边栏'), '菜单侧栏打开');
    panel = await opened('menu');
    await hover();
    await native(gear, '齿轮菜单关闭入口');
    await native(more, '原更多功能关闭入口');
    await readyMenu('关闭侧边栏');
    await native(menu('关闭侧边栏'), '菜单侧栏关闭');
    await until('菜单关闭销毁', () => panel.isDestroyed());
    check('menuOpenClose', (await state()).token === null);
    await hover();
    await native(sideButton, '浮球打开供主UI关闭');
    panel = await opened('main-close');
    await click(win.webContents, '关闭', '[aria-label="关闭翻译侧栏"]');
    await until('主UI关闭销毁', () => panel.isDestroyed());
    check('mainCloseState', (await state()).token === null);
    await hover();
    await native(sideButton, '主UI关闭后重新打开');
    panel = await opened('reopen');
    await hover();
    await native(sideButton, '最终关闭');
    await until('最终侧栏销毁', () => panel.isDestroyed());
    check('freshHostState', (await state()).token === null);
    check('noMockAndNoOwnedView', (await noMock()) && sides().length === 0);
    check(
      'sameDocumentSender',
      report.panelCalls
        .filter((x) => x.channel === 'translation-content:set-panel')
        .every((x) => x.sender === page.id && x.result === true),
    );
    check(
      'singleOwnedInstance',
      report.panelCycles.length === 4 &&
        new Set(report.panelCycles.map((x) => x.panelId)).size === 4,
    );
    check('noNativeExtension', page.session.extensions.getAllExtensions().length === 0);
    report.completed = true;
    persist();
  } catch (error) {
    if (hoverOnly) {
      report.hoverDiagnostic.setupFailure = true;
      try {
        await capture(page, 'hover-setup-failure');
      } catch {
        report.hoverDiagnostic.captureFailure = true;
      }
      persist();
    }
    throw error;
  } finally {
    await disposeZlt?.();
    if (!page.isDestroyed() && page.debugger.isAttached()) page.debugger.detach();
    if (hoverOnly && report.hoverDiagnostic.complete) app.quit();
  }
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
    for (const wc of webContents.getAllWebContents()) {
      if (!wc.getURL().startsWith('aibrowse-translation-ui://client/') && !local(wc.getURL()))
        continue;
      try {
        report.failureUi.push({
          url: wc.getURL(),
          body: (await text(wc)).slice(0, 12000),
          controls: await wc.executeJavaScript(
            `(()=>{const out=[];const visit=root=>{for(const e of root.querySelectorAll('*')){if(e.matches('button,a,textarea,[role="button"],[title],.footer-link-btn,.more-settings-action-button,[class*="imt-fb"]'))out.push({tag:e.tagName,disabled:e.disabled===true,text:e.textContent.trim().slice(0,120),title:e.title,class:String(e.className),rect:e.getBoundingClientRect().toJSON()});if(e.shadowRoot)visit(e.shadowRoot)}};visit(document);return out.slice(0,150)})()`,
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
