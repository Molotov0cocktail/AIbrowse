import { app, BrowserWindow, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { createSourceProjectionLedger } from '../../src/main/translation/source-projection';
import { createSourceStructureLedger } from '../../src/main/translation/source-projection-structure';
import { createClientHoverGuard } from '../../src/main/translation/client-hover-guard';
import { patchClientInput } from '../../src/main/translation/client-input-patch';
import { patchClientHover } from '../../src/main/translation/client-hover-patch';

const root = process.env.AIBROWSE_HOVER_INDEPENDENT_ROOT;
if (!root || !path.isAbsolute(root)) throw Error('缺少独立悬停审核目录');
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
const timer = setTimeout(() => finish(Error('独立审核60秒预算耗尽')), 60000);
app.on('will-quit', () => {
  clearTimeout(timer);
  report.willQuit = true;
  persist();
});
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);

async function cases(
  ledgerFactory: typeof createSourceProjectionLedger,
  structureFactory: typeof createSourceStructureLedger,
  guardFactory: typeof createClientHoverGuard,
  originals: string,
) {
  const window = globalThis.window;
  const checks: Record<string, boolean> = {};
  const check = (name: string, result: boolean) => {
    checks[name] = result;
  };
  const fixture = () => {
    const container = document.createElement('section');
    container.innerHTML = '<p>First original paragraph.</p><p>Second original paragraph.</p>';
    document.body.append(container);
    const paragraphs = Array.from(container.children).map((element) => ({
      rootNodes: [element.firstChild!],
      flatNodes: [element.firstChild!],
      commonAncestorContainer: element,
      text: element.textContent!,
    }));
    const ledger = ledgerFactory(document),
      structure = structureFactory(document, ledger.inspectOriginal);
    const trusted = new WeakSet<Event>();
    let grantCount = 0;
    const guard = guardFactory({
      document,
      life: { isActive: () => true },
      isTrustedInput: (e) => trusted.has(e as Event),
      inspectOriginal: ledger.inspectOriginal,
      ownsRenderedText: ledger.ownsRenderedText,
      inspectDetachedOriginal: structure.inspectDetachedOriginal,
      transport: {
        begin: async (input) => {
          grantCount++;
          return {
            operationId: input.operationId,
            generation: grantCount,
            service: 'aibrowse-model',
            targetLanguages: ['zh-CN'],
          };
        },
        fetch: async () => '译文',
        cancel: async () => true,
      },
    });
    const mouse = () => {
      const event = new MouseEvent('mousemove', { bubbles: true, clientX: 80, clientY: 20 });
      trusted.add(event);
      container.dispatchEvent(event);
      return event;
    };
    const start = () => guard.begin(guard.capture(mouse(), {})!, container)!;
    return {
      container,
      paragraphs,
      ledger,
      structure,
      guard,
      mouse,
      start,
      grantCount: () => grantCount,
      dispose: () => {
        guard.dispose();
        structure.dispose();
        ledger.revoke();
        container.remove();
      },
    };
  };

  // Real Qw/T1/MO/bO and production guard/ledgers. Segmentation, throttle, provider and renderer helpers are explicit substitutes.
  for (const mode of ['inplace', 'only']) {
    const f = fixture(),
      pending: Promise<unknown>[] = [],
      jobs: Promise<unknown>[] = [],
      rendered: string[] = [];
    let firstContext: object | undefined;
    const config = {
      rule: { mouseHoverHoldKey: 'Auto', mouseHoverExcludeSelectors: [] },
      config: { generalRule: {}, translationServices: { google: {} } },
      state: { translationMode: 'dual' },
      targetLanguage: 'zh-CN',
      mouseHoverTranslationService: 'google',
    };
    const handlers: Array<[string, EventListener]> = [];
    const ports = {
      window,
      document,
      console: {},
      I: { debug() {} },
      __aibrowseHover: f.guard,
      Gc: [],
      W2: 0,
      Q2: 0,
      Eg: false,
      xl: null,
      Ww: [],
      Qpe: 0,
      wf: 'independent-public-hover',
      u7: [],
      z4: {},
      rn: () => false,
      Ke: () => config,
      Zi: (fn: object) => Object.assign(fn, { cancel() {} }),
      q2: (name: string, fn: EventListener) => {
        document.addEventListener(name, fn);
        handlers.push([name, fn]);
      },
      Si: () => ({}),
      $pe: () => f.container,
      OB: () => false,
      BB() {},
      Zpe() {},
      Mi: Object.assign(() => {}, { setScope() {}, getPressedKeyCodes: () => [] }),
      setTimeout,
      clearTimeout,
      Mn: { createEngine: () => 1 },
      kO() {},
      $9() {},
      qd() {},
      $s: () => null,
      wc: () => false,
      qw() {},
      RB: () => null,
      Vpe: () => false,
      Gpe: () => 'translate',
      hge() {},
      Gp: () => ({ id: 'engine' }),
      kg: undefined,
      ca: () => 'retry',
      Go: () => ({ invalidate() {} }),
      Np: ({ onParagraph }: { onParagraph: (p: object) => Promise<unknown> }) => {
        for (const paragraph of f.paragraphs) pending.push(onParagraph(paragraph));
      },
      lo: async () => ({ allowed: true }),
      VC: () => 'dual',
      ql() {},
      lJe() {},
      Rn() {},
      WE: 1,
      de() {},
      Qr: () => false,
      ShadowRoot,
      oce: () => null,
      rce: (_paragraph: object, validate: () => boolean) => {
        check(mode + '原bO携validator', validate());
      },
      i2: () => 1,
      gc: () => ({}),
      n1: () => [],
      t1: (_root: Node, nodes: Node[]) => ({ text: nodes.map((n) => n.textContent).join('') }),
      s2: async (_ctx: object, paragraph: object) => paragraph,
      S9() {},
      _o: () => [],
      Fle() {},
      $We() {},
      t2: (engine: { ctx: object }, paragraph: (typeof f.paragraphs)[number]) => {
        firstContext ??= engine.ctx;
        jobs.push(
          (async () => {
            await f.guard.prepare(engine.ctx, 'zh-CN');
            check(mode + '原MO继承授权', f.guard.check(engine.ctx));
            if (mode === 'inplace') f.ledger.writeText(paragraph.rootNodes[0] as Text, '译文');
            else {
              const record = f.structure.prepare(paragraph.rootNodes);
              const target = document.createElement('font');
              target.textContent = '译文';
              paragraph.rootNodes[0].parentNode!.replaceChild(target, paragraph.rootNodes[0]);
              f.ledger.registerGeneratedTree(target);
              f.structure.attach(record, [target]);
            }
            rendered.push(paragraph.text);
            check(mode + '第' + rendered.length + '段后保持', f.guard.check(engine.ctx));
          })(),
        );
      },
    };
    try {
      const run = new Function(...Object.keys(ports), originals + ';return Qw;')(
        ...Object.values(ports),
      ) as (ctx: object, win: Window) => void;
      run(config, window);
      f.mouse();
      await Promise.all(pending);
      await Promise.all(jobs);
      check(mode + '双段原链完成', rendered.length === 2 && f.grantCount() === 1);
      check(mode + '最终授权有效', !!firstContext && f.guard.check(firstContext));
      check(
        mode + '原文投影保持',
        mode === 'inplace'
          ? f.ledger.project().filter((x) => x.mode === 'text').length === 2
          : f.structure.project().filter((x) => !!x.forest).length === 2,
      );
    } finally {
      for (const [name, handler] of handlers) document.removeEventListener(name, handler);
      f.dispose();
    }
  }

  for (const kind of [
    'own-text',
    'same-text',
    'text-aba',
    'target-aba',
    'ancestor-aba',
    'new-content',
    'own-loading',
    'spoof-loading',
    'retire',
  ]) {
    const f = fixture(),
      ctx = f.start(),
      text = f.paragraphs[0].rootNodes[0] as Text;
    await f.guard.prepare(ctx, 'zh-CN');
    if (kind === 'own-text') f.ledger.writeText(text, '译文');
    if (kind === 'same-text') {
      const same = text.nodeValue;
      text.nodeValue = same;
    }
    if (kind === 'text-aba') {
      const value = text.nodeValue;
      text.nodeValue = 'page';
      text.nodeValue = value;
    }
    if (kind === 'target-aba') {
      const record = f.structure.prepare([text]),
        target = document.createElement('font');
      target.textContent = '译文';
      text.parentNode!.replaceChild(target, text);
      f.ledger.registerGeneratedTree(target);
      f.structure.attach(record, [target]);
      check('目标替换初始保持', f.guard.check(ctx));
      const parent = target.parentNode!;
      target.remove();
      parent.appendChild(target);
    }
    if (kind === 'ancestor-aba') {
      f.container.remove();
      document.body.append(f.container);
    }
    if (kind === 'new-content') f.container.append(document.createTextNode('page'));
    if (kind === 'own-loading' || kind === 'spoof-loading') {
      const loading = document.createElement('span');
      loading.className = 'imt-loading';
      f.container.append(loading);
      if (kind === 'own-loading') f.ledger.markGenerated(loading);
    }
    if (kind === 'retire') f.guard.retire();
    check(kind + '判定', f.guard.check(ctx) === ['own-text', 'own-loading'].includes(kind));
    f.dispose();
  }
  {
    const f = fixture(),
      ctx = f.start();
    const loading = document.createElement('span'),
      neighbour = document.createElement('span');
    loading.className = neighbour.className = 'imt-loading';
    f.guard.trackLoading(ctx, loading);
    f.container.append(loading);
    f.ledger.markGenerated(loading);
    document.body.append(neighbour);
    check('精确loading插入后授权保持', f.guard.check(ctx));
    f.guard.retire();
    check(
      '退役只清确切loading',
      !loading.isConnected && neighbour.isConnected && f.paragraphs[0].rootNodes[0].isConnected,
    );
    f.guard.retire();
    check('loading退役幂等', neighbour.isConnected && f.paragraphs[0].rootNodes[0].isConnected);
    neighbour.remove();
    f.dispose();
  }
  for (const kind of ['connected', 'text', 'foreign']) {
    const f = fixture(),
      ctx = f.start();
    const node =
      kind === 'connected'
        ? f.container
        : kind === 'text'
          ? document.createTextNode('page')
          : document.implementation.createHTMLDocument('foreign').body;
    let rejected = false;
    try {
      f.guard.trackLoading(ctx, node);
    } catch {
      rejected = true;
    }
    f.guard.retire();
    check('loading拒绝' + kind, rejected && f.container.isConnected);
    f.dispose();
  }
  return checks;
}

