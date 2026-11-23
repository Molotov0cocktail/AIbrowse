// Reuse the original independent T1/T2 probes verbatim; adapt T3 to its new real reader.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Buffer } from 'node:buffer';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';
import C from './byok-ui-contract.cjs';
import { evaluateByokUi, requiredChecks } from './byok-ui-result.mjs';
const original = fs.readFileSync(
  'tools/translation-qualification/byok-ui-independent-evidence.test.mjs',
  'utf8',
);
const ast = ts.createSourceFile('independent.mjs', original, ts.ScriptTarget.Latest, true);
const retained = [];
for (const statement of ast.statements) {
  if (ts.isImportDeclaration(statement)) continue;
  if (statement.getText(ast).startsWith("test('实际凭据观测")) break;
  retained.push(statement.getText(ast));
}
vm.runInNewContext(retained.join('\n'), {
  fs,
  vm,
  assert,
  test,
  performance,
  Buffer,
  ts,
  C,
  evaluateByokUi,
  requiredChecks,
});

function credential({
  decoded = 'synthetic-review-secret',
  available = true,
  present = true,
} = {}) {
  const ciphertext = Buffer.from([0, 255, 127, 1, 32, 88, 222, 178]);
  let data = {
    version: 2,
    providers: present ? { 'openai-compatible': ciphertext.toString('base64') } : {},
    generations: present ? { 'openai-compatible': '5f6aa366-94b5-4b2a-91d6-a61768190623' } : {},
  };
  let count = 0;
  const calls = [];
  const shim = {
    lstatSync() {
      count++;
      return {
        isFile: () => true,
        isSymbolicLink: () => false,
        nlink: 1,
        dev: 1,
        ino: 2,
        mtimeMs: 3,
        ctimeMs: 4,
        size: Buffer.byteLength(JSON.stringify(data)),
      };
    },
    readFileSync() {
      return Buffer.from(JSON.stringify(data));
    },
  };
  const cipher = {
    isEncryptionAvailable: () => available,
    decryptString(bytes) {
      calls.push(bytes);
      if (decoded instanceof Error) throw decoded;
      return decoded;
    },
  };
  return {
    cipher,
    shim,
    calls,
    ciphertext,
    read: (expected = 'synthetic-review-secret') =>
      C.readCredentialEvidence('synthetic-profile/credentials.json', expected, cipher, shim),
    replace: (next) => {
      data = next;
    },
    data,
    statCount: () => count,
  };
}

test('新reader按生产base64编码解密精确字节，仅输出布尔与摘要', () => {
  const f = credential(),
    result = f.read();
  assert.deepEqual(f.calls, [f.ciphertext]);
  assert.equal(result.decryption, 'matched');
  assert.equal(result.schemaValid, true);
  assert.equal(result.encryptionAvailable, true);
  assert.equal(f.statCount(), 2);
  assert.equal(JSON.stringify(result).includes('synthetic-review-secret'), false);
  assert.equal(JSON.stringify(result).includes(f.ciphertext.toString('base64')), false);
});
for (const [name, options] of [
  ['wrong-key', { decoded: 'another-private-key' }],
  ['decrypt-throw', { decoded: Error('private-material') }],
  ['unavailable', { available: false }],
])
  test('新reader安全拒绝:' + name, () => {
    const f = credential(options);
    assert.throws(
      () => f.read(),
      (error) => error.message === '合成凭据DPAPI与身份校验失败',
    );
    if (name === 'unavailable') assert.equal(f.calls.length, 0);
  });
test('base64明文伪装不能绕过真实解密失败', () => {
  const f = credential({ decoded: Error('DPAPI rejects plaintext bytes') });
  f.data.providers['openai-compatible'] = Buffer.from('synthetic-review-secret').toString('base64');
  assert.throws(() => f.read(), /合成凭据DPAPI与身份校验失败/);
  assert.equal(f.calls.length, 1);
});
test('删除后的空schema不调用解密，残留cipher拒绝', () => {
  const f = credential({ present: false, decoded: Error('must not decrypt') });
  assert.equal(f.read(null).decryption, 'not-applicable');
  assert.equal(f.calls.length, 0);
  f.replace(credential().data);
  assert.throws(() => f.read(null), /合成凭据DPAPI与身份校验失败/);
  assert.equal(f.calls.length, 0);
});
test('原始明文在文件内和文件身份变化均拒绝且不泄露秘密', () => {
  const f = credential();
  f.data.providers['openai-compatible'] = 'synthetic-review-secret';
  assert.throws(() => f.read(), /合成凭据DPAPI与身份校验失败/);
  assert.equal(f.calls.length, 0);
  const changed = credential();
  const stat = changed.shim.lstatSync;
  changed.shim.lstatSync = () => ({ ...stat(), ino: changed.statCount() });
  assert.throws(() => changed.read(), /合成凭据DPAPI与身份校验失败/);
  assert.equal(changed.calls.length, 0);
});

test('场景绑定synthetic profile与Electron safeStorage，原world函数无秘密参数', () => {
  const source = fs.readFileSync('tools/translation-qualification/byok-ui-scenario.cjs', 'utf8');
  assert(
    source.includes("const { app, BrowserWindow, webContents, safeStorage } = require('electron')"),
  );
  assert(source.includes("path.resolve(app.getPath('userData')) !== profile"));
  assert(
    source.includes(
      "C.readCredentialEvidence(path.join(profile, 'credentials.json'), expectedKey, safeStorage)",
    ),
  );
  for (const call of ['credential(input.sentinel)', 'credential(secret)', 'credential(null)'])
    assert(source.includes(call));
  const tree = ts.createSourceFile('scenario.cjs', source, ts.ScriptTarget.Latest, true);
  const writes = [];
  function visit(node) {
    if (ts.isCallExpression(node) && /executeJavaScript$/.test(node.expression.getText(tree)))
      writes.push(node.getText(tree));
    ts.forEachChild(node, visit);
  }
  visit(tree);
  assert(writes.length > 0);
  assert(writes.every((call) => !/\bsecret\b/.test(call)));
  assert(source.includes('win.webContents.insertText(secret)'));
});
