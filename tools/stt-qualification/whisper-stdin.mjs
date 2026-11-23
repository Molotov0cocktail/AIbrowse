import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { setTimeout, clearTimeout } from 'node:timers';
import { TextDecoder } from 'node:util';

const repository = path.resolve(import.meta.dirname, '../..');
const archive = path.join(repository, 'log/stt-assessment-20261107');
const prepared = path.join(archive, 'prepared-v2');
const cli = path.join(prepared, 'assets/whisper/Release/whisper-cli.exe');
const model = path.join(archive, 'prepared/assets/ggml-small-q5_1.bin');
const manifestFile = path.join(prepared, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
const digest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
assert.equal(process.argv.length, 2);
assert(os.freemem() >= 3 * 1024 ** 3, '可用内存不满足本机资格预算');
const cliSha256 = digest(cli);
const modelSha256 = digest(model);
assert.equal(cliSha256, '19b976e037c02c0de712fa26096842d4ebafca03c976b12e8e6123215e7aab58');
assert.equal(modelSha256, 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb');
const sample = manifest.samples.find(({ id }) => id === 'en_us-1548');
const source = path.join(prepared, 'samples/en_us-1548.wav');
assert.equal(digest(source), sample.sha256);
const pcm = fs.readFileSync(source);
assert(pcm.byteLength < 1_000_000 && sample.durationSeconds < 20);
const output = path.join(archive, 'stdin-transport-' + randomUUID());
fs.mkdirSync(output);

const begin = performance.now();
const child = spawn(
  cli,
  ['-m', model, '-f', '-', '-ng', '-t', '2', '-l', 'en', '-np', '-of', 'unused-output'],
  {
    cwd: output,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  },
);
const stdout = [],
  stderr = [];
let bytes = 0;
let stopReason = null;
const stop = (reason) => {
  stopReason ??= reason;
  child.kill();
};
const collect = (channel) => (chunk) => {
  bytes += chunk.length;
  if (bytes > 256 * 1024) stop('输出超限');
  else channel.push(chunk);
};
child.stdout.on('data', collect(stdout));
child.stderr.on('data', collect(stderr));
child.stdin.on('error', () => stop('输入管道失败'));
child.on('error', () => {
  stopReason ??= '进程启动失败';
});
try {
  if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
} catch {
  stop('无法设置进程优先级');
}
const timer = setTimeout(() => stop('固定时限'), 30_000);
child.stdin.end(pcm);
const exitCode = await new Promise((resolve) => child.once('close', resolve));
clearTimeout(timer);
const outputUtf8 = new TextDecoder('utf-8', { fatal: true });
const decoded = outputUtf8.decode(Buffer.concat(stdout));
const native = outputUtf8.decode(Buffer.concat(stderr));
const timePattern = '\\d{2}:[0-5]\\d:[0-5]\\d\\.\\d{3}';
const linePattern = new RegExp(`^\\[(${timePattern}) --> (${timePattern})\\]\\s*(\\S.*)$`);
const milliseconds = (time) =>
  Math.round(
    1000 *
      time
        .split(':')
        .map(Number)
        .reduce((total, next) => total * 60 + next, 0),
  );
const intervals = decoded
  .trim()
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line) => {
    const match = line.match(linePattern);
    return match
      ? { startMs: milliseconds(match[1]), endMs: milliseconds(match[2]), text: match[3].trim() }
      : null;
  });
const ordinaryFiles = fs.readdirSync(output);
const stdinAcknowledged = native.includes(`read ${pcm.byteLength} bytes from stdin`);
const passed =
  stopReason === null &&
  exitCode === 0 &&
  intervals.length > 0 &&
  intervals.every(Boolean) &&
  intervals.every(
    ({ startMs, endMs, text }) =>
      Number.isSafeInteger(startMs) &&
      Number.isSafeInteger(endMs) &&
      startMs >= 0 &&
      startMs < endMs &&
      endMs <= sample.durationSeconds * 1000 &&
      text.length > 0,
  ) &&
  decoded.includes('satellite') &&
  stdinAcknowledged &&
  ordinaryFiles.length === 0;
const result = {
  passed,
  exitCode,
  stopReason,
  elapsedMs: Math.round(performance.now() - begin),
  inputBytes: pcm.byteLength,
  durationSeconds: sample.durationSeconds,
  cliSha256,
  modelSha256,
  sourceSha256: digest(source),
  stdinAcknowledged,
  engineWrittenFiles: ordinaryFiles,
  intervals,
};
fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
fs.writeFileSync(path.join(output, 'stdout.txt'), decoded, { flag: 'wx' });
fs.writeFileSync(path.join(output, 'stderr.txt'), native, { flag: 'wx' });
process.stdout.write(JSON.stringify({ output, ...result }) + '\n');
process.exitCode = passed ? 0 : 1;
