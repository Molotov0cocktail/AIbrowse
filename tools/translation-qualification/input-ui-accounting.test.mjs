import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import ts from 'typescript';
import journal from './probe-accounting-journal.cjs';

function initializer(file, name) {
  const source = fs.readFileSync(file, 'utf8');
  const ast = ts.createSourceFile(
    'tool.js',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  let found;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name)
      found = node.initializer.getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert(found, '实际账本接点缺失');
  return found;
}
const snapshot = (requests, providerCalls = 0) => ({
  requests,
  rejected: 0,
  providerCalls,
  realProviderCalls: 0,
  batches: [],
  aborted: [],
  released: [],
});
const row = (sequence, value = snapshot(sequence)) =>
  JSON.stringify({ version: 1, sequence, snapshot: value }) + '\n';
function setup() {
  const root = path.resolve(
    'log/translation-integration-20261107/accounting-publication-' + randomUUID(),
  );
  fs.mkdirSync(root);
  const target = path.join(root, 'live-accounting.jsonl');
  const save = vm.runInNewContext(
    '(' + initializer('tools/translation-qualification/input-ui-run.mjs', 'save') + ')',
    {
      root,
      path,
      fs,
      accountingJournal: journal,
    },
  );
  const live = vm.runInNewContext(
    '(' + initializer('tools/translation-qualification/input-ui-harness.cjs', 'live') + ')',
    {
      root,
      path,
      require: (name) => {
        assert.equal(name, './probe-accounting-journal.cjs');
        return journal;
      },
    },
  );
  save('live-accounting.json', snapshot(1));
  return { root, target, save, live };
}

test('实际生产者/读者在追加半行时仍读取上个提交，换行后读取新提交', () => {
  const fixture = setup();
  const append = fs.appendFileSync;
  let during;
  fs.appendFileSync = function (file, body, options) {
    if (file !== fixture.target) return append(file, body, options);
    const midpoint = Math.floor(body.length / 2);
    append(file, body.slice(0, midpoint), options);
    during = fixture.live();
    append(file, body.slice(midpoint), { flag: 'a' });
  };
  try {
    fixture.save('live-accounting.json', snapshot(2, 1));
  } finally {
    fs.appendFileSync = append;
  }
  assert.deepEqual(during, snapshot(1));
  assert.deepEqual(fixture.live(), snapshot(2, 1));
});

test('Windows读者已打开账本时追加成功且两个读者都只见完整提交', () => {
  const fixture = setup();
  const reader = fs.openSync(fixture.target, 'r');
  try {
    fixture.save('live-accounting.json', snapshot(2, 1));
    assert.deepEqual(journal.parse(fs.readFileSync(reader, 'utf8')), snapshot(2, 1));
    assert.deepEqual(fixture.live(), snapshot(2, 1));
  } finally {
    fs.closeSync(reader);
  }
});

test('部分追加失败明确抛错并保留原件，读者不造零，后继生产拒绝覆写', () => {
  const fixture = setup();
  const append = fs.appendFileSync;
  fs.appendFileSync = function (file, body, options) {
    append(file, body.slice(0, Math.floor(body.length / 2)), options);
    throw Error('synthetic-partial-append');
  };
  try {
    assert.throws(
      () => fixture.save('live-accounting.json', snapshot(2, 1)),
      /synthetic-partial-append/,
    );
  } finally {
    fs.appendFileSync = append;
  }
  assert.deepEqual(fixture.live(), snapshot(1));
  assert.throws(() => fixture.save('live-accounting.json', snapshot(3)), /资格账本/);
  assert(!fs.readFileSync(fixture.target, 'utf8').endsWith('\n'));
});

test('已提交的损坏/跳号/缺字段不回退，不完整首行不制造初始计数', () => {
  for (const text of [
    '',
    '{"version":1',
    row(1) + 'bad\n',
    row(1) + row(3),
    row(1) + row(1),
    row(1, {}),
    JSON.stringify({ version: 1, sequence: 1, snapshot: snapshot(1), extra: true }) + '\n',
  ])
    assert.throws(() => journal.parse(text), /资格账本/);
  assert.deepEqual(journal.parse(row(1) + '{"version":1'), snapshot(1));
});

test('追加记录/体积预算闭合且读取不修改原始账本', () => {
  const boundary = Array.from({ length: 1024 }, (_value, index) => row(index + 1)).join('');
  assert.deepEqual(journal.parse(boundary), snapshot(1024));
  assert.throws(() => journal.parse(boundary + row(1025)), /资格账本/);
  assert.throws(() => journal.parse('x'.repeat(16 * 1048576 + 1)), /资格账本/);
  const fixture = setup(),
    before = fs.readFileSync(fixture.target);
  fixture.live();
  assert.deepEqual(fs.readFileSync(fixture.target), before);
});
