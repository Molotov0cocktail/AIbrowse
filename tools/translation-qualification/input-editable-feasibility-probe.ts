import { app, BrowserWindow, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const root = process.env.AIBROWSE_INPUT_EDITABLE_FEASIBILITY_ROOT;
if (!root || !path.isAbsolute(root)) throw Error('缺少富文本可行性原件目录');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
const report = {
  completed: false,
  willQuit: false,
  network: 0,
  cases: [] as unknown[],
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
const timer = setTimeout(() => finish(Error('富文本可行性60秒预算耗尽')), 60000);
app.on('will-quit', () => {
  clearTimeout(timer);
  report.willQuit = true;
  persist();
});
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);

async function cases(functions: Record<string, string>) {
  const window = globalThis.window;
  const results: unknown[] = [],
    ids = new WeakMap<Node, number>();
  let serial = 0;
  const id = (node: Node) => {
    if (!ids.has(node)) ids.set(node, ++serial);
    return ids.get(node)!;
  };
  const forest = (root: Node) => {
    const queue = [root],
      records = [];
    for (let index = 0; index < queue.length; index++) {
      const node = queue[index];
      if (queue.length > 200) throw Error('夹具forest预算耗尽');
      const children = Array.from(node.childNodes);
      queue.push(...children);
      records.push({
        id: id(node),
        type: node.nodeType,
        name: node.nodeName,
        text: node.nodeValue,
        children: children.map(id),
        attributes:
          node instanceof Element
            ? Array.from(node.attributes)
                .map((a) => [a.name, a.value])
                .sort((a, b) => a[0].localeCompare(b[0]))
            : [],
      });
    }
    return records;
  };
  const selection = () => {
    const s = document.getSelection(),
      r = s?.rangeCount ? s.getRangeAt(0) : null;
    return {
      text: s?.toString() ?? '',
      collapsed: s?.isCollapsed ?? true,
      range: r
        ? {
            start: id(r.startContainer),
            startOffset: r.startOffset,
            end: id(r.endContainer),
            endOffset: r.endOffset,
            startConnected: r.startContainer.isConnected,
            endConnected: r.endContainer.isConnected,
          }
        : null,
    };
  };
  const choose = (start: Node, startOffset: number, end: Node = start, endOffset = startOffset) => {
    const range = document.createRange();
    range.setStart(start, startOffset);
    range.setEnd(end, endOffset);
    const selected = document.getSelection()!;
    selected.removeAllRanges();
    selected.addRange(range);
    return range;
  };
  const fixture = (html: string) => {
    const container = document.createElement('section');
    const before = document.createElement('span'),
      editor = document.createElement('div'),
      after = document.createElement('span'),
      other = document.createElement('div');
    before.textContent = 'outside-before';
    after.textContent = 'outside-after';
    other.textContent = 'Outside editor';
    other.contentEditable = editor.contentEditable = 'true';
    editor.innerHTML = html;
    container.append(before, editor, after, other);
    document.body.append(container);
    editor.focus();
    const events: unknown[] = [],
      mutations: unknown[] = [],
      calls: string[] = [];
    let undo: (() => Promise<unknown>) | undefined, translationHook: (() => void) | undefined;
    const record = (records: MutationRecord[]) => {
      for (const r of records) {
        if (mutations.length >= 200) throw Error('夹具mutation预算耗尽');
        mutations.push({
          type: r.type,
          target: id(r.target),
          added: Array.from(r.addedNodes).map(id),
          removed: Array.from(r.removedNodes).map(id),
          oldValue: r.oldValue,
          attribute: r.attributeName,
        });
      }
    };
    const observer = new MutationObserver(record);
    observer.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
      characterDataOldValue: true,
      attributes: true,
      attributeOldValue: true,
    });
    for (const name of ['beforeinput', 'input', 'paste', 'textInput', 'focusin'])
      container.addEventListener(
        name,
        (event) => {
          if (events.length < 150)
            events.push({
              type: event.type,
              trusted: event.isTrusted,
              target: id(event.target as Node),
              active: document.activeElement ? id(document.activeElement) : null,
              inputType: event instanceof InputEvent ? event.inputType : undefined,
              data: event instanceof InputEvent ? event.data : undefined,
              selection: selection(),
            });
        },
        true,
      );
    let listenerHits = 0;
    before.addEventListener('oracle-listener', () => listenerHits++);
    after.addEventListener('oracle-listener', () => listenerHits++);
    const ctx = {
      config: {
        enableInputTranslation: true,
        inputTranslationMode: 'translation',
        inputTargetLanguage: 'en',
      },
      rule: { inputConfig: { enableRangeDeleteContent: true }, enableInputDeepActive: false },
    };
    const ports = {
      I: {
        debug() {},
        error(error: unknown) {
          calls.push('original-error:' + String(error));
        },
      },
      ui: () => false,
      Ag: (doc: Document) => doc.activeElement,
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
      Bme: async () => {
        calls.push('synthetic-provider');
        translationHook?.();
        return { text: 'Translated', targetLang: 'en' };
      },
      fKe: () => true,
      UO: () => calls.push('loading'),
      x2: () => calls.push('write-finished'),
      mu: () => calls.push('close-ui'),
      Kge: ({ onUndo }: { onUndo: () => Promise<unknown> }) => {
        undo = onUndo;
      },
      HO: () => calls.push('bar'),
      VO() {},
      sme() {},
      ca: () => 'fixture',
      Go: () => ({ invalidate() {} }),
      Kt: async () => ctx,
      Lt: () => 'https://fixture.invalid/',
      Ht: async () => ctx.config,
      mn: async () => {},
    };
    const body =
      Object.values(functions).join('\n') +
      '\nlet qo=0,co=false,f1;const Pme=[kme.bind(null,["plain"])];return {Aw,D2,L2,Fn,fw};';
    const original = new Function(...Object.keys(ports), body)(...Object.values(ports)) as {
      Aw(ctx: object, view: Window, text: string, trigger: string): Promise<unknown>;
      D2(
        ctx: object,
        view: Window,
        root: HTMLElement,
        text: string,
        options?: object,
      ): Promise<boolean>;
      L2(options: object): Promise<unknown>;
      Fn(root: HTMLElement): string;
      fw(input: object): boolean;
    };
    const initial = {
      forest: forest(editor),
      text: original.Fn(editor),
      outside: [forest(before), forest(after)],
      other: forest(other),
      selection: selection(),
    };
    return {
      container,
      editor,
      other,
      before,
      after,
      original,
      ctx,
      events,
      mutations,
      calls,
      initial,
      setTranslationHook: (hook: () => void) => {
        translationHook = hook;
      },
      undo: () => undo?.(),
      hasUndo: () => !!undo,
      snapshot: () => {
        record(observer.takeRecords());
        before.dispatchEvent(new Event('oracle-listener'));
        after.dispatchEvent(new Event('oracle-listener'));
        return {
          forest: forest(editor),
          text: original.Fn(editor),
          html: editor.innerHTML,
          outside: [forest(before), forest(after)],
          other: forest(other),
          selection: selection(),
          listenerHits,
        };
      },
      dispose: () => {
        record(observer.takeRecords());
        observer.disconnect();
        container.remove();
        document.getSelection()?.removeAllRanges();
      },
    };
  };
  const run = async (
    name: string,
    html: string,
    action: (f: ReturnType<typeof fixture>) => Promise<Record<string, unknown>>,
  ) => {
    const f = fixture(html);
    try {
      const observation = await action(f),
        after = f.snapshot();
      results.push({
        name,
        collected: true,
        observation,
        initial: f.initial,
        after,
        outsideUnchanged: JSON.stringify(after.outside) === JSON.stringify(f.initial.outside),
        outsideListenersPresent: after.listenerHits >= 2,
        events: f.events,
        mutations: f.mutations,
        calls: f.calls,
      });
    } catch (error) {
      results.push({
        name,
        collected: false,
        error: String(error),
        initial: f.initial,
        after: f.snapshot(),
        events: f.events,
        mutations: f.mutations,
        calls: f.calls,
      });
    } finally {
      f.dispose();
    }
  };
  await run('whole-plain-original-D2', 'Original whole text', async (f) => ({
    algorithmReported: await f.original.D2(f.ctx, window, f.editor, 'Translated'),
    exactExpectedText: f.original.Fn(f.editor) === 'Translated',
  }));
  await run(
    'partial-text-original-Aw',
    '<em>prefix </em><b>original</b><i> suffix</i>',
    async (f) => {
      const prefix = f.editor.firstChild!,
        suffix = f.editor.lastChild!,
        outside = [forest(prefix), forest(suffix)],
        selected = f.editor.children[1].firstChild!;
      choose(selected, 0, selected, selected.textContent!.length);
      const text = document.getSelection()!.toString();
      await f.original.Aw(f.ctx, window, text, 'shortcutKey');
      return {
        selectedText: text,
        exactExpectedText: f.original.Fn(f.editor) === 'prefix Translated suffix',
        selectionOutsideForestUnchanged:
          JSON.stringify(outside) === JSON.stringify([forest(prefix), forest(suffix)]),
      };
    },
  );
  await run(
    'inline-BR-original-Aw',
    '<em>prefix </em><b>first</b><br><i>second</i><u> suffix</u>',
    async (f) => {
      const prefix = f.editor.firstChild!,
        suffix = f.editor.lastChild!,
        outside = [forest(prefix), forest(suffix)];
      choose(f.editor.children[1].firstChild!, 0, f.editor.children[3].firstChild!, 6);
      const text = document.getSelection()!.toString();
      await f.original.Aw(f.ctx, window, text, 'shortcutKey');
      return {
        selectedText: text,
        exactExpectedText: f.original.Fn(f.editor) === 'prefix Translated suffix',
        selectionOutsideForestUnchanged:
          JSON.stringify(outside) === JSON.stringify([forest(prefix), forest(suffix)]),
      };
    },
  );
  await run(
    'rich-original-L2-Undo',
    '<b data-fixture="preserve">First</b><br><i>Second</i>',
    async (f) => {
      const originalNodes = Array.from(f.editor.childNodes);
      let innerListener = 0;
      originalNodes[0].addEventListener('inner-probe', () => innerListener++);
      const before = forest(f.editor);
      await f.original.L2({
        ctx: f.ctx,
        selfWindow: window,
        activeEle: f.editor,
        translateContent: f.initial.text,
        startContent: '',
        targetLang: 'en',
        targetLanguageSource: 'default',
        trigger: 'shortcutKey',
        showTargetLanguageBar: true,
        onWrite: (_text: string, meta: { expectedWrittenText: string }) =>
          f.original.D2(f.ctx, window, f.editor, meta.expectedWrittenText),
      });
      const written = f.snapshot();
      const hasUndo = f.hasUndo();
      await f.undo();
      f.editor.firstChild?.dispatchEvent(new Event('inner-probe'));
      return {
        hasUndo,
        written,
        textRestored: f.original.Fn(f.editor) === f.initial.text,
        exactOriginalForestRestored: JSON.stringify(forest(f.editor)) === JSON.stringify(before),
        originalNodesReattached: originalNodes.every(
          (node) => node.isConnected && f.editor.contains(node),
        ),
        currentFirstNodeKeepsOriginalListener: innerListener === 1,
      };
    },
  );
  await run('native-beforeinput-observation', 'Original whole text', async (f) => {
    let count = 0;
    f.editor.addEventListener('beforeinput', () => {
      count++;
      f.other.focus();
      choose(f.other.firstChild!, 0, f.other.firstChild!, f.other.textContent!.length);
    });
    const algorithmReported = await f.original.D2(f.ctx, window, f.editor, 'Translated');
    return {
      algorithmReported,
      beforeinputCount: count,
      reentryObserved: count > 0,
      boundary: count
        ? '实际beforeinput处理器执行'
        : '此原编辑命令未触发beforeinput；不能声称该重入路径已通过',
    };
  });
  await run('page-paste-beforeinput-selection-reentry', 'Original whole text', async (f) => {
    let beforeCount = 0;
    const initialOther = forest(f.other);
    f.editor.addEventListener('beforeinput', () => {
      beforeCount++;
      f.other.focus();
      choose(f.other.firstChild!, 0, f.other.firstChild!, f.other.textContent!.length);
    });
    f.editor.addEventListener('paste', (event) => {
      event.preventDefault();
      f.editor.dispatchEvent(
        new InputEvent('beforeinput', {
          inputType: 'insertFromPaste',
          data: 'Translated',
          bubbles: true,
          cancelable: true,
        }),
      );
      document.execCommand('insertText', false, 'Translated');
    });
    const algorithmReported = await f.original.D2(f.ctx, window, f.editor, 'Translated');
    return {
      algorithmReported,
      beforeCount,
      targetRootHasExpectedText: f.original.Fn(f.editor) === 'Translated',
      otherEditorUnchanged: JSON.stringify(initialOther) === JSON.stringify(forest(f.other)),
      syntheticPageBeforeinput: true,
    };
  });
  await run('partial-paste-then-original-fallback', 'Original whole text', async (f) => {
    const stages: unknown[] = [];
    f.editor.addEventListener('paste', (event) => {
      event.preventDefault();
      document.execCommand('insertText', false, 'Part');
      stages.push(f.snapshot());
    });
    const algorithmReported = await f.original.D2(f.ctx, window, f.editor, 'Translated');
    return {
      algorithmReported,
      stages,
      exactExpectedText: f.original.Fn(f.editor) === 'Translated',
      partialThenFallbackDetected:
        stages.length === 1 &&
        f.original.Fn(f.editor).includes('Part') &&
        f.original.Fn(f.editor).includes('Translated'),
    };
  });
  await run(
    'midflight-outside-forest-change-original-Aw',
    '<em>prefix </em><b>original</b><i> suffix</i>',
    async (f) => {
      const prefix = f.editor.firstChild!,
        oldPrefix = forest(prefix),
        text = f.editor.children[1].firstChild!;
      choose(text, 0, text, text.textContent!.length);
      f.setTranslationHook(() => {
        prefix.textContent = 'Changed prefix ';
      });
      await f.original.Aw(f.ctx, window, document.getSelection()!.toString(), 'shortcutKey');
      return {
        changeDetectedByFrozenForest: JSON.stringify(oldPrefix) !== JSON.stringify(forest(prefix)),
        originalContinuedWriting: f.original.Fn(f.editor).includes('Translated'),
        finalText: f.original.Fn(f.editor),
      };
    },
  );
  return results;
}

void app
  .whenReady()
  .then(async () => {
    const original = JSON.parse(fs.readFileSync(path.join(root, 'original.json'), 'utf8')) as {
      sourceSha256: string;
      functions: Record<string, string>;
    };
    if (
      original.sourceSha256 !== '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e'
    )
      throw Error('实际原函数身份不符');
    const isolated = session.fromPartition('input-editable-feasibility');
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
      'data:text/html,<title>Editable original feasibility</title><body></body>',
    );
    report.cases = await window.webContents.executeJavaScriptInIsolatedWorld(2418, [
      { code: `(${cases.toString()})(${JSON.stringify(original.functions)})` },
    ]);
    report.completed = true;
    finish();
  })
  .catch(finish);
