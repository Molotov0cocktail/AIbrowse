import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { acquireProbeLock, runProbeProcess } from './probe-process.mjs';
import { evaluateSideUi } from './side-ui-result.mjs';
const root = path.resolve('log/translation-integration-20261107/side-ui-' + randomUUID());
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
      (name) => 'tools/translation-qualification/side-ui-' + name,
    ),
    'tools/translation-qualification/probe-process.mjs',
  ].map((file) => [file, hash(file)]),
);
const accounting = { requests: 0, rejected: 0, providerCalls: 0, batches: [] };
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
          batch.paragraphs.some((p) => p.text !== 'A green bicycle waits near the library.')
        )
          throw Error('只接受本轮合成正文');
        accounting.batches.push(batch);
        const result = batch.paragraphs.map((p) => ({
          id: p.id,
          text: '一辆绿色自行车停在图书馆旁。',
        }));
        response.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-store',
        });
        response.end(
          `data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(result) } }] })}\n\ndata: [DONE]\n\n`,
        );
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
  repository: process.cwd(),
  binding,
  base: 'http://127.0.0.1:' + server.address().port,
  sentinel: 'synthetic-blocked-key',
  budget: { seconds: 180, localHttpRequests: 100, providerCalls: 20 },
  purpose:
    'minimum：普通main原popup→原side native view→可信输入→单模型本机SSE合成译文→关闭；不代表多服务/IME/取消完整验收',
});
try {
  const execution = await runProbeProcess(
    root,
    path.resolve('tools/translation-qualification/side-ui-harness.cjs'),
    'AIBROWSE_SIDE_UI_ROOT',
  );
  const report = fs.existsSync(path.join(root, 'result.json'))
    ? JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'))
    : null;
  const stable = Object.entries(binding).every(([file, digest]) => hash(file) === digest);
  const pass = evaluateSideUi(report, execution, stable, accounting);
  save('summary.json', { execution, stable, accounting, pass, realProviderCalls: 0 });
  process.stdout.write(JSON.stringify({ root, pass, accounting }) + '\n');
  process.exitCode = pass ? 0 : 1;
} finally {
  server.closeAllConnections();
  server.close();
  save('accounting.json', accounting);
}
