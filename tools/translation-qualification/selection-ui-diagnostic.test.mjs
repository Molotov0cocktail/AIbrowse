/* global process, structuredClone */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers';
import { test } from 'node:test';
import { build } from 'esbuild';
import ts from 'typescript';
import {
  LIMIT,
  locateSelection,
  selectionExpressions,
  safeSelectionValues,
  attachSelectionTrace,
  firstObservedGate,
  evaluateSelectionDiagnostic,
} from './selection-ui-diagnostic.cjs';

const hash = (value) => createHash('sha256').update(value).digest('hex');
async function load(name) {
  const built = await build({
      entryPoints: ['src/main/translation/' + name + '.ts'],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
    }),
    module = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(
    createRequire(import.meta.url),
    module,
    module.exports,
  );
  return module.exports;
}
const [guard, input, hover, selection] = await Promise.all([
  load('client-selection-guard'),
  load('client-input-patch'),
  load('client-hover-patch'),
  load('client-selection-patch'),
]);
const original = fs.readFileSync(
  path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/content_main.js',
  ),
  'utf8',
);
const originalHash = hash(original);
assert.equal(originalHash, '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e');
const source =
  'const guard=' +
  guard.createClientSelectionGuard.toString() +
  ';' +
  selection.patchClientSelection(
    hover.patchClientHover(input.patchClientInput(original, original), original),
    original,
  );
const [clientScript, clientAssets] = await Promise.all([
  load('client-script'),
  load('client-assets'),
]);
const assets = clientAssets.readClientAssets(
  path.join(
    process.env.LOCALAPPDATA,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0',
  ),
);
const fullPrepared = clientScript.buildActivatedClientScript(
  assets,
  {
    version: 2,
    revision: 1,
    values: {
      service: 'aibrowse-model',
      sourceLanguage: 'auto',
      targetLanguage: 'zh-CN',
      interfaceLanguage: 'zh-CN',
      translationMode: 'dual',
      translationPosition: 'after',
      translationTheme: 'underline',
      pcFloatBall: { enable: false },
      confirmSupportMouse: true,
    },
  },
  'http://127.0.0.1/fixture',
  { leaseId: 'synthetic-selection-document', nonce: 'a'.repeat(32) },
);

