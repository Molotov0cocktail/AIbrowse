/* global require, module */
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const {
  hoverReadiness,
  waitForHoverBarrier,
  sendHoverEvent,
} = require('./hover-ui-diagnostic.cjs');
// Uses the ordinary input harness's product entry, isolated profile, network gate and budget.
module.exports = async function runHover({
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
}) {
  const heldOnly = report.mode === 'HOVER_HELD_ONLY';
  const token = 'native-hover:' + randomUUID() + ':';
  report.hoverEvents = [];
  report.hoverSends = [];
  report.hoverHeldDom = [];
  const readHeld = async (phase) => {
    const value = await page.executeJavaScript(
      `(()=>{const e=document.querySelector('#hover-held');if(!e)return {missing:true};const html=e.outerHTML;return {text:e.textContent.slice(0,1024),innerText:e.innerText.slice(0,1024),html:html.slice(0,16384),truncated:html.length>16384,childCount:e.childNodes.length,firstChildOriginal:e.firstChild?.nodeType===3&&e.firstChild.nodeValue==='Hold old synthetic sentence.',children:Array.from(e.childNodes).slice(0,16).map((n,index)=>({index,type:n.nodeType,connected:n.isConnected})),descendants:Array.from(e.querySelectorAll('*')).slice(0,64).map(n=>({tag:n.tagName,id:n.id,class:n.getAttribute('class'),connected:n.isConnected}))}})()`,
    );
    report.hoverHeldDom.push({ phase, atMs: performance.now(), value });
    persist();
  };
  const observe = (details) => {
    if (!details.message?.startsWith(token) || report.hoverEvents.length >= 128) return;
    report.hoverEvents.push({
      ...JSON.parse(details.message.slice(token.length)),
      receivedAtMs: performance.now(),
    });
    persist();
  };
  page.on('console-message', observe);
  await page.executeJavaScript(
    `(()=>{const types=['mousemove','keydown','keyup'];const listener=e=>console.log(${JSON.stringify(token)}+JSON.stringify({type:e.type,trusted:e.isTrusted,key:e.key??null,altModifier:e.altKey===true,clientX:e.clientX??null,clientY:e.clientY??null,id:e.target.id??null}));for(const type of types)document.addEventListener(type,listener,true);Object.defineProperty(globalThis,${JSON.stringify(token)},{configurable:true,value:()=>{for(const type of types)document.removeEventListener(type,listener,true);return types.length}})})()`,
  );
  const point = (selector) => {
    const expected =
      selector === '#hover-source'
        ? 'A green bicycle waits near the library.'
        : 'Hold old synthetic sentence.';
    return page.executeJavaScript(
      `(()=>{const e=document.querySelector(${JSON.stringify(selector)});const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=walker.nextNode();n;n=walker.nextNode()){if(n.nodeValue.trim()!==${JSON.stringify(expected)})continue;const range=document.createRange();range.selectNodeContents(n);const r=Array.from(range.getClientRects()).find(r=>r.width>0&&r.height>0);if(!r)continue;const p={x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};const hit=document.elementFromPoint(p.x,p.y);if(hit===e||e.contains(hit))return p;}return null})()`,
    );
  };
  const trigger = async (selector) => {
    const p = await until('原悬停实际命中', () => point(selector));
    win.focus();
    page.focus();
    await send({ type: 'mouseMove', x: 10, y: 10 });
    await send({ type: 'mouseMove', ...p });
    await send({ type: 'keyDown', keyCode: 'Alt' });
    await send({ type: 'keyUp', keyCode: 'Alt' });
  };
  const send = async (event) => {
    const phase = event.type + ':' + report.hoverSends.length;
    const barrier = await waitForHoverBarrier(page, report, phase + '原注册恢复屏障');
    const before = hoverReadiness(report);
    if (
      !before.ready ||
      before.owned !== barrier.owned ||
      before.debuggerPauses !== barrier.debuggerPauses
    )
      throw Error('悬停发送前暂停状态变化');
    const sent = {
      phase,
      before,
      atMs: performance.now(),
      eventCountBefore: report.hoverEvents.length,
      transport: 'cdp',
    };
    report.hoverSends.push(sent);
    await sendHoverEvent(page, event);
    sent.returnedAtMs = performance.now();
    await until(
      phase + '可信修饰事件',
      () =>
        report.hoverEvents
          .slice(sent.eventCountBefore)
          .some(
            (row) =>
              row.type === event.type.toLowerCase() &&
              row.trusted === true &&
              (event.type === 'mouseMove'
                ? row.clientX === event.x && row.clientY === event.y
                : row.key === 'Alt' && row.altModifier === (event.type === 'keyDown')),
          ),
      2000,
    );
    sent.deliveredAtMs = performance.now();
    sent.after = await waitForHoverBarrier(page, report, phase + '事件恢复屏障');
    persist();
  };
  try {
    if (!heldOnly) {
      await page.executeJavaScript(
        `(()=>{const e=document.querySelector('#hover-source');e.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:100,clientY:70}));for(const type of ['keydown','keyup'])e.dispatchEvent(new KeyboardEvent(type,{bubbles:true,key:'Alt',code:'AltLeft',altKey:true}));})()`,
      );
      await delay(850);
      check('hoverSyntheticDenied', report.typedCalls.length === 0 && live().providerCalls === 0);
      await trigger('#hover-source');
      await until('原悬停译文', () =>
        page.executeJavaScript(
          `document.querySelector('#hover-source').textContent.includes('合成译文 zh-CN')`,
        ),
      );
      check('hoverResult', report.typedCalls.length === 1 && live().providerCalls === 1);
      report.hoverSnapshot = await invoke('page', 'snapshot', tab.id);
      check(
        'hoverSourceProjection',
        report.hoverSnapshot?.headings?.some(
          (item) => item.text === 'A green bicycle waits near the library.',
        ) === true && !report.hoverSnapshot.visibleText?.includes('合成译文'),
      );
      await capture(page, 'original-hover-result');
      await trigger('#hover-source');
      await until('原悬停还原', () =>
        page.executeJavaScript(
          `document.querySelector('#hover-source').innerText.trim()==='A green bicycle waits near the library.'`,
        ),
      );
      check('hoverRestore', live().providerCalls === 1);
    }
    await trigger('#hover-held');
    const held = await until('悬停替身实际等待', () => {
      const index = live().batches.findIndex((batch) =>
        batch.paragraphs.some((p) => p.text.startsWith('Hold old synthetic sentence')),
      );
      return index >= 0 ? { index } : null;
    });
    await readHeld('before-cancel');
    await send({ type: 'mouseMove', x: 10, y: 10 });
    await until('鼠标移开取消悬停请求', () => live().aborted.includes(held.index));
    await readHeld('after-cancel');
    fs.writeFileSync(path.join(root, 'release-' + held.index), 'release', { flag: 'wx' });
    await until('旧悬停响应实际释放', () => live().released.includes(held.index));
    await delay(500);
    await readHeld('after-late-release');
    // Persist every observation and failure before an assertion can stop the full scenario.
    const outcomes = {
      hoverNoLateWrite: await page.executeJavaScript(
        `document.querySelector('#hover-held').textContent==='Hold old synthetic sentence.'`,
      ),
      hoverLoadingCleaned: await page.executeJavaScript(
        `document.querySelector('#hover-held').querySelectorAll('font, .immersive-translate-loading').length===0`,
      ),
      hoverTrustedTrigger:
        report.hoverEvents.some((e) => e.type === 'mousemove' && e.trusted) &&
        report.hoverEvents.filter(
          (e) => e.type === 'keydown' && e.key === 'Alt' && e.trusted && e.altModifier === true,
        ).length === (heldOnly ? 1 : 3) &&
        report.hoverEvents.filter(
          (e) => e.type === 'keyup' && e.key === 'Alt' && e.trusted && e.altModifier === false,
        ).length === (heldOnly ? 1 : 3) &&
        report.hoverSends.every((send) => send.before.ready && send.after?.ready),
      noNativeExtension: page.session.extensions.getAllExtensions().length === 0,
    };
    Object.assign(report.checks, outcomes);
    if (heldOnly) {
      report.hoverHeldDiagnostic = {
        scope: 'one original UI held request; diagnostic only',
        heldIndex: held.index,
        phases: report.hoverHeldDom.map((row) => row.phase),
        failedChecks: Object.entries(outcomes)
          .filter(([, value]) => value !== true)
          .map(([name]) => name),
        causalPoints: Object.fromEntries(
          ['loading-track', 'loading-remove', 'loading-after-remove'].map((kind) => [
            kind,
            report.hoverTrace.pauses.filter((row) => row.kind === kind).length,
          ]),
        ),
        finalReadiness: await waitForHoverBarrier(page, report, '等待请求诊断最终恢复屏障'),
      };
    }
    persist();
    await capture(
      page,
      heldOnly ? 'hover-held-after-late-release' : 'original-hover-held-after-late-release',
    );
    if (!heldOnly) for (const [name, value] of Object.entries(outcomes)) check(name, value);
  } finally {
    page.removeListener('console-message', observe);
    try {
      const removed = await page.executeJavaScript(
        `(()=>{const dispose=globalThis[${JSON.stringify(token)}];if(typeof dispose!=='function')return null;try{return dispose()}finally{delete globalThis[${JSON.stringify(token)}]}})()`,
      );
      report.hoverHeldCleanup = { removed };
    } catch {
      report.hoverHeldCleanup = { failed: true };
    }
    persist();
  }
};
