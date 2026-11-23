// Mutations are in-memory only; original evidence is never rewritten.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  independentIssues,
  loadEvidence,
  verifyArchives,
  verifyReviewBinding,
  retirementRoot,
  retirementReview,
} from './subtitle-native-evidence-independent.mjs';

const original = loadEvidence();
const retired = loadEvidence(retirementRoot);
test('第六场原件重建全部功能与零页面错误门', () => {
  assert.deepEqual(independentIssues(retired), []);
  assert.equal(retired.summary.status, 'PASS');
  assert.equal(retired.summary.pass, true);
});
test('第六场候选按新的retiring前置审核绑定归档，不使用当前可变源码', async () => {
  const result = await verifyArchives(retirementRoot, {
    sourceReview: retirementReview,
    expectedStatus: 'PASS',
  });
  assert.equal(result.reviewedSourceFiles, 27);
  assert.equal(result.reviewedSupportingFiles, 1);
  assert.equal(
    result.sourceFinalhash,
    '2e180b4c16126a30acc29481d043efe2f950456e3f031124d36aacf325c68a54',
  );
});
test('第六场误用旧候选源码审核必须拒绝', async () => {
  await assert.rejects(verifyArchives(retirementRoot, { expectedStatus: 'PASS' }));
});
test('前置审核source hash/finalhash/supporting source破坏全部拒绝', () => {
  const index = JSON.parse(fs.readFileSync(path.join(retirementRoot, 'bound-candidate.json')));
  const review = JSON.parse(fs.readFileSync(retirementReview));
  for (const mutate of [
    (r) => {
      r.sourceHashes[Object.keys(r.sourceHashes)[0]] = '0'.repeat(64);
    },
    (r) => {
      r.supportingSourceHashes[Object.keys(r.supportingSourceHashes)[0]] = '0'.repeat(64);
    },
    (r) => {
      r.finalhash = '0'.repeat(64);
    },
  ]) {
    const broken = globalThis.structuredClone(review);
    mutate(broken);
    assert.throws(() => verifyReviewBinding(index, broken));
  }
});
test('第六场重新放入第五场unknown错误仍必须FAIL', () => {
  const data = globalThis.structuredClone(retired);
  data.result.pageErrors = original.result.pageErrors;
  assert.deepEqual(
    independentIssues(data).map((x) => x.name),
    ['zeroRuntimeErrors'],
  );
});
test('第五场原件只有零页面错误门失败，不能成为完整PASS', () => {
  assert.deepEqual(
    independentIssues(original).map((x) => x.name),
    ['zeroRuntimeErrors'],
  );
  assert.equal(original.summary.status, 'FAIL');
  assert.equal(original.summary.pass, false);
});
test('全部归档、媒体、临时设置、账本及旧判定器按本场字节复核', async () => {
  const result = await verifyArchives();
  assert.equal(result.candidateFiles, 1006);
  assert.equal(result.tools, 33);
  assert.equal(result.reviewedSourceFiles, 27);
});
test('仅内存清空错误的合成对照才能满足功能加零错误门，不改原件', () => {
  const data = globalThis.structuredClone(original);
  data.result.pageErrors = [];
  assert.deepEqual(independentIssues(data), []);
  assert.equal(original.result.pageErrors.length, 1);
});
const cases = [
  [
    '原程序安装回执缺失',
    (d) => {
      d.result.nativeScripts = [];
    },
  ],
  [
    '原程序来源摘要变化',
    (d) => {
      d.result.inputTraceOriginalSha256 = '0'.repeat(64);
    },
  ],
  [
    '完成状态缺失',
    (d) => {
      d.result.completed = false;
    },
  ],
  [
    '强制退出',
    (d) => {
      d.execution.forced = true;
    },
  ],
  [
    '候选不稳定',
    (d) => {
      d.summary.stable = false;
    },
  ],
  [
    '将setup冒称原偏好',
    (d) => {
      d.result.subtitle.capabilitySetup = 'original-ui';
    },
  ],
  [
    '将未跑全屏冒称PASS',
    (d) => {
      d.result.subtitle.unsupported.fullscreen = 'PASS';
    },
  ],
  [
    '放松预算',
    (d) => {
      d.result.subtitle.budget.fakeCalls = 21;
    },
  ],
  [
    'native首cue尾空格被改',
    (d) => {
      d.result.subtitle.initial.media.tracks[0].cues[0].text = 'Ada counted';
    },
  ],
  [
    'native样本cue时间被改',
    (d) => {
      d.result.subtitle.samples[0].value.media.tracks[0].cues[2].end = 4;
    },
  ],
  [
    'native轨mode被改',
    (d) => {
      d.result.subtitle.samples[1].value.media.tracks[0].mode = 'showing';
    },
  ],
  [
    '初始已有请求',
    (d) => {
      d.result.subtitle.initialCounts.typed = 1;
    },
  ],
  [
    '首段假文字',
    (d) => {
      d.result.subtitle.samples.find(
        (s) => s.phase === 'subtitleOriginalFirst',
      ).value.captions[0].source = 'wrong';
    },
  ],
  [
    '末段实际时钟错误',
    (d) => {
      d.result.subtitle.samples.find(
        (s) => s.phase === 'subtitleOriginalFinal',
      ).value.media.currentTime = 5;
    },
  ],
  [
    '重叠丢说话人',
    (d) => {
      d.result.subtitle.samples.find(
        (s) => s.phase === 'subtitleOriginalOverlap',
      ).value.captions[0].source = 'A: The blue light is steady.';
    },
  ],
  [
    '半速实际为1',
    (d) => {
      d.result.subtitle.samples.find(
        (s) => s.phase === 'subtitleOriginalHalfRate',
      ).value.media.playbackRate = 1;
    },
  ],
  [
    '双速字幕不可见',
    (d) => {
      d.result.subtitle.samples.find(
        (s) => s.phase === 'subtitleOriginalDoubleRate',
      ).value.captions[0].targetVisible = false;
    },
  ],
  [
    '暂停时间前进',
    (d) => {
      d.result.subtitle.pause.after.media.currentTime += 0.01;
    },
  ],
  [
    'PNG关联缺最后场',
    (d) => {
      d.result.captures.pop();
    },
  ],
  [
    'PNG重复路径',
    (d) => {
      d.result.captures[1].file = d.result.captures[0].file;
    },
  ],
  [
    '来源多出任意普通文字也拒绝',
    (d) => {
      d.result.subtitle.sourceSnapshots[0].snapshot.visibleText += ' contamination';
    },
  ],
  [
    '来源按钮内容损坏',
    (d) => {
      d.result.subtitle.sourceSnapshots[1].snapshot.buttons[0].text = 'wrong';
    },
  ],
  [
    '来源文档世代错误',
    (d) => {
      d.result.subtitle.sourceSnapshots[2].snapshot.meta.documentId++;
    },
  ],
  [
    '媒体事件不可信',
    (d) => {
      d.result.subtitle.nativeEvents[3].trusted = false;
    },
  ],
  [
    '媒体事件跳号',
    (d) => {
      d.result.subtitle.nativeEvents[3].sequence++;
    },
  ],
  [
    '控件click不可信',
    (d) => {
      d.result.subtitle.controls[2].trusted = false;
    },
  ],
  [
    'seek未发生',
    (d) => {
      d.result.subtitle.controls[2].after.currentTime = 0.75;
    },
  ],
  [
    '按钮无mouseup',
    (d) => {
      d.result.clicks[2].events = d.result.clicks[2].events.filter((e) => e.type !== 'mouseup');
    },
  ],
  [
    '按钮投递未等前输入',
    (d) => {
      d.result.clicks[3].sends[2].atMs = 0;
    },
  ],
  [
    'grant源表末cue缺失',
    (d) => {
      d.result.subtitleBegins[1].payload.cues.pop();
    },
  ],
  [
    'grant回执服务错误',
    (d) => {
      d.result.subtitleBegins[0].grant.service = 'google';
    },
  ],
  [
    'typed源ID错绑',
    (d) => {
      d.result.typedCalls[0].paragraphs[0].id = 'cue7';
    },
  ],
  [
    'typed正文丢占位符',
    (d) => {
      d.result.typedCalls[1].paragraphs[1].text = 'Do not remove .';
    },
  ],
  [
    'typed用途混入input',
    (d) => {
      d.result.typedCalls[1].inputOperation = {};
    },
  ],
  [
    'typed实际时钟缺失',
    (d) => {
      delete d.result.typedCalls[1].mediaTime;
    },
  ],
  [
    '实际请求没返回成功',
    (d) => {
      d.result.operations.find((o) => o.channel === 'translation-content:translate').ok = false;
    },
  ],
  [
    '未来预取已经过cue',
    (d) => {
      d.result.typedCalls[1].mediaTime = 19;
    },
  ],
  [
    'seek取消回执失败',
    (d) => {
      d.result.subtitleCancels[1].result = false;
    },
  ],
  [
    '导航仍有字幕宿主',
    (d) => {
      d.result.subtitle.cleanup.destination.captions.push({});
    },
  ],
  [
    '导航后仍发新请求',
    (d) => {
      d.result.subtitle.cleanup.after.provider++;
    },
  ],
  [
    '物理槽未settle',
    (d) => {
      d.accounting.providerConcurrent = 1;
    },
  ],
  [
    '真实Provider非零',
    (d) => {
      d.accounting.realProviderCalls = 1;
    },
  ],
  [
    'server正文与typed不同',
    (d) => {
      d.accounting.batches[0].paragraphs[0].text += 'x';
    },
  ],
  [
    '网络注册未知',
    (d) => {
      d.result.networkAdmission.unsupportedRegistrations = 1;
    },
  ],
  [
    '账本退出丢释放',
    (d) => {
      d.accounting.released.pop();
    },
  ],
  [
    '错误数组被省略',
    (d) => {
      delete d.result.pageErrors;
    },
  ],
  [
    '错误采集溢出',
    (d) => {
      d.result.pageErrorsOverflow = true;
    },
  ],
];
for (const [name, mutate] of cases)
  test('证据破坏拒绝：' + name, () => {
    const data = globalThis.structuredClone(original);
    // The synthetic clean control avoids hiding weak checks behind the real retained failure.
    data.result.pageErrors = [];
    mutate(data);
    assert.ok(independentIssues(data).length > 0, name);
  });
