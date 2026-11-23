/* global require, module, setTimeout, clearTimeout, document, window, getComputedStyle, innerWidth, innerHeight, HTMLInputElement, HTMLTextAreaElement */
/* eslint-disable @typescript-eslint/no-require-imports */
// Read-only debugger observations. Never install or mutate page code, or invoke a translation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { TextDecoder } = require('node:util');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const ts = require('typescript');
const ORIGINAL_SHA = '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e';
const hash = (source) => createHash('sha256').update(source).digest('hex');

function readAtomicSettings(directory) {
  assert(path.isAbsolute(directory), '设置观测目录必须是绝对路径');
  const store = path.join(directory, 'atomic-state-v1');
  for (const folder of [directory, store, path.join(store, 'blocks')]) {
    const stat = fs.lstatSync(folder);
    assert(stat.isDirectory() && !stat.isSymbolicLink(), '设置观测目录身份无效');
  }
  const stamp = (stat) => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
  const read = (file, limit) => {
    const before = fs.lstatSync(file);
    assert(
      before.isFile() && !before.isSymbolicLink() && before.nlink === 1 && before.size <= limit,
      '设置观测文件身份无效',
    );
    const bytes = fs.readFileSync(file);
    assert.equal(stamp(fs.lstatSync(file)), stamp(before), '设置观测文件读取期间变化');
    assert.equal(bytes.length, before.size, '设置观测文件长度变化');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { file, bytes, stamp: stamp(before), value: JSON.parse(text) };
  };
  const record = (value, keys) => {
    assert(value && typeof value === 'object' && !Array.isArray(value), '设置观测结构无效');
    assert.deepEqual(Object.keys(value).sort(), [...keys].sort(), '设置观测字段无效');
    return value;
  };
  const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
  const exact = (pattern, value) => typeof value === 'string' && pattern.exec(value)?.[0] === value;
  const marker = read(path.join(directory, 'atomic-state-v1.marker.json'), 4096);
  const mark = record(marker.value, ['version', 'phase', 'storeId']);
  assert(
    mark.version === 1 &&
      mark.phase === 'active' &&
      exact(new RegExp('^' + uuid + '$'), mark.storeId),
    '设置观测marker未激活',
  );
  const manifest = read(path.join(store, 'manifest.json'), 65536);
  const version = manifest.value?.version;
  const selected = record(manifest.value, [
    'version',
    'storeId',
    'generation',
    'settings',
    'glossary',
    'operation',
    ...(version === 2 ? ['settingsHistory', 'termHistory', 'receipts'] : []),
  ]);
  assert(
    (selected.version === 1 || selected.version === 2) &&
      selected.storeId === mark.storeId &&
      Number.isSafeInteger(selected.generation) &&
      selected.generation >= 1,
    '设置观测manifest身份无效',
  );
  if (selected.operation === null) assert.equal(selected.generation, 1);
  else {
    assert(selected.generation >= 2, '设置观测operation世代无效');
    const operation = record(selected.operation, ['id', 'intent']);
    assert(
      typeof operation.id === 'string' &&
        typeof operation.intent === 'string' &&
        exact(new RegExp('^' + (selected.generation - 1) + ':' + uuid + '$'), operation.id) &&
        exact(/^[a-f0-9]{64}$/, operation.intent),
      '设置观测operation身份无效',
    );
  }
  for (const kind of [
    'settings',
    'glossary',
    ...(version === 2 ? ['settingsHistory', 'termHistory'] : []),
  ]) {
    const reference = record(selected[kind], ['name', 'sha256']);
    assert(
      typeof reference.name === 'string' &&
        typeof reference.sha256 === 'string' &&
        exact(/^[a-f0-9]{64}$/, reference.sha256) &&
        exact(
          new RegExp('^' + kind + '-' + uuid + '-' + reference.sha256 + '\\.json$'),
          reference.name,
        ),
      '设置观测块引用无效',
    );
  }
  if (version === 2) {
    assert(
      Array.isArray(selected.receipts) && selected.receipts.length <= 64,
      '设置观测回执数组无效',
    );
    const ids = new Set();
    let previousGeneration = Number.POSITIVE_INFINITY;
    for (const value of selected.receipts) {
      const receipt = record(value, ['id', 'intent', 'generation', 'kind']);
      assert(
        Number.isSafeInteger(receipt.generation) &&
          receipt.generation >= 2 &&
          receipt.generation <= selected.generation &&
          receipt.generation < previousGeneration &&
          typeof receipt.id === 'string' &&
          exact(new RegExp('^' + (receipt.generation - 1) + ':' + uuid + '$'), receipt.id) &&
          !ids.has(receipt.id) &&
          typeof receipt.intent === 'string' &&
          exact(/^[a-f0-9]{64}$/, receipt.intent) &&
          [
            'backup-import',
            'settings-reset',
            'settings-restore',
            'glossary-restore',
            'history-delete',
          ].includes(receipt.kind) &&
          (receipt.id !== selected.operation?.id || receipt.intent === selected.operation.intent),
        '设置观测回执身份无效',
      );
      ids.add(receipt.id);
      previousGeneration = receipt.generation;
    }
  }
  const block = read(path.join(store, 'blocks', selected.settings.name), 16640);
  assert.equal(hash(block.bytes), selected.settings.sha256, '设置观测块字节摘要不符');
  const body = record(block.value, ['version', 'kind', 'genesis', 'state']);
  assert(
    body.version === 1 && body.kind === 'settings' && typeof body.genesis === 'boolean',
    '设置观测块类型无效',
  );
  const settings = record(body.state, ['version', 'revision', 'values']);
  assert(
    settings.version === 2 &&
      Number.isSafeInteger(settings.revision) &&
      settings.revision >= 0 &&
      body.genesis === (settings.revision === 0) &&
      settings.values &&
      typeof settings.values === 'object' &&
      !Array.isArray(settings.values) &&
      (settings.values.confirmSupportMouse === undefined ||
        typeof settings.values.confirmSupportMouse === 'boolean'),
    '设置观测snapshot无效',
  );
  for (const current of [marker, manifest, block])
    assert.equal(stamp(fs.lstatSync(current.file)), current.stamp, '设置观测snapshot读取期间变化');
  return {
    origin: 'atomic-state-v1',
    manifestVersion: selected.version,
    generation: selected.generation,
    manifestSha256: hash(manifest.bytes),
    blockSha256: selected.settings.sha256,
    settings,
  };
}

