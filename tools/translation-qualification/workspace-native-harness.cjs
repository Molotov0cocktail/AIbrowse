/* global require, process, setTimeout, clearTimeout, __dirname */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron starts this entry as CommonJS. */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { URL } = require('node:url');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { app, dialog, ipcMain, nativeImage, webContents } = require('electron');
const root = fs.realpathSync(process.env.AIBROWSE_WORKSPACE_NATIVE_ROOT);
const repository = fs.realpathSync(path.resolve(__dirname, '../..'));
const expectedRoot = fs.realpathSync(path.join(repository, 'log/translation-integration-20261107'));
const relative = path.relative(expectedRoot, root);
assert(/^workspace-native-[a-z0-9]+$/i.test(relative));
const input = JSON.parse(fs.readFileSync(path.join(root, 'input.json'), 'utf8'));
const key = process.env.AIBROWSE_WORKSPACE_FIXTURE_KEY;
assert(/^workspace-fixture-[a-f0-9-]{36}$/.test(key));
assert.equal(input.repository, repository);
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(input.base));
assert([1, 1.25].includes(input.deviceScale));
assert.equal(typeof input.publicComic, 'boolean');
assert.equal(typeof input.probeCompositor, 'boolean');
const comicOrigin = 'https://www.peppercarrot.com';
assert([0, 1, 2].includes(input.comicChapter));
const comicEpisode =
  comicOrigin +
  (input.comicChapter === 2
    ? '/en/webcomic/ep02_Rainbow-potions.html'
    : '/en/webcomic/ep01_Potion-of-Flight.html');
const comicRequestBudget = input.comicChapter === 2 ? 42 : 35;
const publicWaveUrl = 'https://wpt.live/media/speech.wav';
const publicPlayerPage = input.publicPlaybackEmbedded
  ? `${input.base}/fixture-public-player`
  : publicWaveUrl;
const entry = path.join(repository, 'out/main/index.js');
assert.equal(createHash('sha256').update(fs.readFileSync(entry)).digest('hex'), input.sha256);

const profile = path.join(root, 'profile');
app.setPath('userData', profile);
app.setPath('sessionData', path.join(root, 'session'));
app.setAppPath(repository);
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('force-device-scale-factor', String(input.deviceScale));
app.commandLine.appendSwitch(
  'host-resolver-rules',
  'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1' +
    (input.publicComic ? ', EXCLUDE www.peppercarrot.com' : '') +
    (input.publicWave ? ', EXCLUDE wpt.live' : ''),
);
for (const name of Object.keys(process.env)) {
  if (name.startsWith('AIBROWSE_')) delete process.env[name];
}
process.env.AIBROWSE_USER_DATA_DIR = profile;
const report = {
  completed: false,
  willQuit: false,
  checks: {},
  network: { denied: 0, local: 0, provider: 0 },
  saveDialogs: 0,
  keyConfirmations: 0,
  publicComicRequests: 0,
  publicWaveRequests: { browser: 0, direct: 0 },
  input: '原生鼠标与插入文本，受控文件夹具，对话框仅代答精确本机目标',
};
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2));
const check = (name, success) => {
  report.checks[name] = success === true;
  persist();
  assert.equal(success, true, name);
};
let measuringSmallOcr = false;
let smallCrop = null;
let smallRows = null;
const registerIpc = ipcMain.handle;
ipcMain.handle = function (channel, handler) {
  if (
    input.smallOcr &&
    (channel === 'translation-region:crop' || channel === 'translation-region:recognize')
  ) {
    return registerIpc.call(this, channel, async (...args) => {
      const reply = await handler(...args);
      if (measuringSmallOcr && reply?.ok) {
        if (channel === 'translation-region:crop') {
          const { width, height, png } = reply.image;
          smallCrop = {
            rect: args[1].rect,
            width,
            height,
            sha256: createHash('sha256')
              .update(Buffer.from(png.split(',')[1], 'base64'))
              .digest('hex'),
          };
        } else smallRows = reply.boxes;
      }
      return reply;
    });
  }
  if (input.localOcr && channel === 'translation-pdf:recognize') {
    return registerIpc.call(this, channel, async (...args) => {
      const reply = await handler(...args);
      report.pdfOcrReply = reply?.ok ? { rows: reply.boxes?.length ?? -1 } : reply?.code;
      persist();
      return reply;
    });
  }
  if (channel !== 'translation-region:start') return registerIpc.call(this, channel, handler);
  return registerIpc.call(this, channel, async (...args) => {
    try {
      const result = await handler(...args);
      report.captureReply = result?.ok ? 'received' : result?.code;
      persist();
      return result;
    } catch (error) {
      report.captureReply = 'ipc-rejected';
      persist();
      throw error;
    }
  });
};
if (input.localOcr)
  app.on('web-contents-created', (_event, contents) => {
    contents.ipc.on('pdf-reader:result', (_evt, result) => {
      const entries = (report.pdfWorkerResults ??= []);
      entries.push(
        result?.ok
          ? result.png
            ? { rasterBytes: result.png.byteLength }
            : { pages: result.pages?.length }
          : { code: result?.code },
      );
      persist();
    });
  });
