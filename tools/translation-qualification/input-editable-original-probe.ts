import { app, BrowserWindow, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createClientEditableGuard } from '../../src/main/translation/client-editable-guard';
import { createClientInputGuard } from '../../src/main/translation/client-input-guard';

const root = process.env.AIBROWSE_INPUT_EDITABLE_ORIGINAL_ROOT;
if (!root) throw Error('缺少CE原函数验证目录');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
const report = {
  completed: false,
  willQuit: false,
  network: 0,
  checks: {} as Record<string, boolean>,
  error: undefined as string | undefined,
};
let host: BrowserWindow | undefined;
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2));
const finish = (error?: unknown) => {
  if (error) report.error = String(error);
  persist();
  host?.destroy();
  app.quit();
};
const timer = setTimeout(() => finish(Error('CE原函数60秒预算耗尽')), 60000);
app.on('will-quit', () => {
  clearTimeout(timer);
  report.willQuit = true;
  persist();
});
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);

async function cases(
  editableFactory: typeof createClientEditableGuard,
  inputFactory: typeof createClientInputGuard,
  functions: Record<string, string>,
) {
  const window = globalThis.window,
    checks: Record<string, boolean> = {};
  const test = (name: string, ok: boolean) => {
    checks[name] = ok;
    console.info('AIBROWSE_CE_CHECK:' + JSON.stringify({ name, ok }));
  };
  const select = (node: Node, start = 0, end = node.textContent!.length) => {
    const r = document.createRange();
    r.setStart(node, start);
    r.setEnd(node, end);
    const s = document.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
  };
  const fixture = (html: string, mode = 'translation', shadow = false) => {
    const container = document.createElement('section');
    document.body.append(container);
    const parent = shadow ? container.attachShadow({ mode: 'open' }) : container;
    const root = document.createElement('div');
    root.contentEditable = 'true';
    root.innerHTML = html;
    parent.append(root);
    root.focus();
    select(root, 0, root.childNodes.length);
    const trusted = new WeakSet<Event>();
    let marked = 0,
      failMark = false,
      gen = 0,
      translateHook: (() => void) | undefined,
      translated = 'Translated',
      uiOwner: object | undefined,
      undo: ((owner: object) => Promise<unknown>) | undefined,
      retarget: ((target: string, owner: object) => Promise<unknown>) | undefined;
    const controls = document.createElement('div'),
      undoButton = document.createElement('button'),
      targetButton = document.createElement('button');
    controls.append(undoButton, targetButton);
    document.body.append(controls);
    const transport = {
      begin: async (input: { operationId: string; requestedTargetLanguage: string }) => ({
        operationId: input.operationId,
        generation: ++gen,
        service: 'bing',
        targetLanguages: [input.requestedTargetLanguage, 'en'],
      }),
      fetch: async () => [],
      cancel: async () => true,
      commitTarget: async (input: {
        operationId: string;
        generation: number;
        targetLanguage: string;
      }) => ({ ...input, baseRevision: 1, previousRevision: 1, revision: 2 }),
    };
    const editable = editableFactory({
      document,
      life: { isActive: () => true },
      isTrustedInput: (e) => trusted.has(e as Event),
      transport,
      markEditing: () => {
        marked++;
        if (failMark) throw Error('mark failure');
      },
    });
    const guard = inputFactory({
      document,
      life: { isActive: () => true },
      isTrustedInput: (e) => trusted.has(e as Event),
      transport,
      editable,
    });
    const config = {
      config: {
        enableInputTranslation: true,
        inputTranslationMode: mode,
        inputTargetLanguage: 'en',
        translationPosition: 'after',
      },
      rule: { inputConfig: { enableRangeDeleteContent: true }, enableInputDeepActive: shadow },
    };
    const start = () => {
      let ctx: object | undefined;
      root.addEventListener(
        'keyup',
        (event) => {
          const token = guard.begin(event, config, root);
          if (token && token.kind === 'editable') ctx = token.ctx;
        },
        { once: true },
      );
      const event = new KeyboardEvent('keyup', { key: 'i', bubbles: true, composed: true });
      trusted.add(event);
      root.dispatchEvent(event);
      if (!ctx) throw Error('CE begin失败');
      return ctx;
    };
    const click = async (
      button: HTMLButtonElement,
      action: (owner: object) => Promise<unknown>,
    ) => {
      let pending: Promise<unknown> | undefined;
      button.addEventListener(
        'click',
        (event) => {
          const owner = guard.control(event, uiOwner!);
          if (owner) pending = action(owner);
        },
        { once: true },
      );
      const down = new PointerEvent('pointerdown', { bubbles: true, composed: true });
      trusted.add(down);
      button.dispatchEvent(down);
      button.focus();
      const event = new MouseEvent('click', { bubbles: true, composed: true });
      trusted.add(event);
      button.dispatchEvent(event);
      if (!pending)
        throw Error(
          'CE control失败 after=' +
            Object.keys(checks).at(-1) +
            ' focus=' +
            (document.activeElement?.tagName ?? 'null') +
            ' selection=' +
            document.getSelection()?.anchorOffset +
            '/' +
            document.getSelection()?.focusOffset +
            ' html=' +
            root.innerHTML,
        );
      return pending;
    };
    const ports = {
      __aibrowseInput: guard,
      I: { debug() {}, error() {} },
      ui: () => false,
      Ag: () => root,
      yr: () => false,
      Na: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      eB: () => ({}),
      E2: async () => true,
      Yp() {},
      tB: async ({ text }: { text: string }) => ({
        code: 'en',
        startContent: '',
        endContent: text,
        source: 'default',
      }),
      Bme: async (input: { targetLang: string }) => {
        await guard.prepare(input, input.targetLang);
        translateHook?.();
        return {
          text: input.targetLang === 'ja' ? 'Second result' : translated,
          targetLang: input.targetLang,
        };
      },
      fKe: () => true,
      UO() {},
      x2() {},
      mu() {},
      Kge: ({ onUndo }: { onUndo: typeof undo }) => {
        undo = onUndo;
      },
      HO: ({
        ctx,
        onTargetLanguageChange,
      }: {
        ctx: object;
        onTargetLanguageChange: typeof retarget;
      }) => {
        uiOwner = ctx;
        retarget = onTargetLanguageChange;
        guard.bindBar(ctx, controls, [undoButton, targetButton]);
      },
      VO() {},
      sme() {},
      ia() {},
      ca: () => '',
      Go: () => ({ invalidate() {} }),
      Kt: async () => config,
      Lt: () => '',
      Ht: async () => config.config,
      mn: async () => {},
    };
    const original = new Function(
      ...Object.keys(ports),
      Object.values(functions).join('\n') +
        '\nlet qo=0,co=false,f1;const Pme=[kme.bind(null,["plain"])];return {Aw,D2,L2,Mme,Fn};',
    )(...Object.values(ports)) as {
      Aw(ctx: object, window: Window, text: string, trigger: string): Promise<unknown>;
      D2(
        ctx: object,
        window: Window,
        root: HTMLElement,
        text: string,
        opts?: object,
      ): Promise<boolean>;
      L2(input: object): Promise<unknown>;
      Fn(root: HTMLElement): string;
      Mme(config: object, text: string, root: HTMLElement, opts?: object): { text: string };
    };
    const whole = async () => {
      const ctx = start();
      await original.L2({
        ctx,
        selfWindow: window,
        activeEle: root,
        translateContent: original.Fn(root),
        startContent: '',
        targetLang: 'en',
        targetLanguageSource: 'default',
        trigger: 'shortcutKey',
        showTargetLanguageBar: true,
        onWrite: (_text: string, meta: { expectedWrittenText: string; inputOwner: object }) =>
          original.D2(meta.inputOwner, window, root, meta.expectedWrittenText),
      });
      return ctx;
    };
    return {
      root,
      guard,
      original,
      start,
      whole,
      marked: () => marked,
      setMarkFailure: () => {
        failMark = true;
      },
      setTranslationHook: (hook: () => void) => {
        translateHook = hook;
      },
      setTranslation: (text: string) => {
        translated = text;
      },
      bind(owner: object) {
        uiOwner = owner;
        guard.remember(owner);
        guard.bindBar(owner, controls, [undoButton, targetButton]);
      },
      directRetarget: () =>
        click(targetButton, async (owner) => {
          await guard.prepare(owner, 'ja');
          return guard.writeEditable(owner, root, 'Second result', 'whole');
        }),
      directUndo: () => click(undoButton, async (owner) => guard.undoEditable(owner, root)),
      undo: () => click(undoButton, (owner) => undo!(owner)),
      retarget: () => click(targetButton, (owner) => retarget!('ja', owner)),
      dispose: () => {
        guard.dispose();
        container.remove();
        controls.remove();
        document.getSelection()?.removeAllRanges();
      },
    };
  };
  for (const mode of ['translation', 'dual']) {
    const f = fixture('Original', mode);
    await f.whole();
    test(
      mode + '整框',
      f.original.Fn(f.root) === (mode === 'dual' ? 'Original\nTranslated' : 'Translated'),
    );
    test(mode + '先标UI来源', f.marked() === 1);
    f.dispose();
  }
  {
    const f = fixture('<em>prefix </em><b>original</b><i> suffix</i>'),
      prefix = f.root.firstChild!,
      suffix = f.root.lastChild!,
      text = f.root.children[1].firstChild!;
    const prefixText = prefix.firstChild;
    select(text);
    const ctx = f.start();
    await f.original.Aw(ctx, window, document.getSelection()!.toString(), 'shortcutKey');
    test('局部Text精确文本', f.root.textContent === 'prefix Translated suffix');
    test(
      '局部外侧节点和空白保持',
      f.root.firstChild === prefix &&
        f.root.lastChild === suffix &&
        prefix.firstChild === prefixText &&
        suffix.textContent === ' suffix',
    );
    f.dispose();
  }
  {
    const f = fixture('<em>prefix </em><b>first</b><br><i>second</i><u> suffix</u>'),
      prefix = f.root.firstChild!,
      suffix = f.root.lastChild!;
    const r = document.createRange();
    r.setStart(f.root.children[1].firstChild!, 0);
    r.setEnd(f.root.children[3].firstChild!, 6);
    const s = document.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
    const ctx = f.start();
    await f.original.Aw(ctx, window, s.toString(), 'shortcutKey');
    test('inlineBR选区写回', f.root.textContent === 'prefix Translated suffix');
    test(
      'inlineBR外侧节点保持',
      f.root.firstChild === prefix &&
        f.root.lastChild === suffix &&
        prefix.textContent === 'prefix ' &&
        suffix.textContent === ' suffix',
    );
    f.dispose();
  }
  {
    const f = fixture('<b data-original="yes">First</b><br><i>Second</i>'),
      nodes = Array.from(f.root.childNodes);
    let hits = 0;
    nodes[0].addEventListener('probe', () => hits++);
    await f.whole();
    await f.undo();
    nodes[0].dispatchEvent(new Event('probe'));
    test(
      '结构Undo原节点顺序恢复',
      Array.from(f.root.childNodes).every((node, i) => node === nodes[i]) &&
        f.root.childNodes.length === nodes.length,
    );
    test(
      '结构Undo监听器保持',
      hits === 1 && f.root.innerHTML === '<b data-original="yes">First</b><br><i>Second</i>',
    );
    await f.retarget();
    test('Undo后原栏可再次目标翻译', f.root.textContent === 'Second result');
    f.dispose();
  }
  {
    const f = fixture('Original');
    await f.whole();
    await f.retarget();
    test('retarget精确替换不追加', f.root.textContent === 'Second result');
    await f.undo();
    test('retarget后Undo恢复首原文', f.root.textContent === 'Original');
    f.dispose();
  }
  for (const change of ['beforeinput', 'focus', 'input', 'same-value', 'mark-failure']) {
    const f = fixture('<b>Original</b>'),
      old = f.root.innerHTML;
    let rejected = false;
    if (change === 'beforeinput')
      f.root.addEventListener(
        'beforeinput',
        () => {
          select(f.root, 0, 0);
        },
        { once: true },
      );
    if (change === 'input')
      f.root.addEventListener(
        'input',
        () => {
          f.root.textContent = 'User edit';
        },
        { once: true },
      );
    if (change === 'mark-failure') f.setMarkFailure();
    if (change === 'same-value')
      f.setTranslationHook(() => {
        f.root.firstChild!.firstChild!.nodeValue = 'Original';
      });
    if (change === 'focus')
      f.setTranslationHook(() => {
        f.root.blur();
      });
    try {
      await f.whole();
    } catch {
      rejected = true;
    }
    if (change === 'input') test('后input重入不回滚用户', f.root.textContent === 'User edit');
    else
      test(
        change + '拒绝旧写',
        f.root.innerHTML === old && (rejected || f.root.textContent === 'Original'),
      );
    f.dispose();
  }
  {
    const f = fixture('<b>Original</b>'),
      old = f.root.firstChild!;
    await f.whole();
    old.firstChild!.nodeValue = 'Tampered';
    let failed = false;
    try {
      await f.undo();
    } catch {
      failed = true;
    }
    test('离树旧节点变化拒Undo', failed && f.root.textContent === 'Translated');
    f.dispose();
  }
  {
    const f = fixture('Original', 'translation', true);
    await f.whole();
    test('openShadow整框', f.root.textContent === 'Translated');
    f.dispose();
  }
  {
    const f = fixture('left original right'),
      text = f.root.firstChild!;
    select(text, 5, 13);
    const ctx = f.start();
    await f.original.Aw(ctx, window, document.getSelection()!.toString(), 'shortcutKey');
    test(
      '单Text边界拆分原前缀保留',
      f.root.firstChild === text &&
        text.nodeValue === 'left ' &&
        f.root.textContent === 'left Translated right',
    );
    f.bind(ctx);
    await f.directRetarget();
    test('局部retarget只替换私有已写范围', f.root.textContent === 'left Second result right');
    await f.directUndo();
    test(
      '局部Undo恢复同一边界Text',
      f.root.childNodes.length === 1 &&
        f.root.firstChild === text &&
        text.nodeValue === 'left original right',
    );
    f.dispose();
  }
  for (const mode of ['translation', 'dual']) {
    const f = fixture('<p>First</p><p>Second</p>', mode),
      old = Array.from(f.root.childNodes);
    const source = f.original.Fn(f.root);
    f.setTranslation('Line1\nLine2');
    const ctx = await f.whole();
    const expected = mode === 'dual' ? source + '\nLine1\nLine2' : 'Line1\nLine2';
    test(mode + '段落多行精确文本', f.original.Fn(f.root) === expected);
    // Original L2 hides its target/Undo bar in dual mode; the direct receipt control is a port.
    if (mode === 'dual') {
      f.bind(ctx);
      await f.directUndo();
    } else await f.undo();
    test(
      mode + '段落多行结构Undo',
      f.root.childNodes.length === 2 && old.every((n, i) => f.root.childNodes[i] === n),
    );
    f.dispose();
  }
  {
    const f = fixture('<p>left first</p><p>second right</p>'),
      first = f.root.firstChild!,
      second = f.root.lastChild!;
    const r = document.createRange();
    r.setStart(first.firstChild!, 5);
    r.setEnd(second.firstChild!, 6);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(r);
    const ctx = f.start();
    await f.original.Aw(ctx, window, document.getSelection()!.toString(), 'shortcutKey');
    test(
      '跨段落局部外侧字符节点保持',
      f.root.firstChild === first &&
        f.root.lastChild === second &&
        first.textContent === 'left ' &&
        second.textContent === ' right' &&
        f.root.textContent === 'left Translated right',
    );
    f.dispose();
  }
  for (const html of [
    '<span contenteditable="false">Island</span>',
    '<span contenteditable="FALSE">Island</span>',
    '<custom-editor>Custom</custom-editor>',
    '<span is="special-editor">Custom</span>',
  ]) {
    const f = fixture(html);
    let rejected = false;
    try {
      f.start();
    } catch {
      rejected = true;
    }
    test('拒绝不合格结构' + html, rejected && f.root.innerHTML === html);
    f.dispose();
  }
  for (const kind of [
    'attribute',
    'ancestor',
    'node',
    'cancel',
    'shadow-ime',
    'outside-attribute',
  ]) {
    const shadow = kind === 'shadow-ime',
      f = fixture('<b>Original</b>', 'translation', shadow),
      old = f.root.innerHTML;
    if (kind === 'cancel')
      f.root.addEventListener('beforeinput', (e) => e.preventDefault(), { once: true });
    else
      f.setTranslationHook(() => {
        if (kind === 'attribute') {
          f.root.setAttribute('data-x', 'x');
          f.root.removeAttribute('data-x');
        }
        if (kind === 'ancestor') {
          const p = f.root.parentNode!,
            next = f.root.nextSibling;
          f.root.remove();
          p.insertBefore(f.root, next);
          f.root.focus();
        }
        if (kind === 'node') {
          const n = f.root.firstChild!;
          n.remove();
          f.root.append(n);
        }
        if (kind === 'shadow-ime')
          f.root.dispatchEvent(
            new CompositionEvent('compositionstart', { bubbles: true, composed: false }),
          );
        if (kind === 'outside-attribute')
          f.root.firstElementChild!.setAttribute('class', 'page-change');
      });
    try {
      await f.whole();
    } catch {
      /* The captured state has been revoked. */
    }
    test(
      kind + '写前拒绝',
      f.root.textContent === 'Original' &&
        (kind === 'outside-attribute' || f.root.innerHTML === old),
    );
    f.dispose();
  }
  {
    const f = fixture('Original');
    await f.whole();
    f.root.addEventListener('beforeinput', () => select(f.root, 0, 0), { once: true });
    try {
      await f.retarget();
    } catch {
      /* A stale control must not write. */
    }
    test('控件复焦后beforeinput改选区拒写', f.root.textContent === 'Translated');
    f.dispose();
  }
  {
    const f = fixture('Original', 'translation', true);
    f.setTranslationHook(() =>
      f.root.dispatchEvent(new Event('input', { bubbles: true, composed: false })),
    );
    try {
      await f.whole();
    } catch {
      /* Non-composed edits are still user-state changes. */
    }
    test('shadow非composed输入撤票', f.root.textContent === 'Original');
    f.dispose();
  }
  return checks;
}
void app
  .whenReady()
  .then(async () => {
    const data = JSON.parse(fs.readFileSync(path.join(root, 'original.json'), 'utf8')) as {
      functions: Record<string, string>;
    };
    const isolated = session.fromPartition('input-editable-original');
    isolated.webRequest.onBeforeRequest((details, callback) => {
      const allow = details.url.startsWith('data:');
      if (!allow) report.network++;
      callback({ cancel: !allow });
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
      if (!details.message.startsWith('AIBROWSE_CE_CHECK:')) return;
      const check = JSON.parse(details.message.slice('AIBROWSE_CE_CHECK:'.length)) as {
        name: string;
        ok: boolean;
      };
      if (typeof check.name !== 'string' || typeof check.ok !== 'boolean') return;
      report.checks[check.name] = check.ok;
      persist();
    });
    await host.loadURL('data:text/html,<title>Guarded editable original</title><body></body>');
    report.checks = await host.webContents.executeJavaScriptInIsolatedWorld(2418, [
      {
        code: `(${cases.toString()})((${createClientEditableGuard.toString()}),(${createClientInputGuard.toString()}),${JSON.stringify(data.functions)})`,
      },
    ]);
    report.completed = true;
    finish();
  })
  .catch(finish);
