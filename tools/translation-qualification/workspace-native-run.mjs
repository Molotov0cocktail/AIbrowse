/* global Response */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { Buffer } from 'node:buffer';
import { evaluateNamedChecks, runProbeProcess } from './probe-process.mjs';

const repository = fs.realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const dpiArgument = process.argv[2] ?? '--dpi=100';
const comicChapter =
  process.argv[3] === '--public-comic' ? 1 : process.argv[3] === '--public-comic-2' ? 2 : 0;
const publicComic = comicChapter !== 0;
const publicPlaybackEmbedded = process.argv[3] === '--public-playback-embedded';
const publicPlaybackOnly = process.argv[3] === '--public-playback' || publicPlaybackEmbedded;
const publicWave = process.argv[3] === '--public-wave' || publicPlaybackOnly;
const publicArt = process.argv[3] === '--public-art';
const probeCompositor = process.argv[3] === '--probe-compositor';
const verticalOcr = process.argv[3] === '--vertical-ocr';
const smallOcr = process.argv[3] === '--small-ocr';
const localWhisperEof = process.argv[3] === '--local-whisper-eof';
assert(
  (process.argv.length <= 3 ||
    (process.argv.length === 4 &&
      (publicComic ||
        publicWave ||
        publicArt ||
        probeCompositor ||
        verticalOcr ||
        smallOcr ||
        localWhisperEof))) &&
    /^--dpi=(100|125)$/.test(dpiArgument),
);
const deviceScale = Number(dpiArgument.slice(6)) / 100;
const directory = path.join(repository, 'log/translation-integration-20261107');
fs.mkdirSync(directory, { recursive: true });
const localWhisperEnabled = localWhisperEof || process.env.AIBROWSE_NATIVE_LOCAL_WHISPER === '1';
const sttEvidence = path.join(repository, 'log/stt-assessment-20261107');
const localWhisper = localWhisperEnabled
  ? {
      engine: path.join(sttEvidence, 'prepared-v2/assets/whisper/Release'),
      model: path.join(sttEvidence, 'prepared/assets/ggml-small-q5_1.bin'),
    }
  : null;
const definedPdfFixtures = process.env.AIBROWSE_NATIVE_PDF_FIXTURES;
const pdfFixtures = definedPdfFixtures ? fs.realpathSync(definedPdfFixtures) : null;
const localOcrMode = verticalOcr || smallOcr ? '2' : process.env.AIBROWSE_NATIVE_LOCAL_OCR;
const localOcrEnabled = ['1', '2'].includes(localOcrMode);
const ocrModelDirectory = process.env.AIBROWSE_NATIVE_OCR_MODELS;
if (localOcrEnabled)
  assert(ocrModelDirectory && path.isAbsolute(ocrModelDirectory), '缺少本机OCR模型验收目录');
const localOcr = localOcrEnabled
  ? {
      runtime: path.join(
        directory,
        localOcrMode === '2'
          ? 'ocr-preview-998eb73d6a8e4f5d830c0d94b54c5599/dist/aibrowse-ocr-preview'
          : 'ocr-preview-ea2aa30cbe544e38a2f07101a14db4c6/dist/aibrowse-ocr-preview',
      ),
      model: ocrModelDirectory,
    }
  : null;
assert(!publicComic || (!pdfFixtures && !localOcr));
assert(!publicArt || localOcr);
assert(!verticalOcr || !pdfFixtures);
assert(!smallOcr || (!pdfFixtures && deviceScale === 1));
assert(!localWhisperEof || (!pdfFixtures && !localOcr && deviceScale === 1));
if (pdfFixtures) {
  assert(
    path.dirname(pdfFixtures) === directory &&
      /^pdf-fixtures-[a-f0-9]+$/.test(path.basename(pdfFixtures)),
  );
}
const root = fs.mkdtempSync(path.join(directory, 'workspace-native-'));
const harness = fileURLToPath(new URL('./workspace-native-harness.cjs', import.meta.url));
const article = ' The Blue Library opened.\n\nIt closes early on Tuesday.'.trimStart();
const subtitle =
  '1\n00:00:01,000 --> 00:00:02,000\nA blue\n\n2\n00:00:02,150 --> 00:00:04,000\nlibrary opens.\n';
const expected =
  '1\n00:00:01,000 --> 00:00:02,000\nA blue\n蓝色的\n\n2\n00:00:02,150 --> 00:00:04,000\nlibrary opens.\n图书馆开门了。\n';
