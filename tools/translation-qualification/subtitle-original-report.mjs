// Bounded metadata report for the fixed original-function probe, not product acceptance.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { readPinnedFunctions, patchSubtitleSeamPrototype, sha256 } from './subtitle-original.mjs';

const original = readPinnedFunctions();
const prototype = patchSubtitleSeamPrototype(original);
const logDirectory = path.resolve('log/translation-integration-20261107');
const readLog = (name) => {
  const bytes = fs.readFileSync(path.join(logDirectory, name));
  const text = bytes.toString('utf8');
  const count = (key) => Number(text.match(new RegExp('ℹ ' + key + ' (\\d+)'))?.[1]);
  return {
    file: name,
    sha256: sha256(bytes),
    tests: count('tests'),
    pass: count('pass'),
    fail: count('fail'),
    skipped: count('skipped'),
  };
};
const result = {
  task: 'T42–T45实际固定原函数的窄接点可行性；工具级红绿与接线规格',
  baseline: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  scope: '仅新增subtitle工具；未改产品/文档，未运行完整扩展或native',
  asset: { sha256: original.sha256, bytes: original.bytes, functions: original.identities },
  tools: Object.fromEntries(
    [
      'subtitle-original.mjs',
      'subtitle-original.test.mjs',
      'subtitle-original-report.mjs',
      'subtitle-safe-markup-prototype.mjs',
      'subtitle-safe-markup-prototype.test.mjs',
    ].map((name) => [
      name,
      sha256(fs.readFileSync(path.join('tools/translation-qualification', name))),
    ]),
  ),
  evidence: {
    currentRed: readLog('subtitle-original-red-v4.txt'),
    currentPrototypeGreen: readLog('subtitle-original-green-v4.txt'),
    retained: [
      'subtitle-original-red.txt',
      'subtitle-original-green.txt',
      'subtitle-original-red-v2.txt',
      'subtitle-original-green-v2.txt',
      'subtitle-original-red-v3.txt',
      'subtitle-original-green-v3.txt',
    ],
    firstAttemptToolDefects: [
      '误把default_config.json与已固定default_config.content.json摘要混用，首绿17/18失败原件保留',
      '初始HTML样本无可见文字，原oCe将全标签内容判空而未渲染；v2加入可见SOURCE/TARGET后实际两sink红态成立',
    ],
  },
  legacyFacts: [
    'a4/pdt保留WebVTT两条合法重叠的时间/文本/style；a4不保留cue ID',
    'FSe原地把前cue.end截到后cue.start；不得直接作用不可变源表',
    'lr不解析逗号毫秒；SRT须独立规范化/资格，不冒称WebVTT全支持',
    'pCe改变显示end但复制items；应分离source/display时间',
    'ZSe/KSe仅按text继承translation/state，可跨媒体串内容或保留loading',
    'ma/qg反解码lt/gt，Ndt直接使用HTML sink；源文本与译文均需投影',
    'jdt对英文toLocaleLowerCase，Hdt可能skipWords，qdt可缩尾；dCe输出不能反推无损原cue覆盖',
    '非b的eCe cleanup不立即remove timeupdate；原公共D8可更新subtitleItems',
    '原eCe E的回调、fulfilled后L8与catch L8均可在旧媒体退休后继续改旧cue/输出/UI',
  ],
  preservedByPrototype: [
    'a4/pdt解析及原eCe包含end的时间筛选与合法重叠并显',
    'YSe/Pdt原1/3/5组预取，首活跃cue可提前请求未来8cue',
    'loading/translated重复timeupdate不重复请求',
    '实际dCe按固定原ytAsrConfig本地合句，无会员调用',
  ],
  seams: {
    stableOwner:
      '原wu在Ro挂载时将video:l/videoContainer:r加入props；eCe的e包含该真实video、subtitleItems、ctx、lang、pageUrl等，没有trackId。须在私有注册mount验证真实node和cue数组来源，并给原Ndt每次props重建绑定相同私有mount身份，不能假定任意e天然可信或跨render恒等。',
    register: {
      document: '沿用leaseId/nonce，精确合格用户主文档',
      mediaId: '私有WeakMap按真实video节点/currentSrc epoch分配不透明ID，不采信DOM属性',
      trackId: '私有真实TextTrack或固定取轨操作身份；同URL/同src重新load递增revision，ABA不复用',
      revision: '安全整数，轨道内容变化退休旧session',
      sourceLanguage: '显式或已资格检测，不能用target代替',
      sourceCues: '不可变[{id,start,end,text}]有界表；native cue id仅元数据，authority id私有新建',
      groups:
        '首切片[{id,sourceCueIds:[单ID],text}]严格1:1；ordered time/text tuple与原a4结果完全对应后才挂载',
    },
    transport:
      '仅eCe内三个vz调用改private.translate(e,...原参数)。私有translate捕获operation/media/track/seek generation，按有界group目录发送typed subtitleOperation。main验证id/text完全对应、冻结服务/语言后复用共享capacity；每次回调均以原index的{id:index}提交，不允许Provider控制index/时间。全局vz与Cr不扩权。',
    retirement:
      '回调前、await后L8前、catch L8前、C输出前逐项检查；current(e)布尔只是本工具退休模型，产品须请求捕获令牌与当前媒体/轨道/seek generation一致，防ABA。旧回调不得以error写回；Promise忽略abort时物理槽直到实际settle才释放。',
    subscription:
      'eCe公共D8改private.subscribe(e,k)，仅当前已注册目录可更新；禁止公共CustomEvent输入直接成为字幕事实',
    cleanup:
      'eCe cleanup无条件移除本次owned timeupdate；seeking/seeked/全屏/resize/drag等各自owned资源需完整产品审查，不能只靠下次mount清旧listener',
    cache:
      '替代eCe两处ZSe调用为private.merge(e,old,new)，完整cachekey至少document/media/track/revision/source IDs/text/语言/服务/模型/术语/prompt版本；未知/跨scope不继承state或translation。prototype保守不跨调用缓存，不代表最终性能资格。',
    render:
      'Ndt保留外层DOM、样式、位置、loading和提示，只把两个HTML sink转为私有受控markup。初prototype使用plain text仅证实关闭sink；新safe-markup prototype以线性tokenizer保留b/i/u/ruby/rt，c固定颜色、lang闭合属性，voice/timestamp留私有注解，未知标签转义并列unsupported。30工具测试含实际Ndt与parse5闭合树反例；不是产品格式/时间显示/像素全通过，voice标注、timestamp逐词同步、任意自定义cue class和未知格式仍须实际资格。',
    sourceExclusion:
      '原Ro生成字幕shadow host必须在创建时私有登记source账本，并覆盖后继Preact子树；不得按class/id判断归属',
  },
  prototypeHashes: Object.fromEntries(
    Object.entries(prototype).map(([key, value]) => [key, sha256(value)]),
  ),
  notProven: [
    '原预取在真实媒体上的播放/暂停/seek/速率/全屏与切媒体同步',
    'DOM格式、截图/像素、物理输入、任务页排除与Source/Research/Watch最终消费',
    'JSON3原词→合句完整旁表、真实站点取轨、标准SRT/其它格式',
    '产品typed IPC/main session/共享并发接线与ABA反例',
    '真实翻译服务质量、观看性能及全部T42–T45功能',
  ],
  counts: { network: 0, provider: 0, electron: 0, userProfileRead: false, credentialsRead: false },
};
const destination = path.join(logDirectory, 'subtitle-original-foundation.json');
fs.writeFileSync(destination, JSON.stringify(result, null, 2) + '\n');
process.stdout.write(
  JSON.stringify({
    destination,
    red: result.evidence.currentRed,
    green: result.evidence.currentPrototypeGreen,
    counts: result.counts,
  }) + '\n',
);
