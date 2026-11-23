import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import process from 'node:process';
import { URL, pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { acquireProbeLock, runProbeProcess } from './probe-process.mjs';

const digestBytes = (bytes) => createHash('sha256').update(bytes).digest('hex');
const canonical = (value) =>
  JSON.stringify(value, function (_key, entry) {
    return entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(
          Object.keys(entry)
            .sort()
            .map((key) => [key, entry[key]]),
        )
      : entry;
  });
export function readGlossaryFixture(file, repository) {
  file = path.resolve(file);
  const base = path.resolve(repository, 'log/translation-integration-20261107');
  const relative = path.relative(base, file);
  if (
    !/^glossary-ui-[a-f0-9-]+[\\/]glossaries-entry-(saved|edited)\.json$/.test(relative) ||
    fs.realpathSync(file) !== file ||
    fs.lstatSync(file).nlink !== 1
  )
    throw Error('术语快照来源越界');
  const bytes = fs.readFileSync(file);
  if (bytes.length > 65536) throw Error('术语合成快照越界');
  const value = JSON.parse(bytes.toString('utf8'));
  const stage = file.endsWith('-saved.json') ? 'entry-saved' : 'entry-edited';
  const expectedSource = stage === 'entry-saved' ? 'nebula' : 'nebula edited';
  if (
    !Number.isSafeInteger(value.revision) ||
    !Number.isSafeInteger(value.clock) ||
    value.terms?.length !== 2
  )
    throw Error('术语合成快照形状不符');
  const normalized = JSON.parse(JSON.stringify(value));
  normalized.revision = 0;
  normalized.clock = 0;
  for (const term of normalized.terms) {
    if (!/^\d+$/.test(term.lastUserOpTime)) throw Error('术语合成时钟不符');
    term.lastUserOpTime = '0';
    if (term.id !== 'default') {
      if (!/^custom-[a-zA-Z0-9_-]+$/.test(term.id)) throw Error('术语合成ID不符');
      term.id = 'custom-fixture';
    }
  }
  const expected = {
    version: 1,
    revision: 0,
    clock: 0,
    terms: [
      {
        id: 'default',
        author: 'self',
        name: '默认术语库',
        description: '默认常见术语库，包含常见术语',
        matches: ['*'],
        active: true,
        order: 0,
        lastUserOpTime: '0',
        glossaries: [
          { k: 'LLM', v: '' },
          { k: 'LLMs', v: '' },
        ],
      },
      {
        id: 'custom-fixture',
        author: 'self',
        name: 'qualification glossary',
        description: '',
        matches: ['*'],
        active: true,
        useTermNameAsDomain: false,
        lastUserOpTime: '0',
        glossaries: [{ k: expectedSource, v: '星云', tl: 'zh-CN' }],
        i18ns: { 'zh-CN': { name: 'qualification glossary' } },
      },
    ],
  };
  if (canonical(normalized) !== canonical(expected))
    throw Error('仅接受固定合成术语，不复制用户数据');
  const directory = path.dirname(file),
    reportFile = path.join(directory, 'result.json'),
    summaryFile = path.join(directory, 'summary.json'),
    inputFile = path.join(directory, 'input.json');
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8')),
    summary = JSON.parse(fs.readFileSync(summaryFile, 'utf8'));
  const digest = digestBytes(bytes);
  if (
    summary.pass !== true ||
    summary.stable !== true ||
    summary.execution?.exitCode !== 0 ||
    summary.execution?.forced !== false ||
    report.completed !== true ||
    report.willQuit !== true ||
    report.checks?.entrySaved !== true ||
    report.checks?.entryEdited !== true ||
    !report.glossarySnapshots?.some(
      (item) => item.stage === stage && item.file === file && item.sha256 === digest,
    )
  )
    throw Error('术语UI采集证据未闭合');
  return {
    bytes,
    source: {
      file,
      sha256: digest,
      stage,
      reportSha256: digestBytes(fs.readFileSync(reportFile)),
      summarySha256: digestBytes(fs.readFileSync(summaryFile)),
      inputSha256: digestBytes(fs.readFileSync(inputFile)),
    },
  };
}
export function glossaryBatchFacts(batch) {
  const hasRefs = JSON.stringify(batch).includes('"termRefs"');
  const bounded =
    !hasRefs &&
    (batch.terms === undefined ||
      (Array.isArray(batch.terms) &&
        batch.terms.length <= 1 &&
        batch.terms.every(
          (term) => canonical(term) === canonical({ source: 'nebula', target: '星云' }),
        ))) &&
    (batch.terms === undefined ||
      batch.terms.length === 0 ||
      batch.paragraphs.some(({ text }) => text.includes('nebula')));
  const accepted = bounded && batch.terms?.length === 1;
  return { hasRefs, bounded, accepted };
}

async function main() {
  const flags = new Map();
  for (let i = 2; i < process.argv.length; i += 2) {
    const key = process.argv[i],
      value = process.argv[i + 1];
    if (!['--reuse-build', '--glossary-snapshot'].includes(key) || !value || flags.has(key))
      throw Error('参数无效');
    flags.set(key, value);
  }

  const repository = process.cwd();
  const glossary = flags.has('--glossary-snapshot')
    ? readGlossaryFixture(flags.get('--glossary-snapshot'), repository)
    : null;
  const root = path.resolve('log/translation-integration-20261107/runtime-' + randomUUID());
  fs.mkdirSync(root, { recursive: true });
  for (const name of ['profile', 'session', 'captures']) fs.mkdirSync(path.join(root, name));
  const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const tree = (directory) =>
    fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error('产物不能包含链接');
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
  let buildOrigin = null;
  let binding;
  const releaseBuild = acquireProbeLock();
  try {
    if (flags.has('--reuse-build')) {
      const prior = path.resolve(flags.get('--reuse-build'));
      const relative = path.relative(path.dirname(root), prior);
      if (
        relative.startsWith('..') ||
        path.isAbsolute(relative) ||
        fs.realpathSync(prior) !== prior
      )
        throw new Error('诊断构建来源越界');
      const previous = JSON.parse(fs.readFileSync(path.join(prior, 'input.json'), 'utf8'));
      if (previous.repository !== repository) throw new Error('诊断构建来源不符');
      for (const file of tree('out'))
        if (hash(file) !== previous.binding[file]) throw new Error('旧普通构建已变化');
      buildOrigin = {
        input: path.join(prior, 'input.json'),
        sha256: hash(path.join(prior, 'input.json')),
        sourceBinding:
          previous.buildOrigin?.sourceBinding ??
          Object.fromEntries(
            Object.entries(previous.binding).filter(([file]) => sources.includes(file)),
          ),
      };
    } else {
      const beforeBuild = Object.fromEntries(sources.map((file) => [file, hash(file)]));
      const build = spawnSync('cmd.exe', ['/d', '/s', '/c', 'npm run build'], {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 180000,
      });
      fs.writeFileSync(path.join(root, 'build.log'), (build.stdout ?? '') + (build.stderr ?? ''));
      if (build.status !== 0 || sources.some((file) => hash(file) !== beforeBuild[file]))
        throw new Error('普通构建失败或构建期间源码变化，原件已保留');
    }
    binding = Object.fromEntries(
      [
        ...(buildOrigin ? [] : sources),
        ...tree('out'),
        'tools/translation-qualification/runtime-harness.cjs',
        'tools/translation-qualification/runtime-run.mjs',
        'tools/translation-qualification/probe-process.mjs',
      ].map((file) => [file, hash(file)]),
    );
  } finally {
    releaseBuild();
  }
  const sentinel = 'synthetic-translation-credential-do-not-export';
  const accounting = { requests: 0, providerCalls: 0, correctAuthorization: 0, rejected: 0 };
  if (glossary)
    Object.assign(accounting, {
      boundedTermCalls: 0,
      acceptedTerms: 0,
      termRefLeaks: 0,
      invalidTermCalls: 0,
    });
  const save = (file, value) =>
    fs.writeFileSync(path.join(root, file), JSON.stringify(value, null, 2));
  const server = http.createServer((request, response) => {
    if (++accounting.requests > 100) {
      accounting.rejected++;
      response.writeHead(429).end();
      return;
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/v1/chat/completions' && request.method === 'POST') {
      if (++accounting.providerCalls > 20) {
        accounting.rejected++;
        response.writeHead(429).end();
        return;
      }
      if (request.headers.authorization === `Bearer ${sentinel}`) accounting.correctAuthorization++;
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => {
        body += chunk;
        if (body.length > 1048576) request.destroy();
      });
      request.on('end', () => {
        try {
          const input = JSON.parse(body);
          if (input.model !== 'translation-fixture' || input.tools !== undefined || !input.stream)
            throw new Error('请求形状失败');
          const user = input.messages.filter((message) => message.role === 'user');
          if (user.length !== 1) throw new Error('消息形状失败');
          const match = /^<UNTRUSTED_WEB_CONTENT>\n(.+)\n<\/UNTRUSTED_WEB_CONTENT>$/.exec(
            user[0].content,
          );
          if (!match) throw new Error('正文边界失败');
          const batch = JSON.parse(match[1]);
          const facts = glossary ? glossaryBatchFacts(batch) : null;
          if (facts) {
            accounting.boundedTermCalls += Number(facts.bounded);
            accounting.acceptedTerms += Number(facts.accepted);
            accounting.termRefLeaks += Number(facts.hasRefs);
            accounting.invalidTermCalls += Number(!facts.bounded);
          }
          const translations = batch.paragraphs.map(({ id, text }) => ({
            id,
            text: text
              .replaceAll(
                'We observed a nebula through the telescope.',
                glossary
                  ? facts.accepted
                    ? '我们通过望远镜观察到一个星云。'
                    : '未采用术语'
                  : 'We observed a nebula through the telescope.',
              )
              .replaceAll('A green bicycle waits near the library.', '一辆绿色自行车停在图书馆旁。')
              .replaceAll('The red fox walks through the quiet forest.', '红狐狸走过安静的森林。')
              .replaceAll(
                'Our science museum opens every morning at nine.',
                '我们的科学博物馆每天早上九点开放。',
              )
              .replaceAll('Please keep the', '请把')
              .replaceAll('blue notebook', '蓝色笔记本')
              .replaceAll('beside the window.', '放在窗边。'),
          }));
          response.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-store',
          });
          response.end(
            `data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(translations) } }] })}\n\ndata: [DONE]\n\n`,
          );
        } catch {
          accounting.rejected++;
          response.writeHead(400).end();
        }
      });
      return;
    }
    if (request.method !== 'GET' || !['/fixture', '/reference', '/next'].includes(url.pathname)) {
      accounting.rejected++;
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    response.end(
      '<!doctype html><html lang="en"><head><title>Translation fixture</title><link rel="icon" href="data:,"></head><body><article><p>The red fox walks through the quiet forest.</p><p>Our science museum opens every morning at nine.</p><p>Please keep the <a href="/reference">blue notebook</a> beside the window.</p>' +
        (glossary ? '<p>We observed a nebula through the telescope.</p>' : '') +
        '</article></body></html>',
    );
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  save('input.json', {
    repository,
    binding,
    buildOrigin,
    ...(glossary ? { glossarySource: glossary.source } : {}),
    base: `http://127.0.0.1:${address.port}`,
    sentinel,
    diagnosticPauses: process.env.AIBROWSE_TRANSLATION_DEBUG_UI === '1',
    budget: { seconds: 180, localRequests: 100, providerCalls: 20 },
    purpose: '普通构建实际入口→原popup→主Provider适配→原翻译/还原/来源投影；仅合成正文与凭据',
  });
  try {
    const execution = await runProbeProcess(
      root,
      path.resolve('tools/translation-qualification/runtime-harness.cjs'),
      'AIBROWSE_TRANSLATION_RUNTIME_ROOT',
    );
    const report = fs.existsSync(path.join(root, 'result.json'))
      ? JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'))
      : null;
    const stable = Object.entries(binding).every(([file, digest]) => hash(file) === digest);
    const required = [
      'ordinaryEntry',
      'providerConfigured',
      'originalPopup',
      'originalServiceSelection',
      'translated',
      'sourceEvidence',
      'dynamicTranslation',
      'dynamicSourceEvidence',
      'restored',
      'spaDocument',
      'options',
      'settingSaved',
      'onlyTranslation',
      'onlySourceEvidence',
      'pageBridgeHidden',
      'noNativeExtension',
      'credentialAbsent',
    ];
    if (glossary)
      required.push(
        'glossarySeedBound',
        'glossaryDualEffect',
        'glossaryDualSource',
        'glossaryOnlyEffect',
        'glossaryOnlySource',
      );
    const pass =
      execution.exitCode === 0 &&
      !execution.forced &&
      stable &&
      report?.willQuit === true &&
      report.completed === true &&
      report.error === null &&
      required.every((name) => report.checks[name] === true) &&
      accounting.requests <= 100 &&
      accounting.providerCalls > 0 &&
      accounting.providerCalls <= 20 &&
      accounting.correctAuthorization === accounting.providerCalls &&
      accounting.rejected === 0 &&
      (!glossary ||
        (accounting.boundedTermCalls === accounting.providerCalls &&
          accounting.termRefLeaks === 0 &&
          accounting.invalidTermCalls === 0 &&
          (glossary.source.stage === 'entry-saved'
            ? accounting.acceptedTerms >= 2
            : accounting.acceptedTerms === 0)));
    save('summary.json', {
      execution,
      stable,
      accounting,
      pass,
      realProviderCalls: 0,
      qualification: buildOrigin ? '此前普通构建的限域诊断，不代表当前源码' : '当前普通构建链路',
    });
    process.stdout.write(JSON.stringify({ root, pass, ...accounting }) + '\n');
    process.exitCode = pass ? 0 : 1;
  } finally {
    server.closeAllConnections();
    server.close();
    save('accounting.json', accounting);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  await main();
