/* global require, module */
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs');
const path = require('node:path');
const C = require('./selection-ui-contract.cjs');
const { createSelectionDelivery } = require('./selection-ui-delivery.cjs');

function selectionMouseEvent(event) {
  const type = { mouseMove: 'mouseMoved', mouseDown: 'mousePressed', mouseUp: 'mouseReleased' }[
    event.type
  ];
  if (
    !type ||
    !Number.isInteger(event.x) ||
    !Number.isInteger(event.y) ||
    event.x < 0 ||
    event.y < 0 ||
    (event.button !== undefined && event.button !== 'left')
  )
    throw Error('划词鼠标输入形状无效');
  if (event.type !== 'mouseMove' && (event.button !== 'left' || event.clickCount !== 1))
    throw Error('划词点击必须单击左键');
  return {
    type,
    x: event.x,
    y: event.y,
    button: event.button ?? 'none',
    buttons: event.type === 'mouseUp' ? 0 : event.button === 'left' ? 1 : 0,
    clickCount: event.type === 'mouseMove' ? 0 : 1,
    pointerType: 'mouse',
  };
}

// No private guard calls or direct original-function calls. Positive selection is native mouse input.
module.exports = async function runSelection({
  page,
  win,
  tab,
  report,
  check,
  until,
  delay,
  invoke,
  capture,
  persist,
  live,
  root,
  selectionStage = 'positive',
  diagnosticOnly = false,
}) {
  if (!['positive', 'full'].includes(selectionStage)) throw Error('划词场景阶段无效');
  if (diagnosticOnly && (selectionStage !== 'positive' || report.mode !== 'DIAGNOSTIC_ONLY'))
    throw Error('划词只读诊断模式无效');
  report.selectionStage = selectionStage;
  report.selectionInputTransport = 'cdp';
  report.selectionSends = [];
  report.selectionEvents = [];
  report.selectionDrags = [];
  report.selectionControls = [];
  const delivery = await createSelectionDelivery({ page, win, C, report, persist, until });
  let disposeTrace = null;
  const phase = (value) => delivery.phase(value);
  const read = () =>
    page.executeJavaScript(
      `(()=>{const h=document.getElementById(${JSON.stringify(C.modalHost)}),r=h?.shadowRoot,icon=document.getElementById(${JSON.stringify(C.iconHost)})?.shadowRoot?.querySelector(${JSON.stringify(C.iconSelector)});return {modal:!!h,result:r?.querySelector(${JSON.stringify(C.resultSelector)})?.textContent?.trim()??'',close:!!r?.querySelector(${JSON.stringify(C.closeSelector)}),icon:!!icon,selection:document.getSelection()?.toString()??'',source:document.getElementById(${JSON.stringify(C.sourceId)})?.textContent,held:document.getElementById(${JSON.stringify(C.heldId)})?.textContent}})()`,
    );
  const send = (event, role) => delivery.send(selectionMouseEvent(event), role);
  const focus = async () => {
    win.focus();
    page.focus();
    await until(
      '划词用户页实际焦点',
      async () =>
        win.isFocused() &&
        page.isFocused() &&
        (await page.executeJavaScript('document.hasFocus()')),
      3000,
    );
    await delivery.barrier('真实用户窗口焦点');
  };
  const point = (host, selector) =>
    page.executeJavaScript(
      `(()=>{const h=document.getElementById(${JSON.stringify(host)}),e=h?.shadowRoot?.querySelector(${JSON.stringify(selector)});if(!e)return null;const r=e.getBoundingClientRect(),style=getComputedStyle(e);if(r.width<=0||r.height<=0||style.display==='none'||style.visibility==='hidden')return null;const p={x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};if(p.x<0||p.y<0||p.x>=innerWidth||p.y>=innerHeight)return null;let hit=document.elementFromPoint(p.x,p.y);for(let i=0;hit?.shadowRoot&&i<8;i++){const next=hit.shadowRoot.elementFromPoint(p.x,p.y);if(!next||next===hit)break;hit=next}return hit&&(hit===e||e.contains(hit))?{...p,host:h.id,selector:${JSON.stringify(selector)},visible:true,hit:true}:null})()`,
    );
  const click = async (host, selector, name) => {
    await phase(name);
    await focus();
    let previous = null;
    const p = await until(
      name + '实际原控件稳定几何命中',
      async () => {
        const value = await point(host, selector),
          stable = value && previous?.x === value.x && previous?.y === value.y;
        previous = value;
        return stable ? value : null;
      },
      8000,
    );
    report.selectionControls.push({ phase: name, ...p });
    persist();
    const role = selector === C.iconSelector ? 'icon' : 'close';
    await send({ type: 'mouseMove', x: p.x, y: p.y }, role);
    await send({ type: 'mouseDown', button: 'left', clickCount: 1, x: p.x, y: p.y }, role);
    await send({ type: 'mouseUp', button: 'left', clickCount: 1, x: p.x, y: p.y }, role);
    await until(
      name + '可信点击实际送达',
      () =>
        report.selectionEvents.some(
          (e) =>
            e.phase === name &&
            e.type === 'click' &&
            e.trusted === true &&
            e.role === (selector === C.iconSelector ? 'icon' : 'close'),
        ),
      2000,
    );
  };
  const drag = async (id, text, name) => {
    await phase(name);
    await focus();
    const p = await page.executeJavaScript(
      `(()=>{const e=document.getElementById(${JSON.stringify(id)});if(!e||e.childNodes.length!==1||e.firstChild.nodeType!==3||e.textContent!==${JSON.stringify(text)})return null;const range=document.createRange();range.selectNodeContents(e);const rects=Array.from(range.getClientRects());if(rects.length!==1)return null;const r=rects[0],start={x:Math.ceil(r.left),y:Math.round(r.y+r.height/2)},end={x:Math.ceil(r.right)+1,y:start.y};if(start.x<0||start.y<0||end.x>=innerWidth||end.y>=innerHeight)return null;return {start,end,geometryOnly:true}})()`,
    );
    if (!p) throw Error('划词合成句必须是可见单行Text；不重排页面迁就命中');
    const item = { phase: name, id, expected: text, ...p };
    report.selectionDrags.push(item);
    persist();
    await delivery.read();
    const before = await read();
    if (before.selection !== '') throw Error('划词拖选开始前仍有旧选区');
    item.startedCollapsed = true;
    await send({ type: 'mouseMove', ...p.start });
    await send({ type: 'mouseDown', button: 'left', clickCount: 1, ...p.start });
    for (let step = 1; step <= 12; step++)
      await send({
        type: 'mouseMove',
        button: 'left',
        x: Math.round(p.start.x + ((p.end.x - p.start.x) * step) / 12),
        y: p.start.y,
      });
    await send({ type: 'mouseUp', button: 'left', clickCount: 1, ...p.end });
    const result = await until(
      name + '实际选区全文',
      async () => {
        const value = await read();
        return value.selection === text ? value : null;
      },
      3000,
    );
    item.actual = result.selection;
    item.trustedMouseup = report.selectionEvents.some(
      (e) =>
        e.phase === name &&
        e.type === 'mouseup' &&
        e.trusted === true &&
        e.selection === text &&
        e.role === (id === C.sourceId ? 'source' : 'held'),
    );
    check(name + 'Trusted', item.trustedMouseup);
    persist();
    return until(name + '原图标出现', () => point(C.iconHost, C.iconSelector), 8000);
  };
  const clearSelection = async (name, allowNeutralComparison = false) => {
    await phase(name);
    await focus();
    const geometry = await page.executeJavaScript(
      `(()=>{const e=document.getElementById(${JSON.stringify(C.blankId)});if(!e)return null;const range=document.createRange();range.selectNodeContents(e);const r=range.getBoundingClientRect();const x=Math.ceil(r.left)+8,y=Math.round(r.y+r.height/2);return r.width>40&&r.height>0&&x>=0&&y>=0&&x+16<innerWidth&&y<innerHeight&&document.elementFromPoint(x,y)===e?{x,y}:null})()`,
    );
    if (!geometry) throw Error('划词中性点击区域没有真实可见几何');
    let selectedPoint = geometry;
    try {
      await send({ type: 'mouseMove', ...selectedPoint }, 'blank');
    } catch (error) {
      const sent = report.selectionSends[0];
      if (
        !allowNeutralComparison ||
        !sent?.returned ||
        sent.echo ||
        sent.observed?.early ||
        sent.observed?.late
      )
        throw error;
      report.selectionDelivery.baselineMoveFailure = String(error);
      await delivery.enableNeutralComparison();
      await phase(name + '-debugger-neutral');
      selectedPoint = { x: geometry.x + 16, y: geometry.y };
      await send({ type: 'mouseMove', ...selectedPoint }, 'blank');
    }
    await send({ type: 'mouseDown', button: 'left', clickCount: 1, ...selectedPoint }, 'blank');
    await send({ type: 'mouseUp', button: 'left', clickCount: 1, ...selectedPoint }, 'blank');
    const empty = await until(
      '真实点击清除旧选区',
      async () => {
        const value = await delivery.read();
        return value.late.selection === '' && value.late.collapsed === true ? value : null;
      },
      2000,
    );
    const events = empty.late.rows.filter(
      (row) =>
        row.observer === 'window' &&
        row.phase === report.selectionPhase &&
        row.trusted === true &&
        row.role === 'blank' &&
        row.x === selectedPoint.x &&
        row.y === selectedPoint.y,
    );
    if (!['mousedown', 'mouseup', 'click'].every((type) => events.some((row) => row.type === type)))
      throw Error('真实清选区缺少完整可信点击链');
    const result = {
      phase: report.selectionPhase,
      ...selectedPoint,
      selection: '',
      collapsed: true,
      trustedDownUpClick: true,
      noTyped: report.typedCalls.length === 0 && live().providerCalls === 0,
    };
    report.selectionClears ??= [];
    report.selectionClears.push(result);
    persist();
    return result;
  };
  try {
    await phase('synthetic-selection');
    await page.executeJavaScript(
      `(()=>{const e=document.getElementById(${JSON.stringify(C.sourceId)}),r=document.createRange();r.selectNodeContents(e);const s=getSelection();s.removeAllRanges();s.addRange(r);for(const type of ['mousedown','mouseup','click'])e.dispatchEvent(new MouseEvent(type,{bubbles:true,composed:true,button:0}));})()`,
    );
    await delay(850);
    report.selectionSynthetic = {
      typed: report.typedCalls.length,
      provider: live().providerCalls,
      ui: await read(),
    };
    check(
      'selectionSyntheticDenied',
      report.selectionSynthetic.typed === 0 &&
        report.selectionSynthetic.provider === 0 &&
        !report.selectionSynthetic.ui.modal &&
        !report.selectionSynthetic.ui.icon,
    );
    await clearSelection('selection-clear', true);
    check('selectionNativeClear', report.selectionClears[0].noTyped);
    await drag(C.sourceId, C.source, 'selection-drag');
    await phase('synthetic-icon');
    await page.executeJavaScript(
      `document.getElementById(${JSON.stringify(C.iconHost)}).shadowRoot.querySelector(${JSON.stringify(C.iconSelector)}).dispatchEvent(new MouseEvent('click',{bubbles:true,composed:true}))`,
    );
    await delay(450);
    report.selectionSyntheticIcon = {
      typed: report.typedCalls.length,
      provider: live().providerCalls,
      ui: await read(),
    };
    check(
      'selectionSyntheticIconDenied',
      report.selectionSyntheticIcon.typed === 0 &&
        report.selectionSyntheticIcon.provider === 0 &&
        !report.selectionSyntheticIcon.ui.modal,
    );
    if (diagnosticOnly)
      disposeTrace = await require('./selection-ui-diagnostic.cjs').attachSelectionTrace(
        page,
        report,
        persist,
        (state) => delivery.enableReadOnlyDiagnostic(state),
      );
    await click(C.iconHost, C.iconSelector, 'selection-icon');
    if (diagnosticOnly) {
      await delay(750);
      await delivery.barrier('诊断结束实际恢复屏障');
      const observed = await read();
      report.selectionDiagnostic = {
        firstObservedGate: require('./selection-ui-diagnostic.cjs').firstObservedGate(
          report.selectionTrace,
        ),
        ui: {
          modal: observed.modal,
          icon: observed.icon,
          close: observed.close,
          resultPresent: observed.result.length > 0,
          selectionExpected: observed.selection === C.source,
        },
        typedCalls: report.typedCalls.length,
        providerCalls: live().providerCalls,
      };
      await capture(page, 'selection-first-failure-diagnostic');
      report.selectionDiagnosticCompleted = true;
      persist();
      return;
    }
    const expected = '合成译文 ' + C.target + ' ' + C.source;
    report.selectionResult = await until(
      '原划词浮层实际译文',
      async () => {
        const value = await read();
        return value.modal && value.result === expected ? value : null;
      },
      12000,
    );
    check(
      'selectionOriginalResult',
      report.selectionResult.close && report.typedCalls.length === 1 && live().providerCalls === 1,
    );
    report.selectionSnapshot = await invoke('page', 'snapshot', tab.id);
    check(
      'selectionSourceProjection',
      report.selectionSnapshot?.visibleText?.includes(C.source) === true &&
        !JSON.stringify(report.selectionSnapshot).includes('合成译文'),
    );
    await capture(page, 'original-selection-result');
    await click(C.modalHost, C.closeSelector, 'selection-close');
    report.selectionClosed = await until(
      '原划词关闭',
      async () => {
        const value = await read();
        return !value.modal ? value : null;
      },
      5000,
    );
    check(
      'selectionClose',
      report.selectionClosed.source === C.source &&
        report.typedCalls.length === 1 &&
        live().providerCalls === 1,
    );
    if (selectionStage === 'full') {
      await clearSelection('selection-held-clear');
      await drag(C.heldId, C.held, 'selection-held-drag');
      await click(C.iconHost, C.iconSelector, 'selection-held-icon');
      const held = await until(
        '划词等待中的替身请求',
        () => {
          const index = live().batches.findIndex((b) =>
            b.paragraphs.some((p) => p.text === C.held),
          );
          return index >= 0 ? { index } : null;
        },
        10000,
      );
      await until(
        '等待时原浮层存在',
        async () => {
          const value = await read();
          return value.modal && value.close ? value : null;
        },
        5000,
      );
      await click(C.modalHost, C.closeSelector, 'selection-held-close');
      await until('关闭后撤销真实等待请求', () => live().aborted.includes(held.index), 5000);
      const before = await read();
      held.closedBeforeRelease = !before.modal;
      fs.writeFileSync(path.join(root, 'release-' + held.index), 'release', { flag: 'wx' });
      await until('旧响应实际释放', () => live().released.includes(held.index), 5000);
      await delay(500);
      const after = await read();
      report.selectionHeld = {
        ...held,
        aborted: live().aborted.includes(held.index),
        released: live().released.includes(held.index),
        modalAbsent: !after.modal,
        lateResultAbsent: after.result === '',
        sourceUnchanged: after.held === C.held,
      };
      check(
        'selectionHeldCancelled',
        report.selectionHeld.aborted && report.selectionHeld.closedBeforeRelease,
      );
      check(
        'selectionNoLateModal',
        report.selectionHeld.released &&
          report.selectionHeld.modalAbsent &&
          report.selectionHeld.lateResultAbsent &&
          report.selectionHeld.sourceUnchanged,
      );
    }
    check('noNativeExtension', page.session.extensions.getAllExtensions().length === 0);
  } catch (error) {
    report.selectionFailure = { phase: report.selectionPhase, message: String(error) };
    try {
      await capture(page, 'selection-failed-' + report.selectionPhase);
    } catch {
      report.selectionFailureCaptureFailed = true;
    }
    throw error;
  } finally {
    try {
      if (disposeTrace) await disposeTrace();
    } catch {
      report.selectionTraceCleanupFailed = true;
    }
    try {
      report.selectionLastUi = await read();
      await delivery.dispose();
    } catch {
      report.selectionDiagnosticCleanupFailed = true;
    }
    persist();
  }
};
module.exports.selectionMouseEvent = selectionMouseEvent;
