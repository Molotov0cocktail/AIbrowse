/* global require, module, setTimeout, clearTimeout */
/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const ts = require('typescript');
const { locatePreact } = require('./content-preact-diagnostic.cjs');
const hash = (source) => createHash('sha256').update(source).digest('hex');

function observationExpression(kind) {
  const names =
    kind === 'render'
      ? ['ae', 'F', 'Yo', 'zn', 'pe', 'le', 'Ae', 'Hi']
      : kind === 'register'
        ? ['Yo', 'zn', 'Hi', 'En']
        : kind === 'cleanup'
          ? ['En']
          : [];
  const fields = names.flatMap((name) => [
    `${name}:typeof ${name}==='undefined'?null:${name}`,
    `${name}Available:typeof ${name}!=='undefined'`,
  ]);
  if (kind === 'render')
    fields.push(
      "rulePresent:typeof w!=='undefined'&&!!w",
      "entry:typeof w==='undefined'?null:w?.sidePanelEntry??null",
      "enableSide:typeof w==='undefined'?null:w?.enableSidePanel??null",
      "enablePin:typeof w==='undefined'?null:w?.enablePinSidePanel??null",
      "hoverDelay:typeof w==='undefined'?null:w?.hoverSidePanelDelay??null",
      "guideEnabled:typeof u==='undefined'?null:u?.config?.enableShowFloatingBallGuide??null",
      "guideTips:typeof u==='undefined'?null:u?.config?.isEnableGuideTips??null",
      "lifeAvailable:typeof __aibrowseLife!=='undefined'&&typeof __aibrowseSharedState!=='undefined'&&!!__aibrowseSharedState",
      "lifeCurrent:typeof __aibrowseLife==='undefined'||typeof __aibrowseSharedState==='undefined'||!__aibrowseSharedState?null:__aibrowseLife===__aibrowseSharedState.life",
    );
  return `({${fields.join(',')}})`;
}

function locateZlt(source) {
  const ast = ts.createSourceFile(
    'loaded-content.js',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const found = [];
  function walk(node, visit) {
    visit(node);
    ts.forEachChild(node, (child) => walk(child, visit));
  }
  walk(ast, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'Zlt') found.push(node);
  });
  assert.equal(found.length, 1, '实际Zlt接点必须唯一');
  const fn = found[0],
    timers = [];
  walk(fn, (node) => {
    if (
      ts.isCallExpression(node) &&
      node.arguments.length === 2 &&
      node.arguments[1].getText(ast) === 'Hi' &&
      ts.isArrowFunction(node.arguments[0]) &&
      node.arguments[0].body.getText(ast) === '{Q(!0)}'
    )
      timers.push(node);
  });
  assert.equal(timers.length, 1, '实际500ms显示定时器接点必须唯一');
  const timer = timers[0],
    callback = timer.arguments[0];
  let effect = timer.parent;
  while (effect && !ts.isArrowFunction(effect)) effect = effect.parent;
  assert(effect && ts.isBlock(effect.body));
  const cleanup = effect.body.statements.find(ts.isReturnStatement)?.expression;
  assert(cleanup && ts.isArrowFunction(cleanup) && ts.isBlock(cleanup.body));
  const render = fn.body.statements.filter(ts.isReturnStatement);
  assert.equal(render.length, 1);
  const spans = {
    render: render[0],
    // Pause after the native registration returns, when En has been initialized.
    register: cleanup.parent,
    fire: callback.body.statements[0],
    cleanup: cleanup.body.statements[0],
  };
  return Object.fromEntries(
    Object.entries(spans).map(([kind, node]) => [
      kind,
      {
        start: node.getStart(ast),
        end: node.end,
        startLocation: ast.getLineAndCharacterOfPosition(node.getStart(ast)),
        endLocation: ast.getLineAndCharacterOfPosition(node.end),
      },
    ]),
  );
}

