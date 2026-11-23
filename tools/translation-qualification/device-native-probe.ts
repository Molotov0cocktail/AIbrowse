import { app, BrowserWindow, ipcMain, protocol } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { TranslationClientSettingsStore } from '../../src/main/translation/client-settings';

const root = process.env.AIBROWSE_DEVICE_PROBE_ROOT;
if (!root || !path.isAbsolute(root)) throw Error('缺少原生设备诊断目录');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'aibrowse-translation-ui',
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);
const report = {
  versions: process.versions,
  completed: false,
  willQuit: false,
  network: 0,
  scenarios: [] as { name: string; events: unknown[]; saves: unknown[]; state?: unknown }[],
  error: undefined as string | undefined,
};
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2));
let win: BrowserWindow | null = null;
let current: (typeof report.scenarios)[number] | null = null;
const initial = {
  service: 'google' as const,
  sourceLanguage: 'auto',
  targetLanguage: 'zh-CN',
  interfaceLanguage: 'zh-CN',
  translationMode: 'dual' as const,
  translationPosition: 'after' as const,
  translationTheme: 'none',
  pcFloatBall: { enable: true },
};
const store = new TranslationClientSettingsStore(path.join(root, 'settings.json'), initial);
const finish = (error?: unknown) => {
  if (error) report.error = String(error);
  persist();
  win?.destroy();
  app.quit();
};
const timer = setTimeout(() => finish(Error('设备诊断45秒预算耗尽')), 45000);
app.on('will-quit', () => {
  clearTimeout(timer);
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
ipcMain.on('device-probe:event', (_event, value: unknown) => {
  current?.events.push(value);
});
ipcMain.handle('device-probe:read', () => ({
  settings: store.read(),
  target: { id: 1, url: 'https://fixture.invalid', title: '合成页' },
}));
ipcMain.handle('device-probe:save', (_event, revision: number, value: unknown) => {
  const saved = store.save(revision, value);
  current?.saves.push(saved);
  return saved;
});
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
app
  .whenReady()
  .then(async () => {
    protocol.handle(
      'aibrowse-translation-ui',
      () =>
        new Response(
          '<!doctype html><meta charset="utf-8"><label>设备开关<input id="confirmSupportMouse" type="checkbox" name="switch" role="switch" style="width:60px;height:60px"></label><button id="plain">普通按钮</button>',
          { headers: { 'content-type': 'text/html' } },
        ),
    );
    win = new BrowserWindow({
      width: 500,
      height: 260,
      show: true,
      webPreferences: {
        preload: path.join(root, 'preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    const wc = win.webContents;
    for (const name of [
      'native-click',
      'native-space',
      'native-route-aba',
      'native-node-aba',
      'programmatic-click',
      'programmatic-label-click',
      'programmatic-label-dispatch',
      'programmatic-route-aba',
      'programmatic-node-aba',
    ]) {
      await wc.loadURL('about:blank');
      current = { name, events: [], saves: [] };
      report.scenarios.push(current);
      await wc.loadURL('aibrowse-translation-ui://client/options.html#advanced');
      await wc.executeJavaScript('window.deviceProbe.prime()');
      await wc.executeJavaScript(
        `(()=>{window.mode=${JSON.stringify(name)};const e=document.getElementById('confirmSupportMouse'); e.addEventListener('change',event=>{window.deviceProbe.note({point:'target',type:event.type,trusted:event.isTrusted,phase:event.eventPhase});const work=window.deviceProbe.save(e.checked);if(window.mode.endsWith('route-aba')){const before=navigation.currentEntry;history.pushState(null,'','#basic');const middle=navigation.currentEntry;history.pushState(null,'','#advanced');window.deviceProbe.note({point:'route-aba-sync',before:{id:before?.id,key:before?.key},middle:{id:middle?.id,key:middle?.key},after:{id:navigation.currentEntry?.id,key:navigation.currentEntry?.key}})}if(window.mode.endsWith('node-aba')){const p=e.parentNode;e.remove();p.append(e)}work.then(()=>window.deviceProbe.note({point:'outcome',ok:true}),error=>window.deviceProbe.note({point:'outcome',ok:false,error:String(error)}));});return true})()`,
      );
      win.focus();
      wc.focus();
      const rect = (await wc.executeJavaScript(
        `(()=>{const r=document.getElementById('confirmSupportMouse').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`,
      )) as { x: number; y: number };
      if (name.startsWith('native-') && name !== 'native-space') {
        wc.sendInputEvent({ type: 'mouseDown', ...rect, button: 'left', clickCount: 1 });
        wc.sendInputEvent({ type: 'mouseUp', ...rect, button: 'left', clickCount: 1 });
      } else if (name === 'native-space') {
        await wc.executeJavaScript(`document.getElementById('confirmSupportMouse').focus()`);
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
      } else {
        await wc.executeJavaScript(`document.getElementById('plain').focus()`);
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'A' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'A' });
        await delay(40);
        await wc.executeJavaScript(
          name === 'programmatic-label-dispatch'
            ? `document.getElementById('confirmSupportMouse').closest('label').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}))`
            : name === 'programmatic-label-click'
              ? `document.getElementById('confirmSupportMouse').closest('label').click()`
              : `document.getElementById('confirmSupportMouse').click()`,
        );
      }
      await delay(120);
      current.state = await wc.executeJavaScript(
        `({href:location.href,checked:document.getElementById('confirmSupportMouse').checked,navigation:typeof navigation,currentEntry:{id:navigation.currentEntry?.id,key:navigation.currentEntry?.key}})`,
      );
      persist();
    }
    report.completed = true;
    finish();
  })
  .catch(finish);
