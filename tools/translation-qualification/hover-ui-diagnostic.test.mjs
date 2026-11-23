import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Session } from 'node:inspector';
import { setImmediate } from 'node:timers';
import os from 'node:os';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);
const {
  locateHover,
  expressions,
  attachHoverTrace,
  evaluateDiagnostic,
  evaluateHeldDiagnostic,
  hoverReadiness,
  waitForHoverBarrier,
} = require('./hover-ui-diagnostic.cjs');
const {
  ORIGINAL_SHA,
  firstCodeOwner,
  installControlObservation,
} = require('./input-ui-diagnostic.cjs');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const source = `async function fE(){clear();let e=await Kt();if(await gS(e),e.rule.pageType==="subtitleBuilder")return;await mpt(e);Y2(e)}
async function Y2(e){let t=++Ype;let n=await ki();t===Ype&&Qw(e)}
function Qw(e,t=window){let r=e.rule,i=e.config,o=false,s=false,a=400;let c=p=>{let f=p.target;return f},g=p=>{if(p.type==='keydown')Ww=[];if(p.type==="keyup"){let h=Ww;Ww=[]}};if(Gc.push(()=>{}),o)return;Mi('*',g);Mi.setScope("mouseHover"),Gc.push(()=>{Mi.deleteScope("mouseHover")})}
function createClientHoverGuard(options){function observe(event){if(!active())return;events.set(event,lastCapture)}return {capture(event,context){drain();const capture=events.get(event);if(!capture)return null;return context}}}`;
const heldSource = source
  .replace(
    'function observe(event)',
    'function revoke(ticket){if(ticket&&!ticket.stale){ticket.stale=true;for(const node of ticket.loading){const container=node.parentNode;if(container)apply(removeChild,container,[node])}ticket.loading.clear()}}function observe(event)',
  )
  .replace(
    'return {capture(',
    'return {trackLoading(context,node){const ticket=checked(context);ticket.loading.add(node)},capture(',
  );

test('held诊断只新增3个私有loading因果点，移除顺序或方法失配拒绝安装', () => {
  const points = locateHover(heldSource, true);
  assert.equal(Object.keys(points).length, 16);
  assert.equal(
    heldSource.slice(points['loading-track'].start, points['loading-track'].end),
    'ticket.loading.add(node)',
  );
  assert.equal(
    heldSource.slice(points['loading-remove'].start, points['loading-remove'].end),
    'apply(removeChild,container,[node])',
  );
  assert.equal(
    heldSource.slice(points['loading-after-remove'].start, points['loading-after-remove'].end),
    'ticket.loading.clear()',
  );
  for (const bad of [
    source,
    heldSource.replace('ticket.loading.add(node)', 'unknown(node)'),
    heldSource.replace('ticket.loading.clear()', 'unknown()'),
  ])
    assert.throws(() => locateHover(bad, true));
});

test('held表达式仅调用临时Set迭代与成员读取，没有产品调用或引用写入', () => {
  const ts = require('typescript');
  for (const kind of ['loading-track', 'loading-remove', 'loading-after-remove']) {
    const ast = ts.createSourceFile('read.js', expressions(kind).base, 99, true, 1);
    const walk = (node) => {
      assert(
        !ts.isNewExpression(node) &&
          !ts.isDeleteExpression(node) &&
          !ts.isPostfixUnaryExpression(node),
      );
      if (ts.isCallExpression(node))
        assert(
          ['ticket.loading.has', 'ticket.loading.values', 'ticket.loading.values().next'].includes(
            node.expression.getText(ast),
          ),
        );
      if (ts.isBinaryExpression(node)) assert(!ts.isAssignmentOperator(node.operatorToken.kind));
      ts.forEachChild(node, walk);
    };
    walk(ast);
  }
});

test('真实V8 throwOnSideEffect允许Set只读身份投影并拒绝页面getter副作用', async () => {
  const session = new Session();
  session.connect();
  const send = (method, params = {}) =>
    new Promise((resolve, reject) =>
      session.post(method, params, (error, result) => (error ? reject(error) : resolve(result))),
    );
  const results = [];
  session.on('Debugger.paused', ({ params }) => {
    for (const kind of ['loading-track', 'loading-remove', 'loading-after-remove']) {
      session.post(
        'Debugger.evaluateOnCallFrame',
        {
          callFrameId: params.callFrames[0].callFrameId,
          expression: expressions(kind).base,
          throwOnSideEffect: true,
          returnByValue: true,
          silent: true,
        },
        (error, result) => results.push({ kind, error, result }),
      );
    }
    session.post('Debugger.resume');
  });
  try {
    await send('Debugger.enable');
    for (const getter of [false, true]) {
      results.length = 0;
      const output = await send('Runtime.evaluate', {
        expression: `(()=>{let writes=0;const doc={},container={},node={ownerDocument:doc,parentNode:container,isConnected:true};${getter ? "Object.defineProperty(node,'isConnected',{get(){writes++;return true}});" : ''}const context={usageScene:'mouse_hover'},ticket={loading:new Set([node]),element:{id:'hover-held',childNodes:[{},node]},stale:true},current=ticket;debugger;return {writes,size:ticket.loading.size}})()`,
        returnByValue: true,
      });
      assert.deepEqual(output.result.value, { writes: 0, size: 1 });
      assert.equal(results.length, 3);
      for (const { error, result } of results) {
        assert.equal(error, null);
        assert.equal(!!result.exceptionDetails, getter);
        if (!getter) {
          assert.equal(result.result.value.loadingCount, 1);
          assert.equal(result.result.value.insertedSame, true);
          assert.equal(result.result.value.connected, true);
        }
      }
    }
  } finally {
    session.disconnect();
  }
});