test('完整真实buildActivatedClientScript输出的16接点必须可定位，不用guard片段代替整装', () => {
  assert.equal(fullPrepared.sha256, hash(fullPrepared.script));
  assert.equal(Object.keys(locateSelection(fullPrepared.script)).length, 16);
});
const outBytes = fs.readFileSync('out/main/index.js', 'utf8');
function namedFunction(text, name) {
  const ast = ts.createSourceFile('ordinary.js', text, 99, true, 1),
    found = [];
  const visit = (node) => {
    if (
      (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) &&
      node.name?.text === name
    )
      found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.equal(found.length, 1);
  return { node: found[0], ast };
}
const originalGuardSpan = namedFunction(fullPrepared.script, 'createClientSelectionGuard'),
  actualOutGuard = namedFunction(outBytes, 'createClientSelectionGuard'),
  fullOrdinaryShape =
    fullPrepared.script.slice(0, originalGuardSpan.node.getStart(originalGuardSpan.ast)) +
    actualOutGuard.node.getText(actualOutGuard.ast) +
    fullPrepared.script.slice(originalGuardSpan.node.end);
test('普通out实际guard嵌入完整Builder输出仍定位16门，覆盖Rollup valid2局部重命名', () => {
  assert.equal(Object.keys(locateSelection(fullOrdinaryShape)).length, 16);
});

function fixture(options = {}) {
  const debug = new EventEmitter(),
    calls = [],
    points = new Map(),
    report = {
      inputTraceOriginalSha256: originalHash,
      nativeScripts: [
        {
          phase: 'install',
          world: 2417,
          pageId: 7,
          documentGeneration: 2,
          sourceSha256: hash(fullOrdinaryShape),
        },
      ],
    };
  let serial = 0;
  debug.sendCommand = async (method, input) => {
    calls.push({ method, input });
    if (method === 'Debugger.enable')
      void Promise.resolve().then(() => {
        for (const [scriptId, isDefault] of [
          ['main', true],
          ['wrong-hash', false],
          ['owned', false],
        ])
          debug.emit('message', {}, 'Debugger.scriptParsed', {
            scriptId,
            executionContextId: 2417,
            executionContextAuxData: { isDefault },
          });
      });
    if (method === 'Debugger.getScriptSource')
      return {
        scriptSource: input.scriptId === 'wrong-hash' ? 'SECRET wrong program' : fullOrdinaryShape,
      };
    if (method === 'Debugger.getPossibleBreakpoints')
      return {
        locations: [
          { ...input.start, ...(options.outside ? { lineNumber: input.end.lineNumber + 1 } : {}) },
        ],
      };
    if (method === 'Debugger.setBreakpoint') {
      if (options.installError && serial === 2) throw Error('SECRET install error');
      const breakpointId = 'point-' + ++serial;
      points.set(breakpointId, input.location);
      return { breakpointId, actualLocation: input.location };
    }
    if (method === 'Debugger.evaluateOnCallFrame') {
      assert.equal(input.throwOnSideEffect, true);
      assert.equal(input.silent, true);
      assert.equal(input.returnByValue, true);
      if (options.rejectedExpression) return { exceptionDetails: { text: 'SECRET omitted' } };
      return {
        result: {
          value: {
            trusted: true,
            count: 2,
            text: 'SECRET source',
            key: 'SECRET key',
            nested: { value: 'SECRET body' },
          },
        },
      };
    }
    if (method === 'Debugger.removeBreakpoint') points.delete(input.breakpointId);
    if (method === 'Debugger.disable') points.clear();
    if (method === 'Debugger.resume' && options.actualResume !== false)
      void Promise.resolve().then(() => debug.emit('message', {}, 'Debugger.resumed', {}));
    return {};
  };
  const flush = () => new Promise(setImmediate);
  const pause = async (kind, { unknown = false, foreignFrame = false } = {}) => {
    const row = report.selectionTrace.points.find((item) => item.kind === kind);
    const pair = [...points].find(
      ([, location]) =>
        location.lineNumber === row.actual.lineNumber &&
        location.columnNumber === row.actual.columnNumber,
    );
    assert(pair);
    debug.emit('message', {}, 'Debugger.paused', {
      hitBreakpoints: [unknown ? 'unknown' : pair[0]],
      callFrames: [
        {
          callFrameId: 'frame',
          functionName: 'control',
          location: { scriptId: foreignFrame ? 'foreign' : 'owned' },
        },
        {
          callFrameId: 'other',
          functionName: 'SECRET body function',
          location: { scriptId: 'foreign' },
        },
      ],
    });
    await flush();
  };
  return { page: { id: 7, debugger: debug }, debug, calls, points, report, pause, flush };
}

test('当前生产guard+固定原插件16接点唯一；未知/重复guard与原入口fail closed', () => {
  const points = locateSelection(source);
  assert.equal(Object.keys(points).length, 16);
  assert.equal(new Set(Object.values(points).map((point) => point.start)).size, 16);
  for (const kind of Object.keys(points)) {
    assert(points[kind].start < points[kind].end);
    assert.equal(typeof selectionExpressions(kind), 'string');
    assert(
      !/takeRecords|__aibrowseSelection\.|\bvalid\(|\bactive\(|\bcontrolUnchanged\(/.test(
        selectionExpressions(kind),
      ),
    );
  }
  assert.throws(
    () => locateSelection(source + ';' + guard.createClientSelectionGuard.toString()),
    /定位失败/,
  );
  assert.throws(() => locateSelection('const noGuard=true'), /定位失败/);
  assert.throws(() => selectionExpressions('unknown'));
});

test('记录只接受布尔/null/有界计数，正文/Key/原错误字符串不进入报告', () => {
  assert.deepEqual(
    safeSelectionValues({
      ok: true,
      count: 20000,
      tooLarge: 20001,
      text: 'SECRET',
      nested: { text: 'SECRET' },
      nan: NaN,
      negative: -1,
      record0ChildList: false,
    }),
    { ok: true, count: 20000, record0ChildList: false },
  );
});

test('实际编译器局部重命名从AST绑定，snapshot属性与event/snapshot局部不会混读', () => {
  const point = locateSelection(source)['control-entry'],
    selection = {},
    snapshot = { stale: false, epoch: 1 },
    selections = new WeakMap([[selection, snapshot]]),
    roots = new WeakMap([[selection, { stale: false }]]);
  const result = vm.runInNewContext(selectionExpressions('control-entry', point.bindings), {
    [point.bindings.event]: { isTrusted: true, type: 'click' },
    selection,
    selections,
    controlRoots: roots,
    epoch: 1,
    disposed: false,
  });
  assert.equal(result.trusted, true);
  assert.equal(result.hasSnapshot, true);
  assert.equal(result.snapshotStale, false);
  assert.equal(result.epochSame, true);
  const valid = locateSelection(source)['valid-refused-state'];
  const state = vm.runInNewContext(selectionExpressions('valid-refused-state', valid.bindings), {
    [valid.bindings.snapshot]: snapshot,
    epoch: 1,
    disposed: false,
  });
  assert.equal(state.snapshotStale, false);
  assert.equal(state.epochSame, true);
});

test('只绑定当前2417首次代码owner摘要；读取sideeffect拒绝也自动真实恢复且不外泄', async () => {
  const f = fixture({ rejectedExpression: true }),
    dispose = await attachSelectionTrace(f.page, f.report, () => {});
  await f.pause('control-entry');
  await dispose();
  await dispose();
  const trace = f.report.selectionTrace;
  assert.equal(trace.sourceSha256, hash(fullOrdinaryShape));
  assert.equal(trace.totalPauses, 1);
  assert.equal(trace.actualResumes, 1);
  assert.equal(trace.resumeCommands, 1);
  assert.equal(trace.pauses[0].expressionRejected, true);
  assert.equal(trace.pauses[0].values, null);
  assert.equal(trace.cleanupComplete, true);
  assert.equal(f.debug.listenerCount('message'), 0);
  assert.equal(f.points.size, 0);
  assert(!JSON.stringify(f.report).includes('SECRET'));
  assert(
    !f.calls.some(
      (entry) => entry.method === 'Debugger.getScriptSource' && entry.input.scriptId === 'main',
    ),
  );
});

test('未知断点或同ID不同script不能归属，仍自动恢复并移除全部自有断点', async () => {
  for (const mode of [{ unknown: true }, { foreignFrame: true }]) {
    const f = fixture(),
      dispose = await attachSelectionTrace(f.page, f.report, () => {});
    await f.pause('control-entry', mode);
    await dispose();
    assert.equal(f.report.selectionTrace.ownedPauses, 0);
    assert.equal(f.report.selectionTrace.unownedPauses, 1);
    assert.equal(f.report.selectionTrace.actualResumes, 1);
    assert.equal(f.report.selectionTrace.pauses.length, 0);
    assert.equal(f.points.size, 0);
    assert.equal(firstObservedGate(f.report.selectionTrace), 'unknown-pause');
  }
});

test('最多12暂停后移除所有接点，每点只观察一次，不把预算截断视为完整因果链', async () => {
  const f = fixture(),
    dispose = await attachSelectionTrace(f.page, f.report, () => {});
  const kinds = f.report.selectionTrace.points.slice(0, LIMIT).map((point) => point.kind);
  for (const kind of kinds) await f.pause(kind);
  await dispose();
  assert.equal(f.report.selectionTrace.totalPauses, 12);
  assert.equal(f.points.size, 0);
  assert.equal(f.report.selectionTrace.actualResumes, 12);
  assert.equal(firstObservedGate(f.report.selectionTrace), 'pause-budget-censored');
});

test('Debugger.resume命令成功不能冒充实际Debugger.resumed，清理状态保持未证', async () => {
  const f = fixture({ actualResume: false }),
    dispose = await attachSelectionTrace(f.page, f.report, () => {});
  await f.pause('control-entry');
  await dispose();
  assert.equal(f.report.selectionTrace.resumeCommands, 1);
  assert.equal(f.report.selectionTrace.actualResumes, 0);
  assert.equal(f.report.selectionTrace.paused, true);
  assert.equal(f.report.selectionTrace.cleanupComplete, false);
});

test('安装失败及实际暂停位置越界自动清断点，错误仅记固定阶段', async () => {
  for (const mode of [{ installError: true }, { outside: true }]) {
    const f = fixture(mode);
    await assert.rejects(attachSelectionTrace(f.page, f.report, () => {}));
    assert.equal(f.points.size, 0);
    assert.equal(f.debug.listenerCount('message'), 0);
    assert(!JSON.stringify(f.report).includes('SECRET'));
    const failure = f.report.selectionTrace.errors.find((row) => row.stage === 'listener');
    assert.equal(failure.pointKind, mode.installError ? 'retireIcon-entry' : 'control-entry');
    assert.equal(
      failure.prepareStage,
      mode.installError ? 'install-breakpoint' : 'possible-breakpoints',
    );
    assert.equal(failure.errorKind, mode.installError ? 'tool-error' : 'assertion');
  }
});

test('诊断完成只证明有界观察，不接受FULL/缺世界/未知pause/只发resume/超Provider', async () => {
  const f = fixture(),
    dispose = await attachSelectionTrace(f.page, f.report, () => {});
  await f.pause('control-entry');
  await dispose();
  const trace = f.report.selectionTrace;
  const report = {
      ...f.report,
      mode: 'DIAGNOSTIC_ONLY',
      selectionStage: 'positive',
      selectionDiagnosticCompleted: true,
      completed: true,
      willQuit: true,
      error: null,
      network: { denied: 0 },
      checks: Object.fromEntries(
        [
          'ordinaryEntry',
          'providerConfigured',
          'originalInstalled',
          'prepareWithoutTranslation',
          'originalMouseMode',
          'selectionSyntheticDenied',
          'selectionNativeClear',
          'selection-dragTrusted',
          'selectionSyntheticIconDenied',
        ].map((key) => [key, true]),
      ),
      selectionDelivery: { mode: 'read-only-diagnostic', pauses: 1, resumes: 1, paused: false },
      selectionControls: [{ phase: 'selection-icon', x: 10, y: 12 }],
      selectionEvents: [
        { phase: 'selection-icon', type: 'click', role: 'icon', trusted: true, x: 10, y: 12 },
      ],
      selectionDiagnostic: { firstObservedGate: firstObservedGate(trace) },
    },
    execution = { exitCode: 0, forced: false },
    accounting = { requests: 1, rejected: 0, providerCalls: 0 };
  assert.equal(evaluateSelectionDiagnostic(report, execution, true, accounting), true);
  for (const change of [
    (value) => {
      value.mode = 'FULL';
    },
    (value) => {
      value.selectionTrace.nonDefaultContext = false;
    },
    (value) => {
      value.selectionTrace.actualResumes = 0;
    },
    (value) => {
      value.selectionTrace.unownedPauses = 1;
    },
    (value) => {
      value.selectionDiagnostic.firstObservedGate = 'wrong';
    },
  ]) {
    const bad = structuredClone(report);
    change(bad);
    assert.equal(evaluateSelectionDiagnostic(bad, execution, true, accounting), false);
  }
  assert.equal(
    evaluateSelectionDiagnostic(report, execution, true, { ...accounting, providerCalls: 2 }),
    false,
  );
});