async function attachZltTrace(page, report, persist, expectedSourceSha) {
  const trace = (report.zltTrace = {
    scope: 'read-only-closure',
    limit: 20,
    pauses: [],
    points: [],
    preactPoints: [],
    errors: [],
    sourceSha256: null,
    resumed: 0,
    clock: 'main performance.now at pause receipt; includes debugger overhead',
    codeOwnerSelection:
      expectedSourceSha === undefined ? 'any-recorded-install' : 'explicit-document-code-owner',
  });
  const expected = new Set(
    report.nativeScripts
      .filter(
        (x) =>
          x.phase === 'install' &&
          x.world === 2417 &&
          (expectedSourceSha === undefined || x.sourceSha256 === expectedSourceSha),
      )
      .map((x) => x.sourceSha256),
  );
  assert(expected.size > 0, '缺少实际2417装载脚本绑定');
  const points = new Map(),
    pending = new Set();
  let installPreact;
  const observations = new Map();
  let selected = false,
    resolveReady,
    rejectReady,
    disabled = false;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const timeout = setTimeout(() => rejectReady(Error('实际2417脚本断点准备超时')), 10000);
  async function remove() {
    if (disabled) return;
    disabled = true;
    for (const breakpointId of points.keys())
      await page.debugger.sendCommand('Debugger.removeBreakpoint', { breakpointId });
  }
  async function paused(params) {
    const observedAtMs = performance.now();
    const kinds = (params.hitBreakpoints ?? []).map((id) => points.get(id)).filter(Boolean);
    if (!kinds.length) return;
    try {
      if (kinds.length && trace.pauses.length < 20) {
        const frame = params.callFrames[0];
        const value = await page.debugger.sendCommand('Debugger.evaluateOnCallFrame', {
          callFrameId: frame.callFrameId,
          expression: observations.get(kinds[0]) ?? observationExpression(kinds[0]),
          returnByValue: true,
          silent: true,
          throwOnSideEffect: true,
        });
        let timerId = value.result?.value?.En ?? null;
        let timerIdSource = timerId === null ? null : 'original effect En';
        // The original fire closure need not retain En. Its lifecycle caller does
        // retain the registered id; read only the fixed pair from that stack.
        if (kinds.includes('fire')) {
          for (const caller of params.callFrames.slice(1, 5)) {
            if (caller.location.scriptId !== trace.scriptId) continue;
            const owner = await page.debugger.sendCommand('Debugger.evaluateOnCallFrame', {
              callFrameId: caller.callFrameId,
              expression:
                "({kind:typeof key==='undefined'?null:key,id:typeof id==='undefined'?null:id})",
              returnByValue: true,
              silent: true,
              throwOnSideEffect: true,
            });
            if (
              !owner.exceptionDetails &&
              owner.result?.value?.kind === 'setTimeout' &&
              Number.isSafeInteger(owner.result.value.id)
            ) {
              timerId = owner.result.value.id;
              timerIdSource = 'lifecycle caller id';
              break;
            }
          }
        }
        let lifecycle = null;
        if (kinds.includes('render')) {
          try {
            const state = await page.debugger.sendCommand('Debugger.evaluateOnCallFrame', {
              callFrameId: frame.callFrameId,
              expression:
                "({active:typeof __aibrowseLife==='undefined'?null:__aibrowseLife.isActive()})",
              returnByValue: true,
              silent: true,
              throwOnSideEffect: true,
            });
            lifecycle = {
              active: state.exceptionDetails ? null : (state.result?.value?.active ?? null),
              exception: !!state.exceptionDetails,
            };
          } catch {
            lifecycle = { active: null, exception: true, commandFailed: true };
          }
        }
        trace.pauses.push({
          kinds,
          observedAtMs,
          timerId,
          timerIdSource,
          location: frame.location,
          values: value.result?.value ?? null,
          exception: !!value.exceptionDetails,
          lifecycle,
        });
        if (
          kinds.includes('render') &&
          value.result?.value?.F === false &&
          value.result?.value?.Yo === true &&
          installPreact
        ) {
          const install = installPreact;
          installPreact = undefined;
          await install();
          trace.preactArmedAtMs = observedAtMs;
        }
        if (trace.pauses.length >= 20) await remove();
      }
    } catch (error) {
      trace.errors.push(String(error.message).slice(0, 200));
    } finally {
      try {
        await page.debugger.sendCommand('Debugger.resume');
        trace.resumed++;
      } catch (error) {
        trace.errors.push('恢复失败:' + String(error.message).slice(0, 160));
      }
      persist();
    }
  }
  async function parsed(params) {
    if (selected || disabled || (typeof params.length === 'number' && params.length < 1000000))
      return;
    const value = await page.debugger.sendCommand('Debugger.getScriptSource', {
      scriptId: params.scriptId,
    });
    if (selected || !expected.has(hash(value.scriptSource))) return;
    selected = true;
    trace.sourceSha256 = hash(value.scriptSource);
    trace.scriptId = params.scriptId;
    trace.executionContextId = params.executionContextId;
    const spans = locateZlt(value.scriptSource);
    async function install(entries) {
      for (const [kind, span] of Object.entries(entries)) {
        const range = {
          start: {
            scriptId: params.scriptId,
            lineNumber: span.startLocation.line,
            columnNumber: span.startLocation.character,
          },
          end: {
            scriptId: params.scriptId,
            lineNumber: span.endLocation.line,
            columnNumber: span.endLocation.character,
          },
        };
        const choices = await page.debugger.sendCommand('Debugger.getPossibleBreakpoints', range);
        const location = choices.locations.find(
          (candidate) =>
            kind !== 'register' ||
            candidate.lineNumber < spans.cleanup.startLocation.line ||
            (candidate.lineNumber === spans.cleanup.startLocation.line &&
              candidate.columnNumber < spans.cleanup.startLocation.character),
        );
        assert(location, '实际原接点没有可暂停位置:' + kind);
        const result = await page.debugger.sendCommand('Debugger.setBreakpoint', {
          location,
          ...(span.condition ? { condition: span.condition } : {}),
        });
        points.set(result.breakpointId, kind);
        if (span.expression) observations.set(kind, span.expression);
        (kind.startsWith('preact-') ? trace.preactPoints : trace.points).push({
          kind,
          range,
          actual: result.actualLocation,
        });
      }
    }
    installPreact = () => install(locatePreact(value.scriptSource));
    await install(spans);
    clearTimeout(timeout);
    persist();
    resolveReady();
  }
  function listen(_event, method, params) {
    const task =
      method === 'Debugger.paused'
        ? paused(params)
        : method === 'Debugger.scriptParsed'
          ? parsed(params)
          : null;
    if (!task) return;
    pending.add(task);
    void task
      .catch((error) => {
        trace.errors.push(String(error.message).slice(0, 200));
        rejectReady(error);
        persist();
      })
      .finally(() => pending.delete(task));
  }
  page.debugger.on('message', listen);
  try {
    await page.debugger.sendCommand('Debugger.enable');
    await ready;
  } catch (error) {
    clearTimeout(timeout);
    await remove();
    page.debugger.removeListener('message', listen);
    throw error;
  }
  return async () => {
    clearTimeout(timeout);
    await remove();
    await Promise.allSettled([...pending]);
    page.debugger.removeListener('message', listen);
    persist();
  };
}
module.exports = { locateZlt, attachZltTrace, observationExpression };