test('实际CLI held标志互斥且1替身预算被server与声明共同使用', () => {
  const text = fs.readFileSync('tools/translation-qualification/input-ui-run.mjs', 'utf8');
  const code =
    text.slice(text.indexOf('const args ='), text.indexOf('const root =')) +
    ';({scenario,mode,providerLimit})';
  const parse = (args) =>
    JSON.parse(
      JSON.stringify(vm.runInNewContext(code, { process: { argv: ['node', 'runner', ...args] } })),
    );
  assert.deepEqual(parse(['--hover-held']), {
    scenario: 'hover',
    mode: 'HOVER_HELD_ONLY',
    providerLimit: 1,
  });
  assert.equal(parse(['--hover']).providerLimit, 20);
  for (const other of [
    '--hover',
    '--diagnostic',
    '--selection',
    '--selection-full',
    '--hover-held',
  ])
    for (const args of [
      ['--hover-held', other],
      [other, '--hover-held'],
    ])
      assert.throws(() => parse(args));
  assert.match(text, /\+\+accounting\.providerCalls > providerLimit/);
  assert.match(
    text,
    /budget: \{ seconds: 180, localHttpRequests: 100, providerCalls: providerLimit \}/,
  );
});

test('实际held场景只触发1请求，先保存三阶段DOM并同时保留两个产品失败', async () => {
  const runHover = require('./hover-ui-scenario.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aibrowse-hover-held-test-'));
  const report = { ...readyReport(), mode: 'HOVER_HELD_ONLY', checks: {}, typedCalls: [] };
  const page = new EventEmitter(),
    accounting = { providerCalls: 0, batches: [], aborted: [], released: [] },
    snapshots = [],
    sent = [];
  let token,
    captures = 0;
  const held = {
    targetLanguage: 'zh-CN',
    paragraphs: [{ id: 'p1', text: 'Hold old synthetic sentence.' }],
  };
  page.focus = () => {};
  page.session = { extensions: { getAllExtensions: () => [] } };
  page.executeJavaScript = async (code) => {
    assert(!code.includes('dispatchEvent'), 'held模式不重复完整业务负控');
    if (code.includes('Object.defineProperty(globalThis')) {
      token = /native-hover:[^"']+:/.exec(code)[0];
      return;
    }
    if (code.includes('delete globalThis')) return 3;
    if (code === 'document.readyState') return 'complete';
    if (code.includes('document.createTreeWalker')) return { x: 120, y: 150 };
    if (code.includes('const html=e.outerHTML'))
      return {
        text: 'Hold old synthetic sentence.loading',
        html: '<p id="hover-held">Hold old synthetic sentence.<font>loading</font></p>',
        childCount: 2,
      };
    if (
      code.includes("textContent==='Hold old synthetic sentence.'") ||
      code.includes("querySelectorAll('font,")
    )
      return false;
    assert.fail('unexpected page operation');
  };
  page.debugger = {
    sendCommand: async (method, input) => {
      sent.push(method);
      let event;
      if (method === 'Input.dispatchMouseEvent') {
        event = { type: 'mousemove', trusted: true, clientX: input.x, clientY: input.y };
        if (accounting.batches.length) accounting.aborted = [0];
      } else {
        assert.equal(method, 'Input.dispatchKeyEvent');
        const down = input.type === 'rawKeyDown';
        event = { type: down ? 'keydown' : 'keyup', trusted: true, key: 'Alt', altModifier: down };
        if (!down) {
          accounting.providerCalls++;
          accounting.batches.push(held);
          report.typedCalls.push(held);
        }
      }
      page.emit('console-message', { message: token + JSON.stringify(event) });
    },
  };
  try {
    await runHover({
      page,
      win: { focus() {} },
      tab: { id: 1 },
      report,
      root,
      check: () => assert.fail('诊断不以第一个产品失败提前终止'),
      until: async (_label, read) => {
        const value = await read();
        assert(value);
        return value;
      },
      delay: async () => {},
      invoke: () => assert.fail('held不重复译文/Controller/还原业务'),
      capture: async () => {
        captures++;
        assert.equal(report.hoverHeldDom.length, 3);
        assert.equal(report.checks.hoverNoLateWrite, false);
        assert.equal(report.checks.hoverLoadingCleaned, false);
      },
      persist: () => snapshots.push(globalThis.structuredClone(report)),
      live: () => {
        if (fs.existsSync(path.join(root, 'release-0'))) accounting.released = [0];
        return accounting;
      },
    });
    assert.equal(accounting.providerCalls, 1);
    assert.equal(captures, 1);
    assert.deepEqual(accounting.aborted, [0]);
    assert.deepEqual(accounting.released, [0]);
    assert.deepEqual(report.hoverHeldDiagnostic.failedChecks, [
      'hoverNoLateWrite',
      'hoverLoadingCleaned',
    ]);
    assert.deepEqual(
      report.hoverHeldDom.map((row) => row.phase),
      ['before-cancel', 'after-cancel', 'after-late-release'],
    );
    assert.deepEqual(sent, [
      'Input.dispatchMouseEvent',
      'Input.dispatchMouseEvent',
      'Input.dispatchKeyEvent',
      'Input.dispatchKeyEvent',
      'Input.dispatchMouseEvent',
    ]);
    assert.equal(report.hoverHeldCleanup.removed, 3);
    assert.equal(page.listenerCount('console-message'), 0);
    const firstOutcome = snapshots.findIndex((row) =>
      Object.hasOwn(row.checks, 'hoverNoLateWrite'),
    );
    assert(firstOutcome > 0);
    assert.equal(snapshots[firstOutcome - 1].hoverHeldDom.length, 3);
    assert.equal(report.completed, undefined, '场景自身不得宣称整装完成');
  } finally {
    // Delete only the exact, freshly created synthetic fixture directory.
    assert(root.startsWith(path.join(os.tmpdir(), 'aibrowse-hover-held-test-')));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('hover初始化链/注册/热键/延迟/guard AST接点唯一且缺点拒绝', () => {
  const p = locateHover(source);
  assert.deepEqual(Object.keys(p), [
    'fE-entry',
    'fE-after-gS',
    'fE-before-Y2',
    'Y2-entry',
    'initialize',
    'register',
    'registered',
    'key',
    'keyup',
    'timer',
    'capture',
    'observe',
    'observed',
  ]);
  assert.match(source.slice(p.initialize.start, p.initialize.end), /^t===Ype/);
  assert.match(source.slice(p['fE-entry'].start, p['fE-entry'].end), /^clear\(/);
  assert.equal(
    source.slice(p['fE-after-gS'].start, p['fE-after-gS'].end),
    'e.rule.pageType==="subtitleBuilder"',
  );
  assert.equal(source.slice(p['fE-before-Y2'].start, p['fE-before-Y2'].end), 'Y2(e)');
  assert.match(source.slice(p['Y2-entry'].start, p['Y2-entry'].end), /^let t=/);
  assert.match(source.slice(p.registered.start, p.registered.end), /^Gc.push\(/);
  assert.match(source.slice(p.keyup.start, p.keyup.end), /^let h=Ww/);
  for (const bad of [
    source + '{',
    source + '\nfunction Y2(){}',
    source.replace('function Qw', 'function other'),
    source.replace('await gS(e)', 'await unknown(e)'),
    source.replace('Mi.setScope("mouseHover")', 'unknown("mouseHover")'),
  ])
    assert.throws(() => locateHover(bad));
});
function readyReport() {
  return {
    hoverTrace: {
      pauses: [
        {
          kind: 'initialize',
          observedAtMs: 1,
          base: { values: { confirmMouse: true } },
          lifecycle: { values: { lifeCurrent: true } },
        },
        {
          kind: 'registered',
          observedAtMs: 2,
          base: { values: { off: false, alt: true } },
          lifecycle: { values: { lifeCurrent: true } },
        },
      ],
      totalOwnedPauses: 2,
      resumed: 2,
    },
    hoverDebugger: {
      active: false,
      pauses: 2,
      resumes: 2,
      lastResumeAtMs: 3,
      history: [],
      truncated: false,
    },
  };
}
test('true初始化或注册前断点不能作为注册完成；命令返回不能替代真实resumed', () => {
  assert.equal(hoverReadiness(readyReport()).ready, true);
  for (const change of [
    (r) => {
      r.hoverTrace.pauses.pop();
    },
    (r) => {
      r.hoverTrace.pauses[1].kind = 'register';
    },
    (r) => {
      r.hoverTrace.resumed = 1;
    },
    (r) => {
      r.hoverDebugger.active = true;
    },
    (r) => {
      r.hoverDebugger.resumes = 1;
    },
    (r) => {
      r.hoverTrace.pauses[1].lifecycle.values.lifeCurrent = false;
    },
    (r) => {
      r.hoverTrace.pauses.push({ kind: 'fE-entry' });
    },
    (r) => {
      r.hoverTrace.pauses.push({ kind: 'Y2-entry' });
    },
  ]) {
    const report = readyReport();
    change(report);
    assert.equal(hoverReadiness(report).ready, false);
  }
});
test('页面读取屏障前后再次暂停会重试；未恢复或无注册有界拒绝而非发送', async () => {
  const report = readyReport();
  let reads = 0;
  const page = {
    executeJavaScript: async () => {
      reads++;
      if (reads === 1) {
        report.hoverTrace.totalOwnedPauses++;
        report.hoverTrace.resumed++;
        report.hoverDebugger.pauses++;
        report.hoverDebugger.resumes++;
        report.hoverDebugger.lastResumeAtMs++;
      }
      return 'complete';
    },
  };
  const barrier = await waitForHoverBarrier(page, report, '测试屏障', 200);
  assert.equal(reads, 2);
  assert.equal(barrier.ready, true);
  assert.equal(barrier.owned, 3);
  report.hoverDebugger.active = true;
  await assert.rejects(waitForHoverBarrier(page, report, '未恢复', 30), /超时/);
  assert.equal(reads, 2);
  report.hoverDebugger.active = false;
  report.hoverTrace.pauses.pop();
  await assert.rejects(waitForHoverBarrier(page, report, '无注册', 30), /超时/);
});
test('实际runHoverDiagnostic逐条等可信事件和恢复，丢mouse事件时不继续Alt', async () => {
  const ts = require('typescript');
  const script = fs.readFileSync('tools/translation-qualification/input-ui-harness.cjs', 'utf8');
  const ast = ts.createSourceFile('harness.js', script, 99, true, 1);
  const fn = ast.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'runHoverDiagnostic',
  );
  assert(fn);
  for (const drop of [false, true]) {
    const report = { ...readyReport(), typedCalls: [] };
    const page = new EventEmitter(),
      sends = [];
    let token = '',
      resolveRead;
    page.focus = () => {};
    page.isFocused = () => true;
    page.executeJavaScript = async (code) => {
      if (code.includes('qualification-hover:')) {
        token = /qualification-hover:[^"']+:/.exec(code)[0];
        return;
      }
      if (code.includes('getBoundingClientRect')) return { x: 120, y: 80 };
      if (code.includes('.dispose()')) return { removed: 11 };
      if (code === 'document.readyState') {
        if (report.hoverDebugger.active)
          await new Promise((resolve) => {
            resolveRead = resolve;
          });
        return 'complete';
      }
      return { focused: true };
    };
    const deliver = (event) => {
      assert.equal(report.hoverDebugger.active, false, '禁止暂停时发送');
      if (sends.length) assert.equal(report.hoverDiagnostic.sends.at(-2).after.ready, true);
      sends.push(event);
      if (drop) return;
      report.hoverDebugger.active = true;
      report.hoverDebugger.pauses++;
      report.hoverTrace.totalOwnedPauses++;
      setImmediate(() => {
        page.emit('console-message', {
          message:
            token +
            JSON.stringify({
              type: event.type.toLowerCase(),
              trusted: true,
              pathCurrent: true,
              clientX: 120,
              clientY: 80,
              keyAlt: event.keyCode === 'Alt',
              altModifier: event.altKey === true,
            }),
        });
        setImmediate(() => {
          report.hoverDebugger.active = false;
          report.hoverDebugger.resumes++;
          report.hoverDebugger.lastResumeAtMs++;
          report.hoverTrace.resumed++;
          resolveRead?.();
        });
      });
    };
    page.sendInputEvent = () => assert.fail('悬停输入统一使用已验证的CDP通道');
    page.debugger = {
      sendCommand: async (method, input) => {
        if (method === 'Input.dispatchMouseEvent') {
          assert.equal(input.type, 'mouseMoved');
          assert.equal(input.button, 'none');
          assert.equal(input.x, 120);
          assert.equal(input.y, 80);
          deliver({ type: 'mouseMove', x: input.x, y: input.y });
          return;
        }
        assert.equal(method, 'Input.dispatchKeyEvent');
        assert.equal(input.key, 'Alt');
        assert.equal(input.code, 'AltLeft');
        assert.equal(input.windowsVirtualKeyCode, 18);
        const down = input.type === 'rawKeyDown';
        assert.equal(input.modifiers, down ? 1 : 0);
        deliver({ type: down ? 'keyDown' : 'keyUp', keyCode: 'Alt', altKey: down });
      },
    };
    const run = vm.runInNewContext('(' + fn.getText(ast) + ')', {
      require,
      assert,
      report,
      randomUUID: () => 'test',
      win: { focus() {}, isFocused: () => true },
      nativeSurface: () => ({ visible: true }),
      persist() {},
      capture: async () => {},
      delay: async () => {},
      until: (label, read) =>
        require('./input-ui-diagnostic.cjs').waitForCondition(label, read, 180, 1),
    });
    if (drop) {
      await assert.rejects(run(page), /可信事件送达超时/);
      assert.equal(sends.length, 1);
    } else {
      await run(page);
      assert.deepEqual(
        sends.map((event) => event.type),
        ['mouseMove', 'keyDown', 'keyUp'],
      );
      assert(
        report.hoverDiagnostic.sends.every(
          (send) => send.before.ready && send.after.ready && send.deliveredAtMs >= send.atMs,
        ),
      );
      assert(report.hoverEvents.every((event) => Number.isFinite(event.receivedAtMs)));
      assert.equal(report.hoverDiagnostic.finalReadiness.ready, true);
    }
    assert.equal(report.hoverDiagnosticCleanup.removed, 11);
    assert.equal(page.listenerCount('console-message'), 0);
  }
});
test('首次当前page代码owner不采用其他页面或最新早退install', () => {
  const report = {
    nativeScripts: [
      { pageId: 5, world: 2417, phase: 'install', sourceSha256: 'a'.repeat(64) },
      { pageId: 8, world: 2417, phase: 'install', sourceSha256: 'b'.repeat(64) },
      { pageId: 8, world: 2417, phase: 'install', sourceSha256: 'c'.repeat(64) },
    ],
  };
  assert.equal(firstCodeOwner(report, 8), 'b'.repeat(64));
  report.nativeScripts.push({
    pageId: 8,
    world: 2417,
    phase: 'install',
    documentGeneration: 2,
    sourceSha256: 'd'.repeat(64),
  });
  report.nativeScripts.push({
    pageId: 8,
    world: 2417,
    phase: 'install',
    documentGeneration: 2,
    sourceSha256: 'e'.repeat(64),
  });
  assert.equal(firstCodeOwner(report, 8), 'd'.repeat(64));
  assert.throws(() => firstCodeOwner(report, 9));
});
test('表达式只投影布尔/计数，不调用产品注册/翻译/capture方法', () => {
  const ts = require('typescript');
  for (const kind of Object.keys(locateHover(source))) {
    const ast = ts.createSourceFile('expression.js', expressions(kind).base, 99, true, 1);
    const check = (node) => {
      assert(!ts.isCallExpression(node) && !ts.isNewExpression(node), kind);
      ts.forEachChild(node, check);
    };
    check(ast);
  }
  const row = vm.runInNewContext(expressions('keyup').base, {
    p: { isTrusted: true, keyCode: 18, which: 18, key: 'Alt' },
    Ww: [18],
    xl: 0,
  });
  assert.equal(row.firstCode, 18);
  assert.equal(row.pressedCount, 1);
});
test('实际原hotkeys aW→oW→Qw：缺Alt修饰位复现空按键，正确修饰位启动原400ms定时器', () => {
  const ts = require('typescript');
  const root = process.env.AIBROWSE_INPUT_TRACE_ASSETS;
  assert(root, '必须提供固定原资产目录');
  const original = fs.readFileSync(path.join(root, 'content_main.js'), 'utf8');
  assert.equal(hash(original), ORIGINAL_SHA);
  const ast = ts.createSourceFile('original.js', original, 99, true, 1);
  const functions = {},
    assignments = {};
  function visit(node) {
    if (
      ts.isFunctionDeclaration(node) &&
      ['Qw', 'aW', 'oW', 'uke', 'lW', 'vy', 'gke'].includes(node.name?.text)
    )
      functions[node.name.text] = node.getText(ast);
    if (
      ts.isBinaryExpression(node) &&
      ['As', 'Wf', 'u7', 'z4'].includes(node.left.getText(ast)) &&
      (ts.isObjectLiteralExpression(node.right) || ts.isArrayLiteralExpression(node.right))
    )
      assignments[node.left.getText(ast)] = node.getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.equal(Object.keys(functions).length, 7);
  assert.equal(Object.keys(assignments).length, 4);
  for (const [altKey, ctrlKey, expected] of [
    [false, false, 0],
    [true, false, 1],
    [true, true, 0],
  ]) {
    const timers = [],
      calls = [],
      document = { addEventListener() {}, removeEventListener() {} },
      window = { document };
    const context = {
      window,
      document,
      Gc: [],
      kr: [],
      Er: {},
      Ji: { 16: false, 17: false, 18: false, 91: false },
      sW: 'all',
      Ww: [],
      W2: 0,
      Q2: 0,
      Eg: false,
      xl: null,
      Qpe: 0,
      wf: 'hover-toggle',
      rn: () => false,
      Ke: () => null,
      Zi: (fn) => Object.assign(fn, { cancel() {} }),
      q2() {},
      OB: () => false,
      BB() {},
      Zpe() {},
      I: { debug() {} },
      setTimeout: (fn, delay) => {
        assert.equal(delay, 400);
        timers.push(fn);
        return timers.length;
      },
      clearTimeout() {},
      T1: (...args) => calls.push(args),
    };
    vm.createContext(context);
    vm.runInContext(
      Object.values(assignments).join(';') + ';' + Object.values(functions).join(';'),
      context,
    );
    const Mi = Object.assign(
      (key, options, method) => {
        assert.equal(key, '*');
        context.Er['*'] = [
          {
            element: options.element,
            scope: options.scope,
            keydown: true,
            keyup: options.keyup,
            shortcut: '*',
            mods: [],
            method,
          },
        ];
      },
      { getPressedKeyCodes: context.uke, setScope: context.lW, filter: context.gke },
    );
    context.Mi = Mi;
    context.Wu = Mi;
    context.Qw({ rule: { mouseHoverHoldKey: 'Alt' }, config: {}, state: {} }, window);
    const event = {
      type: 'keydown',
      key: 'Alt',
      keyCode: 18,
      which: 18,
      altKey,
      ctrlKey,
      shiftKey: false,
      metaKey: false,
      target: { tagName: 'BODY' },
    };
    context.aW(event, document);
    assert.equal(context.Ww.includes(18), altKey);
    context.aW({ ...event, type: 'keyup', altKey: false, ctrlKey: false }, document);
    assert.equal(timers.length, expected);
    timers.shift()?.();
    assert.equal(calls.length, expected);
  }
});
test('实际Qw延迟mousemove遇到立即Alt时，生产guard冻结坐标仍交给原T1选段', async () => {
  const ts = require('typescript'),
    root = process.env.AIBROWSE_INPUT_TRACE_ASSETS;
  assert(root);
  const load = async (entry) => {
    const built = await build({
      entryPoints: [entry],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
    });
    const module = { exports: {} };
    new Function('require', 'module', 'exports', built.outputFiles[0].text)(
      require,
      module,
      module.exports,
    );
    return module.exports;
  };
  const { buildClientScript } = await load('src/main/translation/client-script.ts');
  const { createClientHoverGuard } = await load('src/main/translation/client-hover-guard.ts');
  const assets = Object.fromEntries(
    ['content_main.js', 'manifest.json', 'default_config.content.json'].map((name) => [
      name,
      fs.readFileSync(path.join(root, name), 'utf8'),
    ]),
  );
  const script = buildClientScript(assets).script,
    ast = ts.createSourceFile('prepared.js', script, 99, true, 1),
    functions = {};
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && ['Qw', 'T1'].includes(node.name?.text))
      functions[node.name.text] = node.getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  const listeners = new Map(),
    windowListeners = new Map(),
    trusted = new WeakSet();
  class Node {
    static ELEMENT_NODE = 1;
    static TEXT_NODE = 3;
    parent = null;
    nodes = [];
    text = null;
    get parentNode() {
      return this.parent;
    }
    get ownerDocument() {
      return document;
    }
    get isConnected() {
      return this === document || this.parent?.isConnected === true;
    }
    get nodeValue() {
      return this.text;
    }
    get childNodes() {
      return this.nodes;
    }
    get nodeType() {
      return this.text === null ? 1 : 3;
    }
    addEventListener(name, fn) {
      listeners.set(name, fn);
    }
    removeEventListener(name) {
      listeners.delete(name);
    }
    removeChild(node) {
      this.nodes = this.nodes.filter((child) => child !== node);
      node.parent = null;
    }
  }
  const document = new Node(),
    body = new Node(),
    heading = new Node(),
    text = new Node();
  document.body = body;
  body.parent = document;
  document.nodes = [body];
  heading.parent = body;
  body.nodes = [heading];
  text.parent = heading;
  heading.nodes = [text];
  text.text = 'Original';
  const window = { document },
    timerCallbacks = [],
    selected = [];
  let debounced, keyHandler;
  const context = {
    Node,
    MutationObserver: class {
      observe() {}
      takeRecords() {
        return [];
      }
      disconnect() {}
    },
    window,
    document,
    Gc: [],
    W2: 0,
    Q2: 0,
    Ww: [],
    Eg: false,
    xl: null,
    Qpe: 0,
    wf: 'hover-toggle',
    u7: ['alt'],
    z4: { alt: 18 },
    rn: () => false,
    Ke: () => null,
    qw() {},
    Si: () => ({}),
    I: { debug() {} },
    OB: () => false,
    BB() {},
    Zpe() {},
    q2: (name, fn) => windowListeners.set(name, fn),
    Zi: (fn) =>
      Object.assign(
        (event) => {
          debounced = () => fn(event);
        },
        { cancel() {} },
      ),
    setTimeout: (fn, ms) => {
      assert.equal(ms, 400);
      timerCallbacks.push(fn);
      return timerCallbacks.length;
    },
    clearTimeout() {},
    Mi: Object.assign(
      (_key, _options, fn) => {
        keyHandler = fn;
      },
      { getPressedKeyCodes: () => [18], setScope() {} },
    ),
    __aibrowseLife: { resource: (owner, key) => owner[key].bind(owner) },
  };
  context.$pe = () => {
    selected.push([context.W2, context.Q2]);
    return null;
  };
  vm.createContext(context);
  const makeGuard = vm.runInContext('(' + createClientHoverGuard.toString() + ')', context);
  context.__aibrowseHover = makeGuard({
    document,
    life: { isActive: () => true },
    isTrustedInput: (event) => trusted.has(event),
    transport: { cancel: async () => true },
    inspectOriginal: (node) => ({ excluded: false, replacement: false, text: node.text }),
  });
  vm.runInContext(functions.Qw + ';' + functions.T1, context);
  context.Qw({ rule: { mouseHoverHoldKey: 'Alt' }, config: {}, state: {} }, window);
  const emit = (type, target) => {
    const event = {
      type,
      target,
      clientX: type === 'mousemove' ? 280 : undefined,
      clientY: type === 'mousemove' ? 40 : undefined,
    };
    trusted.add(event);
    listeners.get(type)?.(event);
    return event;
  };
  const move = emit('mousemove', heading);
  windowListeners.get('mousemove')(move);
  keyHandler(emit('keydown', body));
  keyHandler(emit('keyup', body));
  assert.equal(context.__aibrowseHover.trusted(move), false, '旧鼠标capture仍需被按键epoch取消');
  debounced();
  assert.equal(context.W2, 0, '原延迟mousemove确实未更新全局坐标');
  assert.equal(timerCallbacks.length, 1);
  timerCallbacks.shift()();
  await Promise.resolve();
  assert.deepEqual(selected, [[280, 40]]);
  context.__aibrowseHover.dispose();
});
test('初始化入口不读取尚未声明的局部变量，配置投影保留false与未设置区别', () => {
  const life = {};
  const base = {
    __aibrowseLife: life,
    __aibrowseSharedState: { life },
    navigator: { maxTouchPoints: 10 },
  };
  assert.doesNotThrow(() => vm.runInNewContext(expressions('fE-entry').base, base));
  for (const value of [undefined, false, true]) {
    const context = {
      ...base,
      e: {
        localConfig: { confirmSupportMouse: value },
        config: { popupMode: 'full' },
        rule: { pageType: 'normal', mouseHoverHoldKey: 'Alt' },
        sourceLanguage: 'auto',
      },
      n: { confirmSupportMouse: value },
      t: 2,
      Ype: 2,
      globalThis: { immersiveTranslateBrowserAPI: {} },
    };
    context.tt = context.globalThis.immersiveTranslateBrowserAPI;
    for (const kind of ['fE-after-gS', 'fE-before-Y2', 'Y2-entry', 'initialize']) {
      const row = vm.runInNewContext(expressions(kind).base, context);
      assert.equal(row.contextConfirmMouse, value === true, kind);
      assert.equal(row.contextConfirmMouseSet, value != null, kind);
      assert(
        Object.values(row).every(
          (value) => value === null || typeof value === 'boolean' || typeof value === 'number',
        ),
      );
    }
    const row = vm.runInNewContext(expressions('initialize').base, context);
    assert.equal(row.confirmMouse, value === true);
    assert.equal(row.confirmMouseSet, value != null);
    assert.equal(row.sameStorageApi, true);
  }
});
test('当前life的false和未设置初始化仍可观测，旧life不耗尽有界暂停预算', async () => {
  const debug = new EventEmitter(),
    points = new Map();
  let count = 0;
  const report = {
    inputTraceOriginalSha256: ORIGINAL_SHA,
    nativeScripts: [{ pageId: 8, phase: 'install', world: 2417, sourceSha256: hash(source) }],
  };
  debug.sendCommand = async (method, args) => {
    if (method === 'Debugger.enable')
      void Promise.resolve().then(() =>
        debug.emit('message', {}, 'Debugger.scriptParsed', { scriptId: 'owner' }),
      );
    if (method === 'Debugger.getScriptSource') return { scriptSource: source };
    if (method === 'Debugger.getPossibleBreakpoints') return { locations: [args.start] };
    if (method === 'Debugger.setBreakpoint') {
      const id = String(++count);
      points.set(id, args);
      return { breakpointId: id, actualLocation: args.location };
    }
    if (method === 'Debugger.evaluateOnCallFrame') return { result: { value: {} } };
    if (method === 'Debugger.removeBreakpoint') points.delete(args.breakpointId);
    return {};
  };
  const dispose = await attachHoverTrace({ id: 8, debugger: debug }, report, () => {});
  try {
    assert.equal(report.hoverTrace.limit, 40);
    for (const [id, entry] of points) {
      const kind = report.hoverTrace.points[Number(id) - 1].kind;
      for (const confirmSupportMouse of [undefined, false, true]) {
        const life = {};
        const context = {
          __aibrowseLife: life,
          __aibrowseSharedState: { life },
          n: { confirmSupportMouse },
          event: { type: 'keydown' },
        };
        assert.equal(vm.runInNewContext(entry.condition, context), true, kind);
        context.__aibrowseSharedState.life = {};
        assert.equal(vm.runInNewContext(entry.condition, context), false, kind);
      }
    }
    const initializeId = [...points.keys()].find(
      (id) => report.hoverTrace.points[Number(id) - 1].kind === 'initialize',
    );
    for (let i = 0; i < 4; i++) {
      debug.emit('message', {}, 'Debugger.paused', {
        hitBreakpoints: [initializeId],
        callFrames: [{ callFrameId: 'frame', functionName: 'Y2', location: { scriptId: 'owner' } }],
      });
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert(points.has(initializeId), '三次早期初始化之后仍保留最终true实例的观测机会');
    assert.equal(report.hoverTrace.resumed, 4);
  } finally {
    await dispose();
  }
});
test('共享只读引擎绑定首脚本并finally resume，拒绝读取保留UNKNOWN', async () => {
  const debug = new EventEmitter(),
    points = new Map();
  let counter = 0;
  const report = {
    inputTraceOriginalSha256: ORIGINAL_SHA,
    nativeScripts: [
      { pageId: 8, phase: 'install', world: 2417, sourceSha256: hash(source) },
      { pageId: 8, phase: 'install', world: 2417, sourceSha256: 'f'.repeat(64) },
    ],
  };
  debug.sendCommand = async (method, args) => {
    if (method === 'Debugger.enable')
      void Promise.resolve().then(() =>
        debug.emit('message', {}, 'Debugger.scriptParsed', {
          scriptId: 'owner',
          executionContextAuxData: { isDefault: false },
        }),
      );
    if (method === 'Debugger.getScriptSource') return { scriptSource: source };
    if (method === 'Debugger.getPossibleBreakpoints') return { locations: [args.start] };
    if (method === 'Debugger.setBreakpoint') {
      const id = String(++counter);
      points.set(id, args.location);
      return { breakpointId: id, actualLocation: args.location };
    }
    if (method === 'Debugger.evaluateOnCallFrame') {
      assert.equal(args.throwOnSideEffect, true);
      return { exceptionDetails: { text: 'PRIVATE' } };
    }
    if (method === 'Debugger.removeBreakpoint') points.delete(args.breakpointId);
    return {};
  };
  const dispose = await attachHoverTrace({ id: 8, debugger: debug }, report, () => {});
  debug.emit('message', {}, 'Debugger.paused', {
    hitBreakpoints: [...points.keys()].slice(0, 1),
    callFrames: [{ callFrameId: 'frame', functionName: 'Y2', location: { scriptId: 'owner' } }],
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(report.hoverTrace.resumed, 1);
  assert.equal(report.hoverDebugger.active, true, 'resume命令完成不等于resumed事件');
  assert.equal(report.hoverDebugger.resumes, 0);
  debug.emit('message', {}, 'Debugger.resumed', {});
  assert.equal(report.hoverDebugger.active, false);
  assert.equal(report.hoverDebugger.resumes, 1);
  assert(report.hoverDebugger.lastResumeAtMs >= report.hoverDebugger.lastPauseAtMs);
  await dispose();
  await dispose();
  assert.equal(report.hoverTrace.resumed, 1);
  assert.equal(report.hoverTrace.pauses[0].base.exception, true);
  assert.equal(report.hoverTrace.pauses[0].lifecycle.exception, true);
  assert.equal(points.size, 0);
  assert.equal(debug.listenerCount('message'), 0);
  assert(!JSON.stringify(report).includes('PRIVATE'));
});

test('held trace仅额外安装3点，各2次后移除；空集合退役不消费额度', async () => {
  const debug = new EventEmitter(),
    points = new Map();
  let serial = 0;
  const report = {
    mode: 'HOVER_HELD_ONLY',
    inputTraceOriginalSha256: ORIGINAL_SHA,
    nativeScripts: [{ pageId: 8, phase: 'install', world: 2417, sourceSha256: hash(heldSource) }],
  };
  debug.sendCommand = async (method, args) => {
    if (method === 'Debugger.enable')
      void Promise.resolve().then(() =>
        debug.emit('message', {}, 'Debugger.scriptParsed', { scriptId: 'owner' }),
      );
    if (method === 'Debugger.getScriptSource') return { scriptSource: heldSource };
    if (method === 'Debugger.getPossibleBreakpoints') return { locations: [args.start] };
    if (method === 'Debugger.setBreakpoint') {
      const id = String(++serial);
      points.set(id, args);
      return { breakpointId: id, actualLocation: args.location };
    }
    if (method === 'Debugger.evaluateOnCallFrame') {
      assert.equal(args.throwOnSideEffect, true);
      return { result: { value: {} } };
    }
    if (method === 'Debugger.removeBreakpoint') points.delete(args.breakpointId);
    if (method === 'Debugger.resume') debug.emit('message', {}, 'Debugger.resumed', {});
    return {};
  };
  const dispose = await attachHoverTrace({ id: 8, debugger: debug }, report, () => {});
  try {
    assert.equal(report.hoverTrace.limit, 46);
    assert.equal(points.size, 16);
    for (const [id, entry] of [...points]) {
      const kind = report.hoverTrace.points[Number(id) - 1].kind;
      if (!kind.startsWith('loading-')) continue;
      const life = {},
        context = {
          __aibrowseLife: life,
          __aibrowseSharedState: { life },
          ticket: { loading: new Set() },
        };
      assert.equal(vm.runInNewContext(entry.condition, context), kind === 'loading-track');
      context.ticket.loading.add({});
      assert.equal(vm.runInNewContext(entry.condition, context), true);
      context.__aibrowseSharedState.life = {};
      assert.equal(vm.runInNewContext(entry.condition, context), false);
      for (let n = 0; n < 2; n++) {
        debug.emit('message', {}, 'Debugger.paused', {
          hitBreakpoints: [id],
          callFrames: [
            {
              callFrameId: 'frame',
              functionName: kind === 'loading-track' ? 'trackLoading' : 'revoke',
              location: { scriptId: 'owner' },
            },
          ],
        });
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(points.has(id), n === 0);
      }
    }
    assert.equal(report.hoverTrace.totalOwnedPauses, 6);
    assert.equal(report.hoverTrace.resumed, 6);
    assert.equal(report.hoverDebugger.pauses, 6);
    assert.equal(report.hoverDebugger.resumes, 6);
    assert.equal(report.hoverDebugger.active, false);
  } finally {
    await dispose();
  }
  assert.equal(points.size, 0);
});
test('DOM观测不筛掉旧节点/未命中事件，32条上限并完整清理', () => {
  const listeners = new Map(),
    logs = [];
  class Element {
    matches() {
      return true;
    }
    textContent = 'fixture';
    isConnected = true;
    getBoundingClientRect() {
      return { x: 1, y: 2, width: 20, height: 10 };
    }
    contains(node) {
      return node === this;
    }
  }
  const first = new Element();
  let current = first;
  const document = {
    querySelectorAll: () => [current],
    getElementById: () => null,
    elementFromPoint: () => current,
    activeElement: null,
    hasFocus: () => true,
  };
  const window = {
    console: { log: (value) => logs.push(JSON.parse(value.slice(2))) },
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name, fn) => {
      assert.equal(listeners.get(name), fn);
      listeners.delete(name);
    },
  };
  const context = {
    document,
    window,
    Element,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', pointerEvents: 'auto' }),
    innerWidth: 800,
    innerHeight: 600,
  };
  const observer = vm.runInNewContext(
    `(${installControlObservation.toString()})('x:','selector',null,'fixture')`,
    context,
  );
  current = new Element();
  first.isConnected = false;
  for (let i = 0; i < 40; i++)
    listeners.get('mousemove')({
      type: 'mousemove',
      isTrusted: true,
      eventPhase: 1,
      target: current,
      clientX: 4,
      clientY: 5,
      composedPath: () => [current],
    });
  assert.equal(logs.length, 32);
  assert.equal(logs[0].pathRegistered, false);
  assert.equal(logs[0].pathCurrent, true);
  assert.equal(logs[0].state.same, false);
  assert.equal(observer.dispose().removed, 11);
  observer.dispose();
  assert.equal(listeners.size, 0);
});
test('诊断资格不调用整装oracle，预算/清理/身份缺失拒绝完成', () => {
  const report = {
    mode: 'DIAGNOSTIC_ONLY',
    diagnosticComplete: true,
    willQuit: true,
    clicks: [{ cleanup: { cleanup: { removed: 11 } } }],
    inputTrace: {
      sourceSha256: 'a'.repeat(64),
      totalOwnedPauses: 1,
      resumed: 1,
      pauses: [{}],
      limit: 14,
    },
  };
  const execution = { exitCode: 0, forced: false },
    accounting = { requests: 2, providerCalls: 1, rejected: 0 };
  assert.equal(evaluateDiagnostic(report, execution, true, accounting), true);
  for (const bad of [
    { ...report, mode: 'FULL' },
    { ...report, diagnosticComplete: false },
    { ...report, clicks: [{ cleanup: { failed: true } }] },
    { ...report, error: 'diagnostic failure' },
    { ...report, inputTrace: { ...report.inputTrace, resumed: 0 } },
    { ...report, inputTrace: { ...report.inputTrace, cleanupUnproven: true } },
  ])
    assert.equal(evaluateDiagnostic(bad, execution, true, accounting), false);
  assert.equal(
    evaluateDiagnostic(report, execution, true, { ...accounting, providerCalls: 21 }),
    false,
  );
});

test('held诊断允许保存产品红态但不容许双请求/缺阶段/残留暂停/整装声明', () => {
  const batch = { targetLanguage: 'zh-CN', paragraphs: [{ text: 'Hold old synthetic sentence.' }] };
  const report = {
    mode: 'HOVER_HELD_ONLY',
    completed: false,
    diagnosticComplete: true,
    willQuit: true,
    checks: Object.fromEntries(
      [
        'ordinaryEntry',
        'providerConfigured',
        'originalInstalled',
        'prepareWithoutTranslation',
        'originalMouseMode',
        'hoverTrustedTrigger',
        'noNativeExtension',
      ].map((key) => [key, true]),
    ),
    network: { denied: 0 },
    clicks: [{ cleanup: { destroyed: true } }],
    hoverHeldCleanup: { removed: 3 },
    hoverHeldDom: ['before-cancel', 'after-cancel', 'after-late-release'].map((phase) => ({
      phase,
      value: { childCount: 2 },
    })),
    hoverHeldDiagnostic: { heldIndex: 0, finalReadiness: { ready: true } },
    hoverSends: Array.from({ length: 5 }, () => ({
      before: { ready: true },
      after: { ready: true },
      transport: 'cdp',
    })),
    typedCalls: [{ ...batch, hoverOperation: { operationId: 'hover-1', generation: 1 } }],
    hoverTrace: {
      sourceSha256: 'a'.repeat(64),
      limit: 46,
      points: Object.keys(locateHover(heldSource, true)).map((kind) => ({ kind })),
      errors: [],
      pauses: [{}],
      totalOwnedPauses: 1,
      resumed: 1,
    },
    hoverDebugger: { active: false, pauses: 1, resumes: 1, truncated: false },
  };
  report.checks.hoverNoLateWrite = false;
  report.checks.hoverLoadingCleaned = false;
  const accounting = {
      requests: 2,
      providerCalls: 1,
      rejected: 0,
      batches: [batch],
      aborted: [0],
      released: [0],
    },
    execution = { exitCode: 0, forced: false };
  assert.equal(evaluateHeldDiagnostic(report, execution, true, accounting), true);
  assert.equal(evaluateDiagnostic(report, execution, true, accounting), false);
  for (const change of [
    (r) => {
      r.mode = 'FULL';
    },
    (r) => {
      r.completed = true;
    },
    (r) => {
      r.hoverHeldDom.pop();
    },
    (r) => {
      r.hoverHeldDom.reverse();
    },
    (r) => {
      r.hoverHeldCleanup.removed = 0;
    },
    (r) => {
      r.hoverTrace.points.pop();
    },
    (r) => {
      r.hoverTrace.limit = 47;
    },
    (r) => {
      r.hoverTrace.resumed = 0;
    },
    (r) => {
      r.hoverTrace.unownedPauses = 1;
    },
    (r) => {
      r.hoverTrace.errors.push({ failed: true });
    },
    (r) => {
      r.hoverDebugger.active = true;
    },
    (r) => {
      r.hoverDebugger.resumes = 0;
    },
    (r) => {
      r.hoverSends[0].before.ready = false;
    },
    (r) => {
      r.network.denied = 1;
    },
    (r) => {
      r.typedCalls[0].paragraphs[0].text = 'Other';
    },
    (r) => {
      delete r.checks.hoverLoadingCleaned;
    },
  ]) {
    const bad = globalThis.structuredClone(report);
    change(bad);
    assert.equal(evaluateHeldDiagnostic(bad, execution, true, accounting), false);
  }
  for (const change of [
    { providerCalls: 2 },
    { released: [] },
    { aborted: [] },
    { requests: 101 },
    { rejected: 1 },
  ])
    assert.equal(
      evaluateHeldDiagnostic(report, execution, true, { ...accounting, ...change }),
      false,
    );
  assert.equal(
    evaluateHeldDiagnostic(report, { ...execution, forced: true }, true, accounting),
    false,
  );
  assert.equal(evaluateHeldDiagnostic(report, execution, false, accounting), false);
});
test('全部串行patch后的固定原脚本含13原点和3个loading点且V8可暂停，不执行产品脚本', async () => {
  const root = process.env.AIBROWSE_INPUT_TRACE_ASSETS;
  assert(root, '必须提供固定原资产目录');
  const output = await build({
    entryPoints: ['src/main/translation/client-script.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(
    require,
    module,
    module.exports,
  );
  const assets = Object.fromEntries(
    ['content_main.js', 'manifest.json', 'default_config.content.json'].map((name) => [
      name,
      fs.readFileSync(path.join(root, name), 'utf8'),
    ]),
  );
  assert.equal(hash(assets['content_main.js']), ORIGINAL_SHA);
  const candidate = module.exports.buildClientScript(assets);
  assert.equal(Object.keys(locateHover(candidate.script)).length, 13);
  const points = locateHover(candidate.script, true);
  assert.equal(Object.keys(points).length, 16);
  const session = new Session();
  session.connect();
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      session.post(method, params, (error, result) => (error ? reject(error) : resolve(result)));
    });
  try {
    await send('Debugger.enable');
    await send('Runtime.enable');
    const compiled = await send('Runtime.compileScript', {
      expression: candidate.script,
      sourceURL: 'readonly-hover-breakpoint-qualification.js',
      persistScript: true,
    });
    assert(!compiled.exceptionDetails);
    assert(compiled.scriptId);
    for (const [kind, span] of Object.entries(points)) {
      const result = await send('Debugger.getPossibleBreakpoints', {
        start: {
          scriptId: compiled.scriptId,
          lineNumber: span.startLocation.line,
          columnNumber: span.startLocation.character,
        },
        end: {
          scriptId: compiled.scriptId,
          lineNumber: span.endLocation.line,
          columnNumber: span.endLocation.character,
        },
      });
      assert(result.locations.length > 0, kind + '缺少真实V8暂停位置');
    }
  } finally {
    session.disconnect();
  }
});