async function waitForCondition(label, read, milliseconds = 15000, interval = 80) {
  const deadline = performance.now() + milliseconds;
  while (performance.now() < deadline) {
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(read),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error(label + '超时')), deadline - performance.now());
        }),
      ]);
      if (result) return result;
    } finally {
      clearTimeout(timer);
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, Math.min(interval, deadline - performance.now()))),
    );
  }
  throw Error(label + '超时');
}

function expressions(kind) {
  const base = {
    gate: `({configEnabled:e.rule.inputConfig?.enableTargetLanguageBar!==false,dual:e.config.inputTranslationMode==='dual',confirmMouse:e.localConfig?.confirmSupportMouse===true,confirmMouseSet:e.localConfig?.confirmSupportMouse!=null,runtimeRE:typeof RE==='undefined'?null:!!RE,touchPoints:typeof navigator==='undefined'?null:navigator.maxTouchPoints,touchStart:typeof document==='undefined'?null:'ontouchstart' in document.documentElement})`,
    'after-write': `({showBar:typeof A==='undefined'?null:A,explicitlyHidden:e.showTargetLanguageBar===false,dual:r.config.inputTranslationMode==='dual',connected:o.isConnected,hasWritten:typeof w==='string',currentEqualsWritten:typeof w==='string'?(o.value===w):null})`,
    'write-failed': `({showBar:typeof A==='undefined'?null:A,connected:o.isConnected,hasWritten:typeof w==='string'})`,
    HO: `({expanded:t.expanded===true,keepUndo:t.keepUndo===true,connected:e.activeEle.isConnected})`,
    VYe: `({connected:e.activeEle.isConnected,hasBaseline:typeof b2==='string',baselineEqualsCurrent:typeof b2==='string'?e.activeEle.value===b2:null})`,
    remember: `({cancelled:ticket.cancelled,editing:ticket.editing,connected:ticket.element.isConnected,topologyStale:ticket.topology?.stale===true,receiptStale:receipt?.stale===true})`,
    bindBar: `({hasReceipt:!!value,currentReceipt:value===receipt,receiptStale:value?.stale===true,hostConnected:host.isConnected,sameDocument:host.ownerDocument===doc,controlCount:controls.length})`,
    revoke: `({alreadyCancelled:ticket.cancelled,editing:ticket.editing,disposed,connected:ticket.element.isConnected,sameDocument:ticket.element.ownerDocument===doc,topologyStale:ticket.topology?.stale===true,receiptStale:ticket.receipt?.stale===true,hasReceipt:!!receipt,currentReceiptForTicket:receipt?.ticket===ticket,receiptArmed:receipt?.armed===true,currentReceiptStale:receipt?.stale===true,valueSame:ticket.element.value===ticket.state.value,startSame:ticket.element.selectionStart===ticket.state.start,endSame:ticket.element.selectionEnd===ticket.state.end,directionSame:ticket.element.selectionDirection===ticket.state.direction,documentFocusSame:doc.activeElement===ticket.element,shadowInput:ticket.topology?.nodes?.length>0})`,
    mu: `({hasChip:typeof m1==='undefined'?null:!!m1,hasBar:typeof fr==='undefined'?null:!!fr,hasInput:typeof Fs==='undefined'?null:!!Fs})`,
    canExpand: `({trusted:event.isTrusted,hasReceipt:!!value,currentReceipt:value===receipt,stale:value?.stale===true,armed:value?.armed===true,hasTicket:!!value?.ticket,cancelled:value?.ticket?.cancelled===true,editing:value?.ticket?.editing===true,connected:value?.ticket?.element?.isConnected===true,hostCount:value?.hosts?.size,controlCount:value?.controls?.size,documentFocusSame:doc.activeElement===value?.ticket?.element,valueSame:value?.ticket?.element?.value===value?.state?.value})`,
  };
  assert(Object.hasOwn(base, kind), '未知输入观测类型');
  return {
    base: base[kind],
    // Calls are optional and side-effect checked separately so a rejection cannot hide base data.
    ...(kind === 'gate'
      ? {
          predicates: `({touchDevice:Ai(e.localConfig)===true,mobileDevice:!!Je().any,nativeTouch:NE()===true,pointerFine:globalThis.matchMedia('(pointer:fine)').matches,anyPointerFine:globalThis.matchMedia('(any-pointer:fine)').matches})`,
        }
      : {}),
  };
}

