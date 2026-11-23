import { app, BrowserWindow, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createEditableProjectionLedger } from '../../src/main/translation/editable-projection';
import {
  createSourceProjectionLedger,
  createSourceProjectionEpoch,
} from '../../src/main/translation/source-projection';

const root = process.env.AIBROWSE_EDITABLE_SOURCE_INDEPENDENT_ROOT;
if (!root || !path.isAbsolute(root)) throw Error('缺少编辑来源独审目录');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
const report = {
  completed: false,
  willQuit: false,
  network: 0,
  checks: {} as Record<string, boolean>,
  observations: {} as Record<string, unknown>,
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
const timer = setTimeout(() => finish(Error('编辑来源独审50秒预算耗尽')), 50000);
app.on('will-quit', () => {
  clearTimeout(timer);
  report.willQuit = true;
  persist();
});
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);

function cases(
  factory: typeof createEditableProjectionLedger,
  sourceFactory: typeof createSourceProjectionLedger,
  epochFactory: typeof createSourceProjectionEpoch,
) {
  const checks: Record<string, boolean> = {};
  const observations: Record<string, unknown> = {};
  const fixture = () => {
    const host = document.createElement('div');
    host.textContent = '原草稿';
    document.body.append(host);
    const source = sourceFactory(document);
    let revoked = false;
    const ledger = factory({
      document,
      registerGenerated: source.registerGeneratedTree,
      revokeProjection: () => {
        revoked = true;
        source.revoke();
      },
    });
    ledger.markEditing(host);
    return { host, source, ledger, revoked: () => revoked };
  };
  const safe = (name: string, f: ReturnType<typeof fixture>, moved: Node) => {
    let failedClosed = false;
    let excluded = false;
    let text = '';
    try {
      text = f.ledger.project().text;
      excluded = f.source.inspectOriginal(moved).excluded;
      f.source.project();
    } catch {
      failedClosed = f.revoked();
    }
    checks[name] = failedClosed || excluded;
    observations[name] = { failedClosed, excluded, text };
  };
  {
    const f = fixture();
    const text = document.createTextNode('轻DOM同期移动');
    f.host.append(text);
    document.body.append(text);
    safe('轻DOM同期新增移出隔离', f, text);
  }
  {
    const f = fixture();
    const shadow = f.host.attachShadow({ mode: 'open' });
    const text = document.createTextNode('影子后来新增移出');
    shadow.append(text);
    document.body.append(text);
    safe('后来影子同期移出不得洗为原文', f, text);
  }
  {
    const f = fixture();
    f.host.remove();
    const shadow = f.host.attachShadow({ mode: 'open' });
    const text = document.createTextNode('离树影子后来新增移出');
    shadow.append(text);
    document.body.append(text);
    safe('离树旧节点新增影子移出不得洗白', f, text);
  }
  {
    const f = fixture();
    const child = document.createElement('span');
    f.host.append(child);
    const shadow = child.attachShadow({ mode: 'open' });
    const text = document.createTextNode('新子节点影子同期移出');
    shadow.append(text);
    document.body.append(text);
    safe('新子节点影子同期移出不得洗白', f, text);
  }
  {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const text = document.createTextNode('初始开放影子移动');
    shadow.append(text);
    document.body.append(host);
    const source = sourceFactory(document);
    const ledger = factory({
      document,
      registerGenerated: source.registerGeneratedTree,
      revokeProjection: source.revoke,
    });
    ledger.markEditing(host);
    document.body.append(text);
    ledger.project();
    checks['初始开放影子移动仍隔离'] = source.inspectOriginal(text).excluded;
  }
  {
    const f = fixture();
    const secret = document.createElement('span');
    secret.textContent = '隐藏秘密';
    secret.style.display = 'none';
    f.host.append(secret);
    const live = document.createElement('span');
    live.textContent = '可见编辑';
    f.host.append(live);
    const value = f.ledger.project();
    checks['隐藏后继文本不进当前UI'] =
      !value.text.includes('隐藏秘密') && value.text.includes('可见编辑');
    checks['隐藏后继文本仍隔离原文'] = f.source.inspectOriginal(secret.firstChild!).excluded;
  }
  {
    const f = fixture();
    const known = f.host.firstChild!;
    const shadow = f.host.attachShadow({ mode: 'closed' });
    shadow.append(known);
    document.body.append(known);
    safe('已登记节点经closed树移出仍隔离', f, known);
    const unknown = document.createTextNode('closed中新造节点观察项');
    shadow.append(unknown);
    document.body.append(unknown);
    let failedClosed = false;
    let excluded = false;
    try {
      f.ledger.project();
      excluded = f.source.inspectOriginal(unknown).excluded;
    } catch {
      failedClosed = f.revoked();
    }
    observations['未资格closed树中新造节点不作来源免疫承诺'] = {
      nativeShadowRoot: f.host.shadowRoot,
      failedClosed,
      excluded,
    };
  }
  {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const editor = document.createElement('div');
    editor.textContent = 'SHADOW-UI';
    shadow.append(editor);
    const outside = document.createElement('p');
    outside.textContent = 'OUTER-SOURCE';
    document.body.append(host, outside);
    const source = sourceFactory(document);
    const ledger = factory({
      document,
      registerGenerated: source.registerGeneratedTree,
      revokeProjection: source.revoke,
    });
    ledger.markEditing(editor);
    const selection = document.getSelection()!;
    const epoch = epochFactory(document);
    let forwardEpoch = '';
    for (const reverse of [false, true]) {
      selection.removeAllRanges();
      const first = editor.firstChild!,
        last = outside.firstChild!;
      if (reverse) selection.setBaseAndExtent(last, last.textContent!.length, first, 0);
      else selection.setBaseAndExtent(first, 0, last, last.textContent!.length);
      const actual = selection.toString();
      const projected = ledger.project().selection;
      const name = reverse ? '反向跨shadow混合选区整体为UI' : '正向跨shadow混合选区整体为UI';
      const label = (node: Node) =>
        node === first ? 'uiText' : node === last ? 'sourceText' : node.nodeName;
      const composed = selection.getComposedRanges({ shadowRoots: [shadow] }).map((range) => ({
        start: label(range.startContainer),
        startOffset: range.startOffset,
        end: label(range.endContainer),
        endOffset: range.endOffset,
        startTree: range.startContainer.getRootNode() === shadow ? 'shadow' : 'document',
        endTree: range.endContainer.getRootNode() === shadow ? 'shadow' : 'document',
      }));
      const nativeRanges = Array.from({ length: selection.rangeCount }, (_, index) => {
        const range = selection.getRangeAt(index);
        return {
          start: label(range.startContainer),
          startOffset: range.startOffset,
          end: label(range.endContainer),
          endOffset: range.endOffset,
          collapsed: range.collapsed,
        };
      });
      observations[name] = {
        actual,
        projected,
        anchor: selection.anchorNode ? label(selection.anchorNode) : null,
        focus: selection.focusNode ? label(selection.focusNode) : null,
        composed,
        nativeRanges,
        containsUi: selection.containsNode(first, true),
        direction: selection.direction,
      };
      checks[name] =
        composed.length === 1 &&
        composed[0].start === 'uiText' &&
        composed[0].end === 'sourceText' &&
        composed[0].startTree !== composed[0].endTree &&
        actual.length > 0 &&
        projected === actual;
      if (!reverse) forwardEpoch = epoch.checkpoint();
      else checks['跨world反向composed选区变化拒绝'] = !epoch.verify(forwardEpoch);
    }
    selection.removeAllRanges();
    selection.setBaseAndExtent(editor.firstChild!, 0, outside.firstChild!, 12);
    const beforeOffset = epoch.checkpoint();
    selection.setBaseAndExtent(editor.firstChild!, 1, outside.firstChild!, 12);
    observations['跨world影子内部端点变化'] = {
      anchorOffset: selection.anchorOffset,
      focusOffset: selection.focusOffset,
      direction: selection.direction,
      composedStartOffset: selection.getComposedRanges({ shadowRoots: [shadow] })[0]?.startOffset,
    };
    checks['跨world影子内部composed端点变化拒绝'] = !epoch.verify(beforeOffset);
    epoch.dispose();
    selection.removeAllRanges();
  }
  return { checks, observations };
}
void app
  .whenReady()
  .then(async () => {
    const isolated = session.fromPartition('editable-source-independent');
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
      'data:text/html,<title>Editable independent source oracle</title><body></body>',
    );
    const result = (await window.webContents.executeJavaScriptInIsolatedWorld(2421, [
      {
        code: `(${cases.toString()})(${createEditableProjectionLedger.toString()},${createSourceProjectionLedger.toString()},${createSourceProjectionEpoch.toString()})`,
      },
    ])) as ReturnType<typeof cases>;
    report.checks = result.checks;
    report.observations = result.observations;
    report.completed = true;
    finish();
  })
  .catch(finish);
