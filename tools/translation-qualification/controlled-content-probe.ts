import { app, BrowserWindow, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
const root = process.env.AIBROWSE_CONTROLLED_ROOT;
if (!root || !path.isAbsolute(root)) throw new Error('缺少隔离目录');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
app.commandLine.appendSwitch('disable-background-networking');
const result = {
  completed: false,
  willQuit: false,
  error: null as string | null,
  requests: 0,
  denied: 0,
  outcomes: {} as Record<string, unknown>,
  consoles: [] as string[],
};
const windows: BrowserWindow[] = [];
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(result, null, 2));
const server = http.createServer((_req, res) => {
  if (++result.requests > 100) {
    finish(new Error('预算耗尽'));
    return;
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(
    '<!doctype html><html lang="en"><head></head><body><article><p id="p0">The red fox walks through the quiet forest.</p><p id="p1">Our science museum opens every morning at nine.</p><p id="p2">Please keep the blue notebook beside the window.</p></article></body></html>',
  );
});
let finished = false;
function finish(error?: unknown) {
  if (finished) return;
  finished = true;
  result.completed = !error;
  result.error = error ? String(error) : null;
  persist();
  for (const w of windows) if (!w.isDestroyed()) w.destroy();
  server.close();
  app.quit();
}
const timer = setTimeout(() => finish(new Error('175秒预算耗尽')), 175000);
app.on('will-quit', () => {
  clearTimeout(timer);
  result.willQuit = true;
  persist();
});
app.on('window-all-closed', () => {});
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
void app
  .whenReady()
  .then(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('无端口');
    const origin = 'http://127.0.0.1:' + address.port;
    const shared = session.fromPartition('controlled-original');
    await shared.setProxy({ mode: 'direct' });
    shared.setPermissionRequestHandler((_w, _p, cb) => cb(false));
    shared.webRequest.onBeforeRequest((d, cb) => {
      const allowed = d.url === origin + '/fixture' && d.resourceType === 'mainFrame';
      if (!allowed) result.denied++;
      persist();
      cb({ cancel: !allowed });
    });
    const preload = path.join(root, 'preload.cjs');
    fs.writeFileSync(
      preload,
      `require('electron').webFrame.setIsolatedWorldInfo(2417,{securityOrigin:'https://controlled.invalid',csp:"default-src 'none'; style-src 'unsafe-inline'"});`,
    );
    const create = async (user: boolean) => {
      const w = new BrowserWindow({
        show: false,
        width: 1000,
        height: 800,
        webPreferences: {
          session: shared,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
          backgroundThrottling: false,
          ...(user ? { preload } : {}),
        },
      });
      windows.push(w);
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      w.webContents.on('console-message', (d) => {
        if (result.consoles.length < 80) result.consoles.push(d.message.slice(0, 700));
        persist();
      });
      await w.loadURL(origin + '/fixture');
      return w;
    };
    const user = await create(true);
    const task = await create(false);
    const exec = (code: string) =>
      user.webContents.executeJavaScriptInIsolatedWorld(2417, [{ code }]);
    await exec(fs.readFileSync(path.join(root, 'facade.js'), 'utf8'));
    await exec(fs.readFileSync(path.join(root, 'original.iife.js'), 'utf8'));
    result.outcomes.boot = await exec('__controlledModule.runContentMain().then(()=>true)');
    persist();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    result.outcomes.status = await exec('__controlledSend("getPageStatus")');
    persist();
    result.outcomes.translate = await exec('__controlledSend("translatePage")');
    persist();
    await new Promise((resolve) => setTimeout(resolve, 3500));
    const snapshot =
      '[...document.querySelectorAll("article p")].map(p=>({text:p.textContent,html:p.innerHTML,translated:[...p.querySelectorAll(".immersive-translate-target-inner")].map(n=>n.textContent)}))';
    result.outcomes.translated = await user.webContents.executeJavaScript(snapshot);
    persist();
    result.outcomes.restore = await exec('__controlledSend("restorePage")');
    await new Promise((resolve) => setTimeout(resolve, 500));
    result.outcomes.restored = await user.webContents.executeJavaScript(snapshot);
    result.outcomes.calls = await exec('__controlledCalls');
    result.outcomes.fetches = await exec('__controlledFetches');
    result.outcomes.task = await task.webContents.executeJavaScript(
      '({module:typeof globalThis.__controlledModule,translated:document.querySelectorAll(".immersive-translate-target-inner").length})',
    );
    result.outcomes.nativeExtensions = shared.extensions.getAllExtensions().length;
    finish();
  })
  .catch(async (error) => {
    try {
      const user = windows[0];
      if (user && !user.isDestroyed()) {
        result.outcomes.calls = await user.webContents.executeJavaScriptInIsolatedWorld(2417, [
          { code: '({calls:globalThis.__controlledCalls,fetches:globalThis.__controlledFetches})' },
        ]);
      }
    } finally {
      finish(error);
    }
  });
