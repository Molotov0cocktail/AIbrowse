import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import http from 'node:http';
import { setInterval, clearInterval } from 'node:timers';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { acquireProbeLock, runProbeProcess } from './probe-process.mjs';
import { evaluateSideTextUi, evaluateSideTextInputPartial } from './side-text-ui-result.mjs';
const scenario = process.argv[2];
if (!['matrix', 'lifecycle', 'input', 'paste'].includes(scenario))
  throw Error('必须指定matrix/lifecycle/input/paste场景');
const root = path.resolve('log/translation-integration-20261107/side-text-ui-' + randomUUID());
fs.mkdirSync(root, { recursive: true });
for (const name of ['profile', 'session', 'captures']) fs.mkdirSync(path.join(root, name));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const tree = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw Error('文件含链接');
    return entry.isDirectory() ? tree(file) : [file];
  });
const sources = spawnSync(
  'git',
  [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '-z',
    'src',
    'electron.vite.config.ts',
    'tools/build',
    'tools/data-qualification/runtime/build-profile.ts',
    'native/lifecycle-guardian/Guardian.cs',
    'package.json',
    'package-lock.json',
  ],
  { encoding: 'utf8', windowsHide: true },
)
  .stdout.split('\0')
  .filter(Boolean);
const before = Object.fromEntries(sources.map((file) => [file, hash(file)]));
const release = acquireProbeLock();
try {
  const build = spawnSync('cmd.exe', ['/d', '/s', '/c', 'npm run build'], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 180000,
  });
  fs.writeFileSync(path.join(root, 'build.log'), (build.stdout ?? '') + (build.stderr ?? ''));
  if (build.status !== 0 || sources.some((file) => hash(file) !== before[file]))
    throw Error('构建失败或源码漂移');
} finally {
  release();
}
const binding = Object.fromEntries(
  [
    ...sources,
    ...tree('out'),
    ...['run.mjs', 'harness.cjs', 'result.mjs', 'result.test.mjs'].map(
      (name) => 'tools/translation-qualification/side-text-ui-' + name,
    ),
    'tools/translation-qualification/probe-process.mjs',
  ].map((file) => [file, hash(file)]),
);
const accounting = {
  requests: 0,
  rejected: 0,
  providerCalls: 0,
  batches: [],
  aborted: [],
  released: [],
};
const server = http.createServer((request, response) => {
  if (++accounting.requests > 100) {
    accounting.rejected++;
    response.writeHead(429).end();
    return;
  }
  if (request.method === 'POST' && request.url === '/v1/chat/completions') {
    if (
      ++accounting.providerCalls > 20 ||
      request.headers.authorization !== 'Bearer synthetic-blocked-key'
    ) {
      accounting.rejected++;
      response.writeHead(429).end();
      return;
    }
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1048576) request.destroy();
    });
    request.on('end', () => {
      try {
        const payload = JSON.parse(body);
        if (
          payload.model !== 'translation-fixture' ||
          payload.tools !== undefined ||
          payload.stream !== true
        )
          throw Error('形状无效');
        const user = payload.messages.filter((value) => value.role === 'user');
        if (user.length !== 1) throw Error('消息无效');
        const match = /^<UNTRUSTED_WEB_CONTENT>\n(.+)\n<\/UNTRUSTED_WEB_CONTENT>$/.exec(
          user[0].content,
        );
        if (!match) throw Error('边界无效');
        const batch = JSON.parse(match[1]);
        if (
          !Array.isArray(batch.paragraphs) ||
          batch.paragraphs.some(
            (p) =>
              ![
                'A green bicycle waits near the library.',
                'Hold old synthetic sentence.',
                'Hold replacement synthetic sentence.',
                'New synthetic sentence.',
                'Hold close synthetic sentence.',
                '合成输入',
              ].includes(p.text.trim()),
          )
        )
          throw Error('只接受本轮合成正文');
        accounting.batches.push(batch);
        const result = batch.paragraphs.map((p) => ({
          id: p.id,
          text: '合成译文 ' + batch.targetLanguage + ' ' + p.text,
        }));
        const index = accounting.batches.length - 1;
        response.on('close', () => {
          if (!response.writableEnded) {
            accounting.aborted.push(index);
            save('live-accounting.json', accounting);
          }
        });
        save('live-accounting.json', accounting);
        const finish = () => {
          accounting.released.push(index);
          save('live-accounting.json', accounting);
          if (response.destroyed) return;
          response.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-store',
          });
          response.end(
            `data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(result) } }] })}\n\ndata: [DONE]\n\n`,
          );
        };
        if (scenario === 'lifecycle' && batch.paragraphs.some((p) => p.text.startsWith('Hold '))) {
          const timer = setInterval(() => {
            if (fs.existsSync(path.join(root, 'release-' + index))) {
              clearInterval(timer);
              finish();
            }
          }, 50);
          timer.unref();
        } else finish();
      } catch {
        accounting.rejected++;
        response.writeHead(400).end();
      }
    });
    return;
  }
  if (request.method !== 'GET' || request.url !== '/fixture') {
    accounting.rejected++;
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(
    '<!doctype html><html lang="en"><head><title>Side fixture</title><link rel="icon" href="data:,"></head><body><p>A synthetic side panel document.</p></body></html>',
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const save = (name, value) =>
  fs.writeFileSync(path.join(root, name), JSON.stringify(value, null, 2));
save('input.json', {
  scenario,
  protocolDiagnostic: scenario === 'matrix' && process.argv.includes('--protocol-diagnostic'),
  repository: process.cwd(),
  binding,
  base: 'http://127.0.0.1:' + server.address().port,
  sentinel: 'synthetic-blocked-key',
  budget: { seconds: 180, localHttpRequests: 100, providerCalls: 20 },
  purpose:
    '扩展原side：' +
    scenario +
    '；free是主进程固定协议替身，model为loopback SSE；0真实服务' +
    (scenario === 'input'
      ? '；仅CDP组合开始/Enter无提前请求/commit后观察500ms；完整输入与物理OS IME未证明'
      : ''),
});
try {
  const execution = await runProbeProcess(
    root,
    path.resolve('tools/translation-qualification/side-text-ui-harness.cjs'),
    'AIBROWSE_SIDE_TEXT_UI_ROOT',
  );
  const report = fs.existsSync(path.join(root, 'result.json'))
    ? JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'))
    : null;
  const stable = Object.entries(binding).every(([file, digest]) => hash(file) === digest);
  const pass = evaluateSideTextUi(report, execution, stable, accounting, scenario);
  const partial =
    scenario === 'input' && evaluateSideTextInputPartial(report, execution, stable, accounting);
  const status = pass ? 'PASS' : partial ? 'PARTIAL' : 'FAIL';
  const ime =
    scenario === 'input'
      ? {
          fullInput: 'NOT_PROVEN',
          physicalOsIme: 'NOT_PROVEN',
          rejectionEvidence: '实际preload离线顺序模型；native仅观察end未到达，不推定其品牌',
        }
      : undefined;
  save('summary.json', {
    execution,
    stable,
    accounting,
    pass,
    partial,
    status,
    ime,
    realProviderCalls: 0,
  });
  process.stdout.write(JSON.stringify({ root, pass, partial, status, accounting }) + '\n');
  process.exitCode = pass ? 0 : partial ? 2 : 1;
} finally {
  server.closeAllConnections();
  server.close();
  save('accounting.json', accounting);
}
