// Qualify the pinned original CSV protocol using synthetic data and no browser profile.
import fs from 'node:fs';
import crypto from 'node:crypto';
import process from 'node:process';
import console from 'node:console';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import ts from 'typescript';

const source = fs.readFileSync(process.argv[2], 'utf8');
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');
assert.equal(hash(source), 'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058');
const ast = ts.createSourceFile(
  'options.js',
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.JS,
);
const names = ['k_', 'Lw', 'x_', 'T_', 'rl', 'AA', 'Jrt', 's3e', 'tU'];
const pieces = {};
const identity = {};
function visit(node) {
  if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) {
    const name = node.name.text;
    assert.equal(pieces[name], undefined);
    pieces[name] = node.getText(ast);
    identity[name] = { start: node.getStart(ast), end: node.end, sha256: hash(pieces[name]) };
  }
  ts.forEachChild(node, visit);
}
visit(ast);
assert.equal(Object.keys(pieces).length, names.length);
const ctx = vm.createContext({});
vm.runInContext(['k_', 'Lw', 'x_', 'T_', 'rl'].map((name) => pieces[name]).join('\n'), ctx);
const call = (name, value) => JSON.parse(JSON.stringify(ctx[name](value)));
const checks = [];
const record = (name, action) => {
  action();
  checks.push({ name, pass: true });
};
record('普通三列与无表头兼容', () => {
  assert.deepEqual(call('k_', 'source,target,tgt_lng\nhello,你好,zh-CN').glossaries, [
    { k: 'hello', v: '你好', tl: 'zh-CN' },
  ]);
  assert.deepEqual(call('Lw', 'hello,你好,zh-CN'), [{ k: 'hello', v: '你好', tl: 'zh-CN' }]);
});
const multiline = [{ k: ' spaced, "quoted" ', v: 'line1\nline2', tl: 'zh-CN' }];
const csv = ctx.x_(multiline);
record('原本地解析损失多行或空白的红态', () => {
  assert.notDeepEqual(call('k_', csv).glossaries, multiline);
  assert.deepEqual(call('Lw', csv), multiline);
});
record('原本地额外列被静默丢弃而远端解析拒绝', () => {
  assert.deepEqual(call('k_', 'a,b,en,discarded').glossaries, [{ k: 'a', v: 'b', tl: 'en' }]);
  assert.throws(() => ctx.Lw('a,b,en,discarded'));
});
record('原去重忽略目标语种造成损失', () => {
  const rows = [
    { k: 'a', v: 'b', tl: 'en' },
    { k: 'a', v: 'b', tl: 'fr' },
  ];
  assert.equal(call('rl', rows).length, 1);
});
record('原导出公式未转义', () => {
  for (const value of ['=1+1', '+1+1', '-1+1', '@SUM(A1)', '\t=1+1', '\r=1+1']) {
    assert.equal(call('Lw', ctx.x_([{ k: value, v: value }]))[0].k, value);
    assert.equal(ctx.T_(value).startsWith("'"), false);
  }
});
record('单引号保护与原始单引号存在不可猜测歧义', () => {
  const escaped = "'=1+1";
  const literal = "'=1+1";
  assert.equal(escaped, literal);
  assert.deepEqual(call('Lw', ctx.x_([{ k: escaped, v: literal }])), [{ k: escaped, v: literal }]);
});
record('原三列格式不包含domain', () => {
  assert.deepEqual(call('Lw', ctx.x_([{ k: 'a', v: 'b', domain: 'physics' }])), [
    { k: 'a', v: 'b' },
  ]);
});
record('严格状态机拒绝未闭合引号与闭合后脏字符', () => {
  assert.throws(() => ctx.Lw('"a,b'));
  assert.throws(() => ctx.Lw('"a"junk,b'));
  assert.deepEqual(call('Lw', 'source,target,tgt_lng\r\na,b,\r\n'), [{ k: 'a', v: 'b' }]);
});
const report = {
  status: 'PASS_LIMITED_ORIGINAL_PROTOCOL',
  originalSha256: hash(source),
  identity,
  checks,
  native: 'NOT RUN',
  networkRequests: 0,
  limitations: [
    '这是原协议及缺陷复现，未实现CSV适配或验证原生dialog。',
    'AA本地导入调用k_后rl；tU创建新库；s3e调用onGlossariesUpdate整库替换。',
    's3e.W导出整个e，搜索和分页不改变导出范围。',
    '固定原导入没有预览或merge；不得将其他产品的预览/选择导出语义移植为原功能。',
  ],
};
fs.writeFileSync(process.argv[3], JSON.stringify(report, null, 2) + '\n');
console.log(
  JSON.stringify({ status: report.status, checks: checks.length, native: report.native }),
);