const endpoints = ['/v1/chat/completions', '/v1/audio/transcriptions'].map(
  (path) => input.base + path,
);
let destination = path.join(root, 'translated.srt');
let pdfPrefix = '';
let cancelPdfSave = false;
const nativeFetch = globalThis.fetch;
globalThis.fetch = (resource, options) => {
  const ordinal = report.network.provider;
  const expectedEndpoint = endpoints[ordinal >= 3 && ordinal < 6 ? 1 : 0];
  if (
    String(resource) !== expectedEndpoint ||
    options?.method !== 'POST' ||
    ++report.network.provider > input.requestCount
  ) {
    report.network.denied++;
    return Promise.reject(new Error('拒绝计划外网络'));
  }
  return nativeFetch(resource, { ...options, redirect: 'error' });
};
for (const protocol of ['node:http', 'node:https']) {
  const module = require(protocol);
  for (const method of ['get', 'request']) {
    const original = module[method];
    module[method] = (...args) => {
      const options = args[0];
      if (
        protocol === 'node:http' &&
        method === 'get' &&
        options?.hostname === '127.0.0.1' &&
        String(options.port) === new URL(input.base).port &&
        options.path === '/fixture-playback.wav' &&
        options.headers?.['Accept-Encoding'] === 'identity'
      ) {
        report.network.local++;
        return original(...args);
      }
      if (
        input.publicWave &&
        !input.publicPlaybackOnly &&
        protocol === 'node:https' &&
        method === 'get' &&
        options?.headers?.Host === 'wpt.live' &&
        options.servername === 'wpt.live' &&
        options.rejectUnauthorized === true &&
        options.agent === false &&
        String(options.port) === '443' &&
        options.path === '/media/speech.wav' &&
        report.publicWaveRequests.direct === 0 &&
        !Object.keys(options.headers).some((key) =>
          ['cookie', 'authorization', 'referer', 'range'].includes(key.toLowerCase()),
        )
      ) {
        report.publicWaveRequests.direct++;
        return original(...args);
      }
      report.network.denied++;
      throw new Error('拒绝计划外网络');
    };
  }
}
app.on('session-created', (session) => {
  require('./probe-network-admission.cjs').installProbeNetworkAdmission(session, report, {
    local: (address, details) => {
      if (
        input.publicWave &&
        address === publicWaveUrl &&
        details.method === 'GET' &&
        report.publicWaveRequests.browser < (input.publicPlaybackEmbedded ? 3 : 4)
      ) {
        report.publicWaveRequests.browser++;
        return true;
      }
      if (
        [
          '/fixture-player',
          '/fixture-playback.wav',
          '/fixture-region',
          ...(input.publicPlaybackEmbedded ? ['/fixture-public-player'] : []),
          ...(input.localOcr ? ['/fixture-ocr', '/fixture-ocr.png'] : []),
          ...(input.publicArt ? ['/fixture-art', '/fixture-art.png'] : []),
        ].some((resource) => address === input.base + resource)
      )
        return details.method === 'GET';
      if (
        !input.publicComic ||
        details.method !== 'GET' ||
        report.publicComicRequests >= comicRequestBudget
      )
        return false;
      const parsed = new URL(address);
      if (parsed.origin !== comicOrigin || parsed.search || parsed.username || parsed.password)
        return false;
      report.publicComicRequests++;
      return true;
    },
  });
});
dialog.showMessageBox = async (...args) => {
  const options = args.at(-1);
  const allowed =
    options.title === '确认 API Key 的发送目标' && options.detail?.includes(input.base);
  if (allowed) report.keyConfirmations++;
  return { response: allowed ? 1 : 0, checkboxChecked: false };
};
dialog.showSaveDialog = async (...args) => {
  const options = args.at(-1);
  if (input.pdfFixtures && options.title === '保存翻译 PDF') {
    if (cancelPdfSave) return { canceled: true };
    const name =
      options.defaultPath === '译文.pdf'
        ? 'translated.pdf'
        : options.defaultPath === '双语对照.pdf'
          ? 'bilingual.pdf'
          : null;
    if (name) return { canceled: false, filePath: path.join(root, pdfPrefix + name) };
  }
  if (options.title !== '保存翻译字幕' || options.defaultPath !== '翻译字幕.srt')
    return { canceled: true };
  report.saveDialogs++;
  return { canceled: false, filePath: destination };
};
let whisperSelections = 0;
dialog.showOpenDialog = async (...args) => {
  const { title } = args.at(-1);
  if (input.localWhisper && title === '选择 Whisper v1.9.4 Windows CPU x64 引擎目录') {
    whisperSelections++;
    return whisperSelections === 1
      ? { canceled: true, filePaths: [] }
      : { canceled: false, filePaths: [input.localWhisper.engine] };
  }
  if (
    input.localWhisper &&
    title === '选择 ggml-small-q5_1.bin 本地模型' &&
    whisperSelections === 2
  )
    return { canceled: false, filePaths: [input.localWhisper.model] };
  if (input.localOcr && title === '选择已核验的本机 OCR 运行目录')
    return { canceled: false, filePaths: [input.localOcr.runtime] };
  if (input.localOcr && title === '选择 PP-OCRv5 模型目录')
    return { canceled: false, filePaths: [input.localOcr.model] };
  return { canceled: true, filePaths: [] };
};

