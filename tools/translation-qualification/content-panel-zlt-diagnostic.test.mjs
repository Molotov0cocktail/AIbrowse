import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers';
const { locateZlt, observationExpression, attachZltTrace } = createRequire(import.meta.url)(
  './content-panel-zlt-diagnostic.cjs',
);

test('fire从同脚本生命周期caller读取实际句柄，留时钟且始终resume', async () => {
  const debug = new EventEmitter();
  const breakpoints = [];
  let resumes = 0;
  debug.sendCommand = async (method, args) => {
    if (method === 'Debugger.enable')
      void Promise.resolve().then(() => {
        debug.emit('message', {}, 'Debugger.scriptParsed', { scriptId: 'latest' });
        debug.emit('message', {}, 'Debugger.scriptParsed', { scriptId: '10' });
      });
    if (method === 'Debugger.getScriptSource')
      return {
        scriptSource: args.scriptId === 'latest' ? '/*later activation*/' + original : original,
      };
    if (method === 'Debugger.getPossibleBreakpoints') return { locations: [args.start] };
    if (method === 'Debugger.setBreakpoint') {
      const breakpointId = String(breakpoints.length);
      breakpoints.push(breakpointId);
      return { breakpointId, actualLocation: args.location };
    }
    if (method === 'Debugger.evaluateOnCallFrame') {
      assert.equal(args.throwOnSideEffect, true);
      const scope = args.callFrameId === 'caller' ? { key: 'setTimeout', id: 42 } : {};
      return { result: { value: vm.runInNewContext(args.expression, scope) } };
    }
    if (method === 'Debugger.resume') resumes++;
    return {};
  };
  const report = {
    nativeScripts: [
      {
        phase: 'install',
        world: 2417,
        sourceSha256: createHash('sha256').update(original).digest('hex'),
      },
      {
        phase: 'install',
        world: 2417,
        sourceSha256: createHash('sha256')
          .update('/*later activation*/' + original)
          .digest('hex'),
      },
    ],
  };
  const dispose = await attachZltTrace(
    { debugger: debug },
    report,
    () => {},
    report.nativeScripts[0].sourceSha256,
  );
  debug.emit('message', {}, 'Debugger.paused', {
    hitBreakpoints: [breakpoints[2]],
    callFrames: [
      { callFrameId: 'fire', location: { scriptId: '10' } },
      { callFrameId: 'caller', location: { scriptId: '10' } },
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  await dispose();
  assert.equal(report.zltTrace.pauses[0].timerId, 42);
  assert.equal(report.zltTrace.pauses[0].timerIdSource, 'lifecycle caller id');
  assert.equal(report.zltTrace.pauses[0].exception, false);
  assert(Number.isFinite(report.zltTrace.pauses[0].observedAtMs));
  assert.equal(resumes, 1);
  assert.equal(report.zltTrace.resumed, 1);
  assert.equal(report.zltTrace.scriptId, '10');
  assert.equal(report.zltTrace.codeOwnerSelection, 'explicit-document-code-owner');
});
const original =
  'function Zlt(e){let ae=false,F=false,Yo=true,zn=false,pe=true,le=false,Ae=false,Hi=500;K(()=>{if(!Yo)return;let En=globalThis.setTimeout(()=>{Q(!0)},Hi);return()=>{globalThis.clearTimeout(En)}},[Yo]);return d("div",{})}';
test('从实际AST而非硬编码字节推导四个观测范围', () => {
  for (const source of [original, '\n/*prefix*/\n' + original]) {
    const spans = locateZlt(source);
    assert.deepEqual(Object.keys(spans), ['render', 'register', 'fire', 'cleanup']);
    assert.equal(source.slice(spans.fire.start, spans.fire.end), 'Q(!0)');
    assert.match(source.slice(spans.cleanup.start, spans.cleanup.end), /clearTimeout\(En\)/);
    assert.match(source.slice(spans.register.start, spans.register.end), /^return\(\)=>/);
    assert(spans.register.start > source.indexOf('},Hi)'));
    assert.match(source.slice(spans.render.start, spans.render.end), /^return d/);
  }
});

test('callback缺少render闭包变量：旧表达式失败，分frame读数保留缺失事实', () => {
  const cleanupScope = { En: 17 };
  assert.throws(
    () => vm.runInNewContext('({ae,F,Yo,zn,pe,le,Ae,Hi})', cleanupScope),
    /not defined/,
  );
  const cleanup = vm.runInNewContext(observationExpression('cleanup'), cleanupScope);
  assert.equal(cleanup.En, 17);
  assert.equal(cleanup.EnAvailable, true);
  const render = vm.runInNewContext(observationExpression('render'), {
    ae: false,
    F: false,
    Yo: true,
  });
  assert.equal(render.ae, false);
  assert.equal(render.Yo, true);
  assert.equal(render.Hi, null);
  assert.equal(render.HiAvailable, false);
  assert.deepEqual(Object.keys(vm.runInNewContext(observationExpression('fire'), {})), []);
  const registration = vm.runInNewContext(observationExpression('register'), {
    En: 91,
    Hi: 500,
    Yo: true,
  });
  assert.equal(registration.En, 91);
  assert.equal(registration.Hi, 500);
  assert.equal(registration.znAvailable, false);
});
test('原函数或计时接点缺失与重复均停止，不猜其它位置', () => {
  assert.throws(() => locateZlt('function Other(){}'));
  assert.throws(() => locateZlt(original + original));
  assert.throws(() => locateZlt(original.replace('Q(!0)', 'Q(!1)')));
});
test('同一代码owner的旧新闭包按life对象辨别；缺失不能默认为当前', () => {
  const first = {},
    second = {},
    shared = { life: first };
  const scope = { __aibrowseLife: first, __aibrowseSharedState: shared };
  assert.equal(vm.runInNewContext(observationExpression('render'), scope).lifeCurrent, true);
  shared.life = second;
  assert.equal(vm.runInNewContext(observationExpression('render'), scope).lifeCurrent, false);
  scope.__aibrowseLife = second;
  assert.equal(vm.runInNewContext(observationExpression('render'), scope).lifeCurrent, true);
  assert.equal(vm.runInNewContext(observationExpression('render'), {}).lifeCurrent, null);
});
