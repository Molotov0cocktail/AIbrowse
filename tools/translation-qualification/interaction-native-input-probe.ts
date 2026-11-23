import { app, BrowserWindow, WebContentsView } from 'electron';
import type { WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const root = process.env.AIBROWSE_INTERACTION_INPUT_ROOT;
if (!root || !path.isAbsolute(root)) throw Error('缺少输入平台诊断目录');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');

type Method = 'electron' | 'cdp';
type Variant = 'close-immediate' | 'closed-barrier' | 'paused-and-resumed';
interface Scene {
  method: Method;
  variant: Variant;
  timeline: { stage: string; atMs: number; paused: boolean; value?: unknown }[];
  phases: { phase: string; events: unknown; state: unknown }[];
  error?: string;
}
const report = {
  purpose: '最小WebContentsView原生输入通道与关闭/恢复屏障对照；不是产品验收',
  versions: process.versions,
  completed: false,
  willQuit: false,
  network: 0,
  scenes: [] as Scene[],
  error: undefined as string | undefined,
};
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2));
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function waitUntil(read: () => boolean, label: string) {
  const until = performance.now() + 2500;
  while (!read()) {
    if (performance.now() >= until) throw Error(label + '超时');
    await delay(10);
  }
}
async function bounded<T>(work: Promise<T>, label: string, ms = 2500): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error(label + '超时')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
let owner: BrowserWindow | null = null;
let options: BrowserWindow | null = null;
let view: WebContentsView | null = null;
let finished = false;
function finish(error?: unknown) {
  if (finished) return;
  finished = true;
  if (error) report.error = error instanceof Error ? error.message : '输入诊断异常';
  persist();
  if (view && !view.webContents.isDestroyed()) view.webContents.close();
  if (options && !options.isDestroyed()) options.destroy();
  if (owner && !owner.isDestroyed()) owner.destroy();
  app.quit();
}
const deadline = setTimeout(() => finish(Error('输入诊断50秒内部预算耗尽')), 50000);
app.on('window-all-closed', () => {});
app.on('will-quit', () => {
  clearTimeout(deadline);
  report.willQuit = true;
  persist();
});
app.on('session-created', (session) =>
  session.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, done) => {
      report.network++;
      done({ cancel: true });
    },
  ),
);

