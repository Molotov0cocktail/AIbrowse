import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { acquireProbeLock, runProbeProcess } from './probe-process.mjs';
const args = process.argv.slice(2);
const reopen = args.length === 2 && args[0] === '--reopen';
if (!reopen && (args.length > 1 || args.some((arg) => arg !== '--history')))
  throw Error('备份资格参数无效');
const history = args.includes('--history');
let reopened;
if (reopen) {
  if (!path.isAbsolute(args[1])) throw Error('重开来源必须是已通过的绝对实验目录');
  const source = fs.realpathSync(args[1]),
    parent = fs.realpathSync('log/translation-integration-20261107');
  if (
    path.dirname(source) !== parent ||
    !path.basename(source).startsWith('local-backup-ui-') ||
    fs.lstatSync(args[1]).isSymbolicLink()
  )
    throw Error('重开来源越界');
  const summary = JSON.parse(fs.readFileSync(path.join(source, 'summary.json'), 'utf8'));
  const result = JSON.parse(fs.readFileSync(path.join(source, 'result.json'), 'utf8'));
  if (
    summary.pass !== true ||
    !result.historyFinal ||
    result.completed !== true ||
    result.willQuit !== true
  )
    throw Error('重开只复用已通过的完整合成历史场');
  const profile = path.join(source, 'profile');
  if (fs.lstatSync(profile).isSymbolicLink() || !fs.lstatSync(profile).isDirectory())
    throw Error('重开profile身份不符');
  const manifestBytes = fs.readFileSync(
    path.join(profile, 'translation/atomic-state-v1/manifest.json'),
  );
  reopened = {
    profile,
    expected: result.historyFinal,
    manifestSha: createHash('sha256').update(manifestBytes).digest('hex'),
  };
}
const root = path.resolve('log/translation-integration-20261107/local-backup-ui-' + randomUUID());
fs.mkdirSync(root, { recursive: true });
for (const name of ['profile', 'session', 'captures']) fs.mkdirSync(path.join(root, name));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const tree = (directory) =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isSymbolicLink()) throw Error('源码或产物含链接');
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? tree(file) : [file];
  });
const listed = spawnSync(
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
);
if (listed.status !== 0) throw Error('无法绑定源码');
const sources = listed.stdout.split('\0').filter(Boolean),
  before = Object.fromEntries(sources.map((file) => [file, hash(file)]));
const release = acquireProbeLock();
try {
  const built = spawnSync('cmd.exe', ['/d', '/s', '/c', 'npm run build'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 180000,
  });
  fs.writeFileSync(path.join(root, 'build.log'), (built.stdout ?? '') + (built.stderr ?? ''));
  if (built.status !== 0 || sources.some((file) => hash(file) !== before[file]))
    throw Error('构建失败或源码漂移');
} finally {
  release();
}
const original = path.join(
  process.env.LOCALAPPDATA,
  'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/options.js',
);
if (hash(original) !== 'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058')
  throw Error('原界面身份不符');
