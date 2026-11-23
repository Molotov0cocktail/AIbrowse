// Actual pinned functions with bounded hook/JSX models; no Electron, network, or Provider.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import test from 'node:test';
const { structuredClone } = globalThis;
import {
  readPinnedFunctions,
  evaluatePureFunctions,
  patchSubtitleSeamPrototype,
  createTimelineModel,
  createRenderModel,
  walkRenderTree,
  defaultProgramPath,
  sha256,
} from './subtitle-original.mjs';

const original = readPinnedFunctions(
  process.argv[2]?.endsWith('content_main.js') ? process.argv[2] : defaultProgramPath(),
);
const patched = process.env.SUBTITLE_EXPECT_UNPATCHED !== '1';
const plain = (value) => JSON.parse(JSON.stringify(value));
const functions = evaluatePureFunctions(original);
const sourceVtt = `WEBVTT\n\ncue-a\n00:00:00.500 --> 00:00:02.000 align:start\nAda counted 17 stars.\n\ncue-b\n00:00:01.000 --> 00:00:03.000\nB: I see them too.\n`;

test('固定安装程序与39个实际函数身份闭合，函数不执行bootstrap', () => {
  assert.equal(original.bytes, 4277471);
  assert.equal(Object.keys(original.pieces).length, 39);
  for (const [name, source] of Object.entries(original.pieces)) {
    assert.equal(sha256(source), original.identities[name].sha256);
    assert.ok(original.identities[name].end > original.identities[name].start);
  }
});

test('a4/pdt保留两条合法重叠的原始时间、文字和style', () => {
  const parsed = functions.a4(sourceVtt);
  assert.equal(parsed.subtitles.length, 2);
  assert.equal(parsed.subtitles[0].style, ' align:start');
  assert.deepEqual(plain(functions.pdt(parsed.subtitles)), [
    { startTime: 0.5, endTime: 2, text: 'Ada counted 17 stars.' },
    { startTime: 1, endTime: 3, text: 'B: I see them too.' },
  ]);
  assert.equal(parsed.subtitles[0].id, undefined);
});

test('原FSe确实会截短合法重叠并原地改输入；不得套用到不可变源表', () => {
  const cues = plain(functions.a4(sourceVtt).subtitles),
    before = structuredClone(cues);
  assert.equal(functions.FSe(cues), cues);
  assert.equal(cues[0].end, cues[1].start);
  assert.notEqual(cues[0].end, before[0].end);
});

test('qg/ma原路径会反解码lt与gt，原解析不构成HTML安全边界', () => {
  const payload = '&lt;img src="https://outside.invalid/x" onerror="evil()"&gt;';
  const output = functions.qg([{ start: '00:00:00.500', end: '00:00:01.000', text: payload }]);
  assert.ok(output.includes('<img src="https://outside.invalid/x" onerror="evil()">'));
});

test('原lr对逗号毫秒未归一化，不把SRT时间误认成WebVTT精确时间', () => {
  const parsed = functions.a4(sourceVtt.replace('00:00:00.500', '00:00:00,500'));
  assert.equal(parsed.subtitles.length, 2);
  assert.equal(functions.pdt(parsed.subtitles)[0].startTime, 0);
  assert.notEqual(functions.pdt(parsed.subtitles)[0].startTime, 0.5);
});

test('原pCe可延长显示end但源表应独立，不能声称其输出时间未变', () => {
  const context = evaluatePureFunctions(original);
  const input = [
      { start: 0, end: 0.5, text: 'A relatively long sentence.' },
      { start: 5, end: 6, text: 'Next.' },
    ],
    before = structuredClone(input);
  const output = context.pCe({ items: input, config: { en: 4 }, sourceLanguage: 'en' });
  assert.equal(output[0].end, 4.999);
  assert.deepEqual(input, before);
});

