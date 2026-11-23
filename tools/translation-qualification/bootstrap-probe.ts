import { app, BrowserWindow, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  DocumentBootstrap,
  DOCUMENT_BOOTSTRAP_SCRIPT,
  DOCUMENT_GUARD_READ_SCRIPT,
  TRANSLATION_WORLD_ID,
} from '../../src/main/translation/document-bootstrap';
import { DocumentLeases, type UserDocumentPort } from '../../src/main/translation/document-leases';

const root = process.env.AIBROWSE_BOOTSTRAP_ROOT;
if (!root || !path.isAbsolute(root)) throw new Error('缺少bootstrap资格目录');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
app.commandLine.appendSwitch('disable-background-networking');
const result: {
  completed: boolean;
  willQuit: boolean;
  checks: Record<string, boolean>;
  error?: string;
} = {
  completed: false,
  willQuit: false,
  checks: {},
};
let win: BrowserWindow | undefined;
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(result, null, 2));
const finish = (error?: unknown) => {
  if (error) result.error = String(error);
  persist();
  win?.destroy();
  app.quit();
};
const timer = setTimeout(() => finish(new Error('bootstrap资格预算耗尽')), 180000);
app.on('will-quit', () => {
  clearTimeout(timer);
  result.willQuit = true;
  persist();
});
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
void app
  .whenReady()
  .then(async () => {
    const isolated = session.fromPartition('bootstrap-qualification');
    isolated.webRequest.onBeforeRequest((details, callback) =>
      callback({ cancel: !details.url.startsWith('data:') }),
    );
    win = new BrowserWindow({
      show: false,
      webPreferences: {
        session: isolated,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const wc = win.webContents;
    let generation = 0;
    let controller = new AbortController();
    wc.on('did-start-navigation', (_event, _url, inPlace, main) => {
      if (main && !inPlace) {
        controller.abort();
        controller = new AbortController();
        generation++;
      }
    });
    const port: UserDocumentPort = {
      observeUserDocument: (tabId) => {
        const captured = generation;
        const frame = wc.mainFrame;
        return {
          identity: {
            tabId,
            webContentsId: wc.id,
            generation,
            navigationSerial: generation,
            loadSerial: generation,
          },
          webContents: wc,
          mainFrame: frame,
          signal: controller.signal,
          isCurrent: () => generation === captured && !wc.isDestroyed() && wc.mainFrame === frame,
          release: () => {},
        };
      },
    };
    const leases = new DocumentLeases(port);
    const bootstrap = new DocumentBootstrap(port, leases);
    const check = (name: string, value: boolean) => {
      result.checks[name] = value;
      persist();
      if (!value) throw new Error(`bootstrap反例失败：${name}`);
    };
    await win.loadURL('data:text/html,<p>First document</p>');
    check(
      '只读校验不初始化guard',
      (await wc.executeJavaScriptInIsolatedWorld(TRANSLATION_WORLD_ID, [
        { code: DOCUMENT_GUARD_READ_SCRIPT },
      ])) === null,
    );
    const first = await bootstrap.bootstrap('user');
    check('真实文档完成租约', !!first && /^[a-f0-9]{32}$/.test(first.nonce));
    check(
      '只读校验匹配实际docnonce',
      (await wc.executeJavaScriptInIsolatedWorld(TRANSLATION_WORLD_ID, [
        { code: DOCUMENT_GUARD_READ_SCRIPT },
      ])) === first?.nonce,
    );
    const repeat = await bootstrap.bootstrap('user');
    check(
      '同文档nonce稳定租约独立',
      !!first && !!repeat && first.nonce === repeat.nonce && first.lease.id !== repeat.lease.id,
    );
    check(
      '网页不可见guard',
      await wc.executeJavaScript(`typeof __aibrowseTranslationDocumentGuard==='undefined'`),
    );
    check(
      'guard入口不可改写',
      await wc.executeJavaScriptInIsolatedWorld(TRANSLATION_WORLD_ID, [
        {
          code: `(()=>{const d=Object.getOwnPropertyDescriptor(globalThis,'__aibrowseTranslationDocumentGuard');return !d.writable&&!d.configurable})()`,
        },
      ]),
    );
    await win.loadURL('data:text/html,<p>Next document</p>');
    check(
      '导航撤销旧租约',
      first?.lease.signal.aborted === true && repeat?.lease.signal.aborted === true,
    );
    const neutral: unknown = await wc.executeJavaScriptInIsolatedWorld(TRANSLATION_WORLD_ID, [
      { code: DOCUMENT_BOOTSTRAP_SCRIPT },
    ]);
    check('晚中性脚本只建立新docnonce', typeof neutral === 'string' && neutral !== first?.nonce);
    const next = await bootstrap.bootstrap('user');
    check(
      '新文档经新challenge取得租约',
      !!next && next.nonce === neutral && !next.lease.signal.aborted,
    );
    bootstrap.dispose();
    leases.dispose();
    check('dispose不关闭用户页面', !wc.isDestroyed());
    result.completed = true;
    finish();
  })
  .catch(finish);
