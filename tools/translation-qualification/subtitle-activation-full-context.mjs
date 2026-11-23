// Execute the complete pinned ay -> facade -> t0 -> Lr path; no media or network runs.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { pathToFileURL } from 'node:url';
const fixture = 'tools/translation-qualification/client-background-merge-independent.mjs';
const source = fs.readFileSync(fixture, 'utf8'),
  boundary = source.indexOf('const services =');
assert.ok(boundary > 0);
let setup = source.slice(0, boundary);
for (const name of ['esbuild', './subtitle-original.mjs', './client-background-prototype.mjs'])
  setup = setup.replace(`from '${name}'`, 'from ' + JSON.stringify(import.meta.resolve(name)));
setup = setup.replace(
  'createRequire(import.meta.url)',
  'createRequire(' + JSON.stringify(pathToFileURL(path.resolve(fixture)).href) + ')',
);
setup = setup.replace(
  'export {clientBackgroundPatches}',
  "export {createNativeSubtitleContext} from './src/main/translation/client-subtitle-capability';export {createClientSubtitleSettingsPolicy} from './src/main/translation/client-subtitle-settings';export {clientBackgroundPatches}",
);
setup = setup.replace(
  'globalThis.mergeOriginal=t0;globalThis.panelOriginal=BL;',
  'globalThis.mergeOriginal=t0;globalThis.panelOriginal=BL;globalThis.loadOriginal=ay;globalThis.contextOriginal=Lr;',
);
const tests = String.raw`
let result;
try {
  vm.runInContext(program,context,{timeout:10000});
  await context.loadOriginal();
  const settings={version:2,revision:1,values:{service:'google',sourceLanguage:'en',targetLanguage:'zh-CN',interfaceLanguage:'en',translationMode:'dual',translationPosition:'after',translationTheme:'none',pcFloatBall:{enable:true}}};
  facade=api.createTranslationClientFacade({settings,manifest,documentUrl:'https://fixture.invalid/',host:{translate:async()=>deny('provider'),cancel:async()=>true},getControlledConfig:async(_url,value)=>value});
  const raw=(await facade.browser.storage.local.get(null)).fullLocalUserConfig;
  const config=await context.mergeOriginal('https://fixture.invalid/',raw);
  const original=await context.contextOriginal({url:'https://fixture.invalid/',config,state:{translationMode:'dual'}});
  assert.deepEqual(Array.from(config.rules),[]);
  assert.deepEqual(Reflect.ownKeys(config.generalRule.condition),[]);
  assert.equal(config.generalRule.enableSubtitle,false);
  assert.equal(config.generalRule.subtitleRule.autoEnableSubtitle,true);
  const before=JSON.stringify(original);
  // Production serializes this helper into the same world as the original context.
  const derive=vm.runInContext('('+api.createNativeSubtitleContext.toString()+')(true)',context);
  const policy=api.createClientSubtitleSettingsPolicy(), derived=derive(original);
  assert.equal(policy.allowsContext(derived),true,'完整原初始化上下文必须允许默认自动');
  assert.equal(JSON.stringify(original),before);
  assert.equal(derived.config,config);
  assert.equal(derived.config.rawUserConfig,raw);
  for(const patch of [{disabled:true},{resolvedAutoEnableSubtitle:false},{translationOnlyPattern:['*']}]) {
    const changed={...original,rule:{...original.rule,subtitleRule:{...original.rule.subtitleRule,...patch}}};
    assert.equal(policy.allowsContext(derive(changed)),false);
  }
  const bad={...original,rule:{...original.rule,condition:{enableSubtitle:{true:{}}}}};
  assert.equal(policy.allowsContext(derive(bad)),false);
  assert.deepEqual(trace,[]);
  result={status:'PASS限定完整原初始化及严格空条件',fullOriginalInitialization:'ay -> production facade -> t0 -> Lr',sameRealmSerializedHelper:true,emptyOriginalCondition:true,defaultAutomatic:true,originalContextAndRawUnchanged:true,nonemptyConditionAndPreferenceDenials:true,trace,native:0,network:0,provider:0};
} finally { facade?.dispose();for(const timer of timers){clearTimeout(timer);clearInterval(timer)} }
export default result;
`;
const loaded = await import(
  'data:text/javascript;base64,' + Buffer.from(setup + tests).toString('base64')
);
process.stdout.write(JSON.stringify(loaded.default, null, 2) + '\n');