// Synthetic local fixture only. Observation never calls a product method or fabricates DOM events.
const fixture = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<style>body{margin:0;background:#fff}h1{margin:30px;height:100px;background:#cdf}button{margin:30px}</style>
<h1 id="target">输入通道对照</h1><button id="other">固定对照</button><script>
window.probeEvents=[];window.probePhase='setup';window.probeRegistered=false;
for(const type of ['mousemove','mousedown','mouseup','click','keydown','keyup','focus','blur','visibilitychange'])addEventListener(type,event=>{
 if(window.probeEvents.length>=80)return;
 const rect=document.getElementById('target').getBoundingClientRect();
 window.probeEvents.push({type:event.type,trusted:event.isTrusted,phase:window.probePhase,registered:window.probeRegistered,at:performance.now(),eventTime:event.timeStamp,target:event.target===document.getElementById('target')?'target':event.target===window?'window':event.target===document?'document':'other',alt:event.key==='Alt',altCode:event.code==='AltLeft',altKey:event.altKey===true,keyCode:event.keyCode??null,x:event.clientX??null,y:event.clientY??null,pointInside:typeof event.clientX==='number'&&event.clientX>=rect.left&&event.clientX<rect.right&&event.clientY>=rect.top&&event.clientY<rect.bottom,focused:document.hasFocus(),visibility:document.visibilityState});
},true);
window.probeRegistered=true;
function probePause(){debugger;return true}
</script>`;
const data = (html: string) => 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
const readState = `(()=>{const r=document.getElementById('target').getBoundingClientRect();return {focused:document.hasFocus(),visibility:document.visibilityState,registered:window.probeRegistered,hovered:document.getElementById('target').matches(':hover'),hit:document.elementFromPoint(150,80)===document.getElementById('target'),width:innerWidth,height:innerHeight,touchPoints:navigator.maxTouchPoints,rect:{x:r.x,y:r.y,width:r.width,height:r.height}}})()`;

async function scene(method: Method, variant: Variant) {
  const row: Scene = { method, variant, timeline: [], phases: [] };
  report.scenes.push(row);
  let paused = false;
  const note = (stage: string, value?: unknown) => {
    row.timeline.push({
      stage,
      atMs: performance.now(),
      paused,
      ...(value === undefined ? {} : { value }),
    });
    persist();
  };
  owner = new BrowserWindow({
    width: 900,
    height: 650,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  owner.removeMenu();
  await owner.loadURL(data('<!doctype html><title>输入平台对照</title>'));
  view = new WebContentsView({
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  owner.contentView.addChildView(view);
  view.setBounds({ x: 0, y: 60, width: 900, height: 550 });
  view.setVisible(true);
  const wc: WebContents = view.webContents;
  await wc.loadURL(data(fixture));
  wc.debugger.attach('1.3');
  wc.debugger.on('message', (_event, command) => {
    if (command === 'Debugger.paused') {
      paused = true;
      note('debugger-paused');
    }
    if (command === 'Debugger.resumed') {
      paused = false;
      note('debugger-resumed');
    }
  });
  await wc.debugger.sendCommand('Debugger.enable');
  const native = () => ({
    windowVisible: owner?.isVisible(),
    windowFocused: owner?.isFocused(),
    pageFocused: wc.isFocused(),
    viewVisible: view?.getVisible(),
    bounds: view?.getBounds(),
    optionsDestroyed: options?.isDestroyed(),
  });
  const focus = () => {
    owner?.show();
    owner?.focus();
    wc.focus();
  };
  async function barrier(label: string) {
    await bounded(wc.executeJavaScript('document.readyState'), label + ' JS');
    const raf = await bounded(
      wc.executeJavaScript(
        `new Promise(resolve=>{let done=false;const finish=kind=>{if(done)return;done=true;resolve({kind,focused:document.hasFocus(),visibility:document.visibilityState})};setTimeout(()=>finish('timeout'),700);requestAnimationFrame(()=>requestAnimationFrame(()=>finish('two-raf')))})`,
      ),
      label + ' RAF',
    );
    note(label, {
      raf,
      native: native(),
      state: await bounded(wc.executeJavaScript(readState), label + ' state'),
    });
  }
  async function mark(phase: string) {
    await bounded(
      wc.executeJavaScript(`window.probePhase=${JSON.stringify(phase)};window.probeEvents=[];true`),
      '事件分段',
    );
  }
  async function send(phase: string, x: number) {
    note('send-start:' + phase, native());
    if (method === 'electron') {
      wc.sendInputEvent({ type: 'mouseMove', x, y: 80 });
      await delay(35);
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Alt' });
      await delay(35);
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'Alt' });
    } else {
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x,
        y: 80,
        button: 'none',
      });
      await delay(35);
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key: 'Alt',
        code: 'AltLeft',
        windowsVirtualKeyCode: 18,
        nativeVirtualKeyCode: 18,
        modifiers: 1,
      });
      await delay(35);
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Alt',
        code: 'AltLeft',
        windowsVirtualKeyCode: 18,
        nativeVirtualKeyCode: 18,
        modifiers: 0,
      });
    }
    note('send-return:' + phase);
  }
  async function collect(phase: string) {
    await delay(200);
    const events: unknown = await bounded(wc.executeJavaScript('window.probeEvents'), '事件读取');
    const state: unknown = await bounded(wc.executeJavaScript(readState), '结果状态读取');
    row.phases.push({ phase, events, state });
    note('collected:' + phase, native());
  }
  try {
    focus();
    await barrier('initial');
    await mark(variant === 'paused-and-resumed' ? 'paused-send' : 'plain');
    options = new BrowserWindow({
      width: 440,
      height: 400,
      show: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    options.removeMenu();
    await options.loadURL(data('<!doctype html><title>临时设置</title><h1>临时设置</h1>'));
    options.focus();
    await delay(80);
    note('options-open', native());
    const closed = new Promise<void>((resolve) =>
      options?.once('closed', () => {
        note('options-closed');
        resolve();
      }),
    );
    options.close();
    note('close-return', native());
    if (variant === 'close-immediate') {
      focus();
      await bounded(send('plain', 150), '立即关闭后输入');
      await bounded(closed, '设置窗口关闭');
      await collect('plain');
    } else {
      await bounded(closed, '设置窗口关闭');
      focus();
      await barrier('closed-barrier');
      if (variant === 'closed-barrier') {
        await bounded(send('plain', 150), '关闭屏障后输入');
        await collect('plain');
      } else {
        const pausing = wc.executeJavaScript('probePause()');
        void pausing.catch(() => {});
        await waitUntil(() => paused, '等待真实debugger暂停');
        const pendingSend = send('paused-send', 150);
        void pendingSend.catch(() => {});
        // Do not await input completion while the renderer is deliberately paused.
        await delay(120);
        note('resume-request');
        await bounded(wc.debugger.sendCommand('Debugger.resume'), 'debugger恢复');
        await bounded(pausing, '暂停语句返回');
        await bounded(pendingSend, '暂停时输入结算');
        await waitUntil(() => !paused, '等待resumed事件');
        await collect('paused-send');
        await barrier('resumed-barrier');
        await mark('resumed-send');
        await bounded(send('resumed-send', 220), '恢复屏障后输入');
        await collect('resumed-send');
      }
    }
  } catch (error) {
    row.error = error instanceof Error ? error.message : '场景失败';
    note('scene-error');
  } finally {
    if (wc.debugger.isAttached()) {
      if (paused)
        await bounded(wc.debugger.sendCommand('Debugger.resume'), '清理恢复').catch(() => {});
      wc.debugger.detach();
    }
    wc.close();
    if (options && !options.isDestroyed()) options.destroy();
    options = null;
    if (!owner.isDestroyed()) owner.destroy();
    owner = null;
    view = null;
    persist();
  }
}
app
  .whenReady()
  .then(async () => {
    for (const variant of ['close-immediate', 'closed-barrier', 'paused-and-resumed'] as const) {
      for (const method of ['electron', 'cdp'] as const) await scene(method, variant);
    }
    report.completed = true;
    finish();
  })
  .catch(finish);
