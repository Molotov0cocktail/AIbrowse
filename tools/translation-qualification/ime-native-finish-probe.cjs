/* global require, process, setTimeout, clearTimeout */
/* eslint-disable @typescript-eslint/no-require-imports */
const { app, BrowserWindow, WebContentsView } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.AIBROWSE_IME_FINISH_ROOT;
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
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const timer = setTimeout(() => {
  report.error = '原生焦点完成诊断30秒预算耗尽';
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
    for (const method of ['trusted-tab', 'trusted-button']) {
      const view = new WebContentsView({
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      });
      win.contentView.addChildView(view);
      view.setBounds({ x: 0, y: 0, width: 660, height: 360 });
      const wc = view.webContents;
      const scenario = { method, events: [], states: [], sends: [] };
      report.scenarios.push(scenario);
      wc.on('console-message', (details) => {
        if (!details.message?.startsWith('ime-finish:')) return;
        if (scenario.events.length >= 64) throw Error('原生IME事件预算耗尽');
        scenario.events.push(JSON.parse(details.message.slice('ime-finish:'.length)));
        save();
      });
      await wc.loadURL(
        'data:text/html;charset=utf-8,' +
          encodeURIComponent(
            '<!doctype html><meta charset="utf-8"><textarea style="width:500px;height:160px"></textarea><button>焦点目标</button>',
          ),
      );
      win.focus();
      wc.focus();
      await wc.executeJavaScript(
        `(()=>{const e=document.querySelector('textarea');e.focus();for(const type of ['keydown','input','compositionstart','compositionupdate','compositionend','focusin','focusout','mousedown','mouseup','click'])window.addEventListener(type,event=>console.log('ime-finish:'+JSON.stringify({type,trusted:event.isTrusted,composing:event.isComposing,key:event.key,tag:event.target.tagName,value:event.target.value??null})),true)})()`,
      );
      assert(win.isFocused() && wc.isFocused());
      assert(
        await wc.executeJavaScript(
          "document.hasFocus()&&document.activeElement===document.querySelector('textarea')",
        ),
      );
      const state = async (phase) =>
        scenario.states.push({
          phase,
          ...(await wc.executeJavaScript(
            "(()=>{const e=document.querySelector('textarea');return {focused:document.hasFocus(),active:document.activeElement.tagName,value:e.value}})()",
          )),
        });
      await state('before');
      wc.debugger.attach('1.3');
      await wc.debugger.sendCommand('Input.imeSetComposition', {
        text: '合成输入',
        selectionStart: 4,
        selectionEnd: 4,
      });
      await delay(80);
      assert(
        scenario.events.some(
          (event) => event.type === 'compositionstart' && event.trusted === true,
        ),
      );
      await state('composing');
      const send = (event) => {
        scenario.sends.push(event);
        wc.sendInputEvent(event);
      };
      if (method === 'trusted-tab') {
        send({ type: 'keyDown', keyCode: 'Tab' });
        send({ type: 'keyUp', keyCode: 'Tab' });
      } else {
        const point = await wc.executeJavaScript(
          "(()=>{const r=document.querySelector('button').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()",
        );
        send({ type: 'mouseMove', ...point });
        await delay(40);
        send({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
        send({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
      }
      await delay(150);
      await state('after-native-focus');
      // Re-enter using a native Shift+Tab and inspect whether the subsequent key is still composing.
      send({ type: 'keyDown', keyCode: 'Tab', modifiers: ['shift'] });
      send({ type: 'keyUp', keyCode: 'Tab', modifiers: ['shift'] });
      await delay(40);
      const after = scenario.events.length;
      send({ type: 'keyDown', keyCode: 'Enter' });
      send({ type: 'keyUp', keyCode: 'Enter' });
      await delay(100);
      scenario.postEnter = scenario.events.slice(after).filter((event) => event.type === 'keydown');
      await state('post-enter');
      scenario.endTrusted = scenario.events.filter(
        (event) => event.type === 'compositionend' && event.trusted === true,
      ).length;
      scenario.endUntrusted = scenario.events.filter(
        (event) => event.type === 'compositionend' && event.trusted === false,
      ).length;
      wc.debugger.detach();
      win.contentView.removeChildView(view);
      wc.close();
      save();
    }
    report.completed = true;
    save();
    win.close();
    app.quit();
  })
  .catch((error) => {
    report.error = String(error.stack ?? error);
    save();
    app.quit();
  });
