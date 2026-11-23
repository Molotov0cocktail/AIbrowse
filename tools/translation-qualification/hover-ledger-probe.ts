import { app, BrowserWindow, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createSourceProjectionLedger } from '../../src/main/translation/source-projection';
import { createSourceStructureLedger } from '../../src/main/translation/source-projection-structure';

const root = process.env.AIBROWSE_HOVER_LEDGER_ROOT;
if (!root || !path.isAbsolute(root)) throw Error('缺少悬停账本资格目录');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
const report = {
  completed: false,
  willQuit: false,
  checks: {} as Record<string, boolean>,
  network: 0,
  error: undefined as string | undefined,
};
let window: BrowserWindow | undefined;
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2));
const finish = (error?: unknown) => {
  if (error) report.error = String(error);
  persist();
  window?.destroy();
  app.quit();
};
const timer = setTimeout(() => finish(Error('账本资格60秒预算耗尽')), 60000);
app.on('will-quit', () => {
  clearTimeout(timer);
  report.willQuit = true;
  persist();
});
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);

function cases(
  ledgerFactory: typeof createSourceProjectionLedger,
  structureFactory: typeof createSourceStructureLedger,
) {
  const checks: Record<string, boolean> = {};
  const check = (name: string, result: boolean) => {
    checks[name] = result;
  };
  const fixture = () => {
    const container = document.createElement('div');
    const original = document.createElement('p');
    const text = document.createTextNode('Original paragraph');
    original.append(text);
    container.append(original);
    document.body.append(container);
    const ledger = ledgerFactory(document);
    const structure = structureFactory(document, ledger.inspectOriginal);
    const target = document.createElement('font');
    target.textContent = '译文';
    const replace = () => {
      const record = structure.prepare([original]);
      original.replaceWith(target);
      ledger.markGenerated(target);
      structure.attach(record, [target]);
    };
    return {
      container,
      original,
      text,
      target,
      ledger,
      structure,
      replace,
      dispose: () => {
        structure.dispose();
        ledger.revoke();
        container.remove();
      },
    };
  };
  {
    const f = fixture();
    check('未写原文不伪造所有权', !f.ledger.ownsRenderedText(f.text, 'Original paragraph'));
    f.ledger.writeText(f.text, '译文');
    check('受控写可继续其它段', f.ledger.ownsRenderedText(f.text, 'Original paragraph'));
    f.text.nodeValue = '译文';
    check('网页同字节写撤销所有权', !f.ledger.ownsRenderedText(f.text, 'Original paragraph'));
    f.dispose();
  }
  {
    const f = fixture();
    f.ledger.writeText(f.text, 'Original paragraph');
    check('受控同字节写仍有确切所有权', f.ledger.ownsRenderedText(f.text, 'Original paragraph'));
    f.dispose();
  }
  for (const kind of [
    'positive',
    'text',
    'text-aba',
    'target-aba',
    'ancestor-aba',
    'target-child',
    'unknown',
    'dispose',
  ]) {
    const f = fixture();
    f.replace();
    check(
      kind + '初始映射',
      f.structure.inspectDetachedOriginal(f.text, 'Original paragraph') === f.target,
    );
    if (kind === 'text') f.text.nodeValue = 'site edit';
    if (kind === 'text-aba') {
      f.text.nodeValue = 'site edit';
      f.text.nodeValue = 'Original paragraph';
    }
    if (kind === 'target-aba') {
      f.target.remove();
      f.container.append(f.target);
    }
    if (kind === 'ancestor-aba') {
      f.container.remove();
      document.body.append(f.container);
    }
    if (kind === 'target-child') f.target.append(document.createTextNode('site edit'));
    if (kind === 'dispose') f.structure.dispose();
    const node = kind === 'unknown' ? document.createTextNode('Original paragraph') : f.text;
    check(
      kind + '映射判定',
      f.structure.inspectDetachedOriginal(node, 'Original paragraph') ===
        (kind === 'positive' ? f.target : null),
    );
    if (kind === 'positive') {
      check('错误原文不得借映射', f.structure.inspectDetachedOriginal(f.text, 'wrong') === null);
      check('既有投影保持原文', f.structure.project()[0]?.forest?.[0]?.kind === 'element');
      f.target.replaceWith(f.original);
      check(
        '已还原原节点不再作为离树记录',
        f.structure.inspectDetachedOriginal(f.text, 'Original paragraph') === null,
      );
    }
    f.dispose();
  }
  return checks;
}
void app
  .whenReady()
  .then(async () => {
    const isolated = session.fromPartition('hover-ledger-qualification');
    isolated.webRequest.onBeforeRequest((details, callback) => {
      const allow = details.url.startsWith('data:');
      if (!allow) report.network++;
      callback({ cancel: !allow });
    });
    window = new BrowserWindow({
      show: false,
      webPreferences: {
        session: isolated,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    window.webContents.on('console-message', (event) => {
      fs.appendFileSync(path.join(root, 'renderer.log'), event.message.slice(0, 2000) + '\n');
    });
    await window.loadURL('data:text/html,<title>Ledger fixture</title><body></body>');
    report.checks = await window.webContents.executeJavaScriptInIsolatedWorld(2417, [
      {
        code: `(()=>{try{return (${cases.toString()})((${createSourceProjectionLedger.toString()}),(${createSourceStructureLedger.toString()}))}catch(error){console.error(String(error?.stack??error));throw error}})()`,
      },
    ]);
    report.completed = true;
    finish();
  })
  .catch(finish);