async function wait(what, action, ms = 8_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await action();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error('等待超时：' + what);
}
async function run(win) {
  const wc = win.webContents;
  const js = (code) => wc.executeJavaScript(code, true);
  const section = '.translation-workspace';
  const text = () => js(`document.querySelector(${JSON.stringify(section)})?.innerText ?? ''`);
  const click = async (selector, label) => {
    const locate = `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e =>
      !e.disabled && (${label === undefined ? 'true' : `e.textContent.trim() === ${JSON.stringify(label)}`}))`;
    const bounds = await wait(label ?? selector, () =>
      js(`(() => {
        const el = ${locate};
        if (!el) return null;
        el.scrollIntoView({block:'center', inline:'center'});
        const rect = el.getBoundingClientRect();
        const x = Math.round(rect.x + rect.width / 2), y = Math.round(rect.y + rect.height / 2);
        return el.contains(document.elementFromPoint(x, y)) ? {x, y} : null;
      })()`),
    );
    wc.sendInputEvent({ type: 'mouseMove', ...bounds });
    wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...bounds });
    wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...bounds });
  };
  const action = (label) => click(section + ' button', label);
  const openTranslationTools = async () => {
    if (await js('!!document.querySelector(".translation-options")')) {
      if (await js('!!document.querySelector(".page-translation-bar[hidden]")'))
        await click('.translation-options');
      await click('.page-translation-bar button', '翻译设置');
    } else {
      await click('.translation-open');
    }
  };
  const chooseFile = async (filename) => {
    const selector = section + ' input[type=file]';
    await wait('文件输入框', () => js(`!!document.querySelector(${JSON.stringify(selector)})`));
    wc.debugger.attach('1.3');
    try {
      const { root: document } = await wc.debugger.sendCommand('DOM.getDocument');
      const { nodeId } = await wc.debugger.sendCommand('DOM.querySelector', {
        nodeId: document.nodeId,
        selector,
      });
      assert(nodeId > 0);
      await wc.debugger.sendCommand('DOM.setFileInputFiles', {
        nodeId,
        files: [path.join(root, filename)],
      });
    } finally {
      wc.debugger.detach();
    }
  };
  await wait(
    '产品数据就绪',
    () => js(`window.aibrowse?.getConversationStorageStatus().then(s => s.state === 'ready')`),
    18_000,
  );
  check('productEntry', app.getPath('userData') === profile && !app.isPackaged);
  win.show();
  win.focus();
  wc.focus();
  check(
    'providerConfigured',
    await js(`(async () => {
      const p = window.aibrowse.config.providers;
      return await p.setKey('openai-compatible', ${JSON.stringify(key)}) &&
        await p.set({providerId: 'openai-compatible', baseUrl: ${JSON.stringify(input.base + '/v1')}, model:'translation-fixture'});
    })()`),
  );
  await openTranslationTools();
  check('toolbarEntry', (await wait('翻译界面', text)).includes('要翻译当前网页'));
  check(
    'legacyEntryAbsent',
    !(await js(`Object.hasOwn(window.aibrowse, 'translation')`)) &&
      !webContents
        .getAllWebContents()
        .some((value) => value.getURL().startsWith('aibrowse-translation-ui:')) &&
      !fs.existsSync(path.join(repository, 'out/preload/translation-ui.js')) &&
      !fs
        .readFileSync(path.join(repository, 'out/preload/qualified-userscripts.js'), 'utf8')
        .includes('translation-content:authorize'),
  );
  await click(section + ' textarea');
  await wait('文章输入焦点', () =>
    js(`document.activeElement.matches('.translation-workspace textarea')`),
  );
  await wc.insertText(input.article);
  await action('提取术语建议');
  await wait('术语证据', async () => (await text()).includes('蓝色图书馆（第 1 段）'));
  await action('采用');
  check('termsAndAdoption', await wait('采用术语', async () => (await text()).includes('已采用')));
  await action('按上下文翻译');
  check(
    'articleComparison',
    await wait('原译对照', async () => {
      const body = await text();
      return (
        body.includes('原译对照') &&
        body.includes('It closes early on Tuesday.') &&
        body.includes('图书馆周二提前关门。')
      );
    }),
  );
  await action('字幕文件');
  await chooseFile('source.srt');
  await action('翻译字幕');
  check(
    'subtitlePreview',
    await wait('字幕预览', () =>
      js(
        `document.querySelector('textarea[aria-label="字幕结果"]')?.value === ${JSON.stringify(input.expected)}`,
      ),
    ),
  );
  await action('保存字幕');
  check(
    'exactExport',
    (await wait('保存反馈', async () => (await text()).includes('字幕已保存。'))) &&
      fs.readFileSync(destination, 'utf8') === input.expected,
  );
  fs.writeFileSync(destination, 'existing-fixture');
  await action('保存字幕');
  check(
    'noOverwrite',
    (await wait('冲突反馈', async () => (await text()).includes('请选择新的文件名'))) &&
      fs.readFileSync(destination, 'utf8') === 'existing-fixture' &&
      report.saveDialogs === 2,
  );
  await action('音频转写');
  await chooseFile('private-audio-fixture.wav');
  const modelField = section + ' input[type=text]';
  await click(modelField);
  await wait('转写模型焦点', () =>
    js(`document.activeElement.matches(${JSON.stringify(modelField)})`),
  );
  await wc.insertText('whisper-fixture');
  check(
    'audioNoAutoUpload',
    (await wait('发送目标和音频名', async () => {
      const body = await text();
      return body.includes(input.base + '/v1') && body.includes('private-audio-fixture.wav');
    })) && report.network.provider === 3,
  );
  await action('转写音频');
  check(
    'transcriptionPreview',
    await wait('时间戳转写', () =>
      js(
        `document.querySelector('textarea[aria-label="字幕结果"]')?.value === ${JSON.stringify(input.transcript)}`,
      ),
    ),
  );
  destination = path.join(root, 'transcript.srt');
  await action('保存字幕');
  check(
    'transcriptionExport',
    (await wait('保存转写', async () => (await text()).includes('字幕已保存。'))) &&
      fs.readFileSync(destination, 'utf8') === input.transcript,
  );
  await action('使用这份字幕翻译');
  check(
    'transcriptionHandoff',
    (await wait('转入字幕翻译', async () => {
      const body = await text();
      return body.includes('转写结果.srt') && body.includes('翻译字幕');
    })) && report.network.provider === 4,
  );
  await action('音频转写');
  await chooseFile('private-long-audio-fixture.wav');
  check(
    'longAudioNoAutoUpload',
    await wait('长音频发送范围', async () => {
      const body = await text();
      return (
        body.includes('private-long-audio-fixture.wav') &&
        body.includes('最多分成 8 次请求') &&
        report.network.provider === 4
      );
    }),
  );
  await action('转写音频');
  check(
    'longTranscriptionTimeline',
    (await wait('长音频转写', () =>
      js(
        `document.querySelector('textarea[aria-label="字幕结果"]')?.value === ${JSON.stringify(input.longTranscript)}`,
      ),
    )) && report.network.provider === 6,
  );
  if (input.localWhisper) {
    await chooseFile('spoken-fixture.wav');
    await action('使用本机 Whisper 转写');
    check(
      'localWhisperCancel',
      (await wait('取消本机引擎选择', async () => (await text()).includes('本机引擎未就绪'))) &&
        report.network.provider === 6,
    );
    await action('使用本机 Whisper 转写');
    const endTime = input.localWhisperEof ? '00:00:07,920' : '00:00:05,440';
    const phrase = input.localWhisperEof ? 'global warming' : 'satellite';
    const localTranscript = await wait(
      '真实本机转写样本',
      () =>
        js(`(() => {
      const text = document.querySelector('.translation-workspace textarea[aria-label="字幕结果"]')?.value ?? '';
      return text.includes(${JSON.stringify('00:00:00,000 --> ' + endTime)}) &&
        text.toLowerCase().includes(${JSON.stringify(phrase)}) ? text : null;
    })()`),
      25_000,
    );
    check(
      'localWhisperTranscription',
      !!localTranscript && report.network.provider === 6 && whisperSelections === 2,
    );
    destination = path.join(root, 'local-whisper.srt');
    await action('保存字幕');
    check(
      'localWhisperExport',
      (await wait('本机字幕保存', async () => (await text()).includes('字幕已保存。'))) &&
        fs.readFileSync(destination, 'utf8') === localTranscript,
    );
    if (input.localWhisperEof) {
      report.localEofEndTime = endTime;
      report.localEofSourceSha256 = createHash('sha256')
        .update(fs.readFileSync(path.join(root, 'spoken-fixture.wav')))
        .digest('hex');
      persist();
    }
  }

  if (input.pdfFixtures) {
    await action('PDF');
    await chooseFile('mixed.pdf');
    check(
      'pdfLayout',
      await wait(
        '混合文档逐页投影',
        () =>
          js(`(() => {
      const pages = [...document.querySelectorAll('.translation-pdf-pages details')];
      const ordered = pages[0]?.textContent;
      return pages.length === 3 && ordered.includes('E = mc²') && ordered.includes('Quartz') &&
        ordered.indexOf('Left column ends here.') < ordered.indexOf('Right column follows the left.') &&
        pages[2].textContent.includes('Hybrid page selectable text.') && pages[2].textContent.includes('扫描区域待识别');
    })()`),
        16_000,
      ),
    );
    if (input.localOcr) {
      await click(
        '.translation-pdf-pages details:nth-of-type(3) summary',
        '第 3 页 · 部分区域待识别',
      );
      await click('.translation-pdf-pages details:nth-of-type(3) button', '在本机识别此扫描区');
      const hybrid = await wait(
        '混合页补齐扫描区且保留可选数字文字',
        () =>
          js(`(() => {
        const page = document.querySelector('.translation-pdf-pages details:nth-of-type(3)');
        if (!page) return null;
        return { text:page.innerText, summary:page.querySelector('summary')?.innerText, notice:document.querySelector('.translation-pdf-workspace [role=status]')?.textContent };
      })()`).then((info) => {
            report.pdfHybridDisplay = info;
            persist();
            return (
              info?.summary === '第 3 页' &&
              info.text.includes('Hybrid page selectable text.') &&
              info.text.includes('HYBRID RASTER INSET') &&
              info.text.includes('Do not add 17 records.')
            );
          }),
        17_000,
      );
      check('pdfHybridCoverage', hybrid && report.network.provider === 6);
    }
    await chooseFile('scanned.pdf');
    check(
      'pdfScanned',
      await wait('扫描覆盖状态', () =>
        js(`(() => {
      const pages = [...document.querySelectorAll('.translation-pdf-pages details')];
      return pages.length === 1 && pages[0].textContent.includes('扫描区域待识别') &&
        document.querySelector('.translation-pdf-pages')?.innerText.includes('scanned.pdf');
    })()`),
      ),
    );
    if (input.localOcr) {
      await click('.translation-pdf-pages summary', '第 1 页 · 部分区域待识别');
      await click('.translation-pdf-pages button', '在本机识别此扫描区');
      check(
        'pdfLocalScanOnly',
        (await wait(
          '扫描页只在本机识别正文',
          () =>
            js(`(() => {
        const page = document.querySelector('.translation-pdf-pages details');
        return page?.querySelector('summary')?.innerText === '第 1 页' && page?.innerText.includes('SCANNED-ONLY HEADER') &&
          page?.innerText.includes('Do not add 17 records.');
      })()`),
          17_000,
        )) && report.network.provider === 6,
      );
    }
    await chooseFile('damaged.pdf');
    check(
      'pdfDamaged',
      await wait('损坏文件受控失败', async () => (await text()).includes('无法解析 PDF')),
    );
  }

  const playerUrl = input.base + '/fixture-player';
  fs.writeFileSync(path.join(root, 'fixture-bilingual.srt'), input.expected);
  await click('button', '返回浏览');
  await js(`window.aibrowse.tabs.create(${JSON.stringify(playerUrl)})`);
  const page = await wait('可加载播放器页面', () =>
    webContents.getAllWebContents().find((entry) => entry.getURL() === playerUrl),
  );
  const media = (code) =>
    page.executeJavaScript(
      `(async () => { const audio = document.querySelector('audio'); ${code} })()`,
      true,
    );
  await wait('音频载入', () => media('return audio?.readyState >= 2;'));
  await media('audio.currentTime = 1.25;');
  await wait('真实暂停时钟已到首句', () =>
    media('return !audio.seeking && audio.paused && audio.currentTime === 1.25;'),
  );
  await media(`document.cookie = 'fixtureMediaCookie=local-only; SameSite=Lax';`);
  await openTranslationTools();
  await action('音频转写');
  await action('读取当前网页音轨');
  check(
    'webAudioLocalImport',
    (await wait('当前网页音轨就绪', async () =>
      (await js(`document.querySelector('.translation-workspace')?.innerText`))?.includes(
        '当前网页音轨.wav',
      ),
    )) && report.network.provider === 6,
  );
  await action('字幕文件');
  await chooseFile('fixture-bilingual.srt');
  await action('同步原字幕到当前网页');
  const caption = () =>
    js(`document.querySelector('.translation-playback-lines')?.textContent ?? ''`);
  report.playbackAtAttach = {
    seconds: await media('return audio.currentTime;'),
    readyState: await media('return audio.readyState;'),
    caption: await caption(),
  };
  persist();
  check(
    'playbackEntry',
    (await wait('暂停时间双语字幕', async () => (await caption()).includes('蓝色的'))) &&
      (await media("return !document.body.innerText.includes('蓝色的');")),
  );
  await media('audio.currentTime = 0.25;');
  await wait('前跳后字幕清除', async () => (await caption()).includes('等待下一句字幕'));
  await media('audio.currentTime = 2.2; audio.playbackRate = 2; await audio.play();');
  check(
    'playbackSeekAndRate',
    await wait(
      '倍速后下一组字幕',
      async () =>
        (await caption()).includes('图书馆开门了。') &&
        (await media('return audio.playbackRate === 2 && audio.currentTime > 2.4;')),
    ),
  );
  await media("audio.pause(); history.replaceState(null, '', '#new-media');");
  check(
    'playbackDocumentRetired',
    await wait('同文档跳转退役', () => js(`!document.querySelector('.translation-playback')`)),
  );

  const regionUrl = input.base + '/fixture-region';
  await js(`window.aibrowse.tabs.create(${JSON.stringify(regionUrl)})`);
  const region = await wait('圈选页面', () =>
    webContents.getAllWebContents().find((entry) => entry.getURL() === regionUrl),
  );
  const capturePage = region.capturePage.bind(region);
  report.captureAttempts = [];
  region.capturePage = async (...args) => {
    report.captureTransport = 'started';
    try {
      const captured = await capturePage(...args);
      report.captureTransport = captured.isEmpty() ? 'empty' : 'nonempty';
      report.captureRepresentations = captured.getScaleFactors();
      report.captureAttempts.push(report.captureTransport);
      return captured;
    } catch (error) {
      report.captureTransport = 'rejected';
      report.captureFailure = String(error?.message ?? '').slice(0, 128);
      report.captureAttempts.push(report.captureFailure);
      throw error;
    } finally {
      persist();
    }
  };
  await wait('圈选网页加载', () =>
    region.executeJavaScript(`Boolean(document.querySelector('#target'))`),
  );
  // Native synthetic clicks do not activate an occluded fixture window.
  win.setAlwaysOnTop(true, 'floating');
  win.moveTop();
  win.focus();
  if (input.probeCompositor) {
    report.compositorBefore = await region.executeJavaScript('document.visibilityState');
    region.setBackgroundThrottling(false);
    report.compositorProbe = true;
  }
  region.setZoomFactor(1.25);
  await wait(
    '缩放提交到页面视口',
    async () =>
      Math.abs((await region.executeJavaScript('devicePixelRatio')) - input.deviceScale * 1.25) <=
      0.01,
  );
  const geometry = await region.executeJavaScript(`(() => {
    window.scrollTo(0, 770);
    const inside = (selector, x, y) => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return { left:(rect.left + x)/innerWidth, right:(rect.right - x)/innerWidth,
        top:(rect.top + y)/innerHeight, bottom:(rect.bottom - y)/innerHeight };
    };
    return { target: inside('#target', 18, 12), bubble: inside('#bubble', 10, 10),
      scroll:scrollY, ratio:devicePixelRatio };
  })()`);
  report.regionScale = {
    zoom: region.getZoomFactor(),
    ratio: geometry.ratio,
    expectedRatio: input.deviceScale * 1.25,
  };
  check(
    'regionZoomAndScroll',
    geometry.scroll >= 760 && Math.abs(geometry.ratio - input.deviceScale * 1.25) <= 0.01,
  );
  await wait('圈选主文档已提交及当前原生视图已显示', async () => {
    const nativeView = win.contentView.children.find((child) => child.webContents === region);
    report.captureNativeState = {
      ready: await region.executeJavaScript(`document.readyState === 'complete'`),
      loading: region.isLoadingMainFrame(),
      visible: nativeView?.getVisible() === true,
      windowVisible: win.isVisible(),
      minimized: win.isMinimized(),
      focused: win.isFocused(),
      pageVisibility: await region.executeJavaScript('document.visibilityState'),
    };
    const { ready, loading, visible, windowVisible, minimized } = report.captureNativeState;
    return ready && !loading && visible && windowVisible && !minimized;
  });
  await click('button[aria-label="圈选网页"]');
  const frame = await wait('冻结图片已载入', async () => {
    const geometry = await js(`(() => {
    const image = document.querySelector('.translation-region-frame img');
    if (!image?.complete || !image.naturalWidth) return null;
    image.scrollIntoView({block:'start'});
    const rect = image.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height,
      pixels: [image.naturalWidth, image.naturalHeight] };
  })()`);
    if (!geometry) {
      report.captureUiState = await js(`({
        panel: !!document.querySelector('.translation-region'),
        notice: document.querySelector('.library-global-toast')?.textContent ?? null
      })`);
    }
    return geometry;
  });
  report.regionPixels = frame.pixels;
  if (input.probeCompositor) region.setBackgroundThrottling(true);
  const nativePoint = (x, y) => ({
    x: Math.round(frame.left + frame.width * x),
    y: Math.round(frame.top + frame.height * y),
  });
  const drag = async ({ right, bottom, left, top }) => {
    await js(
      `document.querySelector('.translation-region-frame img')?.scrollIntoView({block:'start'})`,
    );
    const from = nativePoint(right, bottom);
    const to = nativePoint(left, top);
    wc.sendInputEvent({ type: 'mouseMove', ...from });
    wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...from });
    wc.sendInputEvent({ type: 'mouseMove', ...to });
    wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...to });
    return wait('选区裁片', () => js(`document.querySelector('.translation-region-crop')?.src`));
  };
  const selected = await drag(geometry.target);
  const raster = nativeImage.createFromDataURL(selected);
  const { width, height } = raster.getSize();
  const bitmap = raster.toBitmap();
  const expectedGreen =
    width >= 16 &&
    height >= 16 &&
    bitmap.length === width * height * 4 &&
    bitmap.every((value, index) => value === [181, 225, 57, 255][index % 4]);
  check('regionLocalPixels', expectedGreen && report.network.provider === 6);
  const encoded = selected.replace(/^data:image\/png;base64,/, '');
  assert.notEqual(encoded, selected);
  fs.writeFileSync(path.join(root, 'confirmed-region.png'), Buffer.from(encoded, 'base64'));
  await wait('精确视觉接收方', () =>
    js(
      `[...document.querySelectorAll('.translation-region-actions code')].some((code) => code.textContent === ${JSON.stringify(input.base + '/v1/chat/completions')})`,
    ),
  );
  await click('.translation-region button', '确认发送选区并翻译');
  check(
    'regionAuthorizedCropOnly',
    (await wait('识别框和双语次序', () =>
      js(`(() => {
    const box = document.querySelectorAll('.translation-ocr-box');
    const rows = document.querySelectorAll('.translation-ocr-results li');
    return box.length === 2 && rows.length === 2 && rows[0].innerText.includes('文字') && rows[1].innerText.includes('ことば') && rows[1].innerText.includes('识别需复核');
  })()`),
    )) && report.network.provider === 7,
  );
  await click('.translation-region button', '生成漫画译图');
  check(
    'comicUncertainFallback',
    (await wait('低置信气泡保留原图', () =>
      js(
        `document.querySelector('.translation-region')?.innerText.includes('已保留原图及识别结果')`,
      ),
    )) && (await js(`document.querySelector('.translation-region-crop')?.src`)) === selected,
  );
  await click('.translation-region button', '重新选择');
  await wait('气泡重新拖选窗口', () =>
    js(`Boolean(document.querySelector('.translation-region-frame'))`),
  );
  const bubble = await drag(geometry.bubble);
  const bubbleEncoded = bubble.replace(/^data:image\/png;base64,/, '');
  assert.notEqual(bubbleEncoded, bubble);
  fs.writeFileSync(path.join(root, 'confirmed-bubble.png'), Buffer.from(bubbleEncoded, 'base64'));
  await click('.translation-region button', '确认发送选区并翻译');
  await wait('纯色气泡获得识别框', () =>
    js(`document.querySelector('.translation-ocr-results li')?.innerText.includes('译')`),
  );
  await click('.translation-region button', '生成漫画译图');
  const rendition = await wait('显示实际漫画成图', () =>
    js(`document.querySelector('img[alt="漫画译图"]')?.src`),
  );
  const originalImage = nativeImage.createFromDataURL(bubble);
  const newImage = nativeImage.createFromDataURL(rendition);
  const dimensions = originalImage.getSize();
  assert.deepEqual(newImage.getSize(), dimensions);
  const before = originalImage.toBitmap();
  const after = newImage.toBitmap();
  let outsideChanges = 0;
  let removed = 0;
  let added = 0;
  for (let offset = 0; offset < before.length; offset += 4) {
    if (before.readUInt32LE(offset) === after.readUInt32LE(offset)) continue;
    const px = (offset / 4) % dimensions.width;
    const py = Math.floor(offset / 4 / dimensions.width);
    if (
      px < Math.floor(dimensions.width * 0.06) ||
      px >= Math.ceil(dimensions.width * 0.94) ||
      py < Math.floor(dimensions.height * 0.12) ||
      py >= Math.ceil(dimensions.height * 0.88)
    )
      outsideChanges++;
    if (before[offset] === 0 && after[offset] === 255) removed++;
    if (before[offset] === 255 && after[offset] < 80) added++;
  }
  report.comicPixels = { ...dimensions, outsideChanges, removed, added };
  check('comicRenderedPixels', outsideChanges === 0 && removed >= 60 && added >= 30);
  fs.writeFileSync(path.join(root, 'composed-bubble.png'), newImage.toPNG());
  await click('.translation-region button', '查看原图');
  await wait('漫画原图重新显示', () =>
    js(`document.querySelector('.translation-region-crop')?.src === ${JSON.stringify(bubble)}`),
  );
  await click('.translation-region button', '查看译图');
  check(
    'comicOriginalToggle',
    (await wait('同一漫画译图重新显示', () =>
      js(
        `document.querySelector('.translation-region-crop')?.src === ${JSON.stringify(rendition)}`,
      ),
    )) && report.network.provider === 8,
  );
  await click('.translation-region button', '重新选择');
  await wait('重新拖选窗口', () =>
    js(`Boolean(document.querySelector('.translation-region-frame'))`),
  );
  await region.executeJavaScript(`history.replaceState(null, '', '#retired');`);
  check(
    'regionReselectAndExpiry',
    await wait('导航后撤销圈选', () => js(`!document.querySelector('.translation-region')`)),
  );
  check(
    'isolatedNetwork',
    report.network.provider === 8 &&
      report.network.denied === 0 &&
      report.network.local >= 2 &&
      report.network.local <= 8 &&
      report.keyConfirmations === 1,
  );
  if (input.publicComic) {
    await js(`window.aibrowse.tabs.create(${JSON.stringify(comicEpisode)})`);
    const site = await wait(
      '漫画站点进入正常网页',
      () => webContents.getAllWebContents().find((entry) => entry.getURL() === comicEpisode),
      12_000,
    );
    const dimensions = await wait(
      '实际漫画第二页加载',
      () =>
        site.executeJavaScript(`(() => {
      const image = document.querySelector('img[title="Page 2"]');
      if (!image?.complete || !image.naturalWidth || document.readyState !== 'complete') return null;
      image.scrollIntoView({block:'center'});
      return [image.naturalWidth, image.naturalHeight];
    })()`),
      12_000,
    );
    await click('button[aria-label="翻译漫画页"]');
    check(
      'publicComicViewport',
      await wait('产品预览漫画第二页', () =>
        js(`(() => {
      const image = document.querySelector('.translation-region-frame img');
      return document.querySelector('#region-picker-title')?.textContent.includes('第 2 页') &&
        image?.naturalWidth === ${dimensions[0]} && image.naturalHeight === ${dimensions[1]};
    })()`),
      ),
    );
    await click('.translation-region button', '选择整页');
    check(
      'publicComicEntirePage',
      (await wait('整页裁片', () =>
        js(`(() => {
      const image = document.querySelector('.translation-region-crop');
      return image?.naturalWidth === ${dimensions[0]} && image.naturalHeight === ${dimensions[1]};
    })()`),
      )) &&
        report.network.provider === 8 &&
        report.publicComicRequests > 0 &&
        report.publicComicRequests <= comicRequestBudget,
    );
    const png = await js(`document.querySelector('.translation-region-crop')?.src`);
    assert(png.startsWith('data:image/png;base64,'));
    fs.writeFileSync(
      path.join(root, 'public-comic-page.png'),
      Buffer.from(png.split(',')[1], 'base64'),
    );
    await click('.translation-region button', '返回浏览');
    await wait('第三页成为活动漫画', () =>
      site.executeJavaScript(`(() => {
      const page = document.querySelector('img[title="Page 3"]');
      if (!page?.complete || !page.naturalWidth) return false;
      page.scrollIntoView({block: 'center'});
      return true;
    })()`),
    );
    await click('button[aria-label="翻译漫画页"]');
    check(
      'publicComicQueue',
      (await wait('队列只记录本章已取的两页且无上传', () =>
        js(`(() => {
      const queue = document.querySelector('.translation-comic-queue');
      return document.querySelector('#region-picker-title')?.textContent.includes('第 3 页') &&
        queue?.querySelector('summary').textContent.includes('2 页') &&
        [...queue.querySelectorAll('li')].map((row) => row.textContent.trim()).join('|') === '第 2 页 · 待成图|第 3 页 · 待成图';
    })()`),
      )) && report.network.provider === 8,
    );
  }
  if (input.publicWave) {
    const publicTab = await js(`window.aibrowse.tabs.create(${JSON.stringify(publicPlayerPage)})`);
    const page = await wait(
      '公开 WAV 正常打开',
      () => webContents.getAllWebContents().find((entry) => entry.getURL() === publicPlayerPage),
      12_000,
    );
    if (input.publicPlaybackEmbedded) {
      await wait('隔离HTML播放器页面已提交', () =>
        js(`window.aibrowse.tabs.list().then((tabs) => tabs.some((tab) =>
          tab.id === ${JSON.stringify(publicTab.id)} && tab.active && tab.state === 'ready'))`),
      );
    }
    await wait(
      '公开 WAV 当前原生播放器已取元数据',
      () =>
        page.executeJavaScript(`(() => {
      const item = document.querySelector('video, audio');
      return !!item && item.readyState >= 1 && item.duration > 0 && item.currentSrc === ${JSON.stringify(publicWaveUrl)};
    })()`),
      12_000,
    );
    await openTranslationTools();
    if (input.publicPlaybackOnly) {
      const providerBefore = report.network.provider;
      const media = (code) =>
        page.executeJavaScript(`(() => {
        const player = document.querySelector('audio, video');
        ${code}
      })()`);
      const duration = await media('return player.duration;');
      if (!Number.isFinite(duration) || duration < 1.5)
        throw new Error('公开媒体时间轴超出固定样本资格');
      await media('player.pause(); player.currentTime = 1.25;');
      await wait('公网播放器暂停寻址', () =>
        media(
          'return player.paused && !player.seeking && Math.abs(player.currentTime - 1.25) < 0.01;',
        ),
      );
      await action('字幕文件');
      await chooseFile('fixture-bilingual.srt');
      await action('同步原字幕到当前网页');
      const caption = () =>
        js(`document.querySelector('.translation-playback-lines')?.textContent ?? ''`);
      report.publicPlaybackAtAttach = {
        seconds: await media('return player.currentTime;'),
        tabState: await js(`window.aibrowse.tabs.list().then((tabs) => tabs.find((tab) =>
          tab.id === ${JSON.stringify(publicTab.id)})?.state ?? null)`),
        notice: await js(
          `document.querySelector('.translation-workspace [role="status"]')?.textContent ?? ''`,
        ),
      };
      persist();
      await wait('公网播放器字幕匹配绝对时轴', async () => (await caption()).includes('蓝色的'));
      const isolated = await media("return !document.body.innerText.includes('蓝色的');");
      await media('player.currentTime = 0.25;');
      await wait('公网播放器回跳清除当前字幕', async () =>
        (await caption()).includes('等待下一句字幕'),
      );
      await media("history.replaceState(null, '', '#verified-playback');");
      check(
        'publicWavePlayback',
        (await wait('公网播放器同文档导航撤销', () =>
          js(`!document.querySelector('.translation-playback')`),
        )) &&
          isolated &&
          report.publicWaveRequests.direct === 0 &&
          report.publicWaveRequests.browser > 0 &&
          report.publicWaveRequests.browser <= (input.publicPlaybackEmbedded ? 3 : 4) &&
          report.network.provider === providerBefore,
      );
      report.publicPlaybackDuration = duration;
    } else {
      await action('音频转写');
      await action('读取当前网页音轨');
      check(
        'publicWaveImport',
        (await wait(
          '产物从直接 TLS 获取独立音轨',
          async () => (await text()).includes('当前网页音轨.wav'),
          11_000,
        )) &&
          report.publicWaveRequests.direct === 1 &&
          report.publicWaveRequests.browser > 0 &&
          report.network.provider === 8,
      );
    }
  }
  if (input.pdfFixtures && !input.publicComic) {
    await openTranslationTools();
    await action('PDF');
    await chooseFile('mixed.pdf');
    await click('.translation-pdf-pages summary', '第 1 页');
    check(
      'pdfConfirmedText',
      report.network.provider === 8 &&
        (await js(`(() => {
      const pages = [...document.querySelectorAll('.translation-pdf-pages details')];
      return pages[0].textContent.includes(${JSON.stringify(input.base + '/v1/chat/completions')}) &&
        !pages.slice(1).some((page) => [...page.querySelectorAll('button')].some((button) => button.textContent === '确认发送本页文字并翻译'));
    })()`)),
    );
    await chooseFile('native.pdf');
    await wait('切换到原生文字文件', () =>
      js(`document.querySelector('.translation-pdf-pages')?.innerText.includes('native.pdf')`),
    );
    await click('.translation-pdf-pages summary', '第 1 页');
    await action('确认发送本页文字并翻译');
    check(
      'pdfConfirmedText',
      (await wait('只确认首个完整文字页并回填术语和数字', () =>
        js(`(() => {
      const first = document.querySelector('.translation-pdf-pages details');
      return first?.textContent.includes('石英') && first?.textContent.includes('编号17保持不变。') &&
        first?.textContent.includes('E = mc²') && first.querySelector('table tr:nth-child(2) td:nth-child(2)').textContent === '2';
    })()`),
      )) &&
        report.network.provider === 9 &&
        report.network.denied === 0,
    );
    const savePdfPair = async (checks, requestCount) => {
      for (const [key, button, name] of [
        [checks[0], '导出译文 PDF', 'translated.pdf'],
        [checks[1], '导出双语 PDF', 'bilingual.pdf'],
      ]) {
        const target = path.join(root, pdfPrefix + name);
        await action(button);
        check(
          key,
          (await wait(
            button,
            async () => fs.existsSync(target) && (await text()).includes('已保存 PDF。'),
            34_000,
          )) &&
            fs.readFileSync(target).subarray(0, 5).toString('ascii') === '%PDF-' &&
            report.network.provider === requestCount,
        );
      }
    };
    await savePdfPair(['pdfTranslatedSave', 'pdfBilingualSave'], 9);
    if (input.localOcr) {
      const original = fs.readFileSync(path.join(root, 'translated.pdf'));
      cancelPdfSave = true;
      await action('导出译文 PDF');
      check(
        'pdfExportDialogCancel',
        await wait('原生保存框取消', async () => (await text()).includes('已取消保存。')),
      );
      cancelPdfSave = false;
      await action('导出译文 PDF');
      check(
        'pdfExportNoOverwrite',
        (await wait('原路径发生冲突', async () =>
          (await text()).includes('未能生成可核对的 PDF。'),
        )) &&
          original.equals(fs.readFileSync(path.join(root, 'translated.pdf'))) &&
          !fs.readdirSync(root).some((name) => name.startsWith('.aibrowse-pdf-')) &&
          report.network.provider === 9,
      );

      const load = async (name) => {
        await chooseFile(name);
        await wait('选择 ' + name, () =>
          js(
            `document.querySelector('.translation-pdf-pages')?.innerText.includes(${JSON.stringify(name)})`,
          ),
        );
      };
      const translate = async (number, needsOcr, expected, pending) => {
        const selector = `.translation-pdf-pages details:nth-of-type(${number})`;
        await click(`${selector} summary`, `第 ${number} 页${needsOcr ? ' · 部分区域待识别' : ''}`);
        if (needsOcr) {
          await click(`${selector} button`, '在本机识别此扫描区');
          await wait(
            'PDF 扫描区只在本机预览',
            () =>
              js(`(() => {
            const page = document.querySelector(${JSON.stringify(selector)});
            const img = page?.querySelector('img[alt="最近识别的原始扫描区"]');
            return page?.querySelector('summary').innerText === '第 ${number} 页' &&
              img?.complete && img.naturalWidth >= 8 && img.src.startsWith('data:image/png;base64,');
          })()`),
            17_000,
          );
          assert.equal(report.network.provider, pending);
        }
        await click(`${selector} button`, '确认发送本页文字并翻译');
        await wait('核对实际回填本页译文', () =>
          js(
            `Array.from(document.querySelectorAll(${JSON.stringify(`${selector} .translation-pdf-target`)})).some((entry) => entry.innerText === ${JSON.stringify(expected)})`,
          ),
        );
        assert.equal(report.network.provider, pending + 1);
      };
      pdfPrefix = 'scanned-';
      await load('scanned.pdf');
      await translate(1, true, '扫描页标题', 9);
      await savePdfPair(['pdfScanTranslatedSave', 'pdfScanBilingualSave'], 10);
      pdfPrefix = 'mixed-';
      await load('mixed.pdf');
      await translate(1, false, '编号17保持不变。', 10);
      await translate(2, true, '扫描页标题', 11);
      await translate(3, true, '混合页图像区', 12);
      await savePdfPair(['pdfMixedTranslatedSave', 'pdfMixedBilingualSave'], 13);
    }
  }
  if (input.localOcr) {
    if (input.pdfFixtures) await click('button', '返回浏览');
    const url = input.base + '/fixture-ocr';
    await js(`window.aibrowse.tabs.create(${JSON.stringify(url)})`);
    const page = await wait('本机识别网页', () =>
      webContents.getAllWebContents().find((entry) => entry.getURL() === url),
    );
    page.setZoomFactor(1);
    const image = await wait('合成多语图加载', () =>
      page.executeJavaScript(`(() => {
      const img = document.querySelector('#ocr-fixture');
      const raster = document.querySelector('#ocr-asset') ?? img;
      if (!img || !raster?.complete || !raster.naturalWidth || devicePixelRatio !== ${input.deviceScale}) return null;
      const rect = img.getBoundingClientRect();
      return { l:(rect.left + 3)/innerWidth, t:(rect.top + 3)/innerHeight,
        r:(rect.right - 3)/innerWidth, b:(rect.bottom - 3)/innerHeight,
        x: rect.left, y: rect.top, width: rect.width, height: rect.height };
    })()`),
    );
    await click('button[aria-label="圈选网页"]');
    const preview = await wait('取图供本机 OCR', () =>
      js(`(() => {
      const img = document.querySelector('.translation-region-frame img');
      if (!img?.complete || !img.naturalWidth) return null;
      img.scrollIntoView({block:'start'});
      const r = img.getBoundingClientRect();
      return { l:r.left, t:r.top, w:r.width, h:r.height };
    })()`),
    );
    const xy = (x, y) => ({
      x: Math.round(preview.l + x * preview.w),
      y: Math.round(preview.t + y * preview.h),
    });
    const left = xy(image.l, image.t),
      right = xy(image.r, image.b);
    measuringSmallOcr = Boolean(input.smallOcr);
    wc.sendInputEvent({ type: 'mouseMove', ...left });
    wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...left });
    wc.sendInputEvent({ type: 'mouseMove', ...right });
    wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...right });
    const prior = report.network.provider;
    await click('.translation-region button', '在本机识别选区');
    check(
      'localOcrPreview',
      (await wait(
        '同一裁片本机识别的框数、文字和顺序正确',
        async () => {
          report.localOcrDisplay = await js(`(() => {
        const entries = [...document.querySelectorAll('.translation-ocr-results li')].map((row)=>row.firstChild.textContent);
        const notice = document.querySelector('.translation-region [role=status]')?.textContent ?? '';
        return { entries, notice, boxes: document.querySelectorAll('.translation-ocr-box').length };
      })()`);
          persist();
          return (
            report.localOcrDisplay.boxes === input.ocrText.length &&
            JSON.stringify(report.localOcrDisplay.entries) ===
              JSON.stringify(input.ocrText.map(([source]) => source))
          );
        },
        40_000,
      )) && report.network.provider === prior,
    );
    if (input.smallOcr) {
      measuringSmallOcr = false;
      const { left, tops, stride, width, reference } = input.smallOcr;
      assert(
        smallCrop &&
          smallRows &&
          smallCrop.width === smallCrop.rect.width &&
          smallCrop.height === smallCrop.rect.height &&
          image.width === width &&
          image.height === tops.length * stride &&
          Number.isInteger(image.x) &&
          Number.isInteger(image.y),
      );
      const expected = reference.map(({ ink }, index) => [
        ink[0] - left + image.x - smallCrop.rect.x,
        ink[1] - tops[index] + stride * index + image.y - smallCrop.rect.y,
        ink[2] - left + image.x - smallCrop.rect.x,
        ink[3] - tops[index] + stride * index + image.y - smallCrop.rect.y,
      ]);
      assert(
        expected.every(
          ([l, t, r, b]) => l >= 0 && t >= 0 && r <= smallCrop.width && b <= smallCrop.height,
        ),
      );
      const ratios = smallRows.map(({ x, y, width, height }) => {
        const l = (x * smallCrop.width) / 1000,
          t = (y * smallCrop.height) / 1000;
        const r = ((x + width) * smallCrop.width) / 1000,
          b = ((y + height) * smallCrop.height) / 1000;
        return expected.map(([left, top, right, bottom]) => {
          const overlap =
            Math.max(0, Math.min(r, right) - Math.max(l, left)) *
            Math.max(0, Math.min(b, bottom) - Math.max(t, top));
          return overlap / ((r - l) * (b - t) + (right - left) * (bottom - top) - overlap);
        });
      });
      report.localOcrSmall = { crop: smallCrop, expected, observed: smallRows, ratios };
      check(
        'localOcrSmallBoxes',
        ratios.length === reference.length &&
          ratios.every(
            (row, index) =>
              row[index] >= 0.55 && row.every((iou, match) => match === index || iou < 0.55),
          ),
      );
    }
    await click('.translation-region button', '确认发送识别文字并翻译');
    check(
      'localOcrTextOnly',
      (await wait('仅发送OCR文字后译文回填', () =>
        js(
          `document.querySelector('.translation-ocr-results')?.textContent.includes(${JSON.stringify(input.ocrText.at(-1)[1])})`,
        ),
      )) &&
        report.network.provider === prior + 1 &&
        report.network.denied === 0,
    );
  }
  if (input.publicArt) {
    await click('.translation-region button', '返回浏览');
    const url = input.base + '/fixture-art';
    await js(`window.aibrowse.tabs.create(${JSON.stringify(url)})`);
    const site = await wait('加载固定公开漫画夹具', () =>
      webContents.getAllWebContents().find((entry) => entry.getURL() === url),
    );
    const rectangle = await wait('确认漫画裁片原图有原尺寸', () =>
      site.executeJavaScript(`(() => {
      const image = document.querySelector('#public-art');
      if (!image?.complete || image.naturalWidth !== 151) return null;
      const box = image.getBoundingClientRect();
      return { left:box.left/innerWidth, top:box.top/innerHeight, right:box.right/innerWidth, bottom:box.bottom/innerHeight };
    })()`),
    );
    await click('button[aria-label="圈选网页"]');
    const viewport = await wait('产品冻结漫画夹具', () =>
      js(`(() => {
      const image = document.querySelector('.translation-region-frame img');
      if (!image?.complete || !image.naturalWidth) return null;
      image.scrollIntoView({block:'start'});
      const box = image.getBoundingClientRect();
      return { left:box.left,top:box.top,width:box.width,height:box.height };
    })()`),
    );
    const location = (x, y) => ({
      x: Math.round(viewport.left + x * viewport.width),
      y: Math.round(viewport.top + y * viewport.height),
    });
    const from = location(rectangle.left, rectangle.top),
      to = location(rectangle.right, rectangle.bottom);
    wc.sendInputEvent({ type: 'mouseMove', ...from });
    wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...from });
    wc.sendInputEvent({ type: 'mouseMove', ...to });
    wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...to });
    const original = await wait('漫画实际框选 PNG', () =>
      js(`document.querySelector('.translation-region-crop')?.src`),
    );
    const prior = report.network.provider;
    await click('.translation-region button', '在本机识别选区');
    await wait(
      '漫画文字顺序',
      async () => {
        report.publicBubbleRows = await js(
          `[...document.querySelectorAll('.translation-ocr-results li')].map((row)=>row.firstChild.textContent)`,
        );
        persist();
        return ["NO! Don't even think about it.", "NO! Don' 't even think about it."].includes(
          report.publicBubbleRows.join(' '),
        );
      },
      40_000,
    );
    assert.equal(report.network.provider, prior);
    await click('.translation-region-actions input[type="checkbox"]');
    await wait('用户已勾选一个气泡', () =>
      js(
        `document.querySelector('.translation-region-actions input[type=checkbox]')?.checked === true`,
      ),
    );
    await wait('同一份待发气泡正文可见', () =>
      js(
        `document.querySelector('.translation-region-actions input[type=checkbox]')?.closest('div')?.innerText.includes("合并后发送的文字：NO! Don't even think about it.")`,
      ),
    );
    await click('.translation-region button', '确认发送识别文字并翻译');
    check(
      'publicBubbleText',
      (await wait('一个气泡划分且译文到达', () =>
        js(`(() => {
      const items = document.querySelectorAll('.translation-ocr-results li');
      return items.length === 1 && items[0].innerText.includes('不！想都别想。');
    })()`),
      )) && report.network.provider === prior + 1,
    );
    const mask = await js(`(() => {
      const style = document.querySelector('.translation-ocr-box').style;
      return Object.fromEntries(['left','top','width','height'].map(key => [key,parseFloat(style[key]) / 100]));
    })()`);
    await click('.translation-region button', '生成漫画译图');
    const rendered = await wait('真实缓变底色完成成图', () =>
      js(`document.querySelector('img[alt="漫画译图"]')?.src`),
    );
    const first = nativeImage.createFromDataURL(original),
      second = nativeImage.createFromDataURL(rendered);
    const { width, height } = first.getSize();
    assert.deepEqual(second.getSize(), { width, height });
    const a = first.toBitmap(),
      b = second.toBitmap();
    let outside = 0,
      total = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = 4 * (y * width + x);
        if (a.readUInt32LE(i) === b.readUInt32LE(i)) continue;
        total++;
        if (
          x < Math.floor(mask.left * width) ||
          x >= Math.ceil((mask.left + mask.width) * width) ||
          y < Math.floor(mask.top * height) ||
          y >= Math.ceil((mask.top + mask.height) * height)
        )
          outside++;
      }
    }
    report.publicBubblePixels = { width, height, outside, total };
    fs.writeFileSync(path.join(root, 'public-bubble-original.png'), first.toPNG());
    fs.writeFileSync(path.join(root, 'public-bubble-translated.png'), second.toPNG());
    check('publicBubbleMask', outside === 0 && total > 50);
    await click('.translation-region button', '查看原图');
    check(
      'publicBubbleToggle',
      (await wait('真实气泡还原原始图像', () =>
        js(
          `document.querySelector('.translation-region-crop')?.src === ${JSON.stringify(original)}`,
        ),
      )) && report.network.provider === prior + 1,
    );
  }
  report.completed = true;
  app.quit();
}
const fail = (error) => {
  report.error = String(error?.message ?? error)
    .replaceAll(key, '[REDACTED]')
    .slice(0, 300);
  persist();
  app.exit(1);
};
const timer = setTimeout(
  () => fail('本机验证超时'),
  (input.pdfFixtures && input.localOcr) || input.publicArt ? 120_000 : 68_000,
);
app.once('browser-window-created', (_event, win) => void run(win).catch(fail));
app.on('will-quit', () => {
  report.willQuit = true;
  clearTimeout(timer);
  persist();
});
persist();
require(entry);
