import { app, BrowserWindow, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createClientSelectionGuard } from '../../src/main/translation/client-selection-guard';
import { createSourceProjectionLedger } from '../../src/main/translation/source-projection';

const root = process.env.AIBROWSE_SELECTION_INDEPENDENT_ROOT;
if (!root || !path.isAbsolute(root)) throw Error('缺少划词独立审核目录');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
const report = {
  completed: false,
  willQuit: false,
  network: 0,
  checks: {} as Record<string, boolean>,
  platform: {} as Record<string, string | null>,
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
const timer = setTimeout(() => finish(Error('划词独立审核60秒预算耗尽')), 60000);
app.on('will-quit', () => {
  clearTimeout(timer);
  report.willQuit = true;
  persist();
});
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);

async function cases(
  guardFactory: typeof createClientSelectionGuard,
  ledgerFactory: typeof createSourceProjectionLedger,
) {
  const checks: Record<string, boolean> = {};
  const check = (name: string, value: boolean) => {
    checks[name] = value;
  };
  const fixture = (shadow = false, multi = false, observeRoots = false) => {
    const host = document.createElement('section');
    document.body.append(host);
    const parent = shadow ? host.attachShadow({ mode: 'open' }) : host;
    const a = document.createElement('p'),
      b = document.createElement('p');
    a.textContent = b.textContent = 'Original text';
    parent.append(a, b);
    const range = document.createRange();
    range.setStart(a.firstChild!, 0);
    range.setEnd((multi ? b : a).firstChild!, 13);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const ledger = ledgerFactory(document),
      trusted = new WeakSet<Event>();
    const trace: string[] = [];
    let generation = 0,
      service = 'aibrowse-model';
    let fetchResolve: ((value: unknown) => void) | undefined;
    let revoked = 0;
    const nativeObserver = globalThis.MutationObserver;
    const nativeMap = globalThis.Map;
    const strongMaps: Map<unknown, unknown>[] = [];
    const observedTargets: Set<Node>[] = [];
    if (observeRoots)
      globalThis.MutationObserver = class extends nativeObserver {
        targets = new Set<Node>();
        constructor(callback: MutationCallback) {
          super(callback);
          observedTargets.push(this.targets);
        }
        override observe(target: Node, options?: MutationObserverInit) {
          this.targets.add(target);
          super.observe(target, options);
        }
        override disconnect() {
          this.targets.clear();
          super.disconnect();
        }
      };
    if (observeRoots)
      globalThis.Map = class extends nativeMap {
        constructor(entries?: readonly (readonly [unknown, unknown])[] | null) {
          super();
          for (const [key, value] of entries ?? []) this.set(key, value);
          strongMaps.push(this);
        }
      } as MapConstructor;
    const guard = guardFactory({
      document,
      life: { isActive: () => true },
      isTrustedInput: (e) => trusted.has(e as Event),
      inspectOriginal: ledger.inspectOriginal,
      registerGenerated: ledger.registerGeneratedTree,
      revokeProjection: () => {
        revoked++;
        ledger.revoke();
      },
      transport: {
        begin: async (input) => {
          trace.push('begin:' + service);
          return {
            operationId: input.operationId,
            generation: ++generation,
            service,
            targetLanguages: ['zh-CN'],
          };
        },
        cancel: async () => {
          trace.push('cancel');
          return true;
        },
        fetch: () =>
          new Promise((resolve) => {
            fetchResolve = resolve;
          }),
        commitService: async (input) => {
          trace.push('commit:' + input.service);
          service = input.service;
          return {
            ...input,
            baseRevision: 1,
            previousRevision: 1,
            revision: 2,
            preferences: { inputTargetLanguage: 'en', selectionService: input.service },
          };
        },
      },
    });
    globalThis.MutationObserver = nativeObserver;
    globalThis.Map = nativeMap;
    const emit = (type: string, target: Node = a, isTrusted = true) => {
      const event = new MouseEvent(type, { bubbles: true, composed: true });
      if (isTrusted) trusted.add(event);
      target.dispatchEvent(event);
      return event;
    };
    const capture = () => {
      const event = emit('mouseup');
      const selected = { text: range.toString(), range };
      return { selected, intended: guard.intent(event, selected) };
    };
    const open = async () => {
      const c = capture();
      return { ...c, context: await guard.open(c.selected, { targetLanguage: 'zh-CN' }) };
    };
    const modal = (context: object) => {
      const node = document.createElement('div');
      node.textContent = 'Generated translation';
      document.documentElement.append(node);
      guard.bindModal(context, node);
      return node;
    };
    return {
      host,
      parent,
      a,
      b,
      range,
      selection,
      ledger,
      guard,
      trace,
      emit,
      capture,
      open,
      modal,
      revoked: () => revoked,
      observedTargets,
      strongMaps,
      resolve: (value: unknown) => fetchResolve!(value),
      dispose: () => {
        guard.dispose();
        ledger.revoke();
        host.remove();
        selection.removeAllRanges();
      },
    };
  };
  {
    const f = fixture();
    const c = await f.open();
    check('真实Range冻结正控', c.intended && f.guard.check(c.context));
    f.range.setStart(f.b.firstChild!, 0);
    f.range.setEnd(f.b.firstChild!, 13);
    check('活Range不能转移冻结身份', !f.guard.claim({ text: f.range.toString(), range: f.range }));
    f.dispose();
  }
  for (const kind of ['node', 'ancestor', 'shadow', 'same-value']) {
    const f = fixture(kind === 'shadow');
    const c = await f.open();
    check(kind + '初始有效', f.guard.check(c.context));
    if (kind === 'same-value') f.a.firstChild!.nodeValue = 'Original text';
    else {
      const node = kind === 'node' ? f.a.firstChild! : f.host;
      const parent = node.parentNode!,
        next = node.nextSibling;
      parent.removeChild(node);
      parent.insertBefore(node, next);
    }
    check(kind + 'ABA拒绝', !f.guard.check(c.context));
    f.dispose();
  }
  {
    const f = fixture(false, true);
    const c = await f.open();
    const modal = f.modal(c.context);
    check('跨段落选区插入原html浮层保持', f.guard.check(c.context));
    const old = f.guard.fetch(c.context, {}).then(
      () => false,
      () => true,
    );
    await Promise.resolve();
    f.guard.retire();
    f.resolve('late');
    check('关闭后晚fetch拒绝', await old);
    modal.remove();
    f.dispose();
  }
  {
    const f = fixture();
    const event = f.emit('mouseup', f.a, false);
    const s = { text: f.range.toString(), range: f.range };
    check('合成事件不得建立意图', !f.guard.intent(event, s) && !f.guard.claim(s));
    f.dispose();
  }
  {
    const f = fixture();
    const c = await f.open();
    const modal = f.modal(c.context);
    let notices = 0;
    f.guard.subscribe(() => notices++);
    modal.dispatchEvent(new CustomEvent('lm', { detail: { service: 'bing' } }));
    check('公开事件无私有发布权', notices === 0);
    f.emit('click', modal, false);
    check('模态假click无action权', !f.guard.action(c.context));
    f.emit('click', modal);
    const next = await f.guard.switchService(c.context, 'bing');
    check(
      '服务CAS取消再begin',
      f.trace.join(',') === 'begin:aibrowse-model,commit:bing,cancel,begin:bing',
    );
    check(
      '服务切换保留原栏并退役旧ctx',
      modal.isConnected && !f.guard.check(c.context) && f.guard.check(next),
    );
    modal.remove();
    f.dispose();
  }
  {
    const f = fixture();
    const c = await f.open();
    const modal = f.modal(c.context);
    const wrapper = document.createElement('section');
    document.documentElement.append(wrapper);
    wrapper.append(modal);
    check('模态根移出重插失效', !f.guard.check(c.context));
    wrapper.remove();
    f.dispose();
  }
  {
    const f = fixture();
    const c = await f.open();
    const modal = f.modal(c.context);
    await Promise.resolve();
    const child = document.createElement('span');
    child.textContent = 'Late generated';
    modal.append(child);
    document.body.append(child);
    f.guard.flushGenerated();
    check(
      '异步新增同任务移出仍generated',
      f.ledger.inspectOriginal(child).excluded &&
        f.ledger.inspectOriginal(child.firstChild!).excluded,
    );
    child.remove();
    modal.remove();
    f.dispose();
  }
  {
    const f = fixture();
    const c = await f.open();
    const modal = f.modal(c.context);
    const many = document.createElement('div');
    for (let i = 0; i < 20001; i++) many.append(document.createElement('span'));
    modal.append(many);
    f.guard.flushGenerated();
    let revoked = false;
    try {
      f.ledger.project();
    } catch (error) {
      revoked = String(error).includes('原文投影已撤销');
    }
    check('异步登记预算失败撤销投影', f.revoked() > 0 && revoked && !f.guard.check(c.context));
    modal.remove();
    f.dispose();
  }
  {
    const f = fixture();
    const c = await f.open();
    const modal = document.createElement('div');
    for (let i = 0; i < 20001; i++) modal.append(document.createElement('span'));
    document.documentElement.append(modal);
    let rejected = false;
    try {
      f.guard.bindModal(c.context, modal);
    } catch {
      rejected = true;
    }
    modal.replaceChildren(document.createTextNode('Unmarked generated translation'));
    let revoked = false;
    try {
      f.ledger.project();
    } catch (error) {
      revoked = String(error).includes('原文投影已撤销');
    }
    check('初始登记预算失败拒绝', rejected);
    check('初始登记预算失败撤销投影', f.revoked() > 0 && revoked);
    modal.remove();
    f.dispose();
  }
  {
    const f = fixture(false, false, true),
      removed: Node[] = [];
    for (let i = 0; i < 128; i++) {
      const captured = f.capture();
      const icon = document.createElement('div');
      document.documentElement.append(icon);
      f.guard.bindControl(captured.selected, icon);
      icon.remove();
      removed.push(icon);
      f.guard.claim(captured.selected);
    }
    f.capture();
    check('图标创建未消耗begin预算', f.trace.length === 0);
    check(
      '移除图标不继续持有强根记录',
      removed.every((node) => f.strongMaps.every((map) => !map.has(node))),
    );
    f.dispose();
  }
  return checks;
}
void app
  .whenReady()
  .then(async () => {
    const isolated = session.fromPartition('selection-independent');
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
      'data:text/html,<title>Selection independent DOM oracle</title><body></body>',
    );
    report.platform = await window.webContents.executeJavaScriptInIsolatedWorld(2418, [
      {
        code: `Object.fromEntries(['startContainer','endContainer','startOffset','endOffset','commonAncestorContainer'].map(key=>{for(let proto=Range.prototype;proto;proto=Object.getPrototypeOf(proto)){if(Object.getOwnPropertyDescriptor(proto,key)?.get)return [key,proto.constructor.name]}return [key,null]}))`,
      },
    ]);
    persist();
    report.checks = await window.webContents.executeJavaScriptInIsolatedWorld(2418, [
      {
        code: `(${cases.toString()})((${createClientSelectionGuard.toString()}),(${createSourceProjectionLedger.toString()}))`,
      },
    ]);
    report.completed = true;
    finish();
  })
  .catch(finish);
