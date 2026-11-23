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
  observed: [] as string[],
  outcomes: {} as Record<string, unknown>,
};
const windows: BrowserWindow[] = [];
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(result, null, 2));
let finished = false;
const server = http.createServer((req, res) => {
  result.requests.push(req.url ?? '');
  persist();
  if (result.requests.length > 100) {
    finish(new Error('请求预算耗尽'));
    res.writeHead(429).end();
    return;
  }
  if (req.url === '/fixture') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(
      '<!doctype html><html lang="en"><head></head><body><article><p>The red fox walks through the quiet forest.</p><p>Our science museum opens every morning at nine.</p><p>Please keep the blue notebook beside the window.</p></article></body></html>',
    );
  } else {
    res.setHeader('Content-Type', 'text/plain');
    res.end('receiver');
  }
});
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
    const a = server.address();
    if (!a || typeof a === 'string') throw new Error('无端口');
    const origin = 'http://127.0.0.1:' + a.port;
    const shared = session.fromPartition('render-gate-probe');
    await shared.setProxy({ mode: 'direct' });
    shared.webRequest.onBeforeRequest((d, cb) => {
      result.observed.push(d.url);
      persist();
      cb({ cancel: !d.url.startsWith(origin + '/') });
    });
    const create = async () => {
      const w = new BrowserWindow({
        show: false,
        webPreferences: {
          session: shared,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
          backgroundThrottling: false,
        },
      });
      windows.push(w);
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      await w.loadURL(origin + '/fixture');
      return w;
    };
    const page = await create();
    const exec = (code: string) =>
      page.webContents.executeJavaScriptInIsolatedWorld(2417, [{ code }]);
    await exec(fs.readFileSync(path.join(root, 'gate.iife.js'), 'utf8'));
    result.outcomes.direct = await exec(
      `(()=>{const origin=${JSON.stringify(origin)};const gate=__renderGate.validateAndBuildTranslationFragment;const good='<p style="color:#123;font-weight:bold"><a href="https://example.com">链接</a><ruby>漢<rt>kan</rt></ruby><span data-imt-article-term-id="term1">术语</span></p>';const accepted=gate(good,{document,originalVariables:[]});document.body.append(accepted);const result={positive:document.body.lastChild.outerHTML,denied:[]};for(const html of ['<script>globalThis.renderExecuted=true</script>','<img src="'+origin+'/provider-img">','<iframe src="'+origin+'/provider-frame"></iframe>','<span style="background-image:url('+origin+'/provider-css)">x</span>','<a href="javascript:globalThis.renderExecuted=true">x</a>','<span onclick="globalThis.renderExecuted=true">x</span>','<svg><a href="'+origin+'/svg">x</a></svg>']){try{document.body.append(gate(html,{document,originalVariables:[]}));result.denied.push(false)}catch{result.denied.push(true)}}const inert=document.createElement('template');inert.innerHTML='<img src="'+origin+'/inert-img"><iframe src="'+origin+'/inert-frame"></iframe><style>body{background-image:url('+origin+'/inert-css)}</style>';return result})()`,
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    result.outcomes.afterInertRequests = [...result.requests];
    persist();
    result.outcomes.originalImages = await exec(
      `(()=>{const gate=__renderGate.validateAndBuildTranslationFragment;const original=document.createElement('img');original.src=${JSON.stringify(origin)}+'/original-image';document.body.append(original);const html=original.outerHTML;const approved=gate(html,{document,originalVariables:[original]});const result={approved:approved.firstChild?.outerHTML,forgedRejected:false,extraAttributeRejected:false};try{gate(html,{document,originalVariables:[]})}catch{result.forgedRejected=true}try{gate(html.replace('>',' onload="globalThis.renderExecuted=true">'),{document,originalVariables:[original]})}catch{result.extraAttributeRejected=true}document.body.append(approved);return result})()`,
    );
    // Existing website CSS is a distinct reaction control, not an output-originated URL.
    await page.webContents.executeJavaScript(
      `(()=>{const style=document.createElement('style');style.textContent='span.site-reaction{background-image:url(${origin}/site-css-reaction)}';document.head.append(style)})()`,
    );
    await exec(
      `document.body.append(__renderGate.validateAndBuildTranslationFragment('<span class="site-reaction">可见译文</span>',{document,originalVariables:[]}));`,
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    result.outcomes.afterSiteReaction = [...result.requests];
    persist();
    for (const scenario of ['positive', 'provider', 'wrapper']) {
      const w = await create();
      const run = (code: string) =>
        w.webContents.executeJavaScriptInIsolatedWorld(2417, [{ code }]);
      await run(fs.readFileSync(path.join(root, 'gate.iife.js'), 'utf8'));
      await run(
        `globalThis.__renderEvents=[];globalThis.__controlledGate={render:(html,p)=>{try{const originals=Object.values(p.variables||{}).filter(x=>x instanceof Node);const f=__renderGate.validateAndBuildTranslationFragment(html,{document,originalVariables:originals});__renderEvents.push({accepted:true});return f}catch(error){__renderEvents.push({accepted:false,error:String(error)});throw error}}};void 0;`,
      );
      await run(
        fs
          .readFileSync(path.join(root, 'facade-' + scenario + '.js'), 'utf8')
          .replaceAll('__PROBE_ORIGIN__', origin),
      );
      await run(fs.readFileSync(path.join(root, 'original.iife.js'), 'utf8'));
      await run('__controlledModule.runContentMain()');
      await new Promise((resolve) => setTimeout(resolve, 700));
      await run('__controlledSend("translatePage")');
      await new Promise((resolve) => setTimeout(resolve, 2000));
      result.outcomes[scenario] = await run(
        '({events:__renderEvents,paragraphs:[...document.querySelectorAll("article p")].map(p=>({text:p.textContent,html:p.innerHTML})),executed:globalThis.renderExecuted===true})',
      );
      persist();
      w.destroy();
    }
    result.outcomes.inertNoRequests = !result.requests.some((url) => url.startsWith('/inert-'));
    result.outcomes.outputNoRequests = !result.requests.some((url) =>
      /^\/(provider-|wrapper-)/.test(url),
    );
    finish();
  })
  .catch(finish);
