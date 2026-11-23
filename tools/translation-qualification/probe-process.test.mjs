import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acquireProbeLock, evaluateNamedChecks } from './probe-process.mjs';

test('独立runner互斥且不能释放被替换的锁', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'translation-runner-'));
  const lock = path.join(directory, 'host-probe.lock');
  try {
    const release = acquireProbeLock(directory);
    assert.throws(() => acquireProbeLock(directory));
    release();
    release();
    const next = acquireProbeLock(directory);
    fs.writeFileSync(lock, 'different-owner');
    next();
    assert.equal(fs.readFileSync(lock, 'utf8'), 'different-owner');
  } finally {
    if (fs.existsSync(lock)) fs.unlinkSync(lock);
    fs.rmdirSync(directory);
  }
});

test('缺少观测、强杀和truthy不能成为通过', () => {
  const good = { completed: true, willQuit: true, checks: { boundary: true } };
  const execution = { exitCode: 0, forced: false };
  assert.equal(evaluateNamedChecks(good, execution, ['boundary']), true);
  for (const bad of [
    { ...good, checks: {} },
    { ...good, checks: [] },
    { ...good, checks: { boundary: 'true' } },
    { ...good, willQuit: undefined },
    { ...good, error: 'failed' },
  ])
    assert.equal(evaluateNamedChecks(bad, execution, ['boundary']), false);
  assert.equal(evaluateNamedChecks(good, { ...execution, forced: true }, ['boundary']), false);
});
