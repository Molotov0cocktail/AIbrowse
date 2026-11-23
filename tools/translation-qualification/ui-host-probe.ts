import { app, BrowserWindow, ipcMain, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { TranslationUiHost, registerTranslationUiScheme } from '../../src/main/translation/ui-host';
import { readTranslationUiAssets } from '../../src/main/translation/ui-assets';
import {
  TranslationClientSettingsStore,
  createInitialClientSettings,
} from '../../src/main/translation/client-settings';
import type { UserDocumentBinding } from '../../src/main/translation/document-leases';
const root = process.env.AIBROWSE_UI_ROOT!;
app.setPath('userData', path.join(root, 'fresh-profile'));
registerTranslationUiScheme();
const checks: Record<string, boolean> = {};
const errors: string[] = [];
const calls: unknown[] = [];
const operations: unknown[] = [];
const uiSessions = new Set<WebContents['session']>();
let host: TranslationUiHost | undefined;
let requests = 0;
let willQuit = false;
let beforeQuit = false;
let completed = false;
const server = http.createServer((_request, response) => {
  requests++;
  response.setHeader('Content-Type', 'text/html');
  response.end('<!doctype html><title>Frozen fixture</title><p>Frozen target</p>');
});
const write = () =>
  fs.writeFileSync(
    path.join(root, 'result.json'),
    JSON.stringify(
      { checks, errors, calls, operations, requests, willQuit, beforeQuit, completed },
      null,
      2,
    ),
  );
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function text(wc: WebContents) {
  return (await wc.executeJavaScript('document.body.innerText')) as string;
}
async function clickText(wc: WebContents, value: string) {
  const point = (await wc.executeJavaScript(
    `(()=>{const matches=[...document.querySelectorAll('button,a,.footer-link-btn,[role="option"],[role="menuitem"]')].filter(e=>e.textContent.trim()===${JSON.stringify(value)});const el=matches.find(e=>e.getBoundingClientRect().width>0);if(!el)return null;el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`,
  )) as { x: number; y: number } | null;
  if (!point) throw new Error('未找到原控件:' + value);
  wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
  wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
  await delay(700);
}
void app.whenReady().then(async () => {
  try {
    const assets = readTranslationUiAssets(process.env.AIBROWSE_CLIENT_SOURCE!);
    const store = new TranslationClientSettingsStore(
      path.join(root, 'settings.json'),
      createInitialClientSettings(JSON.parse(assets.get('default_config.json')!.toString()), {
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'zh-CN',
      }),
    );
    const target = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('本机夹具启动失败');
    await target.loadURL(`http://127.0.0.1:${address.port}/fixture`);
    const controller = new AbortController();
    let released = 0;
    const binding = (): UserDocumentBinding => ({
      identity: {
        tabId: 'frozen',
        webContentsId: target.webContents.id,
        generation: 1,
        navigationSerial: 1,
        loadSerial: 1,
      },
      webContents: target.webContents,
      mainFrame: target.webContents.mainFrame,
      signal: controller.signal,
      isCurrent: () => !controller.signal.aborted,
      release: () => {
        released++;
      },
    });
    const loggedIpc: ConstructorParameters<typeof TranslationUiHost>[0] = {
      handle: (channel, handler) =>
        ipcMain.handle(channel, async (event, input: unknown) => {
          const method =
            input &&
            typeof input === 'object' &&
            'method' in input &&
            ['read', 'save', 'command', 'gesture'].includes(String(input.method))
              ? input.method
              : 'unknown';
          const result: unknown = await handler(event, input);
          operations.push({
            method,
            ok: !!result && typeof result === 'object' && 'ok' in result && result.ok === true,
            resource: event.senderFrame?.url.split('#')[0],
            hasHash: !!event.senderFrame?.url.includes('#'),
          });
          return result;
        }),
      removeHandler: ipcMain.removeHandler.bind(ipcMain),
    };
    host = new TranslationUiHost(loggedIpc, assets, path.join(root, 'preload.cjs'), store);
    app.on('web-contents-created', (_event, wc) => {
      uiSessions.add(wc.session);
      wc.on('will-prevent-unload', (event) => event.preventDefault());
      wc.on('console-message', (details) => errors.push(details.message.slice(0, 400)));
      wc.session.webRequest.onCompleted(() => {
        requests++;
        if (requests > 100) app.exit(2);
      });
    });
    const command: Parameters<TranslationUiHost['open']>[0]['onCommand'] = async (
      identity,
      method,
      data,
    ) => {
      calls.push({ tabId: identity.tabId, method, data });
      return method === 'getPageStatus' ? 'Original' : true;
    };
    let ui = await host.open({
      kind: 'options',
      binding: binding(),
      onCommand: command,
      show: false,
    });
    await delay(3000);
    fs.writeFileSync(path.join(root, 'options-text.txt'), await text(ui.webContents));
    fs.writeFileSync(path.join(root, 'options.png'), (await ui.webContents.capturePage()).toPNG());
    checks.optionsRendered = (await text(ui.webContents)).includes('基本设置');
    await clickText(ui.webContents, '双语对照');
    fs.writeFileSync(path.join(root, 'options-menu.txt'), await text(ui.webContents));
    await clickText(ui.webContents, '仅译文');
    checks.saved = store.read().values.translationMode === 'translation';
    ui.destroy();
    ui = await host.open({ kind: 'options', binding: binding(), onCommand: command, show: false });
    await delay(2000);
    checks.reopened =
      (await text(ui.webContents)).includes('仅译文') &&
      store.read().values.translationMode === 'translation';
    ui.destroy();
    ui = await host.open({ kind: 'popup', binding: binding(), onCommand: command, show: false });
    await delay(3000);
    const popupText = await text(ui.webContents);
    fs.writeFileSync(path.join(root, 'popup-text.txt'), popupText);
    fs.writeFileSync(path.join(root, 'popup.png'), (await ui.webContents.capturePage()).toPNG());
    checks.popupRendered = popupText.includes('翻译服务');
    const button = (await ui.webContents.executeJavaScript(
      "[...document.querySelectorAll('button')].map(e=>e.innerText.trim()).find(t=>t==='翻译'||t.startsWith('翻译 (')||t.startsWith('翻译此'))",
    )) as string | undefined;
    if (!button) throw new Error('未找到翻译按钮');
    checks.noNativeExtensions = ui.webContents.session.extensions.getAllExtensions().length === 0;
    await clickText(ui.webContents, button);
    checks.frozenCommand = calls.some(
      (call) =>
        !!call &&
        typeof call === 'object' &&
        'method' in call &&
        call.method === 'translatePage' &&
        'tabId' in call &&
        call.tabId === 'frozen',
    );
    if (!ui.isDestroyed()) ui.destroy();
    let openedByGear: BrowserWindow | null = null;
    ui = await host.open({
      kind: 'popup',
      binding: binding(),
      onCommand: command,
      show: false,
      onOpenOptions: async (identity) => {
        checks.gearFrozenTarget =
          identity.tabId === 'frozen' && identity.webContentsId === target.webContents.id;
        openedByGear = await host!.open({
          kind: 'options',
          binding: binding(),
          onCommand: command,
          show: false,
        });
      },
    });
    await delay(1800);
    await clickText(ui.webContents, '设置');
    await delay(1500);
    const gearWindow = openedByGear as BrowserWindow | null;
    checks.gearOptionsRendered =
      !!gearWindow &&
      !gearWindow.isDestroyed() &&
      (await text(gearWindow.webContents)).includes('基本设置');
    checks.sharedUiSession = uiSessions.size === 1;
    checks.resourcesSurviveSiblingClose =
      !!gearWindow &&
      !gearWindow.isDestroyed() &&
      ui.isDestroyed() &&
      (await gearWindow.webContents.executeJavaScript(
        "fetch('aibrowse-translation-ui://client/default_config.json').then(r=>r.ok)",
      )) === true;
    if (!ui.isDestroyed()) ui.destroy();
    if (gearWindow && !gearWindow.isDestroyed()) gearWindow.destroy();
    checks.release = released === 5;
    target.destroy();
    completed = true;
  } catch (error) {
    errors.push(error instanceof Error ? error.message : '未知失败');
  } finally {
    host?.dispose();
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    server.close();
    write();
    app.quit();
  }
});
app.on('will-quit', () => {
  willQuit = true;
  write();
});
app.on('before-quit', () => {
  beforeQuit = true;
  write();
});
app.on('window-all-closed', () => {});