const transcript = '1\n00:00:00,250 --> 00:00:01,001\nBlue library.\n';
function fixtureWave(frames) {
  const wave = Buffer.alloc(44 + frames * 2);
  wave.write('RIFF', 0);
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(8000, 24);
  wave.writeUInt32LE(16000, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(wave.length - 44, 40);
  return wave;
}
const pcm = fixtureWave(8008);
const playbackWave = fixtureWave(40_000);
const longPcm = fixtureWave(301 * 8000);
for (const mark of [0, 298 * 8000, 300 * 8000, 301 * 8000 - 1]) {
  longPcm.writeInt16LE((mark % 127) + 1, 44 + mark * 2);
}
const longTranscript =
  '1\n00:04:59,000 --> 00:04:59,500\nBoundary.\n\n' +
  '2\n00:05:00,000 --> 00:05:01,000\nThe end.\n';
const pdfText = [
  ['Native section', '正文'],
  ['Left column starts here.', '左栏从此处开始。'],
  ['Record 17 stays unchanged.', '编号17保持不变。'],
  ['Left column ends here.', '左栏到此结束。'],
  ['Right column follows the left.', '右栏接续左栏。'],
  ['No samples were discarded.', '没有丢弃任何样本。'],
  ['Right column ends here.', '右栏到此结束。'],
  ['Item', '条目'],
  ['Count', '计数'],
  ['Note', '说明'],
  ['Quartz', '石英'],
  ['Keep', '保留'],
  ['Mica', '云母'],
  ['Do not discard', '请勿丢弃'],
];
const key = 'workspace-fixture-' + randomUUID();
const scanPdfText = [
  ['SCANNED-ONLY HEADER', '扫描页标题'],
  ['Do not add 17 records.', '不要添加17条记录。'],
];
const hybridPdfText = [
  ['Hybrid page selectable text.', '混合页可选文字。'],
  ['HYBRID RASTER INSET', '混合页图像区'],
  scanPdfText[1],
];
const pdfPayloads = pdfFixtures
  ? localOcr
    ? [pdfText, scanPdfText, pdfText, scanPdfText, hybridPdfText]
    : [pdfText]
  : [];
const ocrRequest = localOcr ? 8 + pdfPayloads.length : -1;
const artRequest = publicArt ? ocrRequest + 1 : -1;
const requestCount = 8 + pdfPayloads.length + Number(!!localOcr) + Number(publicArt);
const ocrText = verticalOcr
  ? [
      ['午前九時に集合', '上午九点集合。'],
      ['資料を保管', '保管资料。'],
    ]
  : [
      ['Do not remove sample 17.', '请勿删除第17份样本。'],
      ['请保留第17份样本。', '请保留第17份样本。'],
      ['檢查第17份樣本。', '检查第17份样本。'],
      ['午前九時に図書館へ行きます。', '上午九点去图书馆。'],
    ];
const ocrSample = localOcr
  ? fs.readFileSync(
      path.join(
        directory,
        verticalOcr || smallOcr
          ? 'pdf-fixtures-2a748343591e420bb9db1431f80cec68/ocr-' +
              (verticalOcr ? 'vertical' : 'small') +
              '.png'
          : 'pdf-fixtures-59fa42f2fddd4b3092f5626b151847a5/multilingual.png',
      ),
    )
  : null;
if (verticalOcr)
  assert.equal(
    createHash('sha256').update(ocrSample).digest('hex'),
    'bd1c73417a7c069301fbc6ace74dac7bb42824002e0d55d9ec7fb94c544626e5',
  );
const smallLayout = smallOcr
  ? { left: 48, tops: [20, 255, 490, 725], stride: 90, width: 360, bandHeight: 80 }
  : null;
let smallReference = null;
if (smallLayout) {
  assert.equal(
    createHash('sha256').update(ocrSample).digest('hex'),
    '9d3b2fd261578e0c46daca10ce8b11ef8444b0a8fc6ebe26a7fb89bd661f372a',
  );
  const reference = fs.readFileSync(
    path.join(
      directory,
      'pdf-fixtures-2a748343591e420bb9db1431f80cec68/ocr-layout-expectation.json',
    ),
  );
  assert.equal(
    createHash('sha256').update(reference).digest('hex'),
    'd4d589d255db03c311bee10d63f9543d1b446f3acefc8d314612b4cc3a95b767',
  );
  smallReference = JSON.parse(reference).small.expectedInOrder;
}
const artSample = publicArt
  ? fs.readFileSync(path.join(directory, 'workspace-native-mvtcc4/public-bubble-2.png'))
  : null;
if (artSample)
  assert.equal(
    createHash('sha256').update(artSample).digest('hex'),
    'f2c9cde5a9d2767091e794566735eb7094c59807c83c7e35c185b42464e00ff0',
  );
const calls = [];
let directAudioReads = 0;
const server = http.createServer(async (request, response) => {
  if (
    publicPlaybackEmbedded &&
    request.method === 'GET' &&
    request.url === '/fixture-public-player'
  ) {
    response
      .writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Referrer-Policy': 'no-referrer',
      })
      .end(
        '<meta charset="utf-8"><link rel="icon" href="data:,"><title>公开音轨播放夹具</title>' +
          '<audio controls preload="auto" src="https://wpt.live/media/speech.wav"></audio>',
      );
    return;
  }
  if (request.method === 'GET' && request.url === '/fixture-player') {
    response
      .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      .end(
        '<meta charset="utf-8"><link rel="icon" href="data:,"><title>播放夹具</title>' +
          '<audio controls preload="auto" src="/fixture-playback.wav"></audio>',
      );
    return;
  }
  if (request.method === 'GET' && request.url === '/fixture-playback.wav') {
    if (request.headers['accept-encoding'] === 'identity') {
      directAudioReads++;
      if (
        directAudioReads !== 1 ||
        request.headers.cookie ||
        request.headers.referer ||
        request.headers.range
      ) {
        response.writeHead(400).end();
        return;
      }
    }
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    if (range) {
      const start = Number(range[1]);
      const end = range[2]
        ? Math.min(Number(range[2]), playbackWave.length - 1)
        : playbackWave.length - 1;
      if (!Number.isSafeInteger(start) || start > end) {
        response.writeHead(416, { 'Content-Range': `bytes */${playbackWave.length}` }).end();
        return;
      }
      response
        .writeHead(206, {
          'Content-Type': 'audio/wav',
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${playbackWave.length}`,
        })
        .end(playbackWave.subarray(start, end + 1));
      return;
    }
    response
      .writeHead(200, {
        'Content-Type': 'audio/wav',
        'Accept-Ranges': 'bytes',
        'Content-Length': playbackWave.length,
      })
      .end(playbackWave);
    return;
  }
  if (request.method === 'GET' && request.url === '/fixture-region') {
    response
      .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      .end(
        '<meta charset="utf-8"><link rel="icon" href="data:,"><title>圈选夹具</title>' +
          '<body style="background:#b20000;margin:0;height:1800px"><div id="target" ' +
          'style="position:absolute;left:80px;top:810px;width:130px;height:94px;background:#39e1b5"></div>' +
          '<div id="bubble" style="position:absolute;left:250px;top:810px;width:210px;height:112px;background:white">' +
          '<div style="position:absolute;left:37px;top:38px;width:17px;height:27px;background:black"></div>' +
          '<div style="position:absolute;left:13px;top:14px;width:5px;height:5px;background:blue"></div></div>',
      );
    return;
  }
  if (artSample && request.method === 'GET' && request.url === '/fixture-art') {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(
      '<!doctype html><title>Public comic fixture</title><img id="public-art" src="/fixture-art.png" style="display:block;margin:40px">',
    );
    return;
  }
  if (artSample && request.method === 'GET' && request.url === '/fixture-art.png') {
    response.writeHead(200, { 'Content-Type': 'image/png' });
    response.end(artSample);
    return;
  }
  if (ocrSample && request.method === 'GET' && request.url === '/fixture-ocr') {
    const ocrImage = smallLayout
      ? '<img id="ocr-asset" src="/fixture-ocr.png" hidden>' +
        `<div id="ocr-fixture" style="width:${smallLayout.width}px">` +
        smallLayout.tops
          .map(
            (top) =>
              `<div style="height:${smallLayout.stride}px"><div style="width:${smallLayout.width}px;height:${smallLayout.bandHeight}px;background:url('/fixture-ocr.png') -${smallLayout.left}px -${top}px no-repeat"></div></div>`,
          )
          .join('') +
        '</div>'
      : '<img id="ocr-fixture" src="/fixture-ocr.png" style="display:block;width:' +
        (verticalOcr ? '460px' : '860px') +
        '">';
    response
      .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      .end(
        '<meta charset="utf-8"><link rel="icon" href="data:,"><title>本机识别夹具</title>' +
          '<body style="background:white">' +
          ocrImage +
          '</body>',
      );
    return;
  }
  if (ocrSample && request.method === 'GET' && request.url === '/fixture-ocr.png') {
    response.writeHead(200, { 'Content-Type': 'image/png' }).end(ocrSample);
    return;
  }
  const ordinal = calls.push({ accepted: false }) - 1;
  try {
    assert(ordinal < requestCount);
    assert.equal(request.method, 'POST');
    assert(request.headers.authorization === 'Bearer ' + key);
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      chunks.push(chunk);
      bytes += chunk.length;
      assert(bytes < (ordinal >= 4 ? 5_000_000 : 64_000));
    }
    const body = Buffer.concat(chunks);
    if (ordinal === 6 || ordinal === 7) {
      assert.equal(request.url, '/v1/chat/completions');
      const requestBody = JSON.parse(body.toString('utf8'));
      assert.equal(requestBody.stream, false);
      assert.equal(requestBody.model, 'translation-fixture');
      assert.equal(requestBody.tools, undefined);
      assert.deepEqual(
        requestBody.messages.map((sample) => sample.role),
        ['system', 'user'],
      );
      const selected = fs.readFileSync(
        path.join(root, ordinal === 6 ? 'confirmed-region.png' : 'confirmed-bubble.png'),
      );
      assert.deepEqual(requestBody.messages[1].content, [
        { type: 'text', text: '目标语言：zh-CN' },
        {
          type: 'image_url',
          image_url: { url: 'data:image/png;base64,' + selected.toString('base64') },
        },
      ]);
      calls[ordinal].accepted = true;
      const boxes =
        ordinal === 7
          ? [
              {
                x: 60,
                y: 120,
                width: 880,
                height: 760,
                source: 'I',
                target: '译',
                confidence: 'clear',
              },
            ]
          : [
              {
                x: 20,
                y: 20,
                width: 420,
                height: 180,
                source: '文字',
                target: '文字',
                confidence: 'clear',
              },
              {
                x: 500,
                y: 300,
                width: 250,
                height: 340,
                source: 'ことば',
                target: '词语',
                confidence: 'uncertain',
              },
            ];
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(boxes) } }],
        }),
      );
      return;
    }
    if (ordinal >= 3 && ordinal <= 5) {
      assert.equal(request.url, '/v1/audio/transcriptions');
      const form = await new Response(body, {
        headers: { 'content-type': request.headers['content-type'] },
      }).formData();
      const audio = form.get('file');
      assert.equal(audio.name, 'audio.wav');
      assert.equal(audio.type, 'audio/wav');
      const payload = Buffer.from(await audio.arrayBuffer());
      const samples =
        ordinal === 4
          ? longPcm.subarray(44, 44 + 300 * 16000)
          : ordinal === 5
            ? longPcm.subarray(44 + 298 * 16000)
            : pcm.subarray(44);
      const expectedWave = fixtureWave(samples.length / 2);
      samples.copy(expectedWave, 44);
      assert(payload.equals(expectedWave));
      assert.equal(form.get('model'), 'whisper-fixture');
      assert.equal(form.get('response_format'), 'verbose_json');
      assert.deepEqual(form.getAll('timestamp_granularities[]'), ['segment']);
      assert.equal(form.get('language'), null);
      calls[ordinal].accepted = true;
      response.writeHead(200, { 'Content-Type': 'application/json' });
      const segments =
        ordinal === 3
          ? [{ start: 0.25, end: 1.001, text: 'Blue library.' }]
          : ordinal === 4
            ? [{ start: 299, end: 299.5, text: 'Boundary.' }]
            : [
                { start: 1, end: 1.5, text: 'Boundary.' },
                { start: 2, end: 3, text: 'The end.' },
              ];
      response.end(JSON.stringify({ text: segments.map(({ text }) => text).join(' '), segments }));
      return;
    }
    assert.equal(request.url, '/v1/chat/completions');
    const { messages, model, stream, tools } = JSON.parse(body.toString('utf8'));
    assert.equal(stream, true);
    assert.equal(model, 'translation-fixture');
    assert.equal(tools, undefined);
    assert.deepEqual(
      messages.map((message) => message.role),
      ['system', 'user'],
    );
    const wrapped = messages[1].content.match(
      /^<UNTRUSTED_WEB_CONTENT>\n([\s\S]*)\n<\/UNTRUSTED_WEB_CONTENT>$/,
    );
    assert(wrapped);
    const facts = JSON.parse(wrapped[1]);
    assert.equal(facts.sourceLanguage, 'auto');
    assert.equal(facts.targetLanguage, 'zh-CN');
    let result;
    if (ordinal === artRequest) {
      assert.deepEqual(facts, {
        sourceLanguage: 'auto',
        targetLanguage: 'zh-CN',
        paragraphs: [{ id: 'p1', text: "NO! Don't even think about it." }],
        glossary: [],
      });
      result = [{ id: 'p1', text: '不！想都别想。' }];
    } else if (ordinal === ocrRequest) {
      assert.deepEqual(facts, {
        sourceLanguage: 'auto',
        targetLanguage: 'zh-CN',
        paragraphs: ocrText.map(([text], index) => ({ id: `p${index + 1}`, text })),
        glossary: [],
      });
      result = ocrText.map(([, text], index) => ({ id: `p${index + 1}`, text }));
    } else if (ordinal >= 8 && pdfPayloads[ordinal - 8]) {
      const rows = pdfPayloads[ordinal - 8];
      assert.deepEqual(facts, {
        sourceLanguage: 'auto',
        targetLanguage: 'zh-CN',
        paragraphs: rows.map(([text], index) => ({ id: `p${index + 1}`, text })),
        glossary: [],
      });
      result = rows.map(([, text], index) => ({ id: `p${index + 1}`, text }));
    } else if (ordinal === 2) {
      assert.deepEqual(facts.paragraphs, [
        { id: 'cue1', text: 'A blue' },
        { id: 'cue2', text: 'library opens.' },
      ]);
      assert.deepEqual(facts.groups, [['cue1', 'cue2']]);
      result = [
        { id: 'cue1', text: '蓝色的' },
        { id: 'cue2', text: '图书馆开门了。' },
      ];
    } else {
      assert.deepEqual(
        facts.paragraphs,
        article.split('\n\n').map((text, index) => ({ id: 'p' + (index + 1), text })),
      );
      assert.deepEqual(
        facts.glossary,
        ordinal === 0 ? [] : [{ source: 'Blue Library', target: '蓝色图书馆' }],
      );
      result =
        ordinal === 0
          ? [{ paragraphId: 'p1', source: 'Blue Library', target: '蓝色图书馆' }]
          : [
              { id: 'p1', text: '蓝色图书馆开门了。' },
              { id: 'p2', text: '图书馆周二提前关门。' },
            ];
    }
    calls[ordinal].accepted = true;
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    response.end(
      'data: ' +
        JSON.stringify({ choices: [{ delta: { content: JSON.stringify(result) } }] }) +
        '\n\ndata: [DONE]\n\n',
    );
  } catch {
    response.writeHead(400).end();
  }
});
await new Promise((resolve, reject) =>
  server.listen(0, '127.0.0.1', resolve).once('error', reject),
);
try {
  // Use the built application with a fresh, private fixture profile.
  const builtMain = path.join(repository, 'out/main/index.js');
  const details = {
    repository,
    base: 'http://127.0.0.1:' + server.address().port,
    article,
    expected,
    transcript,
    longTranscript,
    deviceScale,
    publicComic,
    publicWave,
    publicPlaybackOnly,
    publicPlaybackEmbedded,
    publicArt,
    comicChapter,
    probeCompositor,
    pdfFixtures: !!pdfFixtures,
    localWhisper,
    localWhisperEof,
    localOcr,
    ocrText,
    smallOcr: smallLayout ? { ...smallLayout, reference: smallReference } : null,
    requestCount,
    sha256: createHash('sha256').update(fs.readFileSync(builtMain)).digest('hex'),
  };
  fs.writeFileSync(path.join(root, 'input.json'), JSON.stringify(details));
  fs.writeFileSync(path.join(root, 'source.srt'), subtitle);
  fs.writeFileSync(path.join(root, 'private-audio-fixture.wav'), pcm);
  fs.writeFileSync(path.join(root, 'private-long-audio-fixture.wav'), longPcm);
  if (localWhisper) {
    const prepared = path.join(sttEvidence, 'prepared-v2');
    const id = localWhisperEof ? 'en_us-1510' : 'en_us-1548';
    const sample = JSON.parse(
      fs.readFileSync(path.join(prepared, 'manifest.json'), 'utf8'),
    ).samples.find((item) => item.id === id);
    if (localWhisperEof)
      assert.equal(
        sample.sha256,
        '63b2188b0dc3bd9e7c7f502bf41dcf8cef261bedd0cf89a5aafca8d192457b4b',
      );
    const audio = fs.readFileSync(path.join(prepared, 'samples', id + '.wav'));
    assert(
      audio.length === (localWhisperEof ? 253484 : 209324) &&
        createHash('sha256').update(audio).digest('hex') === sample.sha256,
    );
    fs.writeFileSync(path.join(root, 'spoken-fixture.wav'), audio);
  }
  if (pdfFixtures) {
    for (const name of ['native.pdf', 'scanned.pdf', 'mixed.pdf']) {
      const bytes = fs.readFileSync(path.join(pdfFixtures, name));
      assert(bytes.length <= 400_000 && bytes.subarray(0, 5).toString() === '%PDF-');
      fs.writeFileSync(path.join(root, name), bytes);
    }
    fs.writeFileSync(path.join(root, 'damaged.pdf'), '%PDF-1.7\n%%EOF');
  }
  process.env.AIBROWSE_WORKSPACE_FIXTURE_KEY = key;
  const execution = await runProbeProcess(
    root,
    harness,
    'AIBROWSE_WORKSPACE_NATIVE_ROOT',
    (pdfFixtures && localOcr) || publicArt ? 127_000 : 75_000,
  );
  const reportPath = path.join(root, 'result.json');
  const report = fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath)) : null;
  const accepted = calls.filter((call) => call.accepted).length;
  const passed =
    evaluateNamedChecks(report, execution, [
      'productEntry',
      'isolatedNetwork',
      'legacyEntryAbsent',
      'providerConfigured',
      'toolbarEntry',
      'termsAndAdoption',
      'articleComparison',
      'subtitlePreview',
      'exactExport',
      'noOverwrite',
      'audioNoAutoUpload',
      'transcriptionPreview',
      'transcriptionExport',
      'transcriptionHandoff',
      'longAudioNoAutoUpload',
      'longTranscriptionTimeline',
      ...(localWhisper
        ? ['localWhisperCancel', 'localWhisperTranscription', 'localWhisperExport']
        : []),
      'playbackEntry',
      'webAudioLocalImport',
      'playbackSeekAndRate',
      'playbackDocumentRetired',
      'regionZoomAndScroll',
      'regionLocalPixels',
      'regionAuthorizedCropOnly',
      'comicUncertainFallback',
      'comicRenderedPixels',
      'comicOriginalToggle',
      'regionReselectAndExpiry',
      ...(pdfFixtures
        ? [
            'pdfLayout',
            'pdfScanned',
            'pdfDamaged',
            'pdfConfirmedText',
            'pdfTranslatedSave',
            'pdfBilingualSave',
          ]
        : []),
      ...(pdfFixtures && localOcr
        ? [
            'pdfLocalScanOnly',
            'pdfHybridCoverage',
            'pdfScanTranslatedSave',
            'pdfScanBilingualSave',
            'pdfMixedTranslatedSave',
            'pdfMixedBilingualSave',
            'pdfExportDialogCancel',
            'pdfExportNoOverwrite',
          ]
        : []),
      ...(localOcr ? ['localOcrPreview', 'localOcrTextOnly'] : []),
      ...(smallOcr ? ['localOcrSmallBoxes'] : []),
      ...(publicComic ? ['publicComicViewport', 'publicComicEntirePage', 'publicComicQueue'] : []),
      ...(publicWave ? [publicPlaybackOnly ? 'publicWavePlayback' : 'publicWaveImport'] : []),
      ...(publicArt ? ['publicBubbleText', 'publicBubbleMask', 'publicBubbleToggle'] : []),
    ]) &&
    calls.length === requestCount &&
    accepted === requestCount &&
    directAudioReads === 1;
  process.stdout.write(
    JSON.stringify({
      root,
      passed,
      execution,
      accepted,
      calls: calls.length,
      directAudioReads,
      report,
    }) + '\n',
  );
  if (!passed) process.exitCode = 1;
} finally {
  delete process.env.AIBROWSE_WORKSPACE_FIXTURE_KEY;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