const binding = Object.fromEntries(
  [
    ...sources,
    ...tree('out'),
    'tools/translation-qualification/local-backup-ui-run.mjs',
    'tools/translation-qualification/local-backup-ui-harness.cjs',
    'tools/translation-qualification/probe-process.mjs',
    original,
  ].map((file) => [file, hash(file)]),
);
// Preserve the exact executed tools as well as their hashes when later qualification adds modes.
const toolArchive = path.join(root, 'bound-tools');
fs.mkdirSync(toolArchive);
const toolBindings = [];
for (const file of [
  'tools/translation-qualification/local-backup-ui-run.mjs',
  'tools/translation-qualification/local-backup-ui-harness.cjs',
  'tools/translation-qualification/probe-process.mjs',
]) {
  const name = path.basename(file);
  fs.copyFileSync(file, path.join(toolArchive, name));
  toolBindings.push({ source: file, file: name, sha256: binding[file] });
}
fs.writeFileSync(path.join(root, 'bound-tools.json'), JSON.stringify(toolBindings, null, 2));
const accounting = { requests: 0, rejected: 0 };
const server = http.createServer((request, response) => {
  if (++accounting.requests > 100 || request.method !== 'GET' || request.url !== '/fixture') {
    accounting.rejected++;
    response.writeHead(404).end();
    return;
  }
  response
    .writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
    .end(
      '<!doctype html><html lang="en"><head><title>Backup fixture</title><link rel="icon" href="data:,"></head><body><h1>Local backup fixture</h1></body></html>',
    );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const save = (name, value) =>
  fs.writeFileSync(path.join(root, name), JSON.stringify(value, null, 2));
save('input.json', {
  repository: process.cwd(),
  binding,
  base: 'http://127.0.0.1:' + server.address().port,
  purpose: reopen
    ? '重开已通过合成profile，真实原当前JSON与两类历史条数、manifest字节/世代不变；180秒/100本机/0Provider，仅读不提交新操作'
    : history
      ? '原备份完整文件正控→第二导入→设置/单库历史预览恢复→删除/reset→真实提交回执受控替换unknown及同ID查询；180秒/100本机/0Provider，文件dialog与reset确认由工具代答，不冒称人工物理操作；重启另验'
      : '原本机备份页真实导航/取消/保持当前/导入同事务/安全导出；首轮不冒称历史恢复全功能；文件dialog仅合成路径代答；0Provider/真实数据',
  budget: { seconds: 180, localHttpRequests: 100, providerCalls: 0 },
  history,
  ...(reopened ? { reopened } : {}),
  oracle:
    '原按钮可信点击→原dw选择→同manifest设置/词库→原导出字节/未导入范围，不调用私有service/Store代替UI',
});
try {
  const execution = await runProbeProcess(
    root,
    path.resolve('tools/translation-qualification/local-backup-ui-harness.cjs'),
    'AIBROWSE_LOCAL_BACKUP_UI_ROOT',
  );
  const report = fs.existsSync(path.join(root, 'result.json'))
    ? JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'))
    : null;
  const stable = Object.entries(binding).every(([file, digest]) => hash(file) === digest);
  const required = reopen
    ? [
        'ordinaryEntry',
        'originalSettings',
        'originalBackupRoute',
        'reopenedState',
        'reopenedHistory',
        'reopenedReadOnly',
        'noNativeExtension',
      ]
    : [
        'ordinaryEntry',
        'originalSettings',
        'originalBackupRoute',
        'cancelUnchanged',
        'keepCurrentUnchanged',
        'atomicImport',
        'safeExport',
        'noNativeExtension',
      ];
  if (history)
    required.push(
      'historySecondImport',
      'settingsHistoryPreview',
      'settingsHistoryRestore',
      'glossaryHistoryPreview',
      'glossaryHistoryRestore',
      'historyDelete',
      'resetSettings',
      'unknownReceiptUi',
    );
  const pass =
    execution.exitCode === 0 &&
    !execution.forced &&
    stable &&
    report?.completed === true &&
    report.willQuit === true &&
    report.error === null &&
    required.every((name) => report.checks?.[name] === true) &&
    Object.values(report.checks).every((value) => value === true) &&
    report.network.denied === 0 &&
    accounting.requests > 0 &&
    accounting.requests <= 100 &&
    accounting.rejected === 0;
  save('summary.json', {
    status: pass ? 'PASS_LIMITED' : 'FAIL',
    scope: reopen
      ? '已通过合成profile跨Electron进程重开；原当前配置/两种历史/只读manifest保持'
      : history
        ? '原备份/历史预览/恢复/删除/reset/unknown回执；重启另验'
        : '原备份文件UI正控；未覆盖历史恢复/删除/重启/unknown视觉',
    pass,
    stable,
    execution,
    accounting,
    realProviderCalls: 0,
  });
  process.stdout.write(JSON.stringify({ root, pass, accounting }) + '\n');
  process.exitCode = pass ? 0 : 1;
} finally {
  server.closeAllConnections();
  server.close();
  save('accounting.json', accounting);
}
