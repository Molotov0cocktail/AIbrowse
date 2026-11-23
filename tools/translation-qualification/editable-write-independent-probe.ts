import { app, BrowserWindow, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createClientEditableGuard } from '../../src/main/translation/client-editable-guard';

const directory = process.env.AIBROWSE_EDITABLE_WRITE_INDEPENDENT_ROOT;
if (!directory) throw Error('缺少独立写回验证目录');
app.setPath('userData', path.join(directory, 'profile'));
app.setPath('sessionData', path.join(directory, 'session'));
const report = {
  completed: false,
  willQuit: false,
  network: 0,
  checks: {} as Record<string, boolean>,
  observations: {} as Record<string, unknown>,
  error: undefined as string | undefined,
};
let host: BrowserWindow | undefined;
const persist = () =>
  fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify(report, null, 2));
function finish(error?: unknown) {
  if (error) report.error = String(error);
  persist();
  host?.destroy();
  app.quit();
}
const timer = setTimeout(() => finish(Error('独立写回验证60秒预算耗尽')), 60000);
app.on('will-quit', () => {
  clearTimeout(timer);
  report.willQuit = true;
  persist();
});
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);

async function cases(factory: typeof createClientEditableGuard) {
  const emit = (name: string, ok: boolean, observation: unknown = null) =>
    console.info('AIBROWSE_WRITE_REVIEW:' + JSON.stringify({ name, ok, observation }));
  const select = (node: Node, start = 0, end = node.childNodes.length) => {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
  };
  function fixture(shadow = false) {
    const container = document.createElement('section');
    document.body.append(container);
    const scope = shadow ? container.attachShadow({ mode: 'open' }) : container;
    const root = document.createElement('div');
    root.contentEditable = 'true';
    root.innerHTML = '<b data-state="source">Original</b>';
    scope.append(root);
    root.focus();
    select(root);
    const trusted = new WeakSet<Event>(),
      cancels: object[] = [];
    let active = true,
      marked = 0,
      marksBeforeWrite = true,
      pendingFetch: (() => void) | undefined;
    let lifeDispose: (() => void) | undefined;
    const guard = factory({
      document,
      life: {
        isActive: () => active,
        own: (dispose) => {
          lifeDispose = dispose;
        },
      },
      isTrustedInput: (event) => trusted.has(event as Event),
      markEditing: (node) => {
        marksBeforeWrite &&= node === root && root.textContent === 'Original';
        marked++;
      },
      transport: {
        begin: async (input) => ({
          ...input,
          generation: 1,
          service: 'bing',
          targetLanguages: ['en', 'ja'],
        }),
        fetch: async () => {
          await new Promise<void>((resolve) => {
            pendingFetch = resolve;
          });
          return [];
        },
        cancel: async (input) => {
          cancels.push(input);
          return true;
        },
      },
    });
    function begin(isTrusted = true) {
      let owner: object | undefined;
      const event = new KeyboardEvent('keyup', { key: 'i', bubbles: true, composed: true });
      if (isTrusted) trusted.add(event);
      root.addEventListener(
        'keyup',
        (actual) => {
          owner = guard.begin(actual, {}, root)?.ctx;
        },
        { once: true },
      );
      root.dispatchEvent(event);
      return owner;
    }
    const write = (owner: object, text = 'Translated', mode: 'whole' | 'selection' = 'whole') => {
      try {
        return guard.writeEditable(owner, root, text, mode);
      } catch {
        return false;
      }
    };
    const undo = (owner: object) => {
      try {
        return guard.undoEditable(owner, root);
      } catch {
        return false;
      }
    };
    return {
      root,
      guard,
      begin,
      write,
      undo,
      trusted,
      cancels,
      markState: () => ({ marked, marksBeforeWrite }),
      finishFetch: () => pendingFetch!(),
      retire: () => {
        active = false;
        lifeDispose!();
      },
      dispose: () => {
        guard.dispose();
        container.remove();
      },
    };
  }
  {
    const f = fixture(),
      node = f.root.firstChild!,
      owner = f.begin()!;
    const wrote = f.write(owner),
      restored = f.undo(owner);
    emit(
      '原节点Undo及mark先于提交',
      wrote && restored && f.root.firstChild === node && f.markState().marked === 2,
    );
    f.dispose();
  }
  {
    const f = fixture();
    emit('合成事件无票据', f.begin(false) === undefined);
    f.dispose();
  }
  for (const change of [
    'beforeinput-node-aba',
    'beforeinput-attribute-aba',
    'beforeinput-input',
    'beforeinput-retire',
    'focus-aba',
  ]) {
    const f = fixture(),
      node = f.root.firstChild!,
      owner = f.begin()!;
    const focusEvents: { type: string; activeRoot: boolean; atWindow: boolean }[] = [];
    const recordFocus = (event: Event) =>
      focusEvents.push({
        type: event.type,
        activeRoot: document.activeElement === f.root,
        atWindow: event.currentTarget === window,
      });
    if (change === 'focus-aba')
      for (const name of ['focusout', 'focusin', 'blur', 'focus']) {
        window.addEventListener(name, recordFocus, true);
        f.root.addEventListener(name, recordFocus, true);
      }
    let afterBlur: string | undefined,
      afterRefocus: string | undefined,
      beforeValid: boolean | undefined,
      afterValid: boolean | undefined;
    const documentFocused = document.hasFocus();
    f.root.addEventListener(
      'beforeinput',
      () => {
        if (change === 'beforeinput-node-aba') {
          node.remove();
          f.root.append(node);
        }
        if (change === 'beforeinput-attribute-aba') {
          f.root.setAttribute('data-a', 'x');
          f.root.removeAttribute('data-a');
        }
        if (change === 'beforeinput-input')
          f.root.dispatchEvent(new InputEvent('input', { bubbles: true }));
        if (change === 'beforeinput-retire') f.retire();
        if (change === 'focus-aba') {
          beforeValid = f.guard.check(owner);
          f.root.blur();
          afterBlur = document.activeElement?.tagName;
          f.root.focus();
          afterRefocus = document.activeElement?.tagName;
          select(f.root);
          afterValid = f.guard.check(owner);
        }
      },
      { once: true },
    );
    const wrote = f.write(owner);
    emit(
      change + '拒绝零写',
      !wrote &&
        f.root.firstChild === node &&
        f.root.textContent === 'Original' &&
        (change !== 'focus-aba' ||
          (documentFocused &&
            focusEvents.some((event) => event.type === 'focusout') &&
            focusEvents.some((event) => event.type === 'focusin'))),
      change === 'focus-aba'
        ? {
            beforeValid,
            documentFocused,
            afterValid,
            afterBlur,
            afterRefocus,
            focusEvents,
            wrote,
            text: f.root.textContent,
          }
        : null,
    );
    if (change === 'focus-aba')
      for (const name of ['focusout', 'focusin', 'blur', 'focus'])
        window.removeEventListener(name, recordFocus, true);
    f.dispose();
  }
  for (const change of ['detached-attribute-aba', 'detached-text-aba', 'detached-child-aba']) {
    const f = fixture(),
      old = f.root.firstChild! as Element,
      owner = f.begin()!;
    f.write(owner);
    if (change === 'detached-attribute-aba') {
      old.setAttribute('data-state', 'changed');
      old.setAttribute('data-state', 'source');
    }
    if (change === 'detached-text-aba') {
      old.firstChild!.nodeValue = 'Changed';
      old.firstChild!.nodeValue = 'Original';
    }
    if (change === 'detached-child-aba') {
      const text = old.firstChild!;
      old.removeChild(text);
      old.append(text);
    }
    emit(change + '拒绝Undo', !f.undo(owner) && f.root.textContent === 'Translated');
    f.dispose();
  }
  {
    const f = fixture(),
      owner = f.begin()!;
    await f.guard.prepare(owner, 'en');
    const pending = f.guard.fetch(owner, {}).then(
      () => false,
      () => true,
    );
    await Promise.resolve();
    f.retire();
    f.finishFetch();
    emit(
      '退役后晚fetch拒绝且幂等撤销',
      (await pending) && !f.write(owner) && f.cancels.length === 1,
    );
    f.guard.dispose();
    emit('重复dispose不重复取消', f.cancels.length === 1);
    f.dispose();
  }
  {
    const f = fixture(true),
      owner = f.begin()!;
    f.root.dispatchEvent(new Event('beforeinput', { bubbles: true, composed: false }));
    emit('openShadow非composed事件拒绝', !f.write(owner) && f.root.textContent === 'Original');
    f.dispose();
  }
  {
    const f = fixture(),
      owner = f.begin()!,
      old = f.root.firstChild;
    emit(
      '超字符预算写前拒绝',
      !f.write(owner, 'x'.repeat(100001)) &&
        f.root.firstChild === old &&
        f.markState().marked === 0,
    );
    f.dispose();
  }
  {
    const f = fixture(),
      text = f.root.firstChild!.firstChild!;
    text.nodeValue = 'a'.repeat(90000);
    select(text, 0, 1);
    const owner = f.begin()!,
      success = f.write(owner, 'x'.repeat(20000), 'selection');
    emit(
      '预测总字符超预算必须零写拒绝',
      !success &&
        text.nodeValue === 'a'.repeat(90000) &&
        f.root.childNodes.length === 1 &&
        f.markState().marked === 0,
      { success, length: f.root.textContent?.length, marked: f.markState().marked },
    );
    f.dispose();
  }
  {
    const f = fixture(),
      owner = f.begin()!,
      value = '\n'.repeat(9990);
    const first = f.write(owner, value),
      second = f.write(owner, value),
      children = Array.from(f.root.childNodes),
      beforeMarks = f.markState().marked;
    const third = f.write(owner, value);
    emit(
      '累计观察超预算必须零写拒绝',
      first &&
        second &&
        !third &&
        f.root.childNodes.length === children.length &&
        children.every((node, index) => f.root.childNodes[index] === node) &&
        f.markState().marked === beforeMarks,
      {
        first,
        second,
        third,
        beforeMarks,
        afterMarks: f.markState().marked,
        children: children.length,
      },
    );
    f.dispose();
  }
  {
    const f = fixture(),
      owner = f.begin()!,
      old = f.root.firstChild;
    const success = f.write(owner, '\n'.repeat(10000));
    emit(
      '预测节点超预算必须零写拒绝',
      !success && f.root.firstChild === old && f.root.textContent === 'Original',
      {
        success,
        childCount: f.root.childNodes.length,
        originalRetained: f.root.firstChild === old,
        marked: f.markState().marked,
      },
    );
    f.dispose();
  }
  {
    const f = fixture(),
      owner = f.begin()!;
    f.root.addEventListener(
      'input',
      () => {
        f.root.textContent = 'User after write';
      },
      { once: true },
    );
    const success = f.write(owner);
    emit(
      '后置重入保留用户修改且拒Undo',
      !success && !f.undo(owner) && f.root.textContent === 'User after write',
    );
    f.dispose();
  }
  {
    const f = fixture(),
      owner = f.begin()!;
    f.write(owner);
    f.root.addEventListener(
      'beforeinput',
      () => {
        f.root.textContent = 'User before undo';
      },
      { once: true },
    );
    emit('Undo前重入不得覆盖用户', !f.undo(owner) && f.root.textContent === 'User before undo');
    f.dispose();
  }
}
void app
  .whenReady()
  .then(async () => {
    const isolated = session.fromPartition('editable-write-independent');
    isolated.webRequest.onBeforeRequest((details, callback) => {
      const allowed = details.url.startsWith('data:');
      if (!allowed) report.network++;
      callback({ cancel: !allowed });
    });
    host = new BrowserWindow({
      show: false,
      webPreferences: {
        session: isolated,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    host.webContents.on('console-message', (details) => {
      if (!details.message.startsWith('AIBROWSE_WRITE_REVIEW:')) return;
      const item = JSON.parse(details.message.slice('AIBROWSE_WRITE_REVIEW:'.length)) as {
        name: string;
        ok: boolean;
        observation: unknown;
      };
      report.checks[item.name] = item.ok;
      if (item.observation !== null) report.observations[item.name] = item.observation;
      persist();
    });
    await host.loadURL('data:text/html,<body></body>');
    host.show();
    host.focus();
    host.webContents.focus();
    for (let attempt = 0; attempt < 20; attempt++) {
      if (await host.webContents.executeJavaScript('document.hasFocus()')) break;
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }
    await host.webContents.executeJavaScriptInIsolatedWorld(2419, [
      { code: `(${cases.toString()})((${createClientEditableGuard.toString()}))` },
    ]);
    report.completed = true;
    finish();
  })
  .catch(finish);
