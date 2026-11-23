import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { acquireProbeLock, runProbeProcess } from './probe-process.mjs';
import { evaluateGlossaryCsvUi } from './glossary-csv-ui-result.mjs';
const root = path.resolve('log/translation-integration-20261107/glossary-csv-ui-' + randomUUID());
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
    ...['run.mjs', 'harness.cjs', 'result.mjs'].map(
      (name) => 'tools/translation-qualification/glossary-csv-ui-' + name,
    ),
    'tools/translation-qualification/probe-process.mjs',
  ].map((file) => [file, hash(file)]),
);
const accounting = { requests: 0, rejected: 0 };
const server = http.createServer((request, response) => {
  if (++accounting.requests > 100 || request.method !== 'GET' || request.url !== '/fixture') {
    accounting.rejected++;
    response.writeHead(429).end();
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(
    '<!doctype html><html lang="en"><head><title>Glossary fixture</title><link rel="icon" href="data:,"></head><body><p>A synthetic glossary test document.</p></body></html>',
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
  budget: { seconds: 180, localHttpRequests: 100, providerCalls: 0 },
  purpose:
    '普通产品main/Feature原options CSV受控文件操作；真实鼠标、dialog由harness控制返回；无Provider',
});
try {
  const execution = await runProbeProcess(
    root,
    path.resolve('tools/translation-qualification/glossary-csv-ui-harness.cjs'),
    'AIBROWSE_GLOSSARY_CSV_UI_ROOT',
  );
  const report = fs.existsSync(path.join(root, 'result.json'))
    ? JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'))
    : null;
  const stable = Object.entries(binding).every(([file, digest]) => hash(file) === digest);
  const pass = evaluateGlossaryCsvUi(report, execution, stable, accounting);
  save('summary.json', { execution, stable, accounting, pass, realProviderCalls: 0 });
  process.stdout.write(JSON.stringify({ root, pass, accounting }) + '\n');
  process.exitCode = pass ? 0 : 1;
} finally {
  server.closeAllConnections();
  server.close();
  save('accounting.json', accounting);
}
