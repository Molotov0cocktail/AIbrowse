// Independent ownership cases over the explicit offline DOM fixture; no renderer or network.
import fs from 'node:fs';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const model = fs.readFileSync('tools/translation-qualification/subtitle-guard-model.mjs', 'utf8');
const boundary = model.indexOf('\n{\n  const f = fixture();');
assert.ok(boundary > 0);
const setup = model
  .slice(0, boundary)
  .replace("from 'esbuild'", 'from ' + JSON.stringify(import.meta.resolve('esbuild')));
const tests = String.raw`
const rows=[];
function check(name,fn){try{fn();rows.push({name,pass:true})}catch(error){rows.push({name,pass:false,error:error.message})}}
check('generic nested attach is private and preserves original subtitle fields',()=>{
 const f=fixture();f.ctx.rule.subtitleRule={autoEnableSubtitle:true,disabled:false,translationPosition:'top',font:{size:19}};
 const prior=JSON.stringify(f.ctx),rule=f.ctx.rule,subtitle=rule.subtitleRule;
 f.guard.start();const privateRule=f.props.ctx.rule;
 assert.ok(privateRule!==rule);assert.ok(privateRule.subtitleRule!==subtitle);
 assert.deepEqual(privateRule.subtitleRule.attachRule,{});
 assert.equal(Object.hasOwn(privateRule,'attachRule'),false);
 assert.equal(privateRule.subtitleRule.translationPosition,'top');
 assert.equal(JSON.stringify(f.ctx),prior);f.guard.dispose();
});
check('live bound component cleanup never invokes DOM-id fallback',()=>{
 const f=fixture();f.guard.start();let fallback=0;const initial=f.removed;
 f.guard.prepareRoot(f.bound,()=>fallback++);
 assert.equal(fallback,0);assert.equal(f.removed,initial+1);
 f.guard.prepareRoot(f.bound,()=>fallback++);
 assert.equal(fallback,0);assert.equal(f.removed,initial+1);f.guard.dispose();
});
check('foreign function including same name remains original path exactly once',()=>{
 const f=fixture();f.guard.start();let fallback=0;const before=f.removed;
 f.guard.prepareRoot(function bound(){},()=>{fallback++;return 'original'});
 assert.equal(fallback,1);assert.equal(f.removed,before);f.guard.dispose();
});
check('retired owned function cannot invoke fallback or remove any later host',()=>{
 const f=fixture();f.guard.start();const old=f.bound;
 f.guard.stop();f.guard.start();const before=f.removed,newBound=f.bound;
 assert.notEqual(old,newBound);let fallback=0;
 assert.throws(()=>f.guard.prepareRoot(old,()=>fallback++));
 assert.equal(fallback,0);assert.equal(f.removed,before);assert.equal(f.guard.current(f.props),true);f.guard.dispose();
});
check('cloning component props does not grant a forged component host ownership',()=>{
 const f=fixture();f.guard.start();const before=f.removed;let fallback=0;
 const fake=()=>f.bound({...f.props});
 f.guard.prepareRoot(fake,()=>fallback++);assert.equal(fallback,1);assert.equal(f.removed,before);f.guard.dispose();
});
export default rows;
`;
const result = await import(
  'data:text/javascript;base64,' + Buffer.from(setup + tests).toString('base64')
);
const hash = (x) => createHash('sha256').update(x).digest('hex');
const report = {
  scope: 'independent offline mount ownership cases only',
  guardHash: hash(fs.readFileSync('src/main/translation/client-subtitle-guard.ts')),
  modelHash: hash(model),
  results: result.default,
  native: 0,
  network: 0,
  provider: 0,
};
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
if (report.results.some((row) => !row.pass)) process.exitCode = 1;
