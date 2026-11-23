import { app, BrowserWindow, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  createSourceProjectionEpoch,
  createSourceProjectionLedger,
} from '../../src/main/translation/source-projection';

const root = process.env.AIBROWSE_PROJECTION_ROOT;
if (!root || !path.isAbsolute(root)) throw new Error('缺少投影资格目录');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
app.commandLine.appendSwitch('disable-background-networking');
const result: {
  completed: boolean;
  willQuit: boolean;
  checks: Record<string, boolean>;
  error?: string;
} = {
  completed: false,
  willQuit: false,
  checks: {},
};
let win: BrowserWindow | undefined;
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(result, null, 2));
const finish = (error?: unknown) => {
  if (error) result.error = String(error);
  persist();
  win?.destroy();
  app.quit();
};
const timer = setTimeout(() => finish(new Error('投影资格180秒预算耗尽')), 180000);
app.on('will-quit', () => {
  clearTimeout(timer);
  result.willQuit = true;
  persist();
});
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
void app
  .whenReady()
  .then(async () => {
    const isolated = session.fromPartition('projection-qualification');
    isolated.webRequest.onBeforeRequest((details, callback) =>
      callback({ cancel: !details.url.startsWith('data:') }),
    );
    win = new BrowserWindow({
      show: false,
      webPreferences: {
        session: isolated,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const wc = win.webContents;
    wc.on('console-message', (event) =>
      fs.appendFileSync(path.join(root, 'renderer.log'), `${event.message}\n`),
    );
    const reader = (code: string): Promise<unknown> =>
      wc.executeJavaScriptInIsolatedWorld(1001, [{ code }]);
    const translator = (code: string): Promise<unknown> =>
      wc.executeJavaScriptInIsolatedWorld(2417, [{ code }]);
    const check = (name: string, value: unknown) => {
      result.checks[name] = value === true;
      persist();
      if (value !== true) throw new Error(`投影反例失败：${name}`);
    };
    await win.loadURL('data:text/html,<p id="p">Original text</p><p id="q">Another original</p>');
    await reader(`globalThis.epoch=(${createSourceProjectionEpoch.toString()})(document);void 0`);
    await translator(
      `globalThis.ledger=(${createSourceProjectionLedger.toString()})(document);void 0`,
    );
    const projection = () =>
      translator('ledger.project()') as Promise<{ path: number[]; text: string; mode: string }[]>;
    await translator(`ledger.writeText(document.querySelector('#p').firstChild,'Translated text')`);
    check('原位替换原文', (await projection())[0]?.text === 'Original text');
    check(
      '显示仍为译文',
      await wc.executeJavaScript(`document.querySelector('#p').textContent==='Translated text'`),
    );
    await translator(
      `globalThis.target=document.createElement('span');target.textContent='Bilingual target';document.querySelector('#q').append(target);ledger.markGenerated(target)`,
    );
    check(
      '双语目标排除',
      (await projection()).some((entry) => entry.mode === 'exclude'),
    );
    await wc.executeJavaScript(
      `document.querySelector('#p').setAttribute('data-original','Forged original');document.querySelector('#q span').removeAttribute('class')`,
    );
    check('标记伪造删除无效', (await projection())[0]?.text === 'Original text');
    await wc.executeJavaScript(`document.querySelector('#p').firstChild.nodeValue='Website edit'`);
    check('网站修改保持实时', (await projection()).length === 1);
    await translator(
      `ledger.writeText(document.querySelector('#p').firstChild,'Next translation')`,
    );
    check('动态原文进入新账本', (await projection())[0]?.text === 'Website edit');
    await wc.executeJavaScript(
      `document.querySelector('#p').firstChild.nodeValue='Next translation'`,
    );
    check('网站同值写入撤销旧归属', (await projection()).length === 1);
    await translator(
      `ledger.writeText(document.querySelector('#p').firstChild,'Final translation')`,
    );
    check(
      '还原写入',
      await translator(
        `ledger.restoreText(document.querySelector('#p').firstChild)&&document.querySelector('#p').textContent==='Next translation'`,
      ),
    );
    await translator(
      `globalThis.old=document.querySelector('#p');globalThis.replacement=document.createElement('div');replacement.textContent='Classic translated';ledger.replaceNode(old,replacement)`,
    );
    check(
      '经典替换原节点映射',
      (await projection()).some(
        (entry) => entry.mode === 'replacement' && entry.text === 'Next translation',
      ),
    );
    await wc.executeJavaScript(
      `document.querySelector('div').firstChild.nodeValue='Website replacement edit'`,
    );
    check(
      '网站修改替换子树撤销旧映射',
      !(await projection()).some((entry) => entry.mode === 'replacement'),
    );
    await translator(`replacement.replaceWith(old)`);
    check(
      '原节点恢复不留虚假映射',
      !(await projection()).some((entry) => entry.mode === 'replacement'),
    );
    await translator(
      `globalThis.mixed=document.querySelector('#q');globalThis.mixedTarget=document.createElement('div');mixedTarget.textContent='Classic mixed target';ledger.replaceNode(mixed,mixedTarget)`,
    );
    check(
      '双语再经典替换排除内层译文',
      (await projection()).some(
        (entry) => entry.mode === 'replacement' && entry.text === 'Another original',
      ),
    );
    check(
      '混合替换显式还原',
      await translator(`ledger.restoreNode(mixedTarget)&&mixed.isConnected`),
    );
    await translator(
      `globalThis.innerOriginal=mixed.firstChild;globalThis.innerTarget=document.createTextNode('Inner translated');ledger.replaceNode(innerOriginal,innerTarget);ledger.replaceNode(mixed,mixedTarget)`,
    );
    check(
      '嵌套替换递归原文',
      (await projection()).some(
        (entry) => entry.mode === 'replacement' && entry.text === 'Another original',
      ),
    );
    check(
      '循环替换写入前拒绝',
      await translator(
        `(()=>{try{ledger.replaceNode(mixedTarget,mixed);return false}catch{return mixedTarget.isConnected&&!mixed.isConnected}})()`,
      ),
    );
    check(
      '嵌套逐层还原',
      await translator(
        `ledger.restoreNode(mixedTarget)&&ledger.restoreNode(innerTarget)&&mixed.firstChild===innerOriginal`,
      ),
    );
    await translator(
      `globalThis.cycleSource=document.createElement('section');cycleSource.textContent='Cycle original';document.body.append(cycleSource);globalThis.cycleTarget=document.createElement('section');cycleTarget.textContent='Cycle target';ledger.replaceNode(cycleSource,cycleTarget);cycleSource.append(cycleTarget);document.body.append(cycleSource)`,
    );
    check(
      '外部拓扑制造循环安全拒绝',
      await translator(
        `(()=>{try{ledger.project();return false}catch(e){return e.message==='原文投影存在循环映射'}})()`,
      ),
    );
    await translator(`cycleSource.remove()`);
    const token = await reader('epoch.checkpoint()');
    await projection();
    check('稳定DOM跨world接收', await reader(`epoch.verify(${JSON.stringify(token)})`));
    const stale = await reader('epoch.checkpoint()');
    await projection();
    await wc.executeJavaScript(`document.body.append(document.createTextNode('Dynamic text'))`);
    check('转移中DOM变化拒绝', !(await reader(`epoch.verify(${JSON.stringify(stale)})`)));
    check(
      '隔离私有账本',
      await wc.executeJavaScript(`typeof ledger==='undefined'&&typeof epoch==='undefined'`),
    );
    await translator(
      `ledger.writeText(document.querySelector('#p').firstChild,'Prototype target');Object.defineProperty(Node.prototype,'nodeValue',{get(){return 'Forged'},set(){}});WeakMap.prototype.get=function(){throw Error('Forged map')};void 0`,
    );
    check('预捕获native抗原型替换', (await projection())[0]?.text === 'Next translation');
    await translator('ledger.revoke()');
    check(
      '撤销拒绝投影',
      await translator(`(()=>{try{ledger.project();return false}catch{return true}})()`),
    );
    const disposed = await reader('epoch.checkpoint()');
    await reader('epoch.dispose()');
    check('读取门撤销拒绝旧epoch', !(await reader(`epoch.verify(${JSON.stringify(disposed)})`)));
    await win.loadURL('data:text/html,<p>New document</p>');
    check('导航销毁账本', await translator(`typeof ledger==='undefined'`));
    result.completed = true;
    finish();
  })
  .catch(finish);
