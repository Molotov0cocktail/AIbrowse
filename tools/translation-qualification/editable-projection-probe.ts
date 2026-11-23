import { app, BrowserWindow, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createEditableProjectionLedger } from '../../src/main/translation/editable-projection';
import {
  createSourceProjectionLedger,
  createSourceProjectionEpoch,
} from '../../src/main/translation/source-projection';
const root = process.env.AIBROWSE_EDITABLE_PROJECTION_ROOT;
if (!root || !path.isAbsolute(root)) throw Error('缺少编辑态投影验证目录');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
const report = {
  completed: false,
  willQuit: false,
  network: 0,
  checks: {} as Record<string, boolean>,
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
const timer = setTimeout(() => finish(Error('编辑态投影50秒预算耗尽')), 50000);
app.on('will-quit', () => {
  clearTimeout(timer);
  report.willQuit = true;
  persist();
});
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
async function cases(
  factory: typeof createEditableProjectionLedger,
  sourceFactory: typeof createSourceProjectionLedger,
  epochFactory: typeof createSourceProjectionEpoch,
) {
  const checks: Record<string, boolean> = {};
  const body = document.body;
  const create = (text: string) => {
    const p = document.createElement('div');
    p.textContent = text;
    body.append(p);
    return p;
  };
  const source = sourceFactory(document);
  const ledger = factory({
    document,
    registerGenerated: source.registerGeneratedTree,
    revokeProjection: source.revoke,
  });
  const plain = create('未操作的原文'),
    edit = create('旧草稿');
  edit.contentEditable = 'true';
  checks['未操作节点不改为编辑态'] = ledger.project().text === '' && !ledger.touches(plain);
  ledger.markEditing(edit);
  edit.replaceChildren(
    document.createTextNode('当前'),
    document.createElement('br'),
    document.createTextNode('译文'),
  );
  const view = ledger.project();
  checks['只输出当前文本及换行'] = view.text === '当前\n译文' && !view.text.includes('旧草稿');
  checks['节点与译文不再作为原文'] =
    source.inspectOriginal(edit).excluded && source.inspectOriginal(edit.firstChild!).excluded;
  edit.removeAttribute('contenteditable');
  checks['移除编辑属性不洗白'] = ledger.project().text === '当前\n译文' && ledger.owns(edit);
  const moved = edit.lastChild!;
  plain.append(moved);
  checks['移出编辑根仍隔离'] =
    ledger.project().text.includes('译文') && source.inspectOriginal(moved).excluded;
  const added = document.createElement('span');
  added.textContent = '同任务移出';
  edit.append(added);
  plain.append(added);
  ledger.flush();
  checks['同任务新增移出仍隔离'] =
    source.inspectOriginal(added).excluded && ledger.project().text.includes('同任务移出');
  added.remove();
  await Promise.resolve();
  const late = document.createElement('b');
  late.textContent = '脱离后追加';
  added.append(late);
  plain.append(late);
  ledger.flush();
  checks['脱离旧节点迟到追加仍隔离'] =
    source.inspectOriginal(late).excluded && ledger.project().text.includes('脱离后追加');
  const hidden = create('不读隐藏草稿');
  ledger.markEditing(hidden);
  hidden.hidden = true;
  checks['隐藏状态不读取'] = !ledger.project().text.includes('不读隐藏草稿');
  const input = document.createElement('input');
  input.type = 'password';
  input.value = '不读密码';
  edit.append(input);
  const script = document.createElement('script');
  script.type = 'text/plain';
  script.textContent = '不读脚本';
  edit.append(script);
  checks['不读取表单值或脚本文本'] =
    !ledger.project().text.includes('不读密码') && !ledger.project().text.includes('不读脚本');
  const selection = document.getSelection()!,
    range = document.createRange();
  range.setStart(edit.firstChild!, 0);
  range.setEnd(edit.firstChild!, 2);
  selection.removeAllRanges();
  selection.addRange(range);
  checks['编辑选区有独立来源'] = ledger.project().selection === '当前';
  range.setStart(plain.firstChild!, 0);
  range.setEnd(edit.firstChild!, 2);
  selection.removeAllRanges();
  selection.addRange(range);
  checks['混合选区整体为当前UI'] =
    ledger.project().selection.includes('未操作的原文') &&
    ledger.project().selection.includes('当前');
  range.selectNodeContents(plain.firstChild!);
  selection.removeAllRanges();
  selection.addRange(range);
  checks['纯原文选区不改变类别'] = ledger.project().selection === '';
  const shadowHost = create('');
  const shadow = shadowHost.attachShadow({ mode: 'open' });
  const inner = document.createElement('div');
  inner.textContent = '开放影子编辑';
  shadow.append(inner);
  ledger.markEditing(inner);
  range.selectNodeContents(inner);
  selection.removeAllRanges();
  selection.addRange(range);
  checks['开放影子文本及选区单独输出'] =
    ledger.project().text.includes('开放影子编辑') && ledger.project().selection === '开放影子编辑';
  const shadowText = inner.firstChild!;
  plain.append(shadowText);
  ledger.flush();
  checks['影子节点移回正文不洗白'] = source.inspectOriginal(shadowText).excluded;
  const dynamicHost = create('');
  let dynamicRevoked = false;
  const dynamicLedger = factory({
    document,
    registerGenerated: () => {},
    revokeProjection: () => {
      dynamicRevoked = true;
    },
  });
  dynamicLedger.markEditing(dynamicHost);
  const dynamic = dynamicHost.attachShadow({ mode: 'open' });
  dynamic.textContent = '迟到影子';
  try {
    dynamicLedger.project();
  } catch {
    /* Expected conservative revocation. */
  }
  checks['编辑根后来附加影子撤销投影'] = dynamicRevoked;
  const original = plain.firstChild!;
  ledger.markEditing(plain);
  plain.replaceChildren(document.createTextNode('覆盖'));
  ledger.flush();
  plain.replaceChildren(original);
  ledger.flush();
  checks['撤销恢复节点仍为编辑态'] =
    source.inspectOriginal(original).excluded && ledger.project().text.includes('未操作的原文');
  let revoked = 0;
  const failing = factory({
    document,
    registerGenerated: () => {
      throw Error('注入登记失败');
    },
    revokeProjection: () => {
      revoked++;
    },
  });
  let rejected = false;
  try {
    failing.markEditing(edit);
  } catch {
    rejected = true;
  }
  let closed = false;
  try {
    failing.project();
  } catch {
    closed = true;
  }
  checks['登记失败撤销且不输出伪原文'] = rejected && closed && revoked > 0;
  const epoch = epochFactory(document);
  const stable = epoch.checkpoint();
  checks['稳定编辑态epoch可接收'] = epoch.verify(stable);
  const beforeShadow = epoch.checkpoint();
  dynamic.firstChild!.nodeValue = '改变影子文本';
  checks['跨world期间影子变化拒绝'] = !epoch.verify(beforeShadow);
  const beforeSelection = epoch.checkpoint();
  selection.removeAllRanges();
  checks['跨world期间选区变化拒绝'] = !epoch.verify(beforeSelection);
  const attachHost = create('');
  const beforeAttach = epoch.checkpoint();
  attachHost.attachShadow({ mode: 'open' }).textContent = '新影子';
  checks['跨world期间新影子拒绝'] = !epoch.verify(beforeAttach);
  epoch.dispose();
  return checks;
}
void app
  .whenReady()
  .then(async () => {
    const isolated = session.fromPartition('editable-projection');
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
    await window.loadURL(
      'data:text/html,<title>Editable projection DOM oracle</title><body></body>',
    );
    report.checks = await window.webContents.executeJavaScriptInIsolatedWorld(2418, [
      {
        code: `(${cases.toString()})(${createEditableProjectionLedger.toString()},${createSourceProjectionLedger.toString()},${createSourceProjectionEpoch.toString()})`,
      },
    ]);
    report.completed = true;
    finish();
  })
  .catch(finish);
