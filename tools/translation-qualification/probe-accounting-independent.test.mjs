import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { test } from 'node:test';
import journal from './probe-accounting-journal.cjs';

const snapshot = (n) => ({
  requests: n,
  rejected: 0,
  providerCalls: n,
  realProviderCalls: 0,
  batches: [{ paragraphs: [{ id: 'p0', text: '合成字幕🙂' }] }],
  aborted: [],
  released: [],
  providerConcurrent: 0,
  maxProviderConcurrent: 1,
});
const row = (sequence, value = snapshot(sequence)) =>
  JSON.stringify({ version: 1, sequence, snapshot: value }) + '\n';
const directory = path.resolve(
  'log/translation-integration-20261107/accounting-independent-' + randomUUID(),
);
fs.mkdirSync(directory);
const target = () => path.join(directory, randomUUID() + '.jsonl');

test('所有UTF8字节边界的未提交尾部均返回先前提交，完整换行才可见', () => {
  const first = Buffer.from(row(1)),
    second = Buffer.from(row(2));
  for (let end = 0; end < second.length; end++) {
    const text = Buffer.concat([first, second.subarray(0, end)]).toString('utf8');
    assert.deepEqual(journal.parse(text), snapshot(1), 'byte prefix ' + end);
  }
  assert.deepEqual(journal.parse(Buffer.concat([first, second]).toString('utf8')), snapshot(2));
  for (let end = 0; end < first.length; end++)
    assert.throws(() => journal.parse(first.subarray(0, end).toString('utf8')));
});

test('真实并发读句柄跨发布及半行仅观察已提交记录，读取不改变字节', async () => {
  const file = target();
  journal.publish(file, snapshot(1));
  const worker = new Worker(
    `const {parentPort,workerData}=require('node:worker_threads');const fs=require('node:fs');const journal=require(workerData.module);const fd=fs.openSync(workerData.file,'r');parentPort.on('message',()=>{try{const b=Buffer.alloc(fs.fstatSync(fd).size);const n=fs.readSync(fd,b,0,b.length,0);parentPort.postMessage({value:journal.parse(b.subarray(0,n).toString('utf8'))});}catch(error){parentPort.postMessage({error:error.message})}});parentPort.postMessage({ready:true});`,
    {
      eval: true,
      workerData: {
        file,
        module: path.resolve('tools/translation-qualification/probe-accounting-journal.cjs'),
      },
    },
  );
  try {
    assert.equal((await once(worker, 'message'))[0].ready, true);
    journal.publish(file, snapshot(2));
    const third = row(3),
      cut = third.length - 1;
    fs.appendFileSync(file, third.slice(0, cut));
    const read = async () => {
      const pending = once(worker, 'message');
      worker.postMessage('read');
      const [reply] = await pending;
      assert.equal(reply.error, undefined);
      return reply.value;
    };
    const before = fs.readFileSync(file);
    assert.deepEqual(await read(), snapshot(2));
    assert.deepEqual(fs.readFileSync(file), before);
    fs.appendFileSync(file, '\n');
    assert.deepEqual(await read(), snapshot(3));
    assert.throws(() => journal.publish(file, snapshot(4)), /资格账本/);
  } finally {
    await worker.terminate();
  }
});

test('完整追加后底层报错不被重试覆盖，已提交新记录仍诚实可读', () => {
  const file = target();
  journal.publish(file, snapshot(1));
  const append = fs.appendFileSync;
  fs.appendFileSync = function (name, value, options) {
    append(name, value, options);
    throw Error('synthetic-after-complete');
  };
  try {
    assert.throws(() => journal.publish(file, snapshot(2)), /synthetic-after-complete/);
  } finally {
    fs.appendFileSync = append;
  }
  assert.deepEqual(journal.read(file), snapshot(2));
  const before = fs.readFileSync(file);
  assert.throws(() => journal.publish(file, snapshot(3)), /资格账本/);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('损坏已提交中间记录不能由后续正确行或未提交尾部掩盖', () => {
  for (const corrupt of [
    'bad\n',
    row(3),
    row(2, { ...snapshot(2), requests: -1 }),
    row(2, { ...snapshot(2), providerCalls: Number.MAX_SAFE_INTEGER + 1 }),
    row(2, { ...snapshot(2), extra: true }),
    row(2, { ...snapshot(2), released: null }),
  ])
    assert.throws(() => journal.parse(row(1) + corrupt + row(3) + '{"version":1'));
  assert.throws(() => journal.parse(row(1) + '\n'));
});

test('生产1024提交边界保留最后记录，第1025拒绝且不写文件', () => {
  const file = target();
  for (let n = 1; n <= 1024; n++) journal.publish(file, snapshot(n));
  const before = fs.readFileSync(file);
  assert.deepEqual(journal.read(file), snapshot(1024));
  assert.throws(() => journal.publish(file, snapshot(1025)), /资格账本/);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('已有文件、目录、硬链接和缺字段/getter均拒绝，不覆盖证据', () => {
  const occupied = target();
  fs.writeFileSync(occupied, row(1));
  assert.throws(() => journal.publish(occupied, snapshot(2)));
  assert.throws(() => journal.read(directory));
  assert.throws(() => journal.publish('relative.jsonl', snapshot(1)));
  const file = target();
  journal.publish(file, snapshot(1));
  const link = target();
  fs.linkSync(file, link);
  assert.throws(() => journal.read(file));
  assert.throws(() => journal.publish(file, snapshot(2)));
  let reads = 0;
  const accessor = Object.defineProperty(snapshot(1), 'requests', {
    get() {
      reads++;
      return 1;
    },
    enumerable: true,
  });
  assert.throws(() => journal.publish(target(), accessor));
  assert.equal(reads, 0);
  assert.throws(() => journal.publish(target(), { requests: 0 }));
});

process.stdout.write(
  JSON.stringify({
    evidenceDirectory: directory,
    scope: 'independent journal tests; no browser, network, or Provider',
  }) + '\n',
);
