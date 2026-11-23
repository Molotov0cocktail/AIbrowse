// Actual production guard props enter the fixed patched wu/Ro/Ndt/eCe mount chain.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import console from 'node:console';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { Buffer } from 'node:buffer';
import { URL } from 'node:url';
import { build } from 'esbuild';
import ts from 'typescript';
import { defaultProgramPath, CONTENT_SHA256 } from './subtitle-original.mjs';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const bundle = await build({
  stdin: {
    contents: `export {buildClientScript} from './src/main/translation/client-script';export {readClientAssets} from './src/main/translation/client-assets';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const compiled = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(
  createRequire(import.meta.url),
  compiled,
  compiled.exports,
);
const assets = compiled.exports.readClientAssets(path.dirname(defaultProgramPath()));
assert.equal(sha(assets['content_main.js']), CONTENT_SHA256);
const assembly = compiled.exports.buildClientScript(assets);
const ast = ts.createSourceFile('actual-assembly.js', assembly.script, 99, true);
const names = [
  'wu',
  'Ro',
  'Ndt',
  'eCe',
  'nCe',
  'tCe',
  'aCe',
  'sCe',
  'oCe',
  'iCe',
  'I8',
  'C8',
  'kdt',
  'Ddt',
  'JSe',
  'vA',
  'Sz',
  'qT',
];
const pieces = new Map(),
  constants = new Map(),
  initializers = new Map();
function visit(node) {
  if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) {
    assert.ok(!pieces.has(node.name.text));
    pieces.set(node.name.text, node.getText(ast));
  }
  if (
    ts.isBinaryExpression(node) &&
    ts.isIdentifier(node.left) &&
    ['V', 'If'].includes(node.left.text) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    assert.ok(!initializers.has(node.left.text));
    initializers.set(node.left.text, node.right.getText(ast));
  }
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'wz' && node.initializer) {
    assert.ok(!initializers.has('wz'));
    initializers.set('wz', node.initializer.getText(ast));
  }
  if (
    ts.isPropertyAssignment(node) &&
    ts.isStringLiteral(node.name) &&
    node.name.text === 'attach_subtitle.css'
  ) {
    assert.ok(ts.isStringLiteralLike(node.initializer));
    assert.ok(!constants.has('_dt'));
    constants.set('_dt', node.initializer.text);
  }
  ts.forEachChild(node, visit);
}
visit(ast);
assert.equal(pieces.size, names.length);
assert.equal(initializers.size, 3);
const originalPrefix = vm.runInNewContext(initializers.get('V'));
assert.equal(originalPrefix, 'immersive-translate');
for (const name of ['wz', 'If'])
  constants.set(name, vm.runInNewContext(initializers.get(name), { V: originalPrefix }));
assert.equal(constants.size, 3);
const defaults = JSON.parse(assets['default_config.content.json']);
assert.equal(Object.hasOwn(defaults.generalRule.subtitleRule, 'attachRule'), false);
const model = fs.readFileSync('tools/translation-qualification/subtitle-guard-model.mjs', 'utf8');
const boundary = model.indexOf('\n{\n  const f = fixture();');
assert.ok(boundary > 0);
let setup = model.slice(0, boundary);
setup = setup.replace("from 'esbuild'", 'from ' + JSON.stringify(import.meta.resolve('esbuild')));
const payload = {
  functions: [...pieces.values()].join('\n'),
  constants: Object.fromEntries(constants),
  defaults: defaults.generalRule.subtitleRule,
};
const tests = String.raw`
const actual=JSON.parse(PAYLOAD);
NativeElement.prototype.querySelector=function(selector){return this.nativeChildren.find(node=>'#'+node.id===selector)??null};
NativeElement.prototype.setAttribute=function(name,value){this.attributes??={};this.attributes[name]=value};
NativeElement.prototype.appendChild=function(node){this.append(node);return node};
NativeElement.prototype.attachShadow=function(){if(this.open)throw Error('shadow exists');this.open=new NativeNode();return this.open};
NativeDocument.prototype.createElement=function(){const node=new NativeElement();node.style={};return node};
const results=[];
for(const scenario of ['generic-default','foreign-same-id','original-site-attach']){
  const f=fixture(), removed=[], rendered=[], created=[];
  const base=structuredClone(actual.defaults);
  if(scenario!=='generic-default')base.attachRule={};
  f.ctx.rule.subtitleRule={...base,autoEnableSubtitle:true};
  f.ctx.config={generalRule:f.ctx.rule,interfaceLanguage:'zh-CN',rtlLanguages:[]};
  const originalRule=f.ctx.rule, originalSubtitle=f.ctx.rule.subtitleRule, before=JSON.stringify(f.ctx);
  const container=f.video.nativeParent;
  let received, caught;
  const foreign=new NativeElement();foreign.id=actual.constants.wz;
  if(scenario==='foreign-same-id')container.append(foreign);
  const ports={
    document:f.document, globalThis:null, __aibrowseSubtitle:f.guard,
    ...actual.constants,
    Cp:()=>false,
    Pu(node){removed.push(node);node.nativeParent?.detach(node)},
    Xn(root,css){created.push({root,css})},
    JH(){},
    d(type,props){return typeof type==='function'?type(props):{type,props}},
    Ol:props=>props.children,
    Ur(value,root){if(value)rendered.push({value,root})},
    Az(){},
    xe:()=>({t:key=>key}),
    H:value=>[value,()=>{}],
    ie:value=>({current:value}),
    K(){},kt(){},
    ke:fn=>fn(),we:fn=>fn,
    Qc:()=>false,
    mi:()=> 'offline service',
    yn:()=>false,
    Idt:{shadow:'offline style port'},
    location:{hostname:'fixture.test',href:'https://fixture.test/'},
    structuredClone,
  };
  ports.globalThis=ports;
  const realm=await import('node:vm').then(vm=>vm.createContext(ports));
  await import('node:vm').then(vm=>vm.runInContext(actual.functions,realm));
  f.options.remove=ports.Pu;
  f.options.mount=(props,parent)=>{received=props;try{return realm.wu({ctx:props.ctx,props,videoContainer:parent})}catch(error){caught=error.name+':'+error.message;throw error}};
  f.guard.start();
  const host=container.nativeChildren.find(node=>node!==foreign&&node.id===actual.constants.wz);
  const vnode=rendered[0]?.value;
  const exactSource=received?.subtitleItems?.length===2&&received.subtitleItems[0].text==='Same';
  const preserves=before===JSON.stringify(f.ctx)&&f.ctx.rule===originalRule&&f.ctx.rule.subtitleRule===originalSubtitle;
  const nested=received?.ctx.rule.subtitleRule;
  const otherFields=Object.keys(originalSubtitle).every(key=>key==='attachRule'||JSON.stringify(nested?.[key])===JSON.stringify(originalSubtitle[key]));
  const passed=!!host&&vnode?.type==='div'&&vnode.props?.class==='imt-caption-container imt-notranslate'&&exactSource&&preserves&&otherFields&&!removed.includes(foreign);
  results.push({scenario,pass:passed,hostCreated:!!host,actualNdtCaptionContainer:vnode?.props?.class==='imt-caption-container imt-notranslate',sourceMatched:!!exactSource,globalContextUnchanged:preserves,otherSubtitleFieldsPreserved:otherFields,foreignRemoved:removed.includes(foreign),nestedAttachPresent:!!nested?.attachRule,wrongOuterAttachPresent:!!received?.ctx.rule.attachRule,mountError:caught??null,cssForwarded:created[0]?.css===actual.constants._dt});
  f.guard.dispose();
}
export default results;
`.replace('PAYLOAD', JSON.stringify(JSON.stringify(payload)));
const executed = await import(
  'data:text/javascript;base64,' + Buffer.from(setup + tests).toString('base64')
);
const report = {
  toolSha256: sha(fs.readFileSync(new URL(import.meta.url))),
  modelSha256: sha(model),
  sourceSha256: CONTENT_SHA256,
  assemblySha256: assembly.sha256,
  functions: Object.fromEntries([...pieces].map(([name, source]) => [name, sha(source)])),
  guardSha256: sha(fs.readFileSync('src/main/translation/client-subtitle-guard.ts')),
  patchSha256: sha(fs.readFileSync('src/main/translation/client-subtitle-patch.ts')),
  results: executed.default,
  native: 0,
  network: 0,
  provider: 0,
  boundary:
    '生产guard真实scan生成props进入当前整装的实际wu/Ro/Ndt/eCe及字体格式辅助函数；仅受控DOM/Preact hooks/渲染、I18N、service label等离线端口。effects未运行，不证明实际native ctx、timeupdate、译文、字体像素或全部门已通过。',
};
console.log(JSON.stringify(report, null, 2));
if (report.results.some((value) => !value.pass)) process.exitCode = 1;