test('原ZSe按text跨媒体继承翻译与loading状态，不能作私有缓存key', () => {
  const previous = [
    {
      start: 1,
      end: 2,
      text: 'Repeated sentence.',
      translation: 'MEDIA-A-TRANSLATION',
      state: 'loading',
    },
  ];
  const current = [{ start: 17, end: 18, text: 'Repeated sentence.' }];
  const result = functions.ZSe(previous, current);
  assert.equal(result[0].translation, 'MEDIA-A-TRANSLATION');
  assert.equal(result[0].state, 'loading');
  assert.equal(result[0].start, 17);
});

test('YSe保留原免费分组和AI recommended有界配置语义', () => {
  assert.deepEqual(plain(functions.YSe(undefined, {}, false)), [1, 3, 5]);
  assert.deepEqual(
    plain(functions.YSe([1, 3, 5], { maxTextGroupLengthPerRequestForSubtitle: 9 }, false)),
    [9],
  );
  assert.deepEqual(
    plain(
      functions.YSe(
        [1, 3, 5],
        {
          aiBatch: {
            mode: 'recommended',
            itemsPerRequestLimit: 5,
            itemsPerRequestForSubtitle: 12,
          },
        },
        true,
      ),
    ),
    [5],
  );
});

test('实际dCe可使用固定原配置执行免费合句；不调用会员后台', () => {
  const configPath = path.join(path.dirname(defaultProgramPath()), 'default_config.content.json');
  const bytes = fs.readFileSync(configPath);
  assert.equal(sha256(bytes), '2e0cdb10b06198b28f76815647ca71434ce0499524f30414cc166d5b8cb93320');
  const config = JSON.parse(bytes.toString()).generalRule.ytAsrConfig;
  const raw = [
    {
      tStartMs: 500,
      dDurationMs: 1500,
      segs: [
        { tOffsetMs: 0, utf8: 'Ada ' },
        { tOffsetMs: 250, utf8: 'counted ' },
        { tOffsetMs: 500, utf8: '17 ' },
        { tOffsetMs: 750, utf8: 'stars.' },
      ],
    },
  ];
  const result = functions.dCe(structuredClone(raw), 'en', config);
  assert.ok(result.length > 0);
  assert.equal(result.map((cue) => cue.text).join(''), 'ada counted 17 stars.');
  assert.ok(result.every((cue) => Number.isFinite(cue.start) && Number.isFinite(cue.end)));
});

test('原jdt/cCe无法据输出反推原cue ID、大小写与完整尾时间', () => {
  const words = functions.jdt(
    [
      {
        tStartMs: 500,
        dDurationMs: 3000,
        segs: [
          { utf8: 'Ada', tOffsetMs: 0 },
          { utf8: ' 17.', tOffsetMs: 500 },
        ],
      },
    ],
    true,
  );
  assert.equal(words[0].utf8, 'ada');
  const cues = functions.cCe([[words[0]], [words[1]]]);
  assert.equal(cues[0].end, 1);
  assert.equal(cues[1].end, 1);
  assert.ok(cues.every((cue) => !Object.hasOwn(cue, 'id')));
});

test('原Ndt HTML源与译文sink必须转换为受控渲染孩子', () => {
  const tree = createRenderModel(
    original,
    [
      {
        text: 'SOURCE<img src="https://outside.invalid/a">',
        translation: 'TARGET<svg onload="evil()"></svg>',
        state: 'translated',
      },
    ],
    { patched },
  );
  const sinks = [];
  walkRenderTree(tree, (node) => {
    if (node.props?.dangerouslySetInnerHTML) sinks.push(node.props.dangerouslySetInnerHTML.__html);
  });
  assert.equal(sinks.length, 0, '原Ndt留下敌手HTML sink');
});

