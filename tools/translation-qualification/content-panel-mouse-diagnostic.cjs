/* global require, module, setTimeout */
/* eslint-disable @typescript-eslint/no-require-imports */
// Diagnostic observations only: no application state setters or synthesized DOM events.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { attachZltTrace } = require('./content-panel-zlt-diagnostic.cjs');
module.exports = async function diagnoseMouse({
  page,
  win,
  report,
  persist,
  deep,
  ball,
  guide,
  point,
  native,
  capture,
}) {
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const prefix = 'content-mouse:' + randomUUID() + ':';
  const evidence = (report.mouseDiagnostic = {
    scope: 'input-delivery-only',
    events: [],
    moves: [],
    snapshots: [],
    complete: false,
  });
  const observe = (details) => {
    if (!details.message?.startsWith(prefix) || evidence.events.length >= 240) return;
    try {
      evidence.events.push(JSON.parse(details.message.slice(prefix.length)));
      persist();
    } catch {
      /* Diagnostic parse failures do not grant authority. */
    }
  };
  page.on('console-message', observe);
  let attached = false;
  let disposeZlt;
  const view = win.contentView.children.find((child) => child.webContents === page);
  assert(view, '用户view缺失');
  async function snapshot(label, p) {
    const dom = await page.executeJavaScript(
      `(()=>{const all=${deep},ball=${ball};const shape=e=>{if(!e)return null;const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {tag:e.tagName,id:e.id,class:String(e.className),rect:r.toJSON(),opacity:s.opacity,pointerEvents:s.pointerEvents,visibility:s.visibility}};let hit=document.elementFromPoint(${p.x},${p.y});const hits=[];while(hit){hits.push(shape(hit));const next=hit.shadowRoot?.elementFromPoint(${p.x},${p.y});if(!next||next===hit)break;hit=next}return {focus:document.hasFocus(),visibility:document.visibilityState,viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},ball:shape(ball),container:shape(all.find(e=>e.classList.contains('imt-fb-container'))),close:shape(all.find(e=>e.classList.contains('imt-fb-close-button'))),gear:shape(all.find(e=>e.classList.contains('imt-fb-round-button'))),hits,containsHit:!!ball&&(ball===hit||ball.contains(hit))}})()`,
    );
    evidence.snapshots.push({
      label,
      point: p,
      windowContentPoint: { x: view.getBounds().x + p.x, y: view.getBounds().y + p.y },
      screenPointAtUnitZoom:
        page.getZoomFactor() === 1
          ? {
              x: win.getContentBounds().x + view.getBounds().x + p.x,
              y: win.getContentBounds().y + view.getBounds().y + p.y,
            }
          : null,
      window: win.getBounds(),
      content: win.getContentBounds(),
      view: view.getBounds(),
      ownerFocused: win.isFocused(),
      pageFocused: page.isFocused(),
      zoom: page.getZoomFactor(),
      dom,
    });
    persist();
  }
  async function move(method, phase, p) {
    await page.executeJavaScript(`globalThis.__qualificationMousePhase=${JSON.stringify(phase)}`);
    evidence.moves.push({ method, phase, point: p, eventIndex: evidence.events.length });
    persist();
    if (method === 'cdp')
      await page.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: p.x,
        y: p.y,
        button: 'none',
        buttons: 0,
        pointerType: 'mouse',
      });
    else page.sendInputEvent({ type: 'mouseMove', ...p });
    await delay(60);
    await snapshot(phase + '-60ms', p);
    await delay(640);
    await snapshot(phase + '-700ms', p);
  }
  async function traverse(method, label) {
    const p = await point(ball);
    assert(p, '原主球缺失');
    await move(method, label + '-outside', { x: Math.max(20, Math.round(p.x / 2)), y: 40 });
    await move(method, label + '-inside', p);
  }
  try {
    assert(!page.debugger.isAttached(), '本场不得抢占其它debugger');
    page.debugger.attach('1.3');
    attached = true;
    disposeZlt = await attachZltTrace(page, report, persist);
    win.show();
    win.focus();
    page.focus();
    await page.executeJavaScript(
      `(()=>{const all=${deep};const targets=[['document',document],['container',all.find(e=>e.classList.contains('imt-fb-container'))],['ball',${ball}]];const shape=e=>e?{tag:e.tagName,id:e.id,class:typeof e.className==='string'?e.className:String(e.className??'')}:null;let count=0;for(const [observer,target] of targets){if(!target)continue;for(const type of ['mouseover','mouseout','mouseenter','mouseleave','mousemove'])target.addEventListener(type,event=>{if(count++>=240)return;console.log(${JSON.stringify(prefix)}+JSON.stringify({observer,type,trusted:event.isTrusted,phase:globalThis.__qualificationMousePhase??'initial',x:event.clientX,y:event.clientY,movementX:event.movementX,movementY:event.movementY,buttons:event.buttons,touch:event.sourceCapabilities?.firesTouchEvents??null,target:shape(event.target),related:shape(event.relatedTarget),path:event.composedPath().slice(0,10).map(shape),time:performance.now()}))},true)}return true})()`,
    );
    await traverse('sendInputEvent', 'guide-present');
    if (await point(guide)) {
      await native(guide, '诊断关闭原引导');
      evidence.guideDismissed = true;
    } else evidence.guideDismissed = false;
    await traverse('sendInputEvent', 'guide-dismissed');
    await traverse('cdp', 'cdp-guide-dismissed');
    await capture(page, 'mouse-diagnostic-user-page');
    evidence.complete = true;
    persist();
  } finally {
    await disposeZlt?.();
    if (attached && !page.isDestroyed() && page.debugger.isAttached()) page.debugger.detach();
    page.removeListener('console-message', observe);
  }
};
