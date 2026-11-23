import { app, BaseWindow, ipcMain, session, type WebContents, type WebFrameMain } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { BrowserControllerImpl } from '../../src/main/browser/browser-controller';
import { DocumentLeases } from '../../src/main/translation/document-leases';
import { TranslationTextRuntime } from '../../src/main/translation/text-runtime';

const root = process.env.AIBROWSE_LEASE_ROOT;
if (!root || !path.isAbsolute(root)) throw new Error('缺少隔离目录');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
app.commandLine.appendSwitch('disable-background-networking');
const result = {
  version: 2,
  completed: false,
  willQuit: false,
  error: null as string | null,
  requests: 0,
  externalAllowed: 0,
  denied: 0,
  outcomes: {} as Record<string, unknown>,
};
let controller: BrowserControllerImpl | undefined;
let leases: DocumentLeases | undefined;
let runtime: TranslationTextRuntime | undefined;
let owner: BaseWindow | undefined;
let finished = false;
const persist = (): void =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(result, null, 2));
const server = http.createServer((req, res) => {
  result.requests++;
  persist();
  if (result.requests > 60) {
    res.writeHead(429).end();
    finish(new Error('请求预算耗尽'));
    return;
  }
  if (req.url === '/fail') {
    req.socket.destroy();
    return;
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(
    req.url === '/child'
      ? '<!doctype html><p>Child frame</p>'
      : '<!doctype html><p>Fixed user document</p><iframe src="/child"></iframe>',
  );
});
function finish(error?: unknown): void {
  if (finished) return;
  finished = true;
  result.completed = !error;
  result.error = error ? String(error) : null;
  runtime?.dispose();
  leases?.dispose();
  controller?.dispose();
  if (owner && !owner.isDestroyed()) owner.close();
  server.closeAllConnections();
  server.close();
  persist();
  app.quit();
}
const timer = setTimeout(() => finish(new Error('175秒预算耗尽')), 175000);
app.on('will-quit', () => {
  result.willQuit = true;
  clearTimeout(timer);
  persist();
});
app.on('window-all-closed', () => {});
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
async function until(
  check: () => boolean,
  diagnostic: () => string = () => '未标记',
): Promise<void> {
  const deadline = Date.now() + 10000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('文档事件等待超时：' + diagnostic());
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
const handshakes = new Map<
  number,
  { sender: WebContents; frame: WebFrameMain; nonce: string; challengeId: string }
>();
ipcMain.on('lease:hello', (event, challengeId: unknown, nonce: unknown) => {
  if (
    event.senderFrame &&
    event.senderFrame === event.sender.mainFrame &&
    typeof challengeId === 'string' &&
    typeof nonce === 'string' &&
    /^[a-f0-9]{32}$/.test(nonce)
  ) {
    handshakes.set(event.sender.id, {
      sender: event.sender,
      frame: event.senderFrame,
      nonce,
      challengeId,
    });
  }
});
void app
  .whenReady()
  .then(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('无端口');
    const origin = `http://127.0.0.1:${address.port}`;
    const shared = session.fromPartition('lease-qualification');
    await shared.setProxy({ mode: 'direct' });
    shared.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
    shared.webRequest.onBeforeRequest((details, cb) => {
      const allowed = details.url.startsWith(origin + '/');
      if (!allowed) result.denied++;
      cb({ cancel: !allowed });
    });
    const preload = path.join(root, 'lease-preload.cjs');
    fs.writeFileSync(
      preload,
      "const {ipcRenderer}=require('electron');if(process.isMainFrame){const nonce=crypto.randomUUID().replaceAll('-','');ipcRenderer.on('lease:request-hello',(_event,challengeId)=>ipcRenderer.send('lease:hello',challengeId,nonce));}",
    );
    owner = new BaseWindow({ show: false, width: 900, height: 700 });
    controller = new BrowserControllerImpl({
      ownerWindow: owner,
      qualifiedScriptPreload: preload,
      sessionManager: { getSession: () => shared },
      getFallbackBounds: () => ({ x: 0, y: 0, width: 900, height: 700 }),
    });
    const c = controller;
    leases = new DocumentLeases(c);
    const l = leases;
    runtime = new TranslationTextRuntime(l);
    const r = runtime;
    const user = await c.createTab(origin + '/fixture');
    await until(() => c.getUserDocumentIdentity(user.id) !== null);
    const binding = c.observeUserDocument(user.id)!;
    const wc = binding.webContents;
    const firstChallenge = l.prepare(user.id)!;
    wc.send('lease:request-hello', firstChallenge.id);
    await until(
      () =>
        handshakes.get(wc.id)?.challengeId === firstChallenge.id &&
        handshakes.get(wc.id)?.frame === wc.mainFrame &&
        wc.mainFrame.frames.length > 0,
    );
    const hello = handshakes.get(wc.id)!;
    const childFrame = wc.mainFrame.frames[0]!;
    const first = l.acquire(firstChallenge.id, hello.nonce, hello.sender, hello.frame)!;
    if (!first) throw new Error('真实握手未获租约');
    const task = await c.createTaskTab(origin + '/fixture');
    const taskId = c.getOwnedWebContentsId(task.id)!;
    const { webContents } = await import('electron');
    const taskWc = webContents.fromId(taskId)!;
    await until(() => !taskWc.isLoadingMainFrame() && taskWc.getURL() === origin + '/fixture');
    result.outcomes.admission = {
      sameSession: wc.session === taskWc.session,
      sameUrl: wc.getURL() === taskWc.getURL(),
      distinctContents: wc !== taskWc,
      senderMatches: hello.sender === wc,
      frameMatches: hello.frame === wc.mainFrame,
      taskIdentityDenied: c.getUserDocumentIdentity(task.id) === null,
      taskLeaseDenied:
        l.acquire(l.prepare(task.id)?.id ?? 'missing', 't'.repeat(32), taskWc, taskWc.mainFrame) ===
        null,
      childDenied: l.acquire(l.prepare(user.id)!.id, 'c'.repeat(32), wc, childFrame) === null,
      otherSenderDenied: l.validate(first.id, hello.nonce, taskWc, hello.frame) === null,
      wrongNonceDenied: l.validate(first.id, 'w'.repeat(32), wc, hello.frame) === null,
      duplicateChallengeDenied: l.acquire(firstChallenge.id, hello.nonce, wc, hello.frame) === null,
      fixedTarget:
        first.identity.tabId === user.id &&
        l.validate(first.id, hello.nonce, wc, hello.frame) === first,
    };
    let completeAdapter: ((value: unknown) => void) | undefined;
    let adapterCalls = 0;
    let adapterSignal: AbortSignal | undefined;
    if (
      !r.grant(first, {
        translate: (_batch, signal) => {
          adapterCalls++;
          adapterSignal = signal;
          return new Promise((resolve) => {
            completeAdapter = resolve;
          });
        },
      })
    )
      throw new Error('授权替身失败');
    const pending = r.translate(
      { sender: hello.sender, senderFrame: hello.frame },
      {
        leaseId: first.id,
        nonce: hello.nonce,
        requestId: 'late',
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        paragraphs: [{ id: 'p1', text: 'Fixed synthetic text' }],
      },
    );
    await until(() => adapterCalls === 1);
    let navigationObserved = false;
    wc.once('did-start-navigation', () => {
      navigationObserved = true;
    });
    const failed = await c.navigate(user.id, origin + '/fail');
    const late = await pending;
    completeAdapter?.({ translations: [{ id: 'p1', text: '晚到译文' }] });
    await new Promise((resolve) => setTimeout(resolve, 30));
    result.outcomes.navigation = {
      navigationObserved,
      failed: failed === false,
      aborted: first.signal.aborted,
      identityDenied: c.getUserDocumentIdentity(user.id) === null,
      tokenDenied: l.validate(first.id, hello.nonce, wc, hello.frame) === null,
      adapterCalls,
      adapterAborted: adapterSignal?.aborted === true,
      lateCode: late.ok ? 'unexpected-success' : late.code,
    };
    const fresh = async (): Promise<ReturnType<DocumentLeases['acquire']>> => {
      const oldNonce = handshakes.get(wc.id)?.nonce;
      await c.navigate(user.id, origin + '/fixture');
      const challenge = l.prepare(user.id);
      if (!challenge) throw new Error('新文档challenge准备失败');
      wc.send('lease:request-hello', challenge.id);
      let acquired: ReturnType<DocumentLeases['acquire']> = null;
      await until(
        () => {
          const current = handshakes.get(wc.id);
          if (
            current &&
            current.challengeId === challenge.id &&
            current.nonce !== oldNonce &&
            current.frame === wc.mainFrame &&
            c.getUserDocumentIdentity(user.id) !== null
          ) {
            acquired = l.acquire(challenge.id, current.nonce, current.sender, current.frame);
          }
          return acquired !== null;
        },
        () =>
          JSON.stringify({
            stage: 'fresh',
            identity: c.getUserDocumentIdentity(user.id),
            crashed: wc.isCrashed(),
            loading: wc.isLoadingMainFrame(),
            nonceChanged: handshakes.get(wc.id)?.nonce !== oldNonce,
            senderMatches: handshakes.get(wc.id)?.sender === wc,
            frameMatches: handshakes.get(wc.id)?.frame === wc.mainFrame,
            senderFrameProcessId: handshakes.get(wc.id)?.frame.processId,
            senderFrameRoutingId: handshakes.get(wc.id)?.frame.routingId,
            currentFrameProcessId: wc.mainFrame.processId,
            currentFrameRoutingId: wc.mainFrame.routingId,
            url: wc.getURL(),
          }),
      );
      return acquired;
    };
    const reloadLease = (await fresh())!;
    let reloadObserved = false;
    wc.once('did-start-navigation', () => {
      reloadObserved = true;
    });
    await c.reload(user.id);
    const reloadImmediate = reloadLease.signal.aborted;
    await until(() => reloadObserved && c.getUserDocumentIdentity(user.id) !== null);
    result.outcomes.reload = {
      immediate: reloadImmediate,
      navigationObserved: reloadObserved,
      oldDenied: l.validate(reloadLease.id, hello.nonce, wc, wc.mainFrame) === null,
    };
    const disabled = (await fresh())!;
    l.disable();
    result.outcomes.disable = {
      aborted: disabled.signal.aborted,
      denied: l.prepare(user.id) === null,
    };
    l.enable();
    const crashed = (await fresh())!;
    wc.forcefullyCrashRenderer();
    await until(() => crashed.signal.aborted);
    result.outcomes.crash = {
      aborted: crashed.signal.aborted,
      identityDenied: c.getUserDocumentIdentity(user.id) === null,
    };
    const closing = (await fresh())!;
    await wc.executeJavaScript("history.pushState({}, '', '#same-document')", true);
    await until(() => wc.getURL().endsWith('#same-document'));
    let inPageObserved = false;
    wc.once('did-navigate-in-page', () => {
      inPageObserved = true;
    });
    await c.goBack(user.id);
    await until(
      () => inPageObserved,
      () =>
        JSON.stringify({
          stage: 'history',
          url: wc.getURL(),
          canGoBack: wc.navigationHistory.canGoBack(),
          entries: wc.navigationHistory.getAllEntries().map((entry) => entry.url),
        }),
    );
    result.outcomes.history = {
      inPageObserved,
      oldAborted: closing.signal.aborted,
      identityAccepted: c.getUserDocumentIdentity(user.id) !== null,
    };
    const afterHistory = (await fresh())!;
    await c.closeTab(user.id);
    result.outcomes.close = {
      aborted: afterHistory.signal.aborted,
      identityDenied: c.getUserDocumentIdentity(user.id) === null,
    };
    const finalTab = await c.createTab(origin + '/fixture');
    await until(() => c.getUserDocumentIdentity(finalTab.id) !== null);
    const finalBinding = c.observeUserDocument(finalTab.id)!;
    c.dispose();
    c.dispose();
    result.outcomes.dispose = {
      aborted: finalBinding.signal.aborted,
      identityDenied: c.getUserDocumentIdentity(finalTab.id) === null,
    };
    binding.release();
    finish();
  })
  .catch(finish);
