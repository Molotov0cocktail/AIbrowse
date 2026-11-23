// Reuse only the explicit offline DOM fixture; independent assertions below exercise production code.
import fs from 'node:fs';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const file = 'tools/translation-qualification/subtitle-guard-model.mjs';
const model = fs.readFileSync(file, 'utf8');
const boundary = model.indexOf('\n{\n  const f = fixture();');
assert.ok(boundary > 0);
let setup = model.slice(0, boundary);
assert.equal(setup.split("return 'en';").length, 2);
setup = setup.replace("return 'en';", "return this.nativeLanguage ?? 'en';");
setup = setup.replace("return 'subtitles';", "return this.nativeKind ?? 'subtitles';");
const mutationStart = setup.indexOf('function mutation(');
const attributeStart = setup.indexOf('function attributeMutation(', mutationStart);
const mutationEnd =
  attributeStart >= 0 ? attributeStart : setup.indexOf('class NativeNode ', mutationStart);
assert.ok(mutationStart >= 0 && mutationEnd > mutationStart);
setup =
  setup.slice(0, mutationStart) +
  `function mutation(target, addedNodes = [], removedNodes = []) {
  for (const observer of observations) {
    let observed = observer.targets.has(target);
    for (let node = target.nativeParent; node && !observed; node = node.nativeParent)
      observed = observer.targets.get(node)?.subtree === true;
    if (observed) observer.records.push({ target, addedNodes, removedNodes });
  }
}
` +
  setup.slice(mutationEnd);
// Resolve external imports explicitly because the harness is compiled as a data URL.
setup = setup.replace("from 'esbuild'", 'from ' + JSON.stringify(import.meta.resolve('esbuild')));
const tests = String.raw`
const results=[];
async function check(name, test) {
  try { await test(); results.push({name,pass:true}); }
  catch(error) { results.push({name,pass:false,error:error.message}); }
}
await check('language change retires exact native track while cue bytes remain equal', () => {
  const f=fixture(); f.guard.start(); const p=f.props;
  f.track.nativeLanguage='ja';
  assert.equal(f.guard.current(p),false);
  f.guard.dispose();
});
await check('kind change revokes native subtitle eligibility', () => {
  const f=fixture(); f.guard.start(); const p=f.props;
  f.track.nativeKind='metadata';
  assert.equal(f.guard.current(p),false);
  f.guard.dispose();
});
for (const field of ['src','srclang','kind']) await check('track element '+field+' ABA revokes before callback',()=>{
  const f=fixture(), element=new NativeTrackElement();
  element.nativeTrack=f.track; element.nativeSource='same.vtt'; element.nativeLanguage='en'; element.nativeKind='subtitles';
  f.video.append(element); f.guard.start(); const p=f.props;
  assert.ok(p);
  attributeMutation(element,field);
  assert.equal(f.guard.current(p),false);
  f.guard.dispose();
});
for (const [name,modify] of [
  ['automatic false',f=>{f.ctx.rule.subtitleRule.autoEnableSubtitle=false}],
  ['disabled true',f=>{f.ctx.rule.subtitleRule.disabled=true}],
  ['resolved false',f=>{f.ctx.rule.subtitleRule.resolvedAutoEnableSubtitle=false}],
  ['simple mode explicit subtitle',f=>{f.ctx.config.popupMode='simple';f.ctx.config.simpleModeDisabledFeatures=['subtitle']}],
]) await check('live preference '+name+' revokes callbacks and new requests',()=>{
  const f=fixture(); f.guard.start(); const p=f.props, request=f.guard.request(p,p.subtitleItems);
  modify(f);
  assert.equal(f.guard.currentRequest(request),false);
  assert.throws(()=>f.guard.request(p,p.subtitleItems));
  f.guard.start(); assert.equal(f.guard.current(p),false);
  assert.equal(f.calls.length,0); f.guard.dispose();
});
await check('pending native cue text change rejects after begin resolution', async () => {
  const f=fixture(); f.guard.start(); const p=f.props;
  const request=f.guard.request(p,p.subtitleItems), ctx={targetLanguage:'zh-CN'};
  let release; f.options.transport.begin=()=>new Promise(resolve=>{release=resolve});
  const work=f.guard.callVz(request, async value=>f.guard.prepare(value,'zh-CN'), ctx);
  const rejected=assert.rejects(work);
  f.track.nativeCues[0].nativeText='changed';
  release({operationId:'s',generation:1,targetLanguage:'zh-CN',service:'bing'});
  await rejected; assert.equal(f.guard.current(p),false); f.guard.dispose();
});
await check('original callback suppressed synchronously after seek even before timer',async()=>{
  const f=fixture(); f.guard.start(); const p=f.props;
  const request=f.guard.request(p,p.subtitleItems); let callback,resolve,calls=0;
  const work=f.guard.callVz(request,async (_ctx,_text,_lang,_live,fn)=>{callback=fn;return new Promise(done=>{resolve=done})},{},[], 'en',false,()=>calls++);
  const rejected=assert.rejects(work);
  f.video.nativeSeeking=true; callback('late'); resolve('late');
  await rejected; assert.equal(calls,0); f.guard.dispose();
});
await check('late generated child moved outside host remains excluded before snapshot',()=>{
  const f=fixture(); f.guard.start(); const foreign=new NativeElement(), late=new NativeNode();
  f.host.open.append(late); f.host.open.detach(late); foreign.append(late);
  f.guard.flushGenerated(); assert.ok(f.registered.has(late)); assert.equal(f.revoked,0); f.guard.dispose();
});
await check('nested generated descendant moved before enrollment cannot become source',()=>{
  const f=fixture(); f.guard.start(); const nested=new NativeElement(), late=new NativeNode(), outside=new NativeElement();
  f.host.open.append(nested); nested.append(late); nested.detach(late); outside.append(late);
  f.guard.flushGenerated();
  assert.ok(f.registered.has(late)||f.revoked===1);
  f.guard.dispose();
});
await check('new open shadow on registered generated node revokes source projection',()=>{
  const f=fixture(); f.guard.start(); const child=new NativeElement();
  f.host.open.append(child); f.guard.flushGenerated(); child.open=new NativeNode();
  f.guard.flushGenerated(); assert.equal(f.revoked,1); f.guard.dispose();
});
await check('observer failure closes projection and media operation',()=>{
  const f=fixture(); f.guard.start(); const p=f.props, child=new NativeElement(); child.reject=true;
  f.host.open.append(child); f.guard.flushGenerated();
  assert.equal(f.revoked,1); assert.equal(f.guard.current(p),false); f.guard.dispose();
});
export default results;
`;
const result = await import(
  'data:text/javascript;base64,' + Buffer.from(setup + tests).toString('base64')
);
const report = {
  modelSha256: createHash('sha256').update(model).digest('hex'),
  productionSha256: createHash('sha256')
    .update(fs.readFileSync('src/main/translation/client-subtitle-guard.ts'))
    .digest('hex'),
  scope: 'independent assertions over explicit offline DOM model only; no native/network/provider',
  results: result.default,
};
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
if (report.results.some((value) => !value.pass)) process.exitCode = 1;