void app
  .whenReady()
  .then(async () => {
    const original = fs.readFileSync(
      path.join(
        process.env.LOCALAPPDATA!,
        'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/content_main.js',
      ),
      'utf8',
    );
    if (
      createHash('sha256').update(original).digest('hex') !==
      '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e'
    )
      throw Error('原资产身份不符');
    const ast = ts.createSourceFile(
      'original.js',
      patchClientHover(patchClientInput(original, original), original),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    const functions: string[] = [];
    const visit = (node: ts.Node) => {
      if (
        ts.isFunctionDeclaration(node) &&
        ['Qw', 'T1', 'MO', 'bO'].includes(node.name?.text ?? '')
      )
        functions.push(node.getText(ast));
      ts.forEachChild(node, visit);
    };
    visit(ast);
    if (functions.length !== 4) throw Error('原函数边界数量错误');
    const isolated = session.fromPartition('hover-independent-qualification');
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
    window.webContents.on('console-message', (event) =>
      fs.appendFileSync(path.join(root, 'renderer.log'), event.message.slice(0, 2000) + '\n'),
    );
    await window.loadURL('data:text/html,<title>Independent hover oracle</title><body></body>');
    report.checks = await window.webContents.executeJavaScriptInIsolatedWorld(2418, [
      {
        code: `(${cases.toString()})((${createSourceProjectionLedger.toString()}),(${createSourceStructureLedger.toString()}),(${createClientHoverGuard.toString()}),${JSON.stringify(functions.join(';'))})`,
      },
    ]);
    report.completed = true;
    finish();
  })
  .catch(finish);
