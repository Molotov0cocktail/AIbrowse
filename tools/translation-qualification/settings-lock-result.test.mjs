import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateSettingsLock } from './settings-lock-result.mjs';

const good = () => ({
  sourcesStable: true,
  execution: { timeout: false, owner: 91, contender: 0, recovery: 0 },
  owner: {
    acquired: true,
    writerConstructed: true,
    beforeRevision: 0,
    afterRevision: 1,
    writes: 1,
    ready: true,
    secondInstanceSeen: true,
    webContentsCount: 0,
    networkAttempts: 0,
    injectedExit: 91,
    willQuit: false,
    committedSha256: 'a'.repeat(64),
    fault: {
      point: 'after-fsync-before-rename',
      fsynced: true,
      tempRevision: 2,
      committedRevision: 1,
      committedSha256: 'a'.repeat(64),
      temp: 'client.json.tmp-fixture',
      tempSha256: 'b'.repeat(64),
    },
  },
  contender: {
    acquired: false,
    writerConstructed: false,
    writes: 0,
    networkAttempts: 0,
    completed: true,
    willQuit: true,
  },
  recovery: {
    acquired: true,
    writerConstructed: true,
    beforeRevision: 1,
    afterRevision: 2,
    savedTarget: 'ja',
    writes: 1,
    webContentsCount: 0,
    networkAttempts: 0,
    completed: true,
    willQuit: true,
  },
  retainedTemp: {
    name: 'client.json.tmp-fixture',
    sha256: 'b'.repeat(64),
    revision: 2,
    translationMode: 'translation',
  },
});
test('故障退出只能在精确持久化接点作为预期证据', () => {
  assert.equal(evaluateSettingsLock(good()), true);
  for (const change of [
    (v) => {
      v.execution.timeout = true;
    },
    (v) => {
      v.execution.owner = 0;
    },
    (v) => {
      v.owner.fault.fsynced = false;
    },
    (v) => {
      v.owner.fault.committedRevision = 2;
    },
    (v) => {
      v.owner.fault.committedSha256 = 'c'.repeat(64);
    },
    (v) => {
      v.owner.secondInstanceSeen = false;
    },
    (v) => {
      v.sourcesStable = false;
    },
  ]) {
    const value = good();
    change(value);
    assert.equal(evaluateSettingsLock(value), false);
  }
});
test('竞争写入、恢复错误和原件丢失不能通过', () => {
  for (const change of [
    (v) => {
      v.contender.acquired = true;
    },
    (v) => {
      v.contender.writerConstructed = true;
    },
    (v) => {
      v.contender.writes = 1;
    },
    (v) => {
      v.contender.willQuit = false;
    },
    (v) => {
      v.recovery.beforeRevision = 2;
    },
    (v) => {
      v.recovery.afterRevision = 3;
    },
    (v) => {
      v.recovery.networkAttempts = 1;
    },
    (v) => {
      v.recovery.webContentsCount = 1;
    },
    (v) => {
      v.retainedTemp.sha256 = 'c'.repeat(64);
    },
    (v) => {
      delete v.retainedTemp;
    },
    (v) => {
      v.recovery.completed = 'true';
    },
  ]) {
    const value = good();
    change(value);
    assert.equal(evaluateSettingsLock(value), false);
  }
});
