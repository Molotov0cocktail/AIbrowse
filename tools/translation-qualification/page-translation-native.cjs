/* global require, process, setTimeout, clearTimeout, __dirname */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron starts this entry as CommonJS. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { app, dialog, webContents } = require('electron');

const repository = path.resolve(__dirname, '../..');
const root = fs.realpathSync(process.env.AIBROWSE_PAGE_TRANSLATION_PROBE);
assert(
  /^page-translation-native-[a-z0-9]+$/i.test(
    path.relative(path.join(repository, 'log/translation-integration-20261107'), root),
  ),
);
const { base, baseline, live, sha256 } = JSON.parse(fs.readFileSync(path.join(root, 'input.json')));
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(base));
const entry = path.join(repository, 'out/main/index.js');
assert.equal(createHash('sha256').update(fs.readFileSync(entry)).digest('hex'), sha256);
const profile = path.join(root, 'profile');
const sourceProfile = path.join(process.env.APPDATA, 'aibrowse');
const copiedNames = ['provider-config.json', 'credentials.json', 'Local State'];
const digest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const inputHashes = live ? copiedNames.map((name) => digest(path.join(sourceProfile, name))) : [];
if (live) {
  fs.mkdirSync(profile);
  for (const name of copiedNames.slice(0, 2))
    fs.copyFileSync(
      path.join(sourceProfile, name),
      path.join(profile, name),
      fs.constants.COPYFILE_EXCL,
    );
  const { os_crypt } = JSON.parse(fs.readFileSync(path.join(sourceProfile, 'Local State')));
  fs.writeFileSync(path.join(profile, 'Local State'), JSON.stringify({ os_crypt }), { flag: 'wx' });
}
app.setAppPath(repository);
app.setPath('userData', profile);
app.setPath('sessionData', live ? profile : path.join(root, 'session'));
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
for (const name of Object.keys(process.env))
  if (name.startsWith('AIBROWSE_')) delete process.env[name];
process.env.AIBROWSE_USER_DATA_DIR = profile;

const key = 'page-translation-fixture-' + randomUUID();
const report = { completed: false, willQuit: false, checks: [], requests: 0, dialogs: [] };
const persist = () =>
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2));
function check(name, pass) {
  assert.equal(pass, true, name);
  report.checks.push(name);
  persist();
}
const nativeFetch = globalThis.fetch;
const liveOrigin = 'https://api.deepseek.com';
globalThis.fetch = async (input, options) => {
  if (live) {
    assert.equal(String(input), liveOrigin + '/chat/completions');
    assert.equal(options?.method, 'POST');
    assert.equal(options?.redirect, 'error');
    assert.equal(report.requests, 0);
    assert.equal(report.dialogs.length, 2);
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'deepseek-flash');
    assert.equal(body.tools, undefined);
    assert.deepEqual(
      JSON.parse(body.messages[1].content.split('\n')[1]).paragraphs.map(({ text }) => text),
      ['Blue library', 'The library opens on Tuesday.', 'Read the full story'],
    );
    report.requests++;
    persist();
    const response = await nativeFetch(input, options);
    report.httpStatus = response.status;
    persist();
    return response;
  }
  if (
    String(input) !== base + '/v1/chat/completions' ||
    options?.method !== 'POST' ||
    report.requests >= 7
  )
    return Promise.reject(new Error('拒绝计划外请求'));
  report.requests++;
  return nativeFetch(input, { ...options, redirect: 'error' });
};
dialog.showMessageBox = async (_window, options) => {
  if (options.title === '确认 API Key 的发送目标' && options.detail.includes(base))
    return { response: 1 };
  if (options.title !== '确认发送网页文字') return { response: 0 };
  assert(options.detail.includes('网页来自 ' + base));
  assert(
    options.detail.includes(
      '发送给 ' +
        (live ? liveOrigin : base + '/v1') +
        ' · ' +
        (live ? 'deepseek-flash' : 'translation-fixture'),
    ),
  );
  assert(/本次发送 \d+ 个可见文本片段，共 \d+ 个字符/.test(options.detail));
  const ordinal = report.dialogs.push(options.message);
  return { response: ordinal === 1 ? 0 : 1 };
};

