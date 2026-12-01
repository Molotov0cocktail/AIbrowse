/* global Buffer, setTimeout */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { runProbeProcess } from './probe-process.mjs';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const directory = path.join(repository, 'log/translation-integration-20261107');
fs.mkdirSync(directory, { recursive: true });
const root = fs.mkdtempSync(path.join(directory, 'page-translation-native-'));
const baseline = process.argv[2] === '--baseline';
const live = process.argv[2] === '--live';
assert(process.argv.length === (baseline || live ? 3 : 2));
const article =
  '<h1>Blue library</h1><p id="sample">The library opens on Tuesday.</p>' +
  '<p><a id="story" href="/story">Read the full story</a></p><button id="counter">0</button>' +
  '<div style="height:240vh"></div><div id="tail"></div>' +
  '<script>document.getElementById("counter").onclick = e => e.target.textContent = +e.target.textContent+1;' +
  'addEventListener("scroll", () => { const t=document.getElementById("tail");' +
  'if(scrollY>80&&!t.firstChild){const p=document.createElement("p");p.textContent="A new paragraph arrived.";t.append(p)}});</script>';
let requests = 0;
let documents = 0;
const calls = [];
const server = http.createServer(async (request, response) => {
  try {
    if (
      request.method === 'GET' &&
      ['/article', '/story', '/other', '/favicon.ico'].includes(request.url)
    ) {
      assert(++documents <= 20);
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(
        '<!doctype html><html lang="en"><body><main>' +
          (request.url === '/article' ? article : '<p>A different page.</p>') +
          '</main></body></html>',
      );
      return;
    }
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.method, 'POST');
    assert(++requests <= 6);
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      assert(Buffer.byteLength(body) < 96_000);
    }
    const input = JSON.parse(body).messages.find((item) => item.role === 'user').content;
    const paragraphs = JSON.parse(input.split('\n')[1]).paragraphs;
    calls.push(paragraphs.map((item) => item.text));
    if (requests === 4) {
      response.writeHead(503);
      response.end();
      return;
    }
    if (requests === 5 || requests === 6) await new Promise((resolve) => setTimeout(resolve, 1800));
    const dictionary = {
      'Blue library': '蓝色图书馆',
      'The library opens on Tuesday.': '图书馆周二开放。',
      'Read the full story': '阅读全文',
      'A new paragraph arrived.': '新段落已加载。',
      library: '图书馆',
      'A different page.': '这是另一页。',
    };
    const value = paragraphs.map(({ id, text }) => {
      assert(Object.hasOwn(dictionary, text), '发送范围与夹具不符');
      return { id, text: dictionary[text] };
    });
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(
      'data: ' +
        JSON.stringify({
          choices: [{ delta: { content: JSON.stringify(value) } }],
        }) +
        '\n\ndata: [DONE]\n\n',
    );
  } catch {
    response.writeHead(400);
    response.end();
  } finally {
    fs.writeFileSync(
      path.join(root, 'requests.json'),
      JSON.stringify({ requests, documents, calls }),
    );
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
try {
  const base = 'http://127.0.0.1:' + server.address().port;
  const entry = path.join(repository, 'out/main/index.js');
  const sha256 = createHash('sha256').update(fs.readFileSync(entry)).digest('hex');
  fs.writeFileSync(path.join(root, 'input.json'), JSON.stringify({ base, baseline, live, sha256 }));
  const execution = await runProbeProcess(
    root,
    fileURLToPath(new URL('page-translation-native.cjs', import.meta.url)),
    'AIBROWSE_PAGE_TRANSLATION_PROBE',
    90_000,
  );
  const result = path.join(root, 'result.json');
  const report = fs.existsSync(result) ? JSON.parse(fs.readFileSync(result)) : null;
  const passed =
    execution.exitCode === 0 &&
    !execution.forced &&
    report?.completed === true &&
    report.willQuit === true &&
    requests === (baseline || live ? 0 : 6) &&
    (!live || report.requests === 1);
  const summary = { root, execution, passed, report, requests, documents };
  fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  process.exitCode = passed ? 0 : 1;
} finally {
  server.closeAllConnections();
  server.close();
  if (live) {
    for (const name of ['provider-config.json', 'credentials.json', 'Local State'])
      fs.rmSync(path.join(root, 'profile', name), { force: true });
  }
}
