/* global require, module */
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs');
const { Buffer } = require('node:buffer');
const path = require('node:path');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const C = require('./byok-ui-contract.cjs');
const hash = (value) => createHash('sha256').update(value).digest('hex');
module.exports = async function runByok({
  page,
  win,
  popupView,
  popup,
  report,
  check,
  until,
  delay,
  click,
  capture,
  persist,
  live,
  root,
  input,
}) {
  const { app, BrowserWindow, webContents, safeStorage } = require('electron');
  const profile = path.resolve(root, 'profile');
  if (path.resolve(app.getPath('userData')) !== profile) throw Error('BYOK只允许新场隔离profile');
  const secret = 'byok-fixture-' + randomBytes(24).toString('hex');
  const secretBytes = Buffer.from(secret),
    started = performance.now();
  const result = {
    qualificationScope: C.qualificationScope,
    startedAtMs: started,
    mainId: win.webContents.id,
    optionOpenings: [],
    samples: [],
    scans: [],
    steps: [],
    nativeOpens: [],
    clicksStart: report.clicks.length,
    confirmation: 'harness-auto-response;非物理人工操作',
    workerHeap: 'NOT RUN;依赖独立静态权限审核',
    elapsedMs: null,
  };
  report.byok = result;
  const guard = () => {
    const counts = live();
    if (
      performance.now() - started > 180000 ||
      counts.requests > 100 ||
      counts.providerCalls !== 0 ||
      counts.realProviderCalls !== 0 ||
      report.typedCalls.length !== 0
    )
      throw Error('BYOK预算或零Provider门失败');
  };
  const save = () => {
    guard();
    if (JSON.stringify(report).includes(secret)) throw Error('BYOK报告检测到秘密，禁止落盘');
    persist();
  };
  const sample = async (phase, wc, read) => {
    guard();
    const value = await wc.executeJavaScript('(' + read.toString() + ')()');
    result.samples.push({ phase, id: wc.id, atMs: performance.now() - started, value });
    save();
    return value;
  };
  const expectOriginal = async (phase, wc, hasKey) => {
    await until(phase, async () => {
      const state = await wc.executeJavaScript('(' + C.readOriginal.toString() + ')()');
      return state.url === C.route && state.button && state.hasKey === hasKey ? state : null;
    });
    const value = await sample(phase, wc, C.readOriginal);
    check(phase, value.hasKey === hasKey && value.secretEditors === 0);
    return value;
  };
  const label = async (wc, selector) =>
    until('原控件标签', () =>
      wc.executeJavaScript(
        `document.querySelector(${JSON.stringify(selector)})?.textContent.trim()`,
      ),
    );
  const press = async (phase, wc, selector) => {
    const stepStarted = performance.now();
    const before = report.clicks.length;
    await click(wc, await label(wc, selector), selector);
    report.clicks[before].ownerId = wc.id;
    result.steps.push({
      phase,
      id: wc.id,
      clickIndex: before,
      selector,
      startedAtMs: stepStarted,
      finishedAtMs: performance.now(),
      atMs: performance.now() - started,
    });
    save();
  };
  const openOptions = async (popupWc) => {
    const openStarted = performance.now();
    const index = report.clicks.length;
    await click(popupWc, '设置', '.footer-link-btn');
    result.steps.push({
      selector: '.footer-link-btn',
      startedAtMs: openStarted,
      finishedAtMs: performance.now(),
      phase: 'openOptions',
      id: popupWc.id,
      clickIndex: index,
      atMs: performance.now() - started,
    });
    report.clicks[index].ownerId = popupWc.id;
    const options = await until('原options窗口', () =>
      webContents
        .getAllWebContents()
        .find(
          (wc) =>
            wc.getURL().startsWith('aibrowse-translation-ui://client/options.html') &&
            !wc.isLoading(),
        ),
    );
    result.optionOpenings.push({ popupId: popupWc.id, optionsId: options.id });
    await press('services', options, 'a[href="#services"]');
    const selector = '.translation-service-item';
    const text = await until('原模型服务目录项', () =>
      options.executeJavaScript(
        `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(e=>e.querySelector('h3')?.textContent.trim()==='AIbrowse 模型服务')?.textContent.trim()`,
      ),
    );
    const stepStarted = performance.now();
    const before = report.clicks.length;
    await click(options, text, selector);
    result.steps.push({
      selector,
      startedAtMs: stepStarted,
      finishedAtMs: performance.now(),
      phase: 'custom1',
      id: options.id,
      clickIndex: before,
      atMs: performance.now() - started,
    });
    report.clicks[before].ownerId = options.id;
    save();
    return options;
  };
  const scan = async (phase, options) => {
    guard();
    const projection = await options.executeJavaScript(
      '(' + C.readOriginalProjection.toString() + ')()',
    );
    const encoded = JSON.stringify(projection);
    if (Buffer.byteLength(encoded) > 8 * 1024 * 1024) throw Error('原配置扫描超预算');
    const pageText = await page.executeJavaScript('document.documentElement.outerHTML');
    const config = projection.config?.data;
    const persisted = fs.readFileSync(path.join(root, 'result.json'));
    const memory = JSON.stringify(report);
    const files = [];
    let fileBytes = 0;
    const walk = (folder) => {
      if (!fs.existsSync(folder)) return;
      const folderStat = fs.lstatSync(folder);
      if (!folderStat.isDirectory() || folderStat.isSymbolicLink()) throw Error('扫描目录身份无效');
      for (const name of fs.readdirSync(folder)) {
        const file = path.join(folder, name),
          stat = fs.lstatSync(file);
        if (stat.isSymbolicLink()) throw Error('扫描拒绝链接');
        if (stat.isDirectory()) {
          walk(file);
          continue;
        }
        if (
          !stat.isFile() ||
          stat.nlink !== 1 ||
          files.length >= 2048 ||
          fileBytes + stat.size > 32 * 1024 * 1024
        )
          throw Error('扫描文件预算或身份无效');
        const bytes = fs.readFileSync(file);
        fileBytes += bytes.length;
        files.push({
          path: path.relative(profile, file),
          sha256: hash(bytes),
          bytes: bytes.length,
          leak: bytes.includes(secretBytes),
        });
      }
    };
    walk(path.join(profile, 'translation'));
    walk(path.join(profile, 'logs'));
    walk(path.join(profile, 'log'));
    const row = {
      phase,
      files,
      fileLeak: files.some((file) => file.leak),
      fileBytes,
      optionsId: options.id,
      atMs: performance.now() - started,
      bytes: Buffer.byteLength(encoded),
      sha256: hash(encoded),
      originalLeak: encoded.includes(secret),
      pageLeak: pageText.includes(secret),
      reportLeak: memory.includes(secret),
      logLeak: persisted.includes(secretBytes),
      sentinel: config?.translationServices?.custom1?.url ?? null,
      preferences: config
        ? {
            service: config.translationService,
            sourceLanguage: config.sourceLanguage,
            targetLanguage: config.targetLanguage,
          }
        : null,
    };
    result.scans.push(row);
    if (row.originalLeak || row.pageLeak || row.reportLeak || row.logLeak || row.fileLeak)
      throw Error('BYOK秘密隔离门失败');
    save();
  };
  const credential = (expectedKey) =>
    C.readCredentialEvidence(path.join(profile, 'credentials.json'), expectedKey, safeStorage);
  const firstParty = async (options, phase) => {
    const { installControlObservation, sendControlClick } = require('./input-ui-diagnostic.cjs');
    const token = 'byok-native:' + randomUUID() + ':',
      key = '__byokNative' + randomUUID().replaceAll('-', '');
    const receipt = {
      phase,
      startedAtMs: performance.now(),
      id: options.id,
      events: [],
      sends: [],
      before: null,
      after: null,
      gatedFirstParty: false,
      evidenceMode: 'native-delivery-plus-private-gate-effect',
      originalWorldClick: 'NOT OBSERVED: private preload stops immediate propagation',
      requestsStart: report.byokRequests?.length ?? 0,
      firstPartyBefore: await win.webContents.executeJavaScript(
        '(' + C.readFirstParty.toString() + ')()',
      ),
      originalVisibleBefore: BrowserWindow.fromWebContents(options).isVisible(),
      routeBefore: options.getURL(),
    };
    result.nativeOpens.push(receipt);
    const observe = (details) => {
      if (details.message?.startsWith(token) && receipt.events.length < 32) {
        receipt.events.push({
          ...JSON.parse(details.message.slice(token.length)),
          receivedAtMs: performance.now(),
        });
        save();
      }
    };
    options.on('console-message', observe);
    try {
      await options.executeJavaScript(
        `globalThis[${JSON.stringify(key)}]=(${installControlObservation.toString()})(${JSON.stringify(token)},'#aibrowse-byok-configure',null,'配置/更换密钥');void 0`,
      );
      BrowserWindow.fromWebContents(options).focus();
      options.focus();
      let previousPoint = null;
      const point = await until('凭据按钮稳定命中', async () => {
        const candidate = await options.executeJavaScript(
          `globalThis[${JSON.stringify(key)}].locate().point`,
        );
        const stable =
          candidate && previousPoint?.x === candidate.x && previousPoint.y === candidate.y;
        previousPoint = candidate;
        return stable ? candidate : null;
      });
      receipt.point = point;
      receipt.before = await options.executeJavaScript(
        `globalThis[${JSON.stringify(key)}].snapshot(${point.x},${point.y})`,
      );
      await sendControlClick(options, point, receipt, save);
    } finally {
      receipt.after = await options.executeJavaScript(
        `(()=>{const o=globalThis[${JSON.stringify(key)}];const r=o.snapshot(null,null);o.dispose();delete globalThis[${JSON.stringify(key)}];return r})()`,
      );
      options.removeListener('console-message', observe);
    }
    await until(
      '第一方设置可见',
      async () =>
        (await win.webContents.executeJavaScript('(' + C.readFirstParty.toString() + ')()'))
          .visible,
    );
    receipt.firstPartyAfter = await win.webContents.executeJavaScript(
      '(' + C.readFirstParty.toString() + ')()',
    );
    receipt.originalHiddenAfter = !BrowserWindow.fromWebContents(options).isVisible();
    await until('主进程凭据入口实际返回', () =>
      (report.byokRequests ?? [])
        .slice(receipt.requestsStart)
        .some((row) => row.method === 'byokOpen' && row.returned === true),
    );
    receipt.requestsEnd = report.byokRequests.length;
    receipt.requests = (report.byokRequests ?? [])
      .slice(receipt.requestsStart)
      .filter((row) => row.method === 'byokOpen');
    if (
      receipt.firstPartyBefore.visible ||
      !receipt.originalVisibleBefore ||
      receipt.requests.length !== 1
    )
      throw Error('凭据入口因果证据不足');
    receipt.finishedAtMs = performance.now();
    receipt.gatedFirstParty = true;
    result.steps.push({
      phase: phase + 'Hidden',
      id: options.id,
      hidden: !BrowserWindow.fromWebContents(options).isVisible(),
      atMs: performance.now() - started,
    });
    save();
  };
  const back = async () => press('return', win.webContents, '.workspace-page-back');
  let options = await openOptions(popupView);
  await expectOriginal('initial', options, true);
  await scan('initial', options);
  result.credentialBefore = credential(input.sentinel);
  await firstParty(options, 'configure');
  const before = await sample('firstPartyBefore', win.webContents, C.readFirstParty);
  // Clicking a visible label never observes input.value. Secret stays only in this Node closure and trusted first-party input.
  await press('focusKey', win.webContents, 'label.ai-settings-field:has(.ai-settings-key)');
  const observer = '__byokInputReceipt';
  await win.webContents.executeJavaScript(
    `(()=>{const e=document.querySelector('.ai-settings-key');if(document.activeElement!==e||e.type!=='password')throw Error('凭据焦点无效');globalThis.${observer}={before:false,input:false};for(const type of ['beforeinput','input'])e.addEventListener(type,event=>{globalThis.${observer}[type==='input'?'input':'before']=event.isTrusted},{once:true});})()`,
  );
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'A', modifiers: ['control'] });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'A', modifiers: ['control'] });
  await win.webContents.insertText(secret).catch(() => {
    throw Error('凭据输入未完成');
  });
  result.input = await win.webContents.executeJavaScript(
    `({focused:document.activeElement===document.querySelector('.ai-settings-key'),inserted:globalThis.${observer}.input,trusted:globalThis.${observer}.input&&globalThis.${observer}.before})`,
  );
  await win.webContents.executeJavaScript(`delete globalThis.${observer}`);
  result.dialogsBefore = report.dialogs.length;
  await press('save', win.webContents, '.ai-settings-save');
  await until('第一方保存完成', async () => {
    const s = await win.webContents.executeJavaScript('(' + C.readFirstParty.toString() + ')()');
    return s.empty && !s.busy && s.notice === '已保存' ? s : null;
  });
  const after = await sample('firstPartySaved', win.webContents, C.readFirstParty);
  result.dialogsAfter = report.dialogs.length;
  result.credentialSaved = credential(secret);
  check(
    'byokFirstPartySaved',
    after.hasKey &&
      before.url === after.url &&
      before.model === after.model &&
      result.credentialSaved.sha256 !== result.credentialBefore.sha256 &&
      !result.credentialSaved.plaintext,
  );
  await back();
  await expectOriginal('saved', options, true);
  await scan('saved', options);
  await capture(options, 'byok-original-saved');
  const oldId = options.id;
  BrowserWindow.fromWebContents(options).close();
  await until('原设置关闭', () => options.isDestroyed());
  options = await openOptions(await popup());
  result.reopened = { oldId, newId: options.id, oldDestroyed: true };
  await expectOriginal('reopened', options, true);
  await scan('reopened', options);
  await firstParty(options, 'deleteEntry');
  await press('deleteKey', win.webContents, '.ai-settings-remove-key');
  await until('第一方删除完成', async () => {
    const s = await win.webContents.executeJavaScript('(' + C.readFirstParty.toString() + ')()');
    return !s.hasKey && s.empty && !s.busy && s.notice === 'API Key 已删除' ? s : null;
  });
  await sample('firstPartyDeleted', win.webContents, C.readFirstParty);
  result.credentialDeleted = credential(null);
  await back();
  await expectOriginal('deleted', options, false);
  await scan('deleted', options);
  await capture(options, 'byok-original-deleted');
  await firstParty(options, 'closeEntry');
  const closedId = options.id;
  BrowserWindow.fromWebContents(options).close();
  await until('等待原窗口销毁', () => options.isDestroyed());
  await back();
  await delay(200);
  result.closedReturn = {
    id: closedId,
    destroyed: options.isDestroyed(),
    resurrected: webContents.getAllWebContents().some((wc) => wc.id === closedId),
  };
  result.elapsedMs = performance.now() - started;
  result.clicksEnd = report.clicks.length;
  check(
    'byokDeleted',
    !result.credentialDeleted.providerPresent && !result.credentialDeleted.plaintext,
  );
  check('byokClosedReturn', result.closedReturn.destroyed && !result.closedReturn.resurrected);
  check(
    'noNativeExtension',
    webContents.getAllWebContents().every((wc) => !wc.getURL().startsWith('chrome-extension:')),
  );
  save();
};