async function wait(label, run, millis = 9000) {
  for (let time = Date.now(); Date.now() - time < millis;) {
    const result = await run();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 70));
  }
  throw new Error('等待超时：' + label);
}
async function renderedText(page) {
  page.debugger.attach('1.3');
  try {
    const snapshot = await page.debugger.sendCommand('DOMSnapshot.captureSnapshot', {
      computedStyles: [],
    });
    return snapshot.documents[0].layout.text.map((i) => snapshot.strings[i]).join(' ');
  } finally {
    page.debugger.detach();
  }
}
async function run(win) {
  const main = win.webContents;
  const js = (code) => main.executeJavaScript(code, true);
  const status = (value) =>
    js(
      'document.querySelector(".page-translation-bar [role=status]")?.textContent.includes(' +
        JSON.stringify(value) +
        ')',
    );
  async function click(selector, label) {
    const point = await wait(label ?? selector, () =>
      js(`
      (() => {
        const button = [...document.querySelectorAll(${JSON.stringify(selector)})]
          .find(e => !e.disabled && (${label ? 'e.textContent.trim() === ' + JSON.stringify(label) : 'true'}));
        if (!button) return null;
        const r = button.getBoundingClientRect();
        const x = Math.round(r.x+r.width/2), y = Math.round(r.y+r.height/2);
        return button.contains(document.elementFromPoint(x,y)) ? {x, y} : null;
      })()
    `),
    );
    main.sendInputEvent({ type: 'mouseMove', ...point });
    main.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
    main.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
  }
  const command = (label) => click('.page-translation-bar button', label);
  const toggle = () => click('.translation-open[aria-label="翻译"]');
  const ready = (url) =>
    wait('普通标签页已加载', () =>
      webContents.getAllWebContents().find((wc) => wc.getURL() === url && !wc.isLoadingMainFrame()),
    );
  await wait(
    '产品入口已就绪',
    () => js('window.aibrowse?.getConversationStorageStatus().then(s => s.state === "ready")'),
    20_000,
  );
  win.show();
  win.focus();
  main.focus();
  const tab = await js('window.aibrowse.tabs.create(' + JSON.stringify(base + '/article') + ')');
  const page = await ready(base + '/article');
  if (baseline) {
    await click('.translation-open');
    await wait('旧入口打开翻译工具', () =>
      js('!!document.querySelector(".translation-workspace")'),
    );
    check(
      '普通旧包仅进入设置工具',
      await js(
        '!document.querySelector(".page-translation-bar") && !window.aibrowse.pageTranslation',
      ),
    );
    report.completed = true;
    app.quit();
    return;
  }
  if (!live)
    check(
      '合成服务使用正常凭据与设置流程',
      await js(`
    (async () => {
      const p = window.aibrowse.config.providers;
      return await p.setKey('openai-compatible', ${JSON.stringify(key)}) && await p.set({
        providerId: 'openai-compatible', baseUrl: ${JSON.stringify(base + '/v1')}, model: 'translation-fixture'
      });
    })()
  `),
    );
  const source = () => js('window.aibrowse.page.snapshot(' + JSON.stringify(tab.id) + ')');
  const read = (code) => page.executeJavaScript(code);
  await read('window.originalLink = document.getElementById("story")');
  await toggle();
  await wait('取消发送', () => status('已取消'));
  check(
    '普通入口保留活动网页',
    await js(
      '!!document.querySelector(".page-translation-bar:not([hidden])") && !document.querySelector(".translation-workspace")',
    ),
  );
  check('未确认零发送', report.requests === 0);
  await toggle();
  await wait('整页翻译', () => status('已翻译 3'));
  const bilingual = await renderedText(page);
  check(
    '原位双语绘制',
    live
      ? bilingual.includes('The library opens on Tuesday.') &&
          /图书馆/.test(bilingual) &&
          /周二|星期二/.test(bilingual)
      : /The library opens on Tuesday.*图书馆周二开放/s.test(bilingual),
  );
  await toggle();
  await wait('再次点击还原', () => status('已还原原文'));
  check(
    '再次点击还原且不请求服务',
    report.requests === 1 && !(await renderedText(page)).includes('图书馆'),
  );
  if (live) {
    check(
      '源凭据及配置摘要未改变',
      copiedNames.every(
        (name, index) => digest(path.join(sourceProfile, name)) === inputHashes[index],
      ),
    );
    report.completed = true;
    app.quit();
    return;
  }
  await command('翻译设置');
  await wait('翻译设置的默认显示方式', () =>
    js('document.getElementById("page-translation-display-mode")?.value === "bilingual"'),
  );
  await js(`(() => {
    const select = document.getElementById('page-translation-display-mode');
    select.value = 'translated';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait('设置已保存', () =>
    js('localStorage.getItem("aibrowse-page-translation-mode") === "translated"'),
  );
  await click('.workspace-page-back');
  await toggle();
  await wait('仅译文设置生效', () => status('已翻译 3'));
  const only = await renderedText(page);
  check(
    '仅译文绘制',
    only.includes('图书馆') &&
      /周二|星期二/.test(only) &&
      !only.includes('The library opens on Tuesday.'),
  );
  const snapshot = await source();
  check(
    '原文采集和链接',
    snapshot.visibleText.includes('The library opens on Tuesday.') &&
      !snapshot.visibleText.includes('图书馆') &&
      snapshot.links.some((link) => link.text === 'Read the full story'),
  );
  const loaded = new Promise((resolve) => main.once('did-finish-load', resolve));
  main.reload();
  await loaded;
  await wait('恢复工具栏', () =>
    js(
      '!!window.aibrowse?.pageTranslation && !!document.querySelector(\'.translation-open[aria-label="翻译"]\')',
    ),
  );
  await click('.translation-options');
  await wait('恢复翻译栏', () =>
    js('!!document.querySelector(".page-translation-bar:not([hidden])")'),
  );
  check(
    '界面重载保留显示设置',
    await js('localStorage.getItem("aibrowse-page-translation-mode") === "translated"'),
  );
  check(
    '界面重载后仍保留原文投影',
    (await source()).visibleText.includes('The library opens on Tuesday.'),
  );
  const other = await js('window.aibrowse.tabs.create(' + JSON.stringify(base + '/other') + ')');
  await ready(base + '/other');
  check(
    '多标签切换无串页',
    await js('window.aibrowse.tabs.activate(' + JSON.stringify(tab.id) + ')'),
  );
  assert(other.id !== tab.id);
  await read('scrollTo(0, 800)');
  report.scroll = await read(
    '({scrollY, innerHeight, scrollHeight: document.scrollingElement.scrollHeight})',
  );
  persist();
  await wait('延迟段落', () => read('!!document.querySelector("#tail p")'));
  check('滚动不触发自动外发', report.requests === 2);
  await command('翻译新增内容');
  await wait('翻译增量', () => status('已翻译 1'));
  check('懒加载段落原位翻译', (await renderedText(page)).includes('新段落已加载。'));
  await toggle();
  await wait('还原原文', () => status('已还原原文'));
  check(
    '还原节点及网页交互',
    await read(`
    (() => {
      document.getElementById('counter').click();
      return originalLink === document.getElementById('story') &&
        originalLink.getAttribute('href') === '/story' &&
        document.getElementById('counter').textContent === '1' &&
        document.getElementById('sample').childNodes.length === 1;
    })()
  `),
  );
  check('还原后无译文布局', !(await renderedText(page)).includes('图书馆'));
  await read(`(() => {
    scrollTo(0,0);
    const node=document.querySelector('#sample').firstChild, range=document.createRange();
    range.setStart(node,4); range.setEnd(node,11);
    const selection=getSelection(); selection.removeAllRanges(); selection.addRange(range);
  })()`);
  await command('翻译选中文字');
  await wait('选区翻译', () => status('已翻译 1'));
  check('选区原位输出', (await renderedText(page)).includes('图书馆'));
  await command('翻译新增内容');
  await wait('服务故障', () => status('翻译服务未完成'));
  check('服务失败保留前次结果', (await renderedText(page)).includes('图书馆'));
  await toggle();
  await wait('准备取消场景', () => status('已还原原文'));
  await toggle();
  await wait('取消前请求发出', () => report.requests === 6);
  await toggle();
  await wait('取消反馈', () => status('已取消'));
  await new Promise((resolve) => setTimeout(resolve, 2100));
  check('取消后迟到结果不回填', !(await renderedText(page)).includes('图书馆'));
  await toggle();
  await wait('导航前请求发出', () => report.requests === 7);
  await read('document.getElementById("story").click()');
  const story = await ready(base + '/story');
  await new Promise((resolve) => setTimeout(resolve, 2100));
  check(
    '站内导航阻止旧结果',
    (await renderedText(story)).includes('A different page.') &&
      !(await renderedText(story)).includes('图书馆'),
  );
  check(
    '保留历史工具入口',
    await js(
      '[...document.querySelectorAll(".page-translation-bar button")].some(b => b.textContent === "翻译设置")',
    ),
  );
  report.completed = true;
  app.quit();
}

function fail(error) {
  report.error = String(error?.message ?? error)
    .replaceAll(key, '[REDACTED]')
    .slice(0, 500);
  persist();
  app.exit(1);
}
const timer = setTimeout(() => fail('验收超时'), 82_000);
app.once('browser-window-created', (_event, win) => void run(win).catch(fail));
app.once('will-quit', () => {
  clearTimeout(timer);
  report.willQuit = true;
  persist();
});
require(entry);