function locateInput(source) {
  const ast = ts.createSourceFile(
    'loaded-input.js',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  assert.equal(ast.parseDiagnostics.length, 0, '实际输入脚本语法不完整');
  function matching(root, predicate) {
    const found = [];
    function walk(node) {
      if (predicate(node)) found.push(node);
      ts.forEachChild(node, walk);
    }
    walk(root);
    return found;
  }
  function one(root, predicate, name) {
    const found = matching(root, predicate);
    assert.equal(found.length, 1, '实际输入接点不唯一:' + name);
    return found[0];
  }
  const fn = (name, root = ast) =>
    one(
      root,
      (node) =>
        (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) &&
        node.name?.text === name,
      name,
    );
  const call = (node, name) => ts.isCallExpression(node) && node.expression.getText(ast) === name;
  const guard = fn('createClientInputGuard'),
    l2 = fn('L2');
  // Value-control observations belong to this frozen implementation, not the routing wrapper.
  const directValues = guard.body.statements
    .flatMap((node) => (ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []))
    .filter((node) => ts.isIdentifier(node.name) && node.name.text === 'valueGuard');
  assert.equal(directValues.length, 1, '实际输入valueGuard直接声明不唯一');
  const valueInit = directValues[0].initializer;
  assert(
    valueInit &&
      call(valueInit, 'Object.freeze') &&
      valueInit.arguments.length === 1 &&
      ts.isObjectLiteralExpression(valueInit.arguments[0]),
    '实际输入valueGuard不是冻结实现对象',
  );
  const valueMethods = valueInit.arguments[0];
  const wrappers = guard.body.statements.filter((node) => ts.isReturnStatement(node));
  assert.equal(wrappers.length, 1, '实际输入路由包装器返回不唯一');
  const wrapper = wrappers[0].expression;
  assert(
    wrapper &&
      call(wrapper, 'Object.freeze') &&
      wrapper.arguments.length === 1 &&
      ts.isObjectLiteralExpression(wrapper.arguments[0]) &&
      wrapper.arguments[0].properties.some(
        (node) => ts.isSpreadAssignment(node) && node.expression.getText(ast) === 'valueGuard',
      ),
    '实际输入路由包装器未引用valueGuard',
  );
  const method = (name) => {
    const methods = valueMethods.properties.filter(
      (node) => ts.isMethodDeclaration(node) && node.name.getText(ast) === name,
    );
    assert.equal(methods.length, 1, '实际输入valueGuard方法不唯一:' + name);
    return methods[0];
  };
  const failed = one(
    l2,
    (node) => ts.isIfStatement(node) && node.expression.getText(ast).includes('R(U.text'),
    'initial write result',
  );
  const after = one(
    l2,
    (node) =>
      ts.isReturnStatement(node) &&
      matching(
        node,
        (part) => ts.isConditionalExpression(part) && part.condition.getText(ast) === 'A',
      ).length === 1,
    'after initial write',
  );
  const spans = {
    gate: fn('fKe').body.statements[0],
    'after-write': after,
    'write-failed': one(failed.thenStatement, (node) => call(node, 'mu'), 'write failure cleanup'),
    HO: fn('HO').body.statements[0],
    VYe: fn('VYe').body.statements[0],
    remember: method('remember').body.statements[1],
    bindBar: method('bindBar').body.statements[1],
    revoke: fn('revoke', guard).body.statements[0],
    mu: fn('mu').body.statements[0],
    canExpand: method('canExpand').body.statements[1],
  };
  for (const name of ['remember', 'bindBar']) assert(spans[name], '输入收据语句不完整');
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

function safeValues(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (!/^[a-zA-Z]{1,40}$/.test(key)) continue;
    if (item === null || typeof item === 'boolean') result[key] = item;
    else if (key === 'eventTime' && Number.isFinite(item) && item >= 0 && item <= 1e12)
      result[key] = item;
    else if (Number.isSafeInteger(item) && item >= 0 && item <= (key === 'timeout' ? 60000 : 256))
      result[key] = item;
  }
  return result;
}

function firstCodeOwner(report, pageId) {
  const candidates = (report.nativeScripts ?? []).filter(
    (record) =>
      record.phase === 'install' &&
      record.world === 2417 &&
      (pageId === undefined || record.pageId === pageId) &&
      /^[a-f0-9]{64}$/.test(record.sourceSha256 ?? ''),
  );
  const generation = Math.max(0, ...candidates.map((record) => record.documentGeneration ?? 0));
  const first = candidates.find((record) => (record.documentGeneration ?? 0) === generation);
  assert(first, '缺少当前文档首次2417代码owner');
  return first.sourceSha256;
}

async function attachReadOnlyTrace(page, report, persist, specification) {
  assert.equal(report.inputTraceOriginalSha256, ORIGINAL_SHA, '缺少固定原输入资产摘要');
  const expected = new Set([firstCodeOwner(report, page.id)]);
  const trace = (report[specification.key] = {
    scope: specification.scope,
    originalSha256: ORIGINAL_SHA,
    limit: specification.limit,
    pauses: [],
    points: [],
    errors: [],
    resumed: 0,
    totalOwnedPauses: 0,
    sourceSha256: null,
    clock: 'main performance.now; includes bounded debugger overhead',
    providerCallsByTool: 0,
  });
  const points = new Map(),
    pending = new Set(),
    counts = new Map();
  let selected = false,
    disabled = false,
    resolveReady,
    rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const timeout = setTimeout(() => rejectReady(Error('实际输入脚本断点准备超时')), 10000);
  const recordError = (stage) => {
    if (trace.errors.length < 20) trace.errors.push({ stage, failed: true });
  };
  async function removeOne(id) {
    if (!points.has(id)) return;
    try {
      await page.debugger.sendCommand('Debugger.removeBreakpoint', { breakpointId: id });
      points.delete(id);
    } catch {
      recordError('removeBreakpoint');
    }
  }
  async function remove() {
    disabled = true;
    for (const id of [...points.keys()]) await removeOne(id);
    if (points.size) {
      // This trace owns the Debugger domain. Do not leave live breakpoints after losing its listener.
      try {
        await page.debugger.sendCommand('Debugger.disable');
        points.clear();
        trace.domainDisabledAfterRemoveFailure = true;
      } catch {
        recordError('disable');
        trace.cleanupUnproven = true;
      }
    }
  }
  async function read(frame, expression) {
    try {
      const reply = await page.debugger.sendCommand('Debugger.evaluateOnCallFrame', {
        callFrameId: frame.callFrameId,
        expression,
        returnByValue: true,
        silent: true,
        throwOnSideEffect: true,
      });
      return {
        values: reply.exceptionDetails ? null : safeValues(reply.result?.value),
        exception: !!reply.exceptionDetails,
      };
    } catch {
      return { values: null, exception: true, commandFailed: true };
    }
  }
  const knownFrames = new Set([
    'fKe',
    'L2',
    'HO',
    'VYe',
    'D2',
    'Aw',
    'Cme',
    'M2',
    'Bme',
    'mu',
    'remember',
    'bindBar',
    'revoke',
    'observe',
    'checked',
    'valid',
    'prepare',
    'control',
    'step',
    'dispose',
    'begin',
    'promote',
    'canExpand',
    ...(specification.frames ?? []),
    'mutations',
  ]);
  async function paused(params) {
    const hits = (params.hitBreakpoints ?? []).filter((id) => points.has(id));
    if (!hits.length) {
      trace.unownedPauses = (trace.unownedPauses ?? 0) + 1;
      persist();
      return;
    }
    trace.totalOwnedPauses++;
    try {
      if (!disabled && trace.pauses.length < trace.limit) {
        const kind = points.get(hits[0]),
          frame = params.callFrames?.[0];
        assert(frame && frame.location.scriptId === trace.scriptId, '输入断点脚本身份不符');
        const row = {
          kind,
          observedAtMs: performance.now(),
          location: frame.location,
          stack: (params.callFrames ?? [])
            .slice(0, 6)
            .map((entry) =>
              entry.location.scriptId === trace.scriptId && knownFrames.has(entry.functionName)
                ? entry.functionName
                : '<other>',
            ),
        };
        trace.pauses.push(row);
        for (const [name, expression] of Object.entries(specification.expressions(kind)))
          row[name] = await read(frame, expression);
        row.lifecycle = await read(
          frame,
          `({lifeAvailable:typeof __aibrowseLife!=='undefined'&&typeof __aibrowseSharedState!=='undefined',lifeCurrent:typeof __aibrowseLife==='undefined'||typeof __aibrowseSharedState==='undefined'?null:__aibrowseLife===__aibrowseSharedState.life})`,
        );
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
        const allowance = specification.allowance?.[kind] ?? 1;
        if (counts.get(kind) >= allowance) for (const id of hits) await removeOne(id);
        if (trace.pauses.length >= trace.limit) await remove();
      }
    } catch {
      recordError('paused');
    } finally {
      if (trace.totalOwnedPauses >= trace.limit) await remove();
      try {
        await page.debugger.sendCommand('Debugger.resume');
        trace.resumed++;
      } catch {
        recordError('resume');
      }
      persist();
    }
  }
  async function parsed(params) {
    if (selected || disabled || params.executionContextAuxData?.isDefault === true) return;
    if (typeof params.length === 'number' && params.length < 1000000) return;
    const reply = await page.debugger.sendCommand('Debugger.getScriptSource', {
      scriptId: params.scriptId,
    });
    if (selected || disabled || !expected.has(hash(reply.scriptSource))) return;
    selected = true;
    trace.sourceSha256 = hash(reply.scriptSource);
    trace.scriptId = params.scriptId;
    trace.executionContextId = params.executionContextId ?? null;
    const spans = specification.locate(reply.scriptSource);
    for (const [kind, span] of Object.entries(spans)) {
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
      const location = choices.locations?.[0];
      assert(
        location && location.scriptId === params.scriptId,
        '实际输入接点没有可暂停位置:' + kind,
      );
      const result = await page.debugger.sendCommand('Debugger.setBreakpoint', {
        location,
        ...(specification.conditions?.[kind] ? { condition: specification.conditions[kind] } : {}),
      });
      points.set(result.breakpointId, kind);
      trace.points.push({ kind, range, actual: result.actualLocation });
    }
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
      .catch(() => {
        recordError('listener');
        rejectReady(Error('输入诊断准备失败'));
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
    await Promise.allSettled([...pending]);
    page.debugger.removeListener('message', listen);
    persist();
    throw error;
  }
  let disposed = false;
  return async () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(timeout);
    await remove();
    await Promise.allSettled([...pending]);
    page.debugger.removeListener('message', listen);
    persist();
  };
}
const inputTraceStates = new WeakMap();
async function attachInputTrace(page, report, persist) {
  assert(!inputTraceStates.has(page), '输入诊断已经装配');
  const state = (report.inputDebugger = {
    active: false,
    pauses: 0,
    resumes: 0,
    lastPauseAtMs: null,
    lastResumeAtMs: null,
    history: [],
    truncated: false,
  });
  inputTraceStates.set(page, { state, report });
  const observe = (_event, method) => {
    if (method !== 'Debugger.paused' && method !== 'Debugger.resumed') return;
    const atMs = performance.now();
    state.active = method === 'Debugger.paused';
    if (state.active) {
      state.pauses++;
      state.lastPauseAtMs = atMs;
    } else {
      state.resumes++;
      state.lastResumeAtMs = atMs;
    }
    if (state.history.length < 30)
      state.history.push({
        paused: state.active,
        atMs,
        pauses: state.pauses,
        resumes: state.resumes,
      });
    else state.truncated = true;
    persist();
  };
  page.debugger.on('message', observe);
  try {
    const dispose = await attachReadOnlyTrace(page, report, persist, {
      key: 'inputTrace',
      scope: 'read-only-input-gate-and-lifecycle',
      limit: 14,
      locate: locateInput,
      expressions,
      allowance: { mu: 3, revoke: 2, canExpand: 2 },
    });
    return async () => {
      try {
        await dispose();
      } finally {
        page.debugger.removeListener('message', observe);
        inputTraceStates.delete(page);
      }
    };
  } catch (error) {
    page.debugger.removeListener('message', observe);
    inputTraceStates.delete(page);
    throw error;
  }
}
function inputClickReadiness(page) {
  const entry = inputTraceStates.get(page);
  if (!entry)
    return {
      ready: page.debugger?.isAttached?.() !== true,
      traced: false,
      atMs: performance.now(),
    };
  const { state, report } = entry,
    trace = report.inputTrace;
  return {
    ready:
      state.active === false &&
      state.pauses === state.resumes &&
      state.pauses === trace?.totalOwnedPauses &&
      trace.totalOwnedPauses === trace.resumed &&
      !state.truncated &&
      !trace.cleanupUnproven &&
      !trace.unownedPauses,
    traced: true,
    atMs: performance.now(),
    paused: state.active,
    owned: trace?.totalOwnedPauses ?? null,
    resumed: trace?.resumed ?? null,
    debuggerPauses: state.pauses,
    debuggerResumes: state.resumes,
    lastPauseAtMs: state.lastPauseAtMs,
    lastResumeAtMs: state.lastResumeAtMs,
  };
}
async function waitForInputClickBarrier(page, label, timeoutMs = 3000) {
  return waitForCondition(
    label,
    async () => {
      const before = inputClickReadiness(page);
      if (!before.ready) return false;
      // Runs after the event's synchronous focus/guard handlers have returned.
      await page.executeJavaScript('document.readyState');
      const after = inputClickReadiness(page);
      return after.ready &&
        before.owned === after.owned &&
        before.debuggerPauses === after.debuggerPauses
        ? after
        : false;
    },
    timeoutMs,
    10,
  );
}
async function sendControlClick(page, point, attempt, persist, timeoutMs = 3000) {
  assert(
    Number.isInteger(point.x) && Number.isInteger(point.y) && point.x >= 0 && point.y >= 0,
    '点击坐标无效',
  );
  attempt.sends = [];
  for (const event of [
    { type: 'mouseMove', ...point },
    { type: 'mouseDown', button: 'left', clickCount: 1, ...point },
    { type: 'mouseUp', button: 'left', clickCount: 1, ...point },
  ]) {
    const before = await waitForInputClickBarrier(page, event.type + '发送前恢复屏障', timeoutMs);
    const current = inputClickReadiness(page);
    assert(
      current.ready &&
        current.owned === before.owned &&
        current.debuggerPauses === before.debuggerPauses,
      '点击发送前暂停状态变化',
    );
    const sent = {
      type: event.type,
      transport: 'electron',
      atMs: performance.now(),
      eventCountBefore: attempt.events.length,
      before: current,
    };
    attempt.sends.push(sent);
    persist();
    page.sendInputEvent(event);
    sent.returnedAtMs = performance.now();
    await waitForCondition(
      event.type + '可信事件送达',
      () =>
        attempt.events
          .slice(sent.eventCountBefore)
          .some(
            (row) =>
              row.type === event.type.toLowerCase() &&
              row.trusted === true &&
              row.expected === true &&
              row.clientX === point.x &&
              row.clientY === point.y,
          ),
      timeoutMs,
      10,
    );
    sent.deliveredAtMs = performance.now();
    // A completed click may close its own popup. No further input is sent into that page.
    const closedAfterClick = () =>
      event.type === 'mouseUp' &&
      page.isDestroyed() &&
      attempt.actual?.trusted === true &&
      attempt.actual.expected === true;
    try {
      sent.after = closedAfterClick()
        ? { ready: true, destroyedAfterClick: true, atMs: performance.now() }
        : await waitForInputClickBarrier(page, event.type + '处理后恢复屏障', timeoutMs);
    } catch (error) {
      if (!closedAfterClick()) throw error;
      sent.after = { ready: true, destroyedAfterClick: true, atMs: performance.now() };
    }
    persist();
  }
}
// Serialized only into the qualification page. It observes DOM and native event delivery, never invokes a product control.
function installFocusedEditableObservation(selector) {
  // Only the two synthetic fixture fields may expose their values to this diagnostic.
  const allowed = selector === '#value' || selector === '#area';
  const registered = allowed ? document.querySelector(selector) : null;
  return {
    read() {
      const current = allowed ? document.querySelector(selector) : null;
      const exact = !!registered && registered === current;
      const editable =
        current instanceof HTMLTextAreaElement ||
        (current instanceof HTMLInputElement && current.type === 'text');
      const rect = current?.getBoundingClientRect(),
        style = current ? getComputedStyle(current) : null;
      const x = rect ? Math.round(rect.x + rect.width / 2) : -1,
        y = rect ? Math.round(rect.y + rect.height / 2) : -1;
      const inViewport = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
      const hit = inViewport ? document.elementFromPoint(x, y) : null;
      const loading = hit?.closest('[class$="-input"]');
      const loadingMatches =
        !!current &&
        !!loading &&
        loading.parentElement === current.parentElement &&
        loading.classList.length === 1 &&
        loading.firstElementChild?.className === loading.className + '-loading' &&
        loading.children.length === 1;
      const hitKind =
        hit === current && !!current
          ? 'control'
          : loadingMatches
            ? 'input-loading'
            : hit
              ? 'other'
              : 'none';
      const visible =
        !!rect &&
        rect.width > 0 &&
        rect.height > 0 &&
        inViewport &&
        style?.display !== 'none' &&
        style?.visibility === 'visible' &&
        Number(style?.opacity) > 0;
      const focused = document.hasFocus(),
        active = !!current && document.activeElement === current;
      const enabled =
        editable && !current.disabled && !current.readOnly && !current.closest('[inert]');
      return {
        eligible:
          exact &&
          editable &&
          current.isConnected &&
          visible &&
          focused &&
          active &&
          enabled &&
          (hitKind === 'control' || hitKind === 'input-loading'),
        registeredSame: exact,
        editable,
        connected: current?.isConnected === true,
        visible,
        focused,
        active,
        enabled,
        disabled: current?.disabled === true,
        readOnly: current?.readOnly === true,
        hitKind,
        point: { x, y },
        rect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
        value: exact && editable ? current.value : null,
        start: exact && editable ? current.selectionStart : null,
        end: exact && editable ? current.selectionEnd : null,
      };
    },
  };
}

function installControlObservation(token, selector, shadowHost, label) {
  const scope = () => (shadowHost ? document.querySelector(shadowHost)?.shadowRoot : document);
  const controlText = (node) => {
    const text = node.textContent.trim();
    if (text) return text;
    // Pinned subtitle switches put their visible title beside an otherwise empty label.
    if (
      shadowHost ||
      window.location.href !== 'aibrowse-translation-ui://client/options.html#subtitle' ||
      node.tagName !== 'LABEL' ||
      !['subtitle.autoEnableSubtitle', 'subtitle.disabledSubtitle'].includes(node.htmlFor)
    )
      return '';
    const input = document.getElementById(node.htmlFor),
      nav = node.closest('div.nav'),
      labels = document.querySelectorAll('label[for=' + JSON.stringify(node.htmlFor) + ']');
    if (
      !node.isConnected ||
      !input ||
      input.tagName !== 'INPUT' ||
      input.type !== 'checkbox' ||
      input.name !== node.htmlFor ||
      input.disabled ||
      !input.isConnected ||
      !node.contains(input) ||
      labels.length !== 1 ||
      labels[0] !== node ||
      document.querySelectorAll('[id=' + JSON.stringify(node.htmlFor) + ']').length !== 1 ||
      !nav ||
      nav.querySelectorAll('input[type="checkbox"]').length !== 1
    )
      return '';
    return nav.textContent.trim();
  };
  const find = () =>
    [...(scope()?.querySelectorAll(selector) ?? [])].find((node) => controlText(node) === label) ??
    null;
  const registered = find(),
    ids = new WeakMap();
  let next = 0,
    count = 0,
    disposed = false;
  const id = (node) => {
    if (!node || typeof node !== 'object') return null;
    if (!ids.has(node)) ids.set(node, ++next);
    return ids.get(node);
  };
  const snapshot = (x, y) => {
    const current = find(),
      rect = current?.getBoundingClientRect(),
      style = current ? getComputedStyle(current) : null;
    let hit = Number.isFinite(x) && Number.isFinite(y) ? document.elementFromPoint(x, y) : null;
    for (let i = 0; i < 8 && hit?.shadowRoot; i++) {
      const child = hit.shadowRoot.elementFromPoint(x, y);
      if (!child || child === hit) break;
      hit = child;
    }
    return {
      registered: id(registered),
      current: id(current),
      same: registered === current,
      registeredConnected: registered?.isConnected === true,
      currentConnected: current?.isConnected === true,
      hovered: current?.matches(':hover') === true,
      hit: id(hit),
      hitTag: hit?.tagName ?? null,
      hitLoading: hit?.closest?.('[class$="-input"],[class$="-input-loading"]') != null,
      hitCurrent: !!current && (hit === current || current.contains(hit)),
      active: id(document.activeElement),
      focused: document.hasFocus(),
      viewport: { width: innerWidth, height: innerHeight },
      rect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
      style: style
        ? {
            display: style.display,
            visibility: style.visibility,
            pointerEvents: style.pointerEvents,
          }
        : null,
    };
  };
  const names = [
    'mousemove',
    'pointerdown',
    'mousedown',
    'pointerup',
    'mouseup',
    'click',
    'focusin',
    'focusout',
    'blur',
    'keydown',
    'keyup',
  ];
  const listener = (event) => {
    if (disposed || count >= 32) return;
    count++;
    const current = find(),
      path = event.composedPath();
    window.console.log(
      token +
        JSON.stringify({
          type: event.type,
          eventTime: event.timeStamp,
          trusted: event.isTrusted,
          phase: event.eventPhase,
          keyAlt: event.key === 'Alt',
          altModifier: event.altKey === true,
          keyCode: Number.isInteger(event.keyCode) ? event.keyCode : null,
          which: Number.isInteger(event.which) ? event.which : null,
          target: id(event.target),
          pathRegistered: path.includes(registered),
          pathCurrent: path.includes(current),
          expected: path.includes(current) && !!current,
          clientX: event.clientX ?? null,
          clientY: event.clientY ?? null,
          state: snapshot(event.clientX, event.clientY),
        }),
    );
  };
  for (const name of names) window.addEventListener(name, listener, true);
  return {
    snapshot,
    locate() {
      const current = find();
      if (!current || current.disabled === true || current.getBoundingClientRect().width <= 0)
        return { point: null, state: snapshot(null, null) };
      current.scrollIntoView({ block: 'center', behavior: 'instant' });
      const rect = current.getBoundingClientRect(),
        x = Math.round(rect.x + rect.width / 2),
        y = Math.round(rect.y + rect.height / 2),
        state = snapshot(x, y);
      return {
        point:
          state.same && state.hitCurrent && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight
            ? { x, y }
            : null,
        state,
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const name of names) window.removeEventListener(name, listener, true);
      return { removed: names.length, count };
    },
  };
}
module.exports = {
  readAtomicSettings,
  ORIGINAL_SHA,
  locateInput,
  expressions,
  safeValues,
  attachInputTrace,
  attachReadOnlyTrace,
  firstCodeOwner,
  installControlObservation,
  installFocusedEditableObservation,
  waitForCondition,
  inputClickReadiness,
  waitForInputClickBarrier,
  sendControlClick,
};
