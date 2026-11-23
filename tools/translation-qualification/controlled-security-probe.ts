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
  requests: [] as string[],
  network: [] as unknown[],
  outcomes: {} as Record<string, unknown>,
  consoles: [] as string[],
};
const windows: BrowserWindow[] = [];
let finished = false;
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(result, null, 2));
const server = http.createServer((req, res) => {
  result.requests.push(req.url ?? '');
  persist();
  if (result.requests.length > 100) {
    res.writeHead(429).end();
    finish(new Error('请求预算耗尽'));
    return;
  }
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.url === '/fixture') {
    res.setHeader('Content-Type', 'text/html');
    res.end(
      '<!doctype html><html><head></head><body><p>Fixed synthetic paragraph.</p></body></html>',
    );
  } else if (req.url?.includes('script')) {
    res.setHeader('Content-Type', 'text/javascript');
    res.end('globalThis.syntheticScriptLoaded=true');
  } else res.end('synthetic');
});
server.on('upgrade', (req, socket) => {
  result.requests.push(req.url ?? '');
  persist();
  socket.destroy();
});
function finish(error?: unknown) {
  if (finished) return;
  finished = true;
  result.completed = !error;
  result.error = error ? String(error) : null;
  persist();
  for (const win of windows) if (!win.isDestroyed()) win.destroy();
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
    const origin = `http://127.0.0.1:${address.port}`;
    const shared = session.fromPartition('controlled-security');
    await shared.setProxy({ mode: 'direct' });
    shared.setPermissionRequestHandler((_w, _p, cb) => cb(false));
    shared.webRequest.onBeforeRequest((d, cb) => {
      result.network.push({
        url: d.url,
        resourceType: d.resourceType,
        webContentsId: d.webContentsId,
        referrer: d.referrer,
      });
      persist();
      cb({ cancel: !d.url.startsWith(origin + '/') });
    });
    const preload = path.join(root, 'security-preload.cjs');
    fs.writeFileSync(
      preload,
      `const {webFrame}=require('electron');webFrame.setIsolatedWorldInfo(2417,{securityOrigin:'https://controlled.invalid',csp:"default-src 'none'; script-src 'none'; connect-src 'none'; img-src 'none'; style-src 'unsafe-inline'; font-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'"});`,
    );
    const create = async (user: boolean) => {
      const w = new BrowserWindow({
        show: false,
        webPreferences: {
          session: shared,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
          ...(user ? { preload } : {}),
        },
      });
      windows.push(w);
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      w.webContents.on('console-message', (d) => {
        result.consoles.push(d.message.slice(0, 600));
        persist();
      });
      await w.loadURL(origin + '/fixture');
      return w;
    };
    const user = await create(true);
    const task = await create(false);
    const code = `(()=>{globalThis.controlledMarker=true;const base=${JSON.stringify(origin)};const out={};const record=(name,p)=>p.then(()=>out[name]='allowed',()=>out[name]='rejected');record('fetch',fetch(base+'/world-fetch'));record('xhr',new Promise((ok,no)=>{const x=new XMLHttpRequest();x.onload=ok;x.onerror=no;x.open('GET',base+'/world-xhr');x.send()}));record('websocket',new Promise((ok,no)=>{const x=new WebSocket(base.replace('http:','ws:')+'/world-websocket');x.onopen=ok;x.onerror=no}));for(const type of ['img','script','iframe','link']){const el=document.createElement(type);if(type==='link'){el.rel='stylesheet';el.href=base+'/world-link'}else el.src=base+'/world-'+type;document.head.append(el)}const style=document.createElement('style');style.textContent='@font-face{font-family:ProbeFont;src:url('+base+'/world-font)}p{font-family:ProbeFont;background-image:url('+base+'/world-css-image)}';document.head.append(style);return new Promise(resolve=>setTimeout(()=>resolve(out),1800));})()`;
    result.outcomes.world = await user.webContents.executeJavaScriptInIsolatedWorld(2417, [
      { code },
    ]);
    result.outcomes.task = await task.webContents.executeJavaScript(
      '({marker:typeof globalThis.controlledMarker, injected:document.querySelectorAll("script,iframe,img,link,style").length})',
    );
    result.outcomes.pagePositive = await user.webContents.executeJavaScript(
      `fetch(${JSON.stringify(origin + '/page-positive')}).then(()=>true,()=>false)`,
    );
    result.outcomes.nativeExtensions = shared.extensions.getAllExtensions().length;
    finish();
  })
  .catch(finish);
