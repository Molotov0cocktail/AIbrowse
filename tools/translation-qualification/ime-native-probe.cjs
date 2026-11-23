/* global require, process, setTimeout, clearTimeout, URLSearchParams */
/* eslint-disable @typescript-eslint/no-require-imports */
// Isolate Chromium composition instrumentation from product rendering and Provider calls.
const { app, BrowserWindow, WebContentsView } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = process.env.AIBROWSE_IME_PROBE_ROOT;
assert(root && path.isAbsolute(root));
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
const report = { versions: process.versions, scenarios: [], network: 0, completed: false };
const save = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2));
app.on('session-created', (session) =>
  session.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, done) => {
      report.network++;
      done({ cancel: true });
    },
  ),
);
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const timer = setTimeout(() => {
  report.error = 'composition诊断30秒预算耗尽';
  save();
  app.exit(1);
}, 30000);
app.on('will-quit', () => {
  clearTimeout(timer);
  report.willQuit = true;
  save();
});
app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      width: 680,
      height: 420,
      show: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
    });
    const view = new WebContentsView({
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
    });
    win.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 660, height: 360 });
    const wc = view.webContents;
    await wc.loadURL(
      'data:text/html;charset=utf-8,' +
        new URLSearchParams({
          html: '<!doctype html><meta charset="utf-8"><textarea style="width:500px;height:160px"></textarea><button>焦点目标</button>',
        }).get('html'),
    );
    win.focus();
    wc.focus();
    wc.debugger.attach('1.3');
    for (const withEnter of [false, true]) {
      const scenario = { withEnter, events: [], states: [] };
      report.scenarios.push(scenario);
      const listener = (details) => {
        if (details.message?.startsWith('ime-probe:')) {
          scenario.events.push(JSON.parse(details.message.slice('ime-probe:'.length)));
          save();
        }
      };
      wc.on('console-message', listener);
      await wc.executeJavaScript(
        `(()=>{const e=document.querySelector('textarea');e.value='';e.focus();if(!window.__imeProbe){window.__imeProbe=true;for(const type of ['beforeinput','input','keydown','compositionstart','compositionupdate','compositionend','focusin','focusout'])window.addEventListener(type,event=>console.log('ime-probe:'+JSON.stringify({type,trusted:event.isTrusted,composing:event.isComposing,inputType:event.inputType,key:event.key,tag:event.target.tagName,length:event.target.value?.length??null})),true)}})()`,
      );
      const state = async (phase) =>
        scenario.states.push({
          phase,
          focused: wc.isFocused(),
          ...(await wc.executeJavaScript(
            `(()=>{const e=document.querySelector('textarea');return {active:document.activeElement===e,length:e.value.length,text:e.value,connected:e.isConnected}})()`,
          )),
        });
      await state('before');
      await wc.debugger.sendCommand('Input.imeSetComposition', {
        text: '合成',
        selectionStart: 2,
        selectionEnd: 2,
      });
      await delay(60);
      await state('composition');
      if (withEnter) {
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
        await delay(60);
      }
      await wc.debugger.sendCommand('Input.insertText', { text: '合成输入' });
      await delay(100);
      await state('commit');
      const committedIndex = scenario.events.length;
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
      await delay(60);
      scenario.committedEnter = scenario.events
        .slice(committedIndex)
        .filter((e) => e.type === 'keydown');
      await wc.executeJavaScript(`document.querySelector('button').focus()`);
      await delay(100);
      await state('blur');
      wc.removeListener('console-message', listener);
      save();
    }
    wc.debugger.detach();
    report.completed = true;
    save();
    view.webContents.close();
    win.close();
    app.quit();
  })
  .catch((error) => {
    report.error = String(error.stack ?? error);
    save();
    app.quit();
  });
