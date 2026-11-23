// Reuse explicit offline module-initialization ports; independently check actual t0 and guard integration.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
const fixturePath = 'tools/translation-qualification/client-background-merge-independent.mjs';
const source = fs.readFileSync(fixturePath, 'utf8'),
  cut = source.indexOf('const services =');
assert.ok(cut > 0);
let setup = source
  .slice(0, cut)
  .replace("from 'esbuild'", 'from ' + JSON.stringify(import.meta.resolve('esbuild')))
  .replace(
    "from './subtitle-original.mjs'",
    'from ' + JSON.stringify(import.meta.resolve('./subtitle-original.mjs')),
  )
  .replace(
    "from './client-background-prototype.mjs'",
    'from ' + JSON.stringify(import.meta.resolve('./client-background-prototype.mjs')),
  )
  .replace(
    'createRequire(import.meta.url)',
    'createRequire(' + JSON.stringify(pathToFileURL(path.resolve(fixturePath)).href) + ')',
  );
setup = setup.replace(
  'export {clientBackgroundPatches}',
  "export {createNativeSubtitleCapability,createNativeSubtitleContext} from './src/main/translation/client-subtitle-capability'; export {createClientSubtitleSettingsPolicy} from './src/main/translation/client-subtitle-settings'; export {buildClientScript,buildActivatedClientScript} from './src/main/translation/client-script';export {clientBackgroundPatches}",
);
setup = setup.replace(
  'globalThis.mergeOriginal=t0;globalThis.panelOriginal=BL;',
  'globalThis.mergeOriginal=t0;globalThis.panelOriginal=BL;globalThis.loadOriginal=ay;globalThis.contextOriginal=Lr;',
);
if (process.argv.includes('--red-capability')) {
  const redPath = 'log/subtitle-activation-independent-sac-r1-red-capability.ts';
  assert.equal(
    createHash('sha256').update(fs.readFileSync(redPath)).digest('hex'),
    'd6935c89d7b24c3ab047ec8640fde76d761da3b461e6f5f30c9eaed90c99657d',
  );
  setup = setup.replace(
    '  bundle: true,',
    `  plugins: [{name:'fixed-red-capability',setup(plugin){plugin.onLoad({filter:/client-subtitle-capability\\.ts$/},()=>({contents:fs.readFileSync(${JSON.stringify(redPath)},'utf8'),loader:'ts'}))}}],\n  bundle: true,`,
  );
}
const tests = String.raw`
const settings={version:2,revision:1,values:{service:'google',sourceLanguage:'en',targetLanguage:'zh-CN',interfaceLanguage:'en',translationMode:'dual',translationPosition:'after',translationTheme:'none',pcFloatBall:{enable:true}}};
const auth={leaseId:'fixture',nonce:'a'.repeat(32)},records=[];
try{
 vm.runInContext(program,context,{timeout:10000});
 await context.loadOriginal();
 facade=api.createTranslationClientFacade({settings,manifest,documentUrl:'https://fixture.invalid/',host:{translate:async()=>deny('provider'),cancel:async()=>true},getControlledConfig:async(_url,value)=>value});
 const raw=(await facade.browser.storage.local.get(null)).fullLocalUserConfig;
 const config=await context.mergeOriginal('https://fixture.invalid/',raw);
 assert.deepEqual(Array.from(config.rules),[]);assert.deepEqual(Object.keys(config.generalRule.condition),[]);assert.equal(config.generalRule.enableSubtitle,false);assert.equal(config.generalRule.subtitleRule.autoEnableSubtitle,true);
 const original=await context.contextOriginal({url:'https://fixture.invalid/',config,state:{translationMode:'dual'}}),before=JSON.stringify(original);
 const derive=vm.runInContext('('+api.createNativeSubtitleContext.toString()+')(true)',context),policy=api.createClientSubtitleSettingsPolicy(),derived=derive(original);
 assert.equal(policy.allowsContext(derived),true,'SAC-R1: empty original default condition must not deny qualified native default');assert.equal(JSON.stringify(original),before);assert.equal(derived.config,config);assert.equal(derived.config.rawUserConfig,raw);records.push({name:'actual ay then full original t0 and Lr preserve empty default rules and private clone admits default auto',pass:true});
 const cap=api.createNativeSubtitleCapability();
 for(const [name,capability,legacy,expected] of [['missing',undefined,false,false],['legacy',undefined,true,false],['forged',{kind:cap.kind},true,false],['copy',{...cap},false,false],['proxy',new Proxy(cap,{}),true,false],['issued',cap,false,true]]){
  const saved={...settings,values:{...settings.values,...(legacy?{generalRule:{enableSubtitle:true}}:{})}},snapshot=JSON.stringify(saved);
  const built=api.buildActivatedClientScript(assets,saved,'https://fixture.invalid/',auth,undefined,undefined,capability);new vm.Script(built.script);
  const prefix="return globalThis.__aibrowseTranslationCommand('activate',",start=built.script.indexOf(prefix)+prefix.length;assert.ok(start>=prefix.length);
  const activation=JSON.parse(built.script.slice(start,built.script.indexOf(');\nconst define=',start)));
  assert.equal(activation.nativeSubtitleCapability,expected);assert.equal(JSON.stringify(saved),snapshot);assert.equal(Object.hasOwn(activation.settings,'nativeSubtitleCapability'),false);assert.equal(JSON.stringify(activation.settings).includes(cap.kind),false);
  assert.ok(built.script.includes('readContext:()=>__aibrowseSubtitleContext(Ke())'));records.push({name:'actual activated script capability '+name,pass:true,sha256:built.sha256});
 }
 const model=fs.readFileSync('tools/translation-qualification/subtitle-guard-model.mjs','utf8'),boundary=model.indexOf('\n{\n  const f = fixture();');assert.ok(boundary>0);
 const modelSetup=model.slice(0,boundary).replace("from 'esbuild'",'from '+JSON.stringify(import.meta.resolve('esbuild')));
 const modelModule=await import('data:text/javascript;base64,'+Buffer.from(modelSetup+'\nexport {fixture};').toString('base64'));
 for(const enabled of [false,true]){
  const f=modelModule.fixture();Object.assign(f.ctx,original);const contextualize=vm.runInContext('('+api.createNativeSubtitleContext.toString()+')('+enabled+')',context);f.options.readContext=()=>contextualize(f.ctx);
  const frozen=JSON.stringify(f.ctx);f.guard.start();assert.equal(Boolean(f.props),enabled);assert.equal(JSON.stringify(f.ctx),frozen);
  if(enabled){assert.equal(f.guard.current(f.props),true);assert.equal(f.guard.current(f.props),true);f.ctx.config={...config,rules:[{id:'unqualified'}]};assert.equal(f.guard.current(f.props),false)}
  f.guard.dispose();records.push({name:'production guard sees derived context before eligibility and detects unqualified rule mutation '+enabled,pass:true});
 }
 assert.deepEqual(trace,[]);
 exportResult={status:'PASS limited default config and capability assembly',records,actualConfigRules:Array.from(config.rules),actualDefaultAuto:config.generalRule.subtitleRule.autoEnableSubtitle,sameRealmSerializedContextHelper:true,originalContentHash:hash(assets['content_main.js']),contentAssemblyHash:api.buildClientScript(assets).sha256,trace,limits:['main identity fact serialized only into private-world activation; not a page-message permission','explicit DOM model, not native-media execution','unknown conditional/site contexts excluded, not generalized to all sites'],native:0,network:0,provider:0};
}finally{facade?.dispose();for(const timer of timers){clearTimeout(timer);clearInterval(timer)}}
`;
setup += '\nlet exportResult;\n';
const loaded = await import(
  'data:text/javascript;base64,' +
    Buffer.from(
      setup +
        tests.replace(
          "import.meta.resolve('esbuild')",
          JSON.stringify(import.meta.resolve('esbuild')),
        ) +
        '\nexport default exportResult;',
    ).toString('base64')
);
process.stdout.write(JSON.stringify(loaded.default, null, 2) + '\n');