test('原eCe重叠的两个说话人同时进入activeCues，不截断源cue', async () => {
  const cues = [
    { start: 3, end: 6, text: 'A: steady.' },
    { start: 4, end: 5.5, text: 'B: visible.' },
  ];
  const model = createTimelineModel(original, { patched, cues });
  await model.tick(4.5);
  assert.deepEqual(
    plain(model.states[1]).map((cue) => cue.text),
    cues.map((cue) => cue.text),
  );
  assert.deepEqual(
    cues.map((cue) => cue.end),
    [6, 5.5],
  );
  model.dispose();
});

test('原eCe当前活跃首句触发原1/3/5预取并覆盖未来组，非逐句临时重写', async () => {
  const cues = Array.from({ length: 9 }, (_, index) => ({
    start: index * 3 + 0.5,
    end: index * 3 + 2,
    text: 'Cue ' + index,
  }));
  const model = createTimelineModel(original, { patched, cues });
  await model.tick(1);
  assert.deepEqual(
    model.requests.map((row) => row.args[1].length),
    [1, 3, 5],
  );
  assert.equal(model.requests[2].args[1][4], 'Cue 8');
  assert.equal(model.video.currentTime, 1);
  model.dispose();
});

test('原eCe重复timeupdate不会重复请求处于loading的组', async () => {
  const model = createTimelineModel(original, { patched });
  await model.tick(1);
  const count = model.requests.length;
  await model.tick(1);
  await model.tick(1);
  assert.equal(model.requests.length, count);
  model.dispose();
});

test('字幕props私有接点拒绝公共D8注入的新cue', () => {
  const model = createTimelineModel(original, { patched });
  const before = model.writes.length;
  model.sendPublic([{ start: 0, end: 10, text: 'MALICIOUS-PUBLIC-CUE' }]);
  assert.equal(model.writes.length, before, '公共D8让原组件更新');
  model.dispose();
});

test('字幕挂载清理立即移除原timeupdate监听器', () => {
  const model = createTimelineModel(original, { patched });
  assert.equal(model.native.get('timeupdate')?.size, 1);
  model.dispose();
  assert.equal(model.native.get('timeupdate')?.size, 0, '非b原路径泄漏timeupdate监听器');
  assert.equal(model.publicEvents.size, 0);
  assert.equal(model.privateEvents.size, 0);
});

test('退休媒体后的已发回调与await结算均不得改cue/输出/状态', async () => {
  const model = createTimelineModel(original, { patched });
  await model.tick(1);
  assert.ok(model.requests.length > 0);
  const cue = model.states[1][0];
  const beforeCue = structuredClone(cue),
    beforeWrites = model.writes.length;
  model.retire();
  await model.settle(0, ['LATE-MEDIA-A']);
  assert.equal(model.writes.length, beforeWrites, '旧媒体异步结算仍写UI');
  assert.deepEqual(cue, beforeCue, '旧媒体回调仍写cue缓存');
  model.dispose();
});

for (const [label, options] of [
  ['仅await结算', { callbacks: false }],
  ['reject/catch', { fail: true }],
])
  test('退休媒体后的' + label + '不能经L8改写旧cue或UI', async () => {
    const model = createTimelineModel(original, { patched });
    await model.tick(1);
    const cue = model.states[1][0],
      beforeCue = structuredClone(cue),
      beforeWrites = model.writes.length;
    model.retire();
    await model.settle(0, ['LATE-PROMISE'], options);
    assert.equal(model.writes.length, beforeWrites, '旧await/catch结算仍写UI');
    assert.deepEqual(cue, beforeCue, '旧L8结算仍写cue');
    model.dispose();
  });

test('原局部接点数量/函数范围固定；不改变全局vz或会员请求函数', () => {
  const patch = patchSubtitleSeamPrototype(original);
  assert.notEqual(patch.eCe, original.pieces.eCe);
  assert.notEqual(patch.Ndt, original.pieces.Ndt);
  assert.ok(!patch.eCe.includes('requestServerMerge'));
  assert.ok(!patch.eCe.includes('isPro='));
  assert.ok(original.pieces.vz.includes('Cr('));
});
