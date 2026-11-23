// Independent assertions use the author's explicit offline DOM ports, never its verdicts.
import fs from 'node:fs';
import process from 'node:process';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const file = 'tools/translation-qualification/client-background-retire-repair.mjs';
const source = fs.readFileSync(file, 'utf8');
const start = source.indexOf('for (const mode of ['),
  body = source.indexOf('  const life = api.createClientLifecycle(),', start),
  end = source.indexOf('  assert.equal(context.host.isRetiring(), false);', body);
assert.ok(start > 0 && body > start && end > body);
let setup =
  source.slice(0, start) +
  '\nfunction fixture(mode="independent"){\n' +
  source.slice(body, end) +
  '\nreturn {life,pending,writes,status,cleanups,facade,restoredNode,paragraph,context,engine};}\n';
setup = setup
  .replace("from 'esbuild'", 'from ' + JSON.stringify(import.meta.resolve('esbuild')))
  .replace(
    "from './client-background-prototype.mjs'",
    'from ' + JSON.stringify(import.meta.resolve('./client-background-prototype.mjs')),
  )
  .replace(
    'createRequire(import.meta.url)',
    'createRequire(' + JSON.stringify(pathToFileURL(path.resolve(file)).href) + ')',
  );
const tests = String.raw`
const results=[];
async function check(name,fn){await fn();results.push({name,pass:true})}
function currentState(f){return {authorization:{leaseId:'lease',nonce:'nonce'},facade:f.facade,beginRetirement:()=>f.context.host.beginRetirement(),pauseInputs:()=>f.cleanups.push('pause'),retireHover:()=>{}}}
function command(f){f.context.current=currentState(f);vm.runInContext('globalThis.command=('+commandSource+')',f.context);return f.context.command}
await check('ordinary generated restore command keeps active storage refusal; prepareRefresh alone selects retiring branch',async()=>{
 for(const method of ['restorePage','prepareRefresh']){
  const f=fixture();try{const call=command(f),calls=[];
  f.facade.browser.runtime.onMessage.addListener((message,_sender,reply)=>{calls.push(message.payload.method);if(message.payload.method==='getPageStatus')reply({ok:true,data:'Translated'});else {f.context.host.restoreOriginal();reply({ok:true})}return true});
  assert.equal((await call(method,undefined,f.context.current.authorization)).ok,true);assert.equal(f.restoredNode.innerHTML,'synthetic original');assert.equal(f.life.isActive(),true);
  assert.equal(f.context.host.isRetiring(),method==='prepareRefresh');assert.equal(f.writes.length,method==='prepareRefresh'?0:1);if(f.pending.length)assert.equal((await Promise.allSettled(f.pending))[0].status,'rejected');
  f.context.host.beginRetirement();f.context.host.beginRetirement();f.context.host.dispose();assert.equal(f.life.isActive(),false);assert.ok(f.cleanups.includes('listeners'));assert.equal(f.writes.length,method==='prepareRefresh'?0:1);
  }finally{f.context.host.dispose();f.facade.dispose()}
 }
});
await check('unauthorized refresh cannot retire or pause the active module',async()=>{
 const f=fixture();try{const call=command(f);await assert.rejects(call('prepareRefresh',undefined,{leaseId:'wrong',nonce:'nonce'}));assert.equal(f.context.host.isRetiring(),false);assert.equal(f.cleanups.includes('pause'),false);assert.equal(f.life.isActive(),true)}finally{f.context.host.dispose();f.facade.dispose()}
});
await check('generated command marks retirement before facade dispatch; instance replacement while status pending never restores a new module',async()=>{
 const f=fixture();try{const call=command(f),calls=[];let replyStatus;
 f.facade.browser.runtime.onMessage.addListener((message,_sender,reply)=>{calls.push(message.payload.method);assert.equal(f.context.host.isRetiring(),true);replyStatus=reply;return true});
 const pending=call('prepareRefresh',undefined,f.context.current.authorization),rejected=assert.rejects(pending);
 await Promise.resolve();assert.deepEqual(calls,['getPageStatus']);const nextLife=api.createClientLifecycle();f.context.current={authorization:{leaseId:'next',nonce:'next'},facade:{dispatch:()=>{throw Error('must not touch next')}},life:nextLife};
 replyStatus({ok:true,data:'Translated'});await rejected;assert.deepEqual(calls,['getPageStatus']);assert.equal(nextLife.isActive(),true);nextLife.dispose();
 }finally{f.context.host.dispose();f.facade.dispose()}
});
await check('replacement while restore pending rejects its late reply without retiring replacement life',async()=>{
 const f=fixture();try{const call=command(f),calls=[];let replyRestore;
 f.facade.browser.runtime.onMessage.addListener((message,_sender,reply)=>{calls.push(message.payload.method);if(message.payload.method==='getPageStatus')reply({ok:true,data:'Translated'});else {f.context.host.restoreOriginal();replyRestore=reply;}return true});
 const pending=call('prepareRefresh',undefined,f.context.current.authorization),rejected=assert.rejects(pending);
 for(let i=0;i<20&&!replyRestore;i++)await Promise.resolve();assert.equal(typeof replyRestore,'function');assert.deepEqual(f.writes,[]);assert.equal(f.restoredNode.innerHTML,'synthetic original');
 const nextLife=api.createClientLifecycle();f.context.current={life:nextLife};replyRestore({ok:true});await rejected;assert.equal(nextLife.isActive(),true);assert.deepEqual(calls,['getPageStatus','restorePage']);nextLife.dispose();
 }finally{f.context.host.dispose();f.facade.dispose()}
});
await check('original Uc exception does not skip remaining original cleanup or lifecycle retirement',async()=>{
 const f=fixture();try{f.context.document.dispatchEvent=()=>{throw Error('synthetic-original-Uc')};f.context.host.dispose();assert.equal(f.life.isActive(),false);for(const key of ['listeners','input-cleanup','selection-cleanup','popup-cleanup','subtitle-dispose','input-dispose'])assert.ok(f.cleanups.includes(key));assert.deepEqual(f.writes,[]);const n=f.cleanups.length;f.context.host.dispose();assert.equal(f.cleanups.length,n)}finally{f.facade.dispose()}
});
await check('synchronous disposal reentry during original status event cannot interrupt original DOM restoration',async()=>{
 const f=fixture();try{let reentries=0;f.context.document.dispatchEvent=()=>{reentries++;f.context.host.dispose();return true};f.context.host.dispose();assert.equal(reentries,1);assert.equal(f.restoredNode.innerHTML,'synthetic original');assert.equal(f.paragraph.paragraphs,null);assert.equal(f.life.isActive(),false);assert.equal(f.cleanups.filter(x=>x==='subtitle-dispose').length,1);assert.deepEqual(f.writes,[])}finally{f.facade.dispose()}
});
await check('late lifecycle-bound promise and timer callbacks cannot execute after retirement',async()=>{
 const f=fixture();try{let resolve,late=0,callback;const waited=f.life.wait(new Promise(r=>{resolve=r}));void waited.then(()=>late++,()=>late++);const timer=f.life.resource({setTimeout(fn){callback=fn;return 1},clearTimeout(){}},'setTimeout');timer(()=>late++,1);f.context.host.dispose();resolve('late');await new Promise(r=>setImmediate(r));callback();assert.equal(late,0);assert.deepEqual(f.writes,[])}finally{f.facade.dispose()}
});
await check('retiring gate never grants arbitrary storage and fresh module in same VM starts active',async()=>{
 const f=fixture();try{const old=f.context.host;old.beginRetirement();await assert.rejects(f.facade.browser.storage.local.set({arbitrary:'synthetic'}));old.dispose();
 const next=api.createClientLifecycle();f.context.__aibrowseLife=next;
 const originals=['L7','GV','lb','rX','ro','Uc'].map(fn).join(';').replace(patch.before,patch.after);
 vm.runInContext('globalThis.nextHost=(()=>{const __aibrowseLife=globalThis.__aibrowseLife;let __aibrowseRetiring=false,__aibrowseDisposing=false;'+originals+';const He={local:L7("local")},Te={setValue:GV};return {'+marker+',activeStatus:ro,isRetiring:()=>__aibrowseRetiring}})()',f.context);
 assert.equal(f.context.nextHost.isRetiring(),false);old.dispose();assert.equal(next.isActive(),true);f.context.nextHost.activeStatus('Translated');assert.equal(f.writes.length,1);assert.equal((await Promise.allSettled(f.pending))[0].status,'rejected');next.dispose();
 }finally{f.facade.dispose()}
});
export default {results,assemblySha256:prepared.sha256,sourceSha256:hash(original.source),repairFixtureSha256:hash(fs.readFileSync(${JSON.stringify(file)})),scope:'actual generated command and module disposal marker, production facade/lifecycle, actual original Uc chain; explicit synthetic DOM ports; no native/network/provider'};
`;
const loaded = await import(
  'data:text/javascript;base64,' + Buffer.from(setup + tests).toString('base64')
);
process.stdout.write(JSON.stringify(loaded.default, null, 2) + '\n');
