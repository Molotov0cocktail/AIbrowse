/* global require, process, setTimeout, clearTimeout, URL */
/* eslint-disable @typescript-eslint/no-require-imports */
// Runs the ordinary product entry; only isolated fixtures, network admission and native input are harness-owned.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { app, BrowserWindow, dialog, webContents, ipcMain } = require('electron');
const root = process.env.AIBROWSE_INPUT_UI_ROOT;
assert(root && path.isAbsolute(root));
const input = JSON.parse(fs.readFileSync(path.join(root, 'input.json'), 'utf8'));
const repository = fs.realpathSync(input.repository);
const relative = path.relative(path.join(repository, 'log/translation-integration-20261107'), root);
assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
for (const [file, digest] of Object.entries(input.binding))
  assert.equal(
    createHash('sha256')
      .update(fs.readFileSync(path.resolve(repository, file)))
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
// Controlled setup only: this is not evidence for the original settings UI.
fs.mkdirSync(path.join(profile, 'translation'), { recursive: true });
fs.writeFileSync(
  path.join(profile, 'translation/client.json'),
  JSON.stringify({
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
      popupMode: 'full',
      enableInputTranslation: true,
      enableInputTranslationWithoutTriggerKey: false,
      inputTranslationMode: 'translation',
      inputTargetLanguage: 'zh-CN',
      inputTranslationService: 'aibrowse-model',
      ...(input.scenario === 'hover' ? { generalRule: { mouseHoverHoldKey: 'Alt' } } : {}),
      ...(input.scenario === 'selection'
        ? { generalRule: require('./selection-ui-contract.cjs').settings }
        : {}),
      ...(input.scenario === 'subtitle'
        ? {
            ...(input.subtitleStage === 'preferences'
              ? {}
              : { generalRule: { enableSubtitle: true } }),
            subtitleTranslateService: 'aibrowse-model',
          }
        : {}),
    },
  }),
  { flag: 'wx' },
);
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
  uiErrorsOverflow: false,
  pageErrors: [],
  pageErrorsOverflow: false,
  pausedErrors: [],
  navigations: [],
  ...(input.scenario === 'byok' ? { byokRequests: [] } : {}),
  ...(input.scenario === 'subtitle' ? { subtitleBegins: [], subtitleCancels: [] } : {}),
};
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2));
function createSubtitleAuthorityObservation() {
  const identities = new Map();
  return (value) => {
    if (!value || typeof value !== 'object') return null;
    const lease = Object.getOwnPropertyDescriptor(value, 'leaseId'),
      nonce = Object.getOwnPropertyDescriptor(value, 'nonce');
    if (
      !lease ||
      !('value' in lease) ||
      typeof lease.value !== 'string' ||
      !nonce ||
      !('value' in nonce) ||
      typeof nonce.value !== 'string' ||
      !lease.value.length ||
      lease.value.length > 256 ||
      !nonce.value.length ||
      nonce.value.length > 256
    )
      return null;
    // Correlation only. The actual authorization stays private and is never serialized.
    const key = JSON.stringify([lease.value, nonce.value]);
    if (identities.has(key)) return identities.get(key);
    if (identities.size >= 1024) return null;
    const ordinal = identities.size + 1;
    identities.set(key, ordinal);
    return ordinal;
  };
}
const observeSubtitleAuthority = createSubtitleAuthorityObservation();
const probePerformance = require('node:perf_hooks').performance;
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
    let subtitleBegin, subtitleCancel, byokRequest;
    if (channel === 'translation-ui:request' && ['byokState', 'byokOpen'].includes(method)) {
      const byokRoute = 'aibrowse-translation-ui://client/options.html#services/custom1';
      byokRequest = {
        method,
        senderId: Number.isInteger(event.sender?.id) ? event.sender.id : null,
        frameUrl: event.senderFrame?.url === byokRoute ? byokRoute : null,
        mainFrame: !!event.senderFrame && event.sender?.mainFrame === event.senderFrame,
        receivedAtMs: probePerformance.now(),
        returnedAtMs: null,
        returned: false,
        ok: false,
        result: null,
      };
      (report.byokRequests ??= []).push(byokRequest);
    }
    if (channel === 'translation-content:begin-subtitle') {
      const payload = args[0];
      subtitleBegin = {
        authority: observeSubtitleAuthority(payload),
        payload: JSON.parse(
          JSON.stringify({
            operationId: payload?.operationId,
            mediaId: payload?.mediaId,
            trackId: payload?.trackId,
            trackRevision: payload?.trackRevision,
            sourceLanguage: payload?.sourceLanguage,
            targetLanguage: payload?.targetLanguage,
            cues: payload?.cues,
          }),
        ),
      };
      report.subtitleBegins.push(subtitleBegin);
    }
    if (channel === 'translation-content:cancel-subtitle') {
      subtitleCancel = {
        authority: observeSubtitleAuthority(args[0]),
        payload: JSON.parse(
          JSON.stringify({
            operationId: args[0]?.operationId,
            generation: args[0]?.generation,
          }),
        ),
      };
      report.subtitleCancels.push(subtitleCancel);
    }
    if (
      channel === 'translation-content:translate' &&
      (args[0]?.inputOperation ||
        args[0]?.hoverOperation ||
        args[0]?.selectionOperation ||
        args[0]?.subtitleOperation)
    ) {
      const call = JSON.parse(
        JSON.stringify({
          requestId: args[0].requestId,
          inputOperation: args[0].inputOperation,
          hoverOperation: args[0].hoverOperation,
          selectionOperation: args[0].selectionOperation,
          subtitleOperation: args[0].subtitleOperation,
          ...(args[0].subtitleOperation ? { authority: observeSubtitleAuthority(args[0]) } : {}),
          sourceLanguage: args[0].sourceLanguage,
          targetLanguage: args[0].targetLanguage,
          paragraphs: args[0].paragraphs,
        }),
      );
      report.typedCalls.push(call);
    }
    if (channel === 'translation-content:translate' && args[0]?.subtitleOperation) {
      const call = report.typedCalls.at(-1);
      try {
        call.mediaTime = await event.sender.executeJavaScript(
          `(()=>{const v=document.querySelector('#subtitle-video');if(!v)return null;const get=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'currentTime')?.get;if(!get)return null;const t=Reflect.apply(get,v,[]);return typeof t==='number'&&Number.isFinite(t)?t:null})()`,
        );
      } catch {
        call.mediaTime = null;
      }
    }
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
      if (byokRequest) {
        byokRequest.returned = true;
        const accepted =
          result && typeof result === 'object'
            ? Object.getOwnPropertyDescriptor(result, 'ok')
            : null;
        const data =
          result && typeof result === 'object'
            ? Object.getOwnPropertyDescriptor(result, 'data')
            : null;
        const envelope =
          accepted &&
          'value' in accepted &&
          accepted.value === true &&
          data &&
          'value' in data &&
          Reflect.ownKeys(result).length === 2;
        const value = envelope ? data.value : undefined;
        if (method === 'byokOpen' && typeof value === 'boolean') {
          byokRequest.result = value;
          byokRequest.ok = value;
        } else if (method === 'byokState' && value && typeof value === 'object') {
          const field = Object.getOwnPropertyDescriptor(value, 'hasKey');
          if (
            Reflect.ownKeys(value).length === 1 &&
            field &&
            'value' in field &&
            typeof field.value === 'boolean'
          ) {
            byokRequest.result = field.value;
            byokRequest.ok = true;
          }
        }
      }
      operation.returned = true;
      if (typeof result === 'boolean') operation.ok = result;
      else if (result && typeof result === 'object' && typeof result.ok === 'boolean')
        operation.ok = result.ok;
      if (subtitleBegin) {
        subtitleBegin.returned = true;
        subtitleBegin.grant =
          result && typeof result === 'object'
            ? {
                operationId: result.operationId,
                generation: result.generation,
                service: result.service,
                targetLanguage: result.targetLanguage,
              }
            : null;
      }
      if (subtitleCancel) {
        subtitleCancel.returned = true;
        subtitleCancel.result = result === true;
      }
      if (method === 'glossaryFile') operation.fileStatus = result?.data?.status ?? null;
      return result;
    } catch (error) {
      operation.returned = false;
      if (subtitleBegin) subtitleBegin.returned = false;
      if (subtitleCancel) subtitleCancel.returned = false;
      throw error;
    } finally {
      if (byokRequest) byokRequest.returnedAtMs = probePerformance.now();
      persist();
    }
  });
};
app.on('web-contents-created', (_event, wc) => {
  let documentGeneration = 0;
  wc.on('did-start-navigation', (details) => {
    if (details?.isMainFrame && !details.isSameDocument) documentGeneration++;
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
    const message = details.message ?? '';
    if (local(wc.getURL())) {
      if (details.level === 'error' || details.level === 3 || /Error|未完成|失败/.test(message)) {
        if (report.pageErrors.length >= 50) report.pageErrorsOverflow = true;
        else
          report.pageErrors.push({
            message: message.replaceAll(input.sentinel, '[REDACTED]').slice(0, 500),
            level: details.level ?? null,
            pageId: wc.id,
            documentGeneration,
          });
        persist();
      }
      return;
    }
    if (!wc.getURL().startsWith('aibrowse-translation-ui://client/')) return;
    if (
      details.level === 'error' ||
      details.level === 3 ||
      /Error|原版控件|未完成|失败/.test(message)
    ) {
      if (report.uiErrors.length >= 50) report.uiErrorsOverflow = true;
      else report.uiErrors.push(message.replaceAll(input.sentinel, '[REDACTED]').slice(0, 500));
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
      documentUrl: wc.getURL(),
      documentGeneration,
      phase,
      world,
      sourceSha256: createHash('sha256').update(code).digest('hex'),
      length: code.length,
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
  require('./probe-network-admission.cjs').installProbeNetworkAdmission(session, report, { local });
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
  report.dialogs.push({ message: value.message, buttons: value.buttons, selectedResponse: 0 });
  persist();
  return 0;
};
dialog.showMessageBox = async (...args) => {
  const value = args.at(-1);
  const selectedResponse =
    value.title === '确认 API Key 的发送目标' && value.detail?.includes(input.base) ? 1 : 0;
  report.dialogs.push({ message: value.message, buttons: value.buttons, selectedResponse });
  persist();
  return {
    response: selectedResponse,
    checkboxChecked: false,
  };
};
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const until = require('./input-ui-diagnostic.cjs').waitForCondition;
let win;
function nativeSurface(wc) {
  const owner = BrowserWindow.fromWebContents(wc) ?? win;
  const children = owner.contentView.children;
  return {
    pageId: wc.id,
    destroyed: wc.isDestroyed(),
    window: {
      id: owner.id,
      visible: owner.isVisible(),
      minimized: owner.isMinimized(),
      focused: owner.isFocused(),
      bounds: owner.getBounds(),
    },
    windows: BrowserWindow.getAllWindows().map((value) => ({
      id: value.id,
      pageId: value.webContents.id,
      targetOwner: value === owner,
      visible: value.isVisible(),
      minimized: value.isMinimized(),
      focused: value.isFocused(),
      bounds: value.getBounds(),
    })),
    views: children.map((view, index) => ({
      index,
      pageId: view.webContents?.id ?? null,
      target: view.webContents === wc,
      visible: view.getVisible(),
      bounds: view.getBounds(),
    })),
  };
}
const js = (code) => win.webContents.executeJavaScript(code, true);
const invoke = (space, method, ...args) =>
  js(
    `window.aibrowse[${JSON.stringify(space)}][${JSON.stringify(method)}](...${JSON.stringify(args)})`,
  );
async function click(
  wc,
  text,
  selector = 'button,a,.footer-link-btn,[role="option"],[role="menuitem"]',
  shadowHost = null,
) {
  const token = 'qualification-click:' + randomUUID() + ':',
    key = '__qualificationClick' + randomUUID().replaceAll('-', '');
  const attempt = {
    label: text,
    selector,
    shadowHost,
    actual: null,
    events: [],
    snapshots: [],
    cleanup: null,
  };
  report.clicks.push(attempt);
  attempt.stage = 'register-observer';
  persist();
  const observe = (details) => {
    if (!details.message?.startsWith(token) || attempt.events.length >= 32) return;
    try {
      const event = {
        ...JSON.parse(details.message.slice(token.length)),
        receivedAtMs: require('node:perf_hooks').performance.now(),
      };
      attempt.events.push(event);
      if (event.type === 'click') attempt.actual = event;
      persist();
    } catch {
      /* Invalid diagnostic console rows are not evidence. */
    }
  };
  wc.on('console-message', observe);
  try {
    const install = require('./input-ui-diagnostic.cjs').installControlObservation;
    await wc.executeJavaScript(
      `globalThis[${JSON.stringify(key)}]=(${install.toString()})(${JSON.stringify(token)},${JSON.stringify(selector)},${JSON.stringify(shadowHost)},${JSON.stringify(text)});void 0`,
    );
    attempt.snapshots.push({
      stage: 'registered',
      value: await wc.executeJavaScript(`globalThis[${JSON.stringify(key)}].snapshot(null,null)`),
    });
    attempt.stage = 'locate-stable-control';
    persist();
    const owner = BrowserWindow.fromWebContents(wc) ?? win;
    await until('目标窗口实际显示', () => owner.isVisible() && !owner.isMinimized(), 3000);
    attempt.focusBefore = { owner: owner.isFocused(), contents: wc.isFocused() };
    if (!owner.isFocused()) owner.focus();
    if (!wc.isFocused()) wc.focus();
    let previousPoint = null;
    const point = await until('原控件:' + text, async () => {
      const located = await wc.executeJavaScript(`globalThis[${JSON.stringify(key)}].locate()`);
      attempt.locateCount = (attempt.locateCount ?? 0) + 1;
      attempt.lastLocate = located;
      attempt.firstLocate ??= located;
      persist();
      const candidate = located.point;
      const stable =
        candidate && previousPoint?.x === candidate.x && previousPoint.y === candidate.y;
      previousPoint = candidate;
      return stable ? candidate : null;
    });
    attempt.point = point;
    const read = (stage) =>
      wc
        .executeJavaScript(`globalThis[${JSON.stringify(key)}].snapshot(${point.x},${point.y})`)
        .then((value) => {
          attempt.snapshots.push({ stage, value });
          persist();
        });
    await read('before-focus');
    if (!owner.isFocused()) owner.focus();
    if (!wc.isFocused()) wc.focus();
    attempt.focusAfter = { owner: owner.isFocused(), contents: wc.isFocused() };
    attempt.zoom = wc.getZoomFactor();
    attempt.nativeSurface = nativeSurface(wc);
    attempt.bounds = owner.getBounds();
    attempt.viewBounds =
      owner.contentView?.children?.find((view) => view.webContents === wc)?.getBounds() ?? null;
    await read('before-input');
    attempt.stage = 'native-input';
    persist();
    await require('./input-ui-diagnostic.cjs').sendControlClick(wc, point, attempt, persist);
    await until('原控件可信点击事件', () => attempt.actual, 3000);
    assert(
      attempt.actual?.expected === true && attempt.actual.trusted === true,
      '原控件可信点击未命中',
    );
  } catch (error) {
    attempt.failed = true;
    throw error;
  } finally {
    attempt.stage = 'cleanup';
    try {
      if (!wc.isDestroyed())
        attempt.cleanup = await wc.executeJavaScript(
          `(()=>{const value=globalThis[${JSON.stringify(key)}];if(!value)return null;const state=value.snapshot(${attempt.point?.x ?? 'null'},${attempt.point?.y ?? 'null'}),cleanup=value.dispose();delete globalThis[${JSON.stringify(key)}];return {state,cleanup}})()`,
        );
      else attempt.cleanup = { destroyed: true };
    } catch {
      attempt.cleanup = { failed: true };
    }
    wc.removeListener('console-message', observe);
    persist();
  }
}

async function runHoverDiagnostic(page) {
  const { performance } = require('node:perf_hooks');
  const {
    hoverReadiness,
    waitForHoverBarrier,
    sendHoverEvent,
  } = require('./hover-ui-diagnostic.cjs');
  const key = '__qualificationHover' + randomUUID().replaceAll('-', ''),
    token = 'qualification-hover:' + randomUUID() + ':';
  report.hoverEvents = [];
  const observe = (details) => {
    if (details.message?.startsWith(token) && report.hoverEvents.length < 32) {
      try {
        report.hoverEvents.push({
          ...JSON.parse(details.message.slice(token.length)),
          receivedAtMs: performance.now(),
        });
        persist();
      } catch {
        /* Invalid diagnostic console rows are not evidence. */
      }
    }
  };
  page.on('console-message', observe);
  try {
    const install = require('./input-ui-diagnostic.cjs').installControlObservation;
    await page.executeJavaScript(
      `globalThis[${JSON.stringify(key)}]=(${install.toString()})(${JSON.stringify(token)},'#hover-source',null,'A green bicycle waits near the library.');void 0`,
    );
    const point = await page.executeJavaScript(
      `(()=>{const e=document.querySelector('#hover-source'),r=e.getBoundingClientRect();const p={x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};return e.contains(document.elementFromPoint(p.x,p.y))?p:null})()`,
    );
    assert(point, '悬停目标未命中');
    report.hoverDiagnostic = {
      point,
      before: await page.executeJavaScript(
        `globalThis[${JSON.stringify(key)}].snapshot(${point.x},${point.y})`,
      ),
      focusBefore: { window: win.isFocused(), page: page.isFocused() },
      nativeBefore: nativeSurface(page),
      sends: [],
      barriers: [],
    };
    win.focus();
    page.focus();
    try {
      report.hoverDiagnostic.barriers.push({
        phase: 'registered-ready',
        ...(await waitForHoverBarrier(page, report, '原Qw注册及debugger恢复屏障')),
      });
      report.hoverDiagnostic.readyObserved = true;
    } catch {
      report.hoverDiagnostic.readyObserved = false;
    }
    if (report.hoverDiagnostic.readyObserved) {
      for (const event of [
        { type: 'mouseMove', ...point },
        { type: 'keyDown', keyCode: 'Alt' },
        { type: 'keyUp', keyCode: 'Alt' },
      ]) {
        const phase = event.type + ':' + report.hoverDiagnostic.sends.length;
        const barrier = await waitForHoverBarrier(page, report, phase + '发送前恢复屏障');
        const before = hoverReadiness(report);
        assert(
          before.ready &&
            before.owned === barrier.owned &&
            before.debuggerPauses === barrier.debuggerPauses,
          '发送前暂停状态已变化',
        );
        const sent = {
          phase,
          transport: 'cdp',
          before,
          nativeBefore: nativeSurface(page),
          eventCountBefore: report.hoverEvents.length,
          atMs: performance.now(),
        };
        report.hoverDiagnostic.sends.push(sent);
        await sendHoverEvent(page, event);
        sent.returnedAtMs = performance.now();
        await until(
          phase + '可信事件送达',
          () =>
            report.hoverEvents
              .slice(sent.eventCountBefore)
              .some(
                (row) =>
                  row.trusted === true &&
                  row.type === event.type.toLowerCase() &&
                  (event.type === 'mouseMove'
                    ? row.clientX === point.x && row.clientY === point.y && row.pathCurrent === true
                    : row.keyAlt === true && row.altModifier === (event.type === 'keyDown')),
              ),
          2000,
        );
        sent.deliveredAtMs = performance.now();
        sent.after = await waitForHoverBarrier(page, report, phase + '发送后恢复屏障');
        sent.nativeAfter = nativeSurface(page);
        sent.eventCountAfter = report.hoverEvents.length;
        persist();
      }
      await delay(850);
      report.hoverDiagnostic.barriers.push({
        phase: 'after-input',
        ...(await waitForHoverBarrier(page, report, '悬停延迟后恢复屏障')),
      });
    }
    report.hoverDiagnostic.finalReadiness = hoverReadiness(report);
    report.hoverDiagnostic.after = await page.executeJavaScript(
      `globalThis[${JSON.stringify(key)}].snapshot(${point.x},${point.y})`,
    );
    report.hoverDiagnostic.beginCount = report.typedCalls.length;
    report.hoverDiagnostic.nativeAfter = nativeSurface(page);
    try {
      await capture(page, 'diagnostic-hover-once');
    } catch {
      report.hoverDiagnostic.captureFailed = true;
      // A missing display surface is a diagnostic fact, never visual qualification.
    }
  } finally {
    try {
      report.hoverDiagnosticCleanup = await page.executeJavaScript(
        `(()=>{const v=globalThis[${JSON.stringify(key)}];if(!v)return null;const out=v.dispose();delete globalThis[${JSON.stringify(key)}];return out})()`,
      );
    } catch {
      report.hoverDiagnosticCleanup = { failed: true };
    }
    page.removeListener('console-message', observe);
    persist();
  }
}
async function capture(wc, name) {
  report.captureAttempts ??= [];
  const attempt = { name, destroyedBefore: wc.isDestroyed(), status: 'pending' };
  report.captureAttempts.push(attempt);
  try {
    const data = (await wc.capturePage()).toPNG();
    assert(data.length > 1000);
    const file = path.join(root, 'captures', name + '.png');
    fs.writeFileSync(file, data);
    report.captures.push({ name, file, sha256: createHash('sha256').update(data).digest('hex') });
    attempt.status = 'saved';
    attempt.bytes = data.length;
  } catch (error) {
    attempt.status = 'failed';
    attempt.errorKind = error?.name ?? 'Error';
    throw error;
  } finally {
    attempt.destroyedAfter = wc.isDestroyed();
    persist();
  }
}
async function popup() {
  const selector = '[aria-label="沉浸式翻译"]';
  const label = await js(`document.querySelector(${JSON.stringify(selector)}).textContent.trim()`);
  await click(win.webContents, label, selector);
  return until('原popup', () =>
    webContents
      .getAllWebContents()
      .find(
        (wc) => wc.getURL() === 'aibrowse-translation-ui://client/popup.html' && !wc.isLoading(),
      ),
  );
}
async function observeSubtitleTutorialImages(wc) {
  const images = [
    ['subtitle-JTy2EYfuiJYIHp4J.png', 2480, 892],
    ['subtitle-mobile-GAYZahvqcqHVlL34.png', 1500, 892],
  ];
  const observed = await until(
    '原字幕教程图片已由本机协议解码',
    () =>
      wc.executeJavaScript(`(() => {
      const expected = ${JSON.stringify(images)};
      const rows = expected.map(([name, width, height]) => {
        const src = 'aibrowse-translation-ui://client/local-images/' + name;
        const matches = [...document.querySelectorAll('.subtitle-hero img')].filter(img => img.src === src);
        if (matches.length !== 1) return null;
        const image = matches[0];
        if (!image.complete || image.naturalWidth !== width || image.naturalHeight !== height) return null;
        return { src, width: image.naturalWidth, height: image.naturalHeight, complete: true };
      });
      return rows.every(Boolean) ? rows : null;
    })()`),
    5000,
  );
  report.subtitleTutorialImages = { pageId: wc.id, route: wc.getURL(), images: observed };
  check('subtitleTutorialImages', true);
}
const live = () =>
  require('./probe-accounting-journal.cjs').read(path.join(root, 'live-accounting.jsonl'));
const value = (wc, selector) =>
  wc.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).value`);
function shortcut(wc) {
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'I', modifiers: ['alt'] });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'I', modifiers: ['alt'] });
}
async function fill(wc, selector, content) {
  const {
    installFocusedEditableObservation,
    waitForInputClickBarrier,
  } = require('./input-ui-diagnostic.cjs');
  const key = '__qualificationFocused' + randomUUID().replaceAll('-', '');
  const observation = { selector, reused: false, before: null, after: null };
  (report.focusReuse ??= []).push(observation);
  try {
    await wc.executeJavaScript(
      `globalThis[${JSON.stringify(key)}]=(${installFocusedEditableObservation.toString()})(${JSON.stringify(selector)});void 0`,
    );
    observation.before = await wc.executeJavaScript(`globalThis[${JSON.stringify(key)}].read()`);
    persist();
    if (observation.before.eligible && wc.isFocused()) {
      observation.barrier = await waitForInputClickBarrier(wc, '复用现有输入焦点');
      observation.after = await wc.executeJavaScript(`globalThis[${JSON.stringify(key)}].read()`);
      observation.reused = observation.after.eligible && wc.isFocused();
    }
  } finally {
    await wc.executeJavaScript(`delete globalThis[${JSON.stringify(key)}]`);
    persist();
  }
  if (!observation.reused) await click(wc, '', selector);
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'A', modifiers: ['control'] });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'A', modifiers: ['control'] });
  await wc.insertText(content);
  await until('真实输入值保持', async () => (await value(wc, selector)) === content);
  const readCursor = () =>
    wc.executeJavaScript(
      `(()=>{const e=document.querySelector(${JSON.stringify(selector)});return {start:e.selectionStart,end:e.selectionEnd,length:e.value.length,selectedChars:globalThis.getSelection()?.toString().length??0}})()`,
    );
  const cursor = { selector, before: await readCursor(), after: null };
  (report.inputCursors ??= []).push(cursor);
  // The whole-input scenario starts from a real collapsed caret, not Ctrl+A's selection.
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'End' });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'End' });
  cursor.after = await until(
    '整框翻译前原生光标收拢',
    async () => {
      const state = await readCursor();
      return state.start === state.length && state.end === state.length && state.selectedChars === 0
        ? state
        : null;
    },
    3000,
  );
  persist();
}
async function prepareMouseMode(page, popupView) {
  const hybrid = await page.executeJavaScript(
    `matchMedia('(pointer:fine)').matches&&(navigator.maxTouchPoints>0||'ontouchstart' in document.documentElement)`,
  );
  report.mouseMode = { hybrid, source: '原设置页真实鼠标模式switch；未覆盖设备能力' };
  report.mouseMode.nativeBefore = nativeSurface(page);
  if (!hybrid) {
    check('originalMouseMode', true);
    return;
  }
  await click(popupView, '设置', '.footer-link-btn');
  const options = await until('原options', () =>
    webContents
      .getAllWebContents()
      .find(
        (wc) =>
          wc.getURL().startsWith('aibrowse-translation-ui://client/options.html') &&
          !wc.isLoading(),
      ),
  );
  const advanced = await until('原高级设置链接', () =>
    options.executeJavaScript(`document.querySelector('a[href="#advanced"]')?.textContent.trim()`),
  );
  await click(options, advanced, 'a[href="#advanced"]');
  await until('原鼠标模式控件', () =>
    options.executeJavaScript(
      `location.hash==='#advanced'&&!!document.querySelector('input#confirmSupportMouse')`,
    ),
  );
  const readSettings = () => {
    const snapshot = require('./input-ui-diagnostic.cjs').readAtomicSettings(
      path.join(profile, 'translation'),
    );
    report.mouseMode.settingsRead = {
      origin: snapshot.origin,
      generation: snapshot.generation,
      revision: snapshot.settings.revision,
      manifestSha256: snapshot.manifestSha256,
      blockSha256: snapshot.blockSha256,
    };
    return snapshot.settings;
  };
  const before = readSettings();
  const installed = () =>
    report.nativeScripts.filter(
      (x) => x.phase === 'install' && x.returned === true && x.result === true,
    ).length;
  assert.equal(before.values.confirmSupportMouse, undefined, '本场必须从原缺省鼠标模式开始');
  const initiallyChecked = await options.executeJavaScript(
    `document.querySelector('#confirmSupportMouse').checked`,
  );
  report.mouseMode.initiallyChecked = initiallyChecked;
  report.mouseMode.saves = [];
  const target = await options.executeJavaScript(`(()=>{
    const input=document.querySelector('#confirmSupportMouse');
    const label=document.querySelector('label[for="confirmSupportMouse"],label:has(#confirmSupportMouse)');
    const e=label??input;
    return {selector:label?'label[for="confirmSupportMouse"],label:has(#confirmSupportMouse)':'#confirmSupportMouse',text:e.textContent.trim()};
  })()`);
  let after = before;
  for (const desired of initiallyChecked ? [false, true] : [true]) {
    const beforeInstalls = installed(),
      revision = after.revision;
    await click(options, target.text, target.selector);
    after = await until('原鼠标模式实际保存', () => {
      const state = readSettings();
      return state.revision === revision + 1 && state.values.confirmSupportMouse === desired
        ? state
        : null;
    });
    await until('鼠标设置后原content重装', () => installed() > beforeInstalls);
    report.mouseMode.saves.push({ revision: after.revision, value: desired });
    persist();
  }
  report.mouseMode.beforeRevision = before.revision;
  report.mouseMode.afterRevision = after.revision;
  report.mouseMode.close = '采集器关闭设置窗口，关闭动作不计原UI资格';
  await capture(options, 'original-mouse-mode');
  const optionsWindow = BrowserWindow.fromWebContents(options);
  assert(optionsWindow, '原设置窗口不存在');
  optionsWindow.close();
  await until('原设置窗口实际关闭', () => optionsWindow.isDestroyed() && options.isDestroyed());
  win.focus();
  page.focus();
  await until(
    '用户页恢复实际焦点',
    async () =>
      win.isFocused() && page.isFocused() && (await page.executeJavaScript('document.hasFocus()')),
  );
  report.mouseMode.nativeAfter = nativeSurface(page);
  check('originalMouseMode', report.typedCalls.length === 0 && live().providerCalls === 0);
}
async function run() {
  await until('产品bridge', async () => (await invoke('tabs', 'list')).length > 0);
  await until('产品存储', () =>
    js(`window.aibrowse.getConversationStorageStatus().then(s=>s.state==='ready')`),
  );
  check('ordinaryEntry', app.getPath('userData') === profile && !app.isPackaged);
  report.setup = '受控临时profile设置fixture，不计为原设置UI资格';
  win.show();
  win.focus();
  check(
    'providerConfigured',
    await js(
      `(async()=>{const p=window.aibrowse.config.providers;return await p.setKey('openai-compatible',${JSON.stringify(input.sentinel)})&&await p.set({providerId:'openai-compatible',baseUrl:${JSON.stringify(input.base + '/v1')},model:'translation-fixture'})})()`,
    ),
  );
  const tab = await invoke('tabs', 'create', input.base + '/fixture');
  await invoke('tabs', 'activate', tab.id);
  const page = await until('用户夹具', () =>
    webContents
      .getAllWebContents()
      .find((w) => w.getURL() === input.base + '/fixture' && !w.isLoading()),
  );
  const popupView = await popup();
  await until('原模块安装', () =>
    report.nativeScripts.some(
      (x) => x.phase === 'install' && x.returned === true && x.result === true,
    ),
  );
  check('originalInstalled', true);
  check('prepareWithoutTranslation', report.typedCalls.length === 0 && live().providerCalls === 0);
  report.mode = input.mode ?? 'FULL';
  report.inputTraceOriginalSha256 = createHash('sha256')
    .update(fs.readFileSync(input.originalInputSource))
    .digest('hex');
  assert.equal(report.inputTraceOriginalSha256, input.originalInputSha);
  if (
    (input.mode === 'DIAGNOSTIC_ONLY' && input.scenario !== 'selection') ||
    input.scenario === 'hover'
  ) {
    assert(!page.debugger.isAttached());
    page.debugger.attach('1.3');
    const attach =
      input.scenario === 'hover'
        ? require('./hover-ui-diagnostic.cjs').attachHoverTrace
        : require('./input-ui-diagnostic.cjs').attachInputTrace;
    const dispose = await attach(page, report, persist);
    stopInputTrace = async () => {
      await dispose();
      if (!page.isDestroyed() && page.debugger.isAttached()) page.debugger.detach();
    };
  }
  if (input.scenario === 'byok') {
    assert(input.mode === 'FULL');
    await require('./byok-ui-scenario.cjs')({
      page,
      win,
      tab,
      popupView,
      popup,
      report,
      check,
      until,
      delay,
      invoke,
      click,
      capture,
      persist,
      live,
      root,
      input,
    });
    report.completed = true;
    persist();
    app.quit();
    return;
  }
  if (input.scenario === 'subtitle') {
    const preferences = input.subtitleStage === 'preferences';
    assert(input.mode === 'FULL' && input.subtitleExplicitCapabilitySetup === !preferences);
    await require(
      preferences ? './subtitle-preferences-scenario.cjs' : './subtitle-ui-scenario.cjs',
    )({
      page,
      win,
      tab,
      popupView,
      report,
      check,
      until,
      delay,
      invoke,
      click,
      capture,
      persist,
      live,
      root,
      input,
      popup,
      observeTutorialImages: preferences ? observeSubtitleTutorialImages : undefined,
    });
    report.completed = true;
    persist();
    app.quit();
    return;
  }
  await prepareMouseMode(page, popupView);
  if (input.scenario === 'selection') {
    assert(
      (input.mode === 'FULL' && ['positive', 'full'].includes(input.selectionStage)) ||
        (input.mode === 'DIAGNOSTIC_ONLY' && input.selectionStage === 'positive'),
    );
    assert(!page.debugger.isAttached());
    // The positive input path enables no breakpoints; only the explicit diagnostic owns a bounded trace.
    page.debugger.attach('1.3');
    try {
      await require('./selection-ui-scenario.cjs')({
        page,
        win,
        tab,
        report,
        check,
        until,
        delay,
        invoke,
        capture,
        persist,
        live,
        root,
        selectionStage: input.selectionStage,
        diagnosticOnly: input.mode === 'DIAGNOSTIC_ONLY',
      });
    } finally {
      if (!page.isDestroyed() && page.debugger.isAttached()) page.debugger.detach();
    }
    report.completed = true;
    persist();
    app.quit();
    return;
  }
  if (input.scenario === 'hover') {
    if (input.mode === 'DIAGNOSTIC_ONLY') {
      await runHoverDiagnostic(page);
      report.diagnosticComplete = true;
      persist();
      await stopInputTrace?.();
      stopInputTrace = undefined;
      app.quit();
      return;
    }
    await require('./hover-ui-scenario.cjs')({
      page,
      win,
      tab,
      report,
      check,
      until,
      delay,
      invoke,
      capture,
      persist,
      live,
      root,
    });
    await stopInputTrace?.();
    stopInputTrace = undefined;
    if (input.mode === 'HOVER_HELD_ONLY') report.diagnosticComplete = true;
    else report.completed = true;
    persist();
    app.quit();
    return;
  }
  report.inputTraceOriginalSha256 = createHash('sha256')
    .update(fs.readFileSync(input.originalInputSource))
    .digest('hex');
  assert.equal(report.inputTraceOriginalSha256, input.originalInputSha);
  if (input.mode !== 'DIAGNOSTIC_ONLY') {
    assert(!page.debugger.isAttached());
    page.debugger.attach('1.3');
    const disposeTrace = await require('./input-ui-diagnostic.cjs').attachInputTrace(
      page,
      report,
      persist,
    );
    stopInputTrace = async () => {
      await disposeTrace();
      if (!page.isDestroyed() && page.debugger.isAttached()) page.debugger.detach();
    };
  }
  // Monitoring is read-only and does not synthesize product input or translation callbacks.
  await page.executeJavaScript(
    `for(const name of ['keydown','input'])document.addEventListener(name,e=>{if(['value','area','password'].includes(e.target.id))console.log('input-ui-event:'+JSON.stringify({event:name,id:e.target.id,trusted:e.isTrusted,key:e.key??null,alt:e.altKey===true,length:e.target.value.length}));},true)`,
  );
  page.on('console-message', (details) => {
    if (details.message?.startsWith('input-ui-event:')) {
      report.inputs.push(JSON.parse(details.message.slice('input-ui-event:'.length)));
      persist();
    }
  });
  const source = 'A green bicycle waits near the library.';
  // Original Sw strips the configured trailing trigger period before this request.
  // The fixture returns exactly that segment; Undo must still restore the full original value.
  const translated = '合成译文 zh-CN ' + source.slice(0, -1);
  for (const selector of ['#value', '#area']) {
    await fill(page, selector, source);
    const before = report.typedCalls.length;
    report.deviceState = await page.executeJavaScript(
      `({touchPoints:navigator.maxTouchPoints,touchStart:'ontouchstart' in document.documentElement,pointerFine:matchMedia('(pointer:fine)').matches,anyPointerFine:matchMedia('(any-pointer:fine)').matches,userAgent:navigator.userAgent,activeTag:document.activeElement?.tagName})`,
    );
    persist();
    shortcut(page);
    await until('原快捷键译文', async () => (await value(page, selector)) === translated);
    check(
      selector === '#value' ? 'inputResult' : 'textareaResult',
      report.typedCalls.length === before + 1,
    );
    if (selector === '#value') {
      report.sourceSnapshot = await invoke('page', 'snapshot', tab.id);
      check(
        'snapshotCurrentValue',
        report.sourceSnapshot?.inputs?.some((item) => item.value === translated) === true,
      );
      await capture(page, 'original-input-result');
    }
    const chipSelector = '[class$="-input-target-lang-chip"]';
    const chipLabel = await until('原目标语言chip', () =>
      page.executeJavaScript(
        `document.querySelector(${JSON.stringify(chipSelector)})?.textContent.trim()`,
      ),
    );
    await click(page, chipLabel, chipSelector);
    if (input.mode === 'DIAGNOSTIC_ONLY') {
      await delay(700);
      report.chipAfter = await page.executeJavaScript(
        `({chip:!!document.querySelector('[class$="-input-target-lang-chip"]'),bar:!!document.querySelector('[class*="-input-target-lang-bar-host"]'),focused:document.hasFocus(),activeInput:document.activeElement===document.querySelector('#value')})`,
      );
      await capture(page, 'diagnostic-input-chip');
      report.diagnosticComplete = true;
      persist();
      await stopInputTrace?.();
      stopInputTrace = undefined;
      app.quit();
      return;
    }
    const barHost = '[class*="-input-target-lang-bar-host"]';
    const undoSelector = '[class$="-input-target-lang-bar-undo"]';
    const label = await until('原Undo控件', () =>
      page.executeJavaScript(
        `(()=>{const e=document.querySelector(${JSON.stringify(barHost)})?.shadowRoot?.querySelector(${JSON.stringify(undoSelector)});return e&&!e.hidden&&e.getBoundingClientRect().width>0?e.textContent.trim():null})()`,
      ),
    );
    check(selector === '#value' ? 'inputBarExpanded' : 'textareaBarExpanded', true);
    await click(page, label, undoSelector, barHost);
    await until('原Undo恢复', async () => (await value(page, selector)) === source);
    check(selector === '#value' ? 'inputUndo' : 'textareaUndo', true);
  }
  const beforeNegative = report.typedCalls.length;
  await fill(page, '#password', 'Password synthetic fixture');
  shortcut(page);
  await delay(400);
  check('passwordDenied', report.typedCalls.length === beforeNegative);
  await fill(page, '#value', source);
  await page.executeJavaScript(
    `document.querySelector('#value').dispatchEvent(new KeyboardEvent('keydown',{key:'i',code:'KeyI',altKey:true,bubbles:true}))`,
  );
  await delay(400);
  check('syntheticDenied', report.typedCalls.length === beforeNegative);
  for (const [kind, content] of [
    ['edit', 'Hold old synthetic sentence.'],
    ['focus', 'Hold replacement synthetic sentence.'],
    ['navigation', 'Hold close synthetic sentence.'],
  ]) {
    await fill(page, '#value', content);
    shortcut(page);
    const index = await until('Provider实际等待', () => {
      const a = live();
      const i = a.batches.findIndex((b) =>
        b.paragraphs.some((p) => p.text === content.slice(0, -1)),
      );
      return i >= 0 ? { value: i } : null;
    });
    if (kind === 'edit') await fill(page, '#value', 'New synthetic sentence.');
    else if (kind === 'focus') await click(page, 'Other focus', '#other');
    else assert.equal(await invoke('nav', 'navigate', tab.id, input.base + '/next'), true);
    await until('原操作取消物理请求', () => live().aborted.includes(index.value));
    fs.writeFileSync(path.join(root, 'release-' + index.value), 'release', { flag: 'wx' });
    await until('晚响应释放', () => live().released.includes(index.value));
    await delay(200);
    if (kind === 'navigation') {
      await until('新文档完成', () => page.getURL() === input.base + '/next' && !page.isLoading());
      check('navigationNoLateWrite', (await value(page, '#value')) === '');
    } else
      check(
        kind === 'edit' ? 'editNoLateWrite' : 'focusNoLateWrite',
        (await value(page, '#value')) === (kind === 'edit' ? 'New synthetic sentence.' : content),
      );
  }
  check(
    'trustedInput',
    report.inputs.some((e) => e.event === 'input' && e.trusted) &&
      report.inputs.some(
        (e) => e.event === 'keydown' && e.trusted && e.alt && e.key?.toLowerCase() === 'i',
      ),
  );
  check('noNativeExtension', page.session.extensions.getAllExtensions().length === 0);
  report.completed = true;
  persist();
  await stopInputTrace?.();
  stopInputTrace = undefined;
  app.quit();
}
let stopInputTrace;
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
      if (!wc.getURL().startsWith('aibrowse-translation-ui://client/') && !local(wc.getURL()))
        continue;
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
    try {
      await stopInputTrace?.();
    } catch {
      /* Preserve the original failure even if the inspected page already closed. */
    }
    stopInputTrace = undefined;
    app.quit();
  });
});
const timer = setTimeout(
  () => {
    report.error = String(input.budget.seconds) + '秒预算耗尽';
    persist();
    app.exit(1);
  },
  input.budget.seconds * 1000 - 5000,
);
app.on('will-quit', () => {
  report.willQuit = true;
  clearTimeout(timer);
  persist();
});
process.on('exit', persist);
persist();
require(path.join(repository, 'out/main/index.js'));
