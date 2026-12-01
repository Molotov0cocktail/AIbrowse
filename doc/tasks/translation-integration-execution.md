# 沉浸式翻译保留框架与高级能力增量集成：执行prompt

本文件最初为后续执行prompt，仅编写、审核和交付。用户于2026-11-07明确选择“启用执行稿，从P0/P1开始实施”。
现在按以下合同推进；本次执行差量见§7，当前进度仍只写入 `doc/tasks/progress.md`。

---

你是 AIbrowse 项目的主协调与执行 Agent。请落实“保留沉浸式翻译原框架及方便界面，仅替代免费版不能实现的功能”。
按仓库 AGENTS.md 和 vibe-coding-workflow 接管，完成有界可行性验证、必要实现、回归、独立审核及授权内交付。
不要将任务变成重写整个翻译器，也不要只换一个 API 就声称高级体验完成。

## 1. 目标、依据与授权边界

- 工作区 `D:\AIbrowse`；本prompt编写基线为 `a203047b234ebeb663cdf1aada51df333773ced9`。
  执行时读取实际HEAD、分支、工作区、progress及相关提交，记录新的精确执行baseline；不要checkout回编写基线。
- 正式方案源为 `doc/design/translation-integration.md`，以§3.6最新用户决议为准；§2的T01–T80是功能索引，
  R01–R15是候选替代模块，不是十五套必须重写的任务。历史调查/失败在 `doc/tasks/legacy-repair.md`。
- 用户偏好：真正保留原客户端框架和UI；原免费功能优先复用；新增计算优先在线免费层/BYOK，尽量不部署本地模型。
  英语原文准确度优先，兼顾中日语，其次速度；避免影响观看。已有字幕优先，录播提前处理并按时间轴逐句显示。
- 交付限Windows x64内部开发候选、手动升级；不公开发布、不引入自动更新，不擅自扩大到手机App或其他Stage产品。
- 本prompt启用不意味着已取得第三方修改/分发许可、服务Key或无限费用。使用现有授权，缺少外部条件只阻止依赖它的
  动作，继续合成夹具、宿主适配和其他独立工作；必要产品裁决集中提出，不反复申请常规工程许可。

## 2. 原框架保留是验收目标

优先验证两条路径：

1. 固定官方客户端包＋窄宿主兼容：保留原popup/options/content、浮球、侧栏和业务流程。
2. 必要的受控客户端适配版：保留可用原UI和处理模块，仅改平台、凭据、网络、数据和增量功能接点。

必须区分两者的实际复用范围、资产身份及修改。只保留类似布局但换成自有React界面/分段引擎，属于自研替代，
不能报“原框架保留完成”，也不能在兼容困难时自动采用。局部安全修复/容器适配不等于重写免费功能。

优先保留：原位双语/还原、正文识别与分段、动态页规则、样式、浮球/弹窗/侧栏/设置、快捷键、输入/悬停/划词，
已开放的服务配置、手工术语/高亮/导入导出、基础字幕采集/合句/预取/同步/绘制、可用标准PDF和文件工具入口。
这些是保留优先项，不是所有账号/地区/模式均已证明免费。原有合法账号/订阅入口不伪造状态；自有能力清楚标识来源。

每个T项及必要子项建立结果：`原版保留 / 宿主适配 / 高级替代 / 待权益核验 / 外围不新增`。
记录原版证据、实际账号/模式/版本、保留资产、拟改接口、缺口原因、验收和状态。不能把“未标Pro”当免费证明，
也不能把“代码/按钮存在”当服务已可用。复合项拆开，比如基础合句与会员增强、手工术语与自动提取。
凡提出独立实现，必须指出具体原免费能力无法满足之处；不能因为线上引擎不在ZIP里就重写全部文档应用。

## 3. 已有证据与不可推导的结论

- 固定审查包：1.34.4，`log/translation-feasibility-20261107/chrome-immersive-translate-1.34.4.zip`，
  SHA256 `939ab79a01c136c12426eba29fcfd93149bc0bbfad79280554a7e5bd4e25c604`。
  `full-static-final/inventory.json`登记125条目/90文件/66文本/0source map，已读静态文本，不是兼容或运行安全证明。
- Electron当前基线43.8.4；历史43.7.7探针只指示tabs.create/windows/contextMenus等风险，不能据此宣布新版本通过或失败。
- 官方当前仓库声明现版非开源；正常使用、拟修改、内置分发分别核验适用依据。公开ZIP不自动给修改/分发许可，
  未知也不直接解释成禁止。优先查用户已有资源与正式说明；官方浏览器合作仅是候选，不自行发邮件。
  JS SDK面向自有网站、需联系取得，不能当已拿到的原设置页/字幕/文件全功能SDK。
- Read Frog仅局部许可闭包候选，其layout-engine@0.8.0是专有依赖；不能用GPL根仓库覆盖，不能改为整套fork。
- 原基础字幕本地合句与 `requestServerMerge` 会员增强不同；仅缺失增强走自有分组/翻译。原手工术语与T20自动提取不同。
- 原BYOK路径存在，优先保留配置流程；BYOK不等于获得官方Pro算力/云接口。原PDF ZIP主要是线上工具入口/桥接。
- 旧whisper.cpp筛选仅8条94.76秒；small Q5两线程约483MiB/9.14%CPU，仍有专名错误，观看共存未测。
  不据此默认部署STT或宣称准确度/观看通过，不重跑无变化的旧测量来凑证据。

## 4. 先完成兼容与边界验证，再接高级服务

### P0：接管、身份与差量表

读取必要设计/实际代码，保护未知修改；核验固定包和证据存在及摘要。缺文件则按固定来源恢复并验摘要，不换版本逃避失败。
形成80项保留/适配/替代矩阵与最小接口清单，记录原包/适配包及许可依据。常规本机使用与拟修改/随包分发分别处置，
未闭合的分发条件不能阻止不依赖它的合成探针，但不可先将原包或改包塞入Git/发行包。

### P1：43.8.4合成宿主探针与任务隔离

在全新临时profile、受控本地页面、外网拒绝条件下验证必要API；工具源码放 `tools/`，原件放gitignored `log/`。
初轮单场≤180秒、单实例；同一失败假设连续两轮无新证据即换路。不执行第三方脚本来代替先验证宿主能力。

原manifest是全站/all_frames/document_start注入；同Session内taskOwned不是平台隔离。先证明：

- 普通用户页、Research页、Watch页在同Session、相同URL并存时，只有精确合格用户文档可运行客户端。
- 排除内容注入还不够；后台Tab枚举/消息、webRequest、动态注入、iframe/about:blank、导航与关闭竞态都须受限。
- 不通过仅URL黑名单、内容脚本早退或独立登录插件区代替任务边界；共享登录语义保持。
- 普通页翻译节点不会被可信采集当原文Evidence；记录网站状态间接影响，不能宣称零间接影响。

若无法约束原包Session级观察，优先调整装载为受控适配版并说明相同界面/功能如何保留；不能放松任务页安全门。

### P2：原UI与免费基础流程闭环

资源使用路径明确后，在受控页面和确定性翻译替身上验证原客户端；替身只证明接口，不冒充真实翻译效果。
保留原浮球、popup、侧栏、设置及对应导航，完成双语→还原、选区/输入、SPA、取消、原设置重启保持。
活动Tab查询与命令必须对应AIbrowse精确用户Tab，不能把任意webContents视为活动网页。
只补必要的开页/菜单/侧栏容器、后台容器、下载/截图等类型化能力，不建立全Chrome API通用兼容层。

### P3：凭据、存储与网络哨兵

在任何真实Key或页面正文进入前，用非真实哨兵数据验证：

- Key只在主进程DPAPI存储和请求执行处消费；原options/popup/content只得hasKey和非敏感配置。
  原UI若依赖读回Key，局部改输入/状态组件，不牺牲凭据红线维持像素完全不变。
- 导入导出、同步、缓存、日志、网页、Worker均不得出现Key；原设置/术语交互保留，底层按安全要求适配。
- 原遥测、远端配置、后台请求、账号同步和正文缓存逐条资格；无默认新增正文持久化、云同步或远程可执行代码。
- 模型/网页不获得shell、任意JS、HTTP代理、IPC、文件、SQL；主进程固定脚本/类型化Adapter不变成通用能力。
- 自定义Provider配置由受信用户设置；服务目标、协议、重定向、大小、并发、费用、取消和远端清理有界。
- 停用/导航/关闭/退出后旧消息、任务、结果不可继续作用；外部已受理调用不伪称已撤销费用。

原PDF桥接的通配postMessage不能照搬；精确校验origin/frame/任务token及文档世代。新能力经BrowserController/窄宿主服务，
不把应用preload塞入远程页，不扩展现有AI工具数，不改Research/Watch的既有产品承诺。

### P4：真实免费能力资格与回归基线

选择明确服务/账号/语种/模式，以小而有真值的样本测原免费路径；事前记录用途、请求/费用预算、数据政策和停止条件。
免费公平使用/429/额度均如实报告；配置Key不等于全部高级能力免费。真实Provider长期授权按现有规则使用，
凭据缺失写“凭据不可用”，不写成用户未授权；涉及新增计费/数据政策的选择按实际缺口集中确定。
得到哪些原能力已经满足、哪些仅宿主适配、哪些确实缺失的证据后，才展开相应高级替代。保留失败和基线输出。

### P5：高级能力按实际缺口逐项闭环

以下是允许选用的增量目录，不要求重写相邻免费功能：

| 缺口                        | 优先技术路径                                                         | 原框架复用与验收                                                                  |
| --------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| T17上下文、T20自动术语      | 用户LLM BYOK；有界上下文/术语提议、稳定段ID、确定性完整性与冲突校验  | 接回原分段/译文/手工术语界面；文章提议不自动变永久词条，同模型裸API对照           |
| T45会员增强合句             | 确定性规范化/分组，必要时用户模型建议分组                            | 原基础合句/预取/时间轴/绘制保留；源cue覆盖及合法重叠校验，模型不改时间戳          |
| T46无字幕录播               | 先取可处理音轨，再比较Groq large-v3；turbo/Azure Fast及Batch分别备选 | 转写结果接原字幕流水线；英语WER、中日CER、专名/数字、时延与seek同步分开验         |
| T36圈选                     | 窄截图/裁剪＋在线视觉/OCR                                            | 原入口可用则接入；否则同一工作流增量入口明确自有来源，验证坐标/仅选区上传         |
| T52–T54高级图像/漫画        | Azure Document Intelligence/整链图片API对照；需要时云修复＋排版      | 保留图片入口/队列/恢复；分别验OCR、阅读顺序、框、背景与排版，不以旁注冒充无痕成图 |
| T56及实际缺失文档输出       | 保留标准免费工具；缺口评DeepL文档、Azure批量、必要PDF.js/结构处理    | 文本/扫描/混合PDF逐页完整；原译双语文件与译文文件分别验，复杂DOCX/EPUB回开        |
| 实际缺失的历史/其他已列能力 | 依原R路线按最小差量选型                                              | 优先本地术语版本/恢复；不复制官方会员云历史、配额、奖励或账号权限                 |

新增能力使用独立服务状态，不改isPro、伪造账号/Token/额度或透用未授权官方后台。只使用已确认可接入点；
若没有安全可维护接点，记录原因并提出局部入口适配，不能偷换成已获原会员能力。

R06先验音轨来源：导入、可处理的非DRM媒体/分段流、合格站点提取器。YouTube官方字幕download不是任意视频接口；
timedtext是需维护的站点适配。yt-dlp不是已资格主依赖，EJS/runtime/后处理/许可另验。系统或定向播放流捕获只能处理
已播放内容，不能假装提前读取全片。直播/会议实时路径不自动扩大本次录播范围。

保留免费图片OCR入口但不自动下载权重；原免费OCR确实依赖本地模型，首次相关任务前明确选择“保留原按需本地OCR”
或“在线OCR及其外发”。不能静默删免费功能，也不能静默上传截图。默认不加入Whisper/Paddle/Kokoro等推理部署。

文档必须保留已知边界：Azure PDF走批量/Blob、F0文字额度不覆盖；混合PDF可能漏扫描区；DeepL译文文件不等于双语文件；
图片preview接口不当成熟默认；BabelDOC默认有ONNX布局模型；python-docx简单替换paragraph.text会损失格式。
模板/占位符/公式/数字/结构ID只能确定性保护；LLM润色不能掩盖OCR/ASR原文错误。

## 5. 集成验收、失败换路与交付

- 同一固定原版在受控条件的输出/交互作为免费回归基线；验证保留资产、适配差量、UI操作与实际行为，不能只看截图相似。
- 保留项至少覆盖设置/浮球/侧栏、网页还原、动态DOM、输入IME、字幕播放/暂停/seek/倍速/全屏/切视频、图片恢复、
  标准文档入口。逐项处理不支持模式；高级服务失败不能破坏免费功能。
- 关键反例：同URL任务页隔离、文档/媒体过期、错误frame、恶意消息/输出、Key/导出/日志泄漏、配置损坏/并发、
  超额/429/断线/取消、远端清理未知、畸形字幕/归档/文档、缺段/漏页/公式改写。
- 质量先于速度。固定有人工真值的代表集后测原文准确度、漏句/幻觉、专名/数字、译文与术语；不能拿上游不可比WER排榜。
  再做同视频/分辨率/硬解条件的观看基线与翻译对照，测掉帧、停顿、积压、CPU/RAM/包体；此前未测观看保持NOT RUN。
  数值门、样本、预算、oracle在执行前冻结；产品容忍度不明时集中裁决，不降低阈值迁就失败。
- 纯工程适配可自主调整并同步设计；若需要整套重写、独立登录区、扩大权限、改变留存/外发或接受有损成品，
  先给具体约束、可行替代和影响，请用户裁决。无新证据不超过两轮重复同一失败假设，不无界补兼容API。
- 按风险运行聚焦typecheck/lint/test/build和真实Electron冒烟；关键安全/持久化/并发与最终集成需新独立上下文审核。
  不用替身、服务端成功状态、菜单存在或静态资料代替真实体验。保留失败与NOT RUN，不因部分完成关闭全部功能。
- 完成报告给出80项最终映射、原资产身份/适配diff、实际API与额度、准确度/性能/界面证据、未完成项和风险。
  未通过的高级能力明确未交付，不能用“基础API可用”冒充全部高级目标。
- 必要审核PASS后同步正式设计/任务/progress、提交并正常双远程推送；遵守GitHub代理规则，不强推、不夹带其他工作。
  仅在产品及包的适用验收通过后更新output，按当前打包/手动升级规则交付，不发布公共Release。

## 6. 开始执行时的最小动作

先做P0与不依赖外部条件的P1，给出原包/受控适配版的具体保留路径和首个可验证切片。
首批站点/格式、双语文件目标、费用与数据外发参数仍缺时集中列出，并继续不依赖答案的工作。
不要先写另一套翻译UI/引擎，不重新漫无边际调研所有模型，也不要仅交计划后停在已授权可执行工作之前。

## 7. P0/P1执行差量合同（2026-11-07）

- BASELINE：`68563e0751e46f8d6e12569ada139759a7fed39b`，main，接管干净。用户本轮明确启用执行稿，
  覆盖历史“仅制作prompt后停止”；固定原包及产品不变量不变。不回退到prompt编写基线。
- GOAL：核验固定包身份，建立80项逐项初始映射；用43.8.4真实Electron证明原生Session扩展是否越过任务页边界，
  以及精确用户WebContents装载的宿主可行性，形成原包/受控适配版的下一切片。
- SCOPE：`tools/translation-qualification/`受控合成探针及反例；正式设计附件
  `doc/design/translation-capability-matrix.md`；既有任务、设计与progress。此切片不装载第三方客户端、
  不改产品路径、不访问用户profile、不调用Provider、不下载模型、不修改output。
- 原包/静态清单只读核验；正常本机使用、拟修改、内置分发分别查依据。许可未知不影响自有夹具；
  未闭合前不复制原客户端到受控源码或发行包。新的独立审核覆盖采集器、判定器及结论适用范围。
- P1第一轮：单实例、新profile/Session、相同本机URL的普通/Research/Watch三个WebContentsView；
  合成MV3扩展复现全站/all_frames/document_start与后台消息，观察tabs/scripting/webRequest等实际API。
  第二阶段卸载该扩展、重建页面，仅普通用户页使用自有固定隔离脚本，验证主文档准入和任务/子帧排除。
  该对照只证明装载机制，不冒充原客户端兼容、其后台适配或完整P1通过。
- 预算：单场180秒触发终止、单实例；每场本机HTTP请求≤60，外部HTTP(S)/WS(S)拒绝，Provider调用0；
  不重跑43.7.7旧探针。同假设连续两轮无新证据换路，失败原件保留在gitignored
  `log/translation-integration-20261107/`。第二轮仅因具体采集缺陷或新假设启动，记录差量目的。
- ORACLE：三个页面URL与Session相同、主进程身份不同；原生扩展若在任务页运行/接收其消息即证伪直接装载路线。
  API的typeof与行为结果分开。受控装载必须用户主文档正控成立、任务页/iframe/about:blank无脚本/桥，
  同Session Cookie共享及准入登记的导航/直接关闭撤销；恶意旧文档/关闭sender重放与并发反例仍属完整P1后续门。
  缺观测为NOT RUN/不足，不作PASS，不将登记撤销单独当消息重放安全证明。
- 完成条件：原始结果、版本/源码摘要/进程退出与判定闭合；80项不漏号；精确列出未通过的完整集成门，
  新独立审核后提交与正常双远程同步。外部权利/产品参数仅阻止依赖动作，仍推进独立工程证据。

### 首轮失败与第二轮诊断差量

- 首轮`host-6008b620-afb0-4a5a-958b-06a914805479`退出1、forced=true、INCOMPLETE；没有result.json，
  本机请求计数unknown，不能记0。180秒触发终止后的系统进程清理耗时另列，不宣称墙钟严格≤180秒。
- 新独立Reviewer发现缺字段/错误Cookie/缺URL的判定缺口，以及导航后关闭不能证明直接关闭撤销。
  `evaluate-red.log`保留4PASS/1FAIL，修后`evaluate-green.log`为5PASS；不把旧误判抹去。
- 第二轮只验证新诊断假设：保存分步证据、每个关键异步步骤10秒期限、清理前落盘并保留WebContents引用
  （销毁后的WebContentsView getter不能作为清理句柄）。这些是采集器修复，首轮卡住的历史原因仍unknown。
  第二轮仍单实例、180秒触发终止、≤60本机请求、0Provider；累计请求为unknown＋后续实测值，不重置首轮。
- 第二轮`host-6ec65421-50dc-4d21-af86-d9989146ac22`正常退出且保存8次本机请求；原生三个同URL页面
  及每页两个子帧均注入，后台收到9条消息，tabs.query枚举任务页。受控阶段用户正控未运行，整体INCOMPLETE。
  第三轮仅修自有preload的DOM就绪时机并增加准入诊断；不降低用户正控/任务排除门，也不改变固定平台版本。
- 第三轮`host-81344b0a-f29f-4d5a-acb7-2c2c1219c777`用户正控/任务及子帧排除/Cookie共享成立，14次
  本机请求；直接关闭反例暴露destroyed回调再次访问view.webContents.id的具体异常，整体仍INCOMPLETE。
  第四轮缓存注册时ID修复该清理缺陷；新增自有第二loopback端口拒绝哨兵（不触真实外部服务器），验证origin门
  拒绝且接收端0命中。仍≤60本机请求/单实例/180秒触发终止；累计请求为首轮unknown＋8＋14＋后续实测。
- 第四轮`host-d8d80281-f334-4cde-92fe-9db2db64bcdf`退出0、正常willQuit、无强杀，14次本机请求、
  1次拒绝哨兵（接收端0命中）；判定COMPLETE、直接原生路线REJECTED_TASK_INJECTION、受控装载
  PASS_SYNTHETIC_LOADING_ONLY。累计已知本机请求36＋首轮unknown，实际外部HTTP/Provider调用0；
  未用已知36冒充全部请求总量。原件包含源码/编译产物、版本、结果、日志和退出摘要。
- 初次静态检查曾有TS5112（显式文件需--ignoreConfig）、prefer-const和导航事件参数类型错误，已修；
  最终单文件strict typecheck、目标lint及判定器5项均通过。未改产品源码，未运行产品全量/build/真实服务。
- 新独立Reviewer对P0静态矩阵＋P1合成装载切片PASS：ZIP/66文本、80项原文、三源码摘要恒等；
  内存重建probe.cjs与执行原件逐字节相同（SHA256 `91af5ff6da6ef1914db6f2dfc3281288723cc5b67dcd875b57e791ee02b085e9`）。
  13个独立缺观测/伪证据反例全拒绝，自带5项、`tsc --noEmit -p tsconfig.node.json --composite false`、目标
  lint/格式/diff通过；无需重复Electron运行。审核记录为本轮log的`independent-review.json`，actual模型未回显。

### 当前路线与下一切片

- P0静态身份/80项初始映射已形成；资源权利三分，用户已有Edge/Chrome安装不等于已确认本机修改/内置分发依据。
- P1仅完成宿主装载机制切片：原生扩展越过任务所有权；自有固定隔离脚本精确装载能保持同Session登录语义。
  完整P1仍开放：原后台/动态注入/请求观察适配、恶意旧消息与并发竞态、翻译节点可信采集排除均未交付。
- 因直接原生装载路线被反例否决，下一条保留原框架的候选为**受控客户端适配版**，不能把原包直接装入生产Session。
  原popup/options/content/基础字幕资产保持，只有平台接点进入H1–H9窄接口；不得以合成夹具冒充原UI完成。
- 首个后继原客户端切片：在适用资源依据明确后，使用隔离本机页面和确定性翻译替身，复用原popup/options及
  content完成设置打开→精确用户Tab双语→还原→重启非敏感设置保持。并与真实PageReader检验译文排除，
  在任何真实页面/Key前通过P3。原客户端需修改的接点、适配diff与原资产摘要必须可审计。
- 上述资源阻塞为前轮结论；用户后续明确个人本机用途后，按§8继续原资产副本适配，分发条件不再阻止本机验证。
  不宣称全部P0/P1或整体集成完成，不启动付费调用/模型部署，也不转成自研整套UI。

## 8. 已安装客户端本机复用（最新执行合同）

- 用户明确：仅本人本机使用、不公开分发，直接复用已安装插件并保留原UI继续适配。此授权覆盖前轮将
  修改/内置分发依据统一作为本机验证前置门的做法；不据个人用途声明第三方再分发许可已取得。
- BASELINE：`605bfe04c360485b0e638029dcebdbb39a804a9d`，main，接管干净。Chrome/Edge目标插件manifest
  均为1.34.4；优先Chrome已安装程序资源，仅只读该扩展版本目录，不读取浏览器配置、Cookie、账号或存储。
- GOAL：原资产身份→全新隔离profile中原popup/options真实渲染→最小窄宿主适配→用户页双语/还原。
  原生全站扩展不能装入生产共享Session；可以在无任务/真实数据的实验Session检查未改原UI的兼容缺口，
  该实验Session不作为产品独立登录区。后续受控装载维持此前同Session精确用户Tab隔离目标。
- SCOPE：`tools/translation-qualification/`采集/判定/适配工具及必要正式设计；原程序/本机适配副本/日志/
  截图仅放gitignored本轮log。安全宿主实现先按最小闭环设计并有反例；不改原Edge/Chrome安装或现有output。
- 资产：仅复制固定inventory已列程序文件，路径穿越/链接拒绝，版本/大小/逐文件摘要核对；manifest商店包装
  差异独立记录，JS/CSS/HTML不一致不得静默当同一原版。不复制浏览器Extension State/Local Extension Settings。
- 首场原UI实验：43.8.4、全新随机profile、单实例、180秒触发终止；仅程序本地资源与自有loopback允许，
  外部HTTP(S)/WS(S)拒绝；Provider/真实用户数据0。只检查原popup/options可见DOM/按钮/设置与错误分类，
  capturePage作辅助证据，不用截图相似代替功能。无页面正文/Key进入第三方代码。
- 记录原资产/适配差量/源码摘要、原始失败、请求计数及退出；同假设两轮无新证据换路，不无界补Chrome API。
  原包路线已否决的任务隔离不重跑，后续针对实际窄适配缺口验证。任务页/旧消息/可信采集门不降低。
- 验收按切片区分原UI真实运行、合成翻译接口、真实免费服务/质量；原UI局部通过不关闭P1/P2整体。
  新安全/持久化接点独立审核；受控工具/文档可正常提交双远程，第三方原资产与改包不上传。
- 安装资产首次资格发现：虽同为1.34.4，Chrome安装资源只有54/90文件与公开ZIP字节相同；固定包校验正确拒绝。
  初见差异包括JS构建时间、商店JSON包装及图标，不把版本号当字节身份。按用户明确的已安装资源优先，
  为安装候选建立独立90文件清单（本轮log的installed-chrome-inventory.json，摘要
  `2322baf68871670533991f09c5697ffd72d0818b7191ea95e218ff6e3ebbafb1`），复制前再验全部摘要。
  公开ZIP和首次失败保留；安装候选不冒充原审查ZIP，静态接点差量另核。该更换是来源契约修订，不改变版本或绕过功能失败。
- 安装版差量独立核对：9个JS各且仅构建时间和INSTALL_FROM两处字节不同；21个语言JSON深等；manifest只新增
  商店update_url；5图标真实像素不同。安装渠道可能参与条件/统计，不能宣称全运行行为与ZIP等价。
- 原UI第一场`local-ui-c90e4dec-63fb-4fe4-9ffa-b5e474555085`正常退出并取得三页DOM/截图；三页均空白，
  共同真实错误为storage.sync不可用。采集completed不等于UI通过，该Session HTTP(S)/WS(S)拦截器观测尝试0；
  未配置Provider调用，旧externalAllowed常量不作为全进程网络测量证据。
- 第二场验证窄存储接点：仅原副本manifest背景入口及三份HTML装入自有诊断脚本，原JS/分段/界面模块字节不改；
  sync映射独立本机namespace并保留本地变更语义，明确不实现云同步。不读真实设置，不向该诊断映射输入真实Key。
  原生扩展仍仅在无任务/真实数据的实验Session，用于定位原UI依赖；绝不作为生产任务隔离方案。
- 第二场`local-ui-8fd98ff0-b185-4e0d-8833-0b68145213b4`原popup已有真实控件、side-panel已有翻译文本界面，
  但onChanged只读getter赋值导致适配脚本/SW报错，options停在加载中，不能当原UI闭环通过。拦截器拒绝3次。
  第三场修只读事件接点；原第三方JS仍不改。采集原先40字符判据会误拒短文案侧栏、提前截取设置菜单壳，
  改为每页原语义文案＋实际控制＋设置加载结束的判据，保留原false结果，不降低产品质量门。
  加入.invalid固定请求拒绝哨兵，以实测拦截/Promise拒绝证明门生效，移除externalAllowed常量。
- 第三场`local-ui-d01c42ad-d7ee-4d58-ad47-85f4ab116024`三原UI语义控件就绪，正常退出；23次拦截拒绝含
  1次.invalid哨兵（请求Promise拒绝且gate计数+1），远端动态语言刷新失败如实保留，未伪造联网成功。
  DOM已更新但隐藏窗口capturePage取到旧合成帧，旧PNG保留，不能当最终可见渲染证明。
- 第四场为新增交互与绘制验证：仅改变采集器为离屏paint/invalidate同步取帧，不改原UI代码/布局；
  在全新合成profile的原设置页选择“仅译文”，重新加载原设置页核验保持。此项不冒充跨进程重启/云同步通过。
  仍单实例180秒触发终止、外网拒绝尝试≤100、不调用Provider；前轮失败与拦截计数不重置。
- 第四场`local-ui-b94a4c7a-ab22-4b5b-9c31-618ed9ea43a0`三UI DOM就绪，原控件选择“仅译文”并重新加载后
  保持，正常退出/28次拒绝；首paint仍早于就绪DOM的合成帧，PNG不充当最终绘制证据。第五场增加固定500ms
  绘制稳定时间后取一帧（不筛图），仍失败即保留绘制unknown停止该图路线；同时将哨兵计数绑定精确URL，
  防止背景并发拒绝污染计数。功能判据/原客户端不改，不重置旧图与调用记录。
- 第五场`local-ui-0670a71f-6b66-46e0-8262-5ed7765746f1`三UI DOM和真实绘制均成立，原设置选择/重载保持
  true，正常退出；43次拒绝含精确URL哨兵1。五场累计97次拒绝尝试，不表示发出了97次外网请求；动态语言
  刷新被拒绝的真实错误保留，未配置Provider。此局部闭环不包含用户页翻译、重启、云同步或生产任务隔离。
- 工具反例：已绑定manifest被篡改的旧4PASS/1FAIL、祖先junction旧6PASS/2FAIL原件分别为本轮log的
  local-copy-red.log/local-copy-links-red.log；当前复制8、结果判定4、sync适配9项通过（共21项）。
  事件getter只读错误有真实第二场及独立合成红态，修后适配预检/失败回滚，原事件对象身份保持。
- 最终新独立Reviewer PASS仅本机原UI及单进程设置reload：独立21/21离线测试；90原资产、20原JS、6处适配、
  92副本文件及5源码/编译产物字节闭合，三PNG目视通过。options截图是操作前状态，设置选择/reload真值来自
  同源码绑定探针result，不用截图代替行为。审核摘要为本轮log的installed-ui-review.json；实际模型未回显不可验证。
  无产品src/output变更，无第三方资产入Git；后继固定用户Tab/原content双语还原及生产安全装载继续按原合同。

## 9. 原content双语/还原与安全宿主推进

- 用户要求自行推进，不等待逐项确认。BASELINE：`6ba6a3660157326875fa7a635e5104124c7697d4`，main，干净。
  复用§8原UI及资源资格，不重跑未受影响原UI矩阵；个人本机、未分发、原安装只读的边界不变。
- 首切片：原1.34.4 content分段模块处理3段具有固定中文真值的合成英文；通过原配置/原服务接口接确定性
  loopback替身，验证原文保持、译文数量/对应及还原后零译文。消息ACK不作为恢复完成证据。
- 源码仅受控`tools/translation-qualification/content-*`与`run-content-*`；原安装程序/临时适配副本/截图/
  原始运行输出只在本轮gitignored log，禁止把第三方完整代码复制入Git。不改isPro/账号/额度。
- 使用新profile、单实例且复用host-probe.lock；精确loopback origin/path/method允许，外部请求一律拒绝，
  真实Provider0、真实Key0、用户页面数据0；每场180秒触发终止，loopback请求≤60、翻译替身调用≤12，
  同一失败假设最多两轮无新增证据即换路；记录每场预算和累计，保留以前unknown/失败和97拒绝账本。
- 原生扩展仍只用于无任务/真实数据的诊断Session，不作为生产隔离方案；原popup若需活动页接点，只做
  冻结userTab ID的窄诊断绑定，不扩展全Chrome兼容层。完整生产宿主须无Session级扩展观察和精确文档准入。
- 并行只读调查实际BrowserController/TabManager/PageReader与已资格用户脚本的复用边界，形成受控原模块
  装载、旧消息/导航关闭撤销、任务页排除和译文Evidence排除的最小正式接口；安全实现需反例与新独审。
- 当前完成条件是可复现原content双语/还原证据及下一安全宿主接点明确，不将替身通过称真实翻译质量通过；
  本切片审核/提交后继续已授权下一步，不以文档或提交边界要求用户确认。
- 原custom1已核实际POST `{text_list,source_lang,target_lang}`→`{translations:[{text}]}`；两场
  `content-0ed59007-f802-4df8-974c-06a941f0e409`及`content-85fcf1e6-8c3b-4a84-b92d-94c3a4954ef5`
  三段逐一译文真值成立，原文保留，还原后译文节点0且原文不变。两场总loopback8、替身翻译6、拒绝132含哨兵2；
  原20JS未改，真实Provider0。首场后补显式12次替身预算，第二场绑定最终采集代码，不删除首场。
- 独审发现truthy标志/缺计数/伪数组可误判；`content-review-red.log`5PASS/3FAIL，修后8/8及两场离线重判
  通过，`content-review-replay.json`绑定修后判定器与原件。采集器/runner和旧原件不改，不为判定修复再跑Electron。
- 新设计§4.1规定生产文档租约、nonce、闭合服务/消息、原文节点账本与子帧后继资格；当前诊断不覆盖它们。
- 独立Reviewer最终PASS限定上述原content合成双语/还原；独立8项及44个额外反例、90原资产/20原JS/92副本/
  采集源码与编译身份闭合。摘要为本轮log的content-roundtrip-review.json；生产安全和真实质量不在此PASS范围。

## 10. 生产宿主连续实施合同

- P4 免费端点首次真实资格准备：只执行当前主进程 free-service-adapter，不执行第三方原包代码；
  固定自有英文三段（Ada、17、博物馆开放时间与占位符）到 zh-CN。Google/Bing 各最多1次真实POST，
  每项30秒、总90秒、总2请求；无用户数据/用户Key/付费fallback/自动retry。Google公开协议常量仅从
  固定SHA原程序唯一静态锚点取得，不打印或入Git。工具默认prepare-only；需主协调单独执行指令后
  才以 --execute 启动受控Node子进程。代理如需使用，仅先检查本机7890后对该子进程设置环境代理及
  Node24 --use-env-proxy，不修改全局环境；无路由记录实失败，不无限换端点。原件存log/free-live-UUID，
  包括预算、实际编译源字节摘要、原资产SHA、每服务请求数/耗时/固定错误分类/合成译文。协议判定
  要求2服务逐段ID/数量闭合、无强杀和源码稳定；最终语义由主协调检查，状态200或协议通过不等于总通过。
  首次执行原件 `log/free-live-e3d1e268-346b-4143-b339-155079c370a7`：经本机7890代理，
  Google/Bing 各1次、累计2次真实POST，分别1237ms/604ms、HTTP200且三段协议闭合；退出0、未强杀、
  源码稳定，零用户数据/用户Key/付费回退/重试。两者均保留Ada对应专名“艾达”、数字17及`{0}`；
  Bing三句语义准确，Google前两句准确，第三句“请保留窗口旁边的 {0}。”相对“将…留在窗边”有措辞与
  关系表达偏移，不将其写成通用质量通过。Bing按原协议映射使用zh-Hans，Google使用zh-CN。
  判定器保留`overallPassed:false/semanticReview:required`，本证据只支持本机路由下固定端点与合成短文本
  请求可用，最终语义结论由主协调核对；不代替原UI→原分段→主adapter→最终DOM的真实服务整链资格。

- P2 当前增量：在既有原 UI 与原内容流程中加入 google/bing/aibrowse-model 闭合服务选择，settings
  v1 七字段读迁移不落盘/不改变 revision，下一 CAS 写 v2；旧用户维持模型服务，新 initial 默认 Google。
  Executor 写 settings/client facade/UI facade/free-service-adapter 及测试，主协调负责 resolveAdapter/feature/index。
  主 adapter 只收有界文本 batch；固定原 Google/Bing 请求由 facade 解码且主进程重建，禁止通用 HTTP 代理、
  Key 读回或会员伪造。Google 协议常量仅从固定 SHA 原程序唯一静态接点取得，不复制到 Git。
  此轮仅离线红绿/typecheck/lint，不运行 Electron 或真实服务；保留缺失常量、服务不可用和所有失败。
  若必须开放任意网络、改变默认免费协议或把 Key 带入内容，则停止该实现并重新定方案。

- 用户要求“继续，完成再停下来”；BASELINE `6698616c90022a791535ecc92af710a3fa5b4ea6`，main，接管干净。
  不以单个探针、审核或提交作为停止点；依次完成生产边界、原客户端接入、适用真实验证和交付。
- 复用§8/§9未受影响资产、原UI、原content证据；实际生产装载仍需新证据。任务目标及非目标沿用§1–§5，
  原浏览器安装只读、共享登录、任务隔离、原框架保留、无会员伪造及Key只留主进程不变。
- 并行范围：Controller文档身份与撤销、独立TranslationDocumentLease；原content受控模块装载；可信原文
  节点账本及当前投影；主进程闭合文本批次路由。写者按文件分隔，原第三方资产只在gitignored log。
- 路由仅接已由受信UI冻结的用户文档与服务，内容侧不能自授租约或改变端点。每批最多32段、总65536字符，
  单段8192字符；每文档最多512批/1048576字符，全局8个及单文档4个未结束Provider操作，单次30秒。
  这些是初始工程预算，超额返回明确受控错误，不截断正文、不自动另开租约重试；依实际页面证据修订。
  每批requestId不可重用，成功输出逐段ID必须闭合；取消/超时/撤销后晚结果丢弃，异常不回显正文或Provider错误。
- 原模块可行性每轮单实例180秒、本机请求≤100；原文投影每轮180秒、≤60请求。二者使用互斥锁串行运行，
  合成正文/替身服务、外部请求拒绝、真实Provider0；同假设连续两轮无新证据换路，保留所有失败和累计账本。
- 验证先运行聚焦生命周期/schema/并发/旧消息/投影反例，再做真实Electron同Session用户/任务页对照。
  跨模块接入后完成typecheck/lint/build及受影响回归；新安全/并发/原文Evidence边界由独立Reviewer审核。
  完整原UI、真实免费能力、设置跨进程和高级能力仍各按§2–§5验收，不能用本模块测试关闭整体目标。
- 若原模块无法在既有安全承诺内装载，先根据具体平台反例修订内部接点；不得降低任务隔离、开通任意网络、
  默许译文成为Evidence或偷换自研UI。确实涉及产品承诺取舍时才集中请求裁决，继续其余独立工作。
- 独审发现64 nonce历史耗尽与同lease重新grant可复活旧消息，已分别改为10秒单次challenge、lease服务绑定
  一次性；文档预算按原生WC+跨文档generation保持。独立复审限定PASS见host-boundary-review-repaired.json，
  48项复跑及跨授权/容量独立反例成立。初审、runtime重授权红态及原文混合替换红态均保留。
- 原文混合双语→经典替换曾把生成译文拼回原文；统一递归账本后真实24项及独立复验通过，仍仅内核资格。
  原包全部写入hook、PageReader实际应用、bootstrap/preload与受控原框架接线继续实施，不能复用内核PASS关闭它们。
- 组合生产模块已在 `integrated-d0ce2728-0d44-4f58-8e6a-8d1ab7b28519` 完成15项有限合成检查；实际
  loopback3、类型化替身3（恶意HTML1）、哨兵0，正常退出。它使用真实宿主模块但非普通产品入口，rich
  classic当时仍整页L2，不能关闭P1。随后经典结构映射门升级为必须完整原文和真实链接，旧失败不覆盖。
- 独审另发现稀疏节点路径与同world反射伪造投影，已红→绿修复；限定复审记录
  `host-boundary-integration-review.json`，不涵盖后续结构账本。原popup公开style及未取消dispatch红态
  在 `host-client-popup-counterexample.json`、`host-client-dispose-counterexample.json`；前者在真实
  消费接点净化，后者dispose清pending并拒绝晚reply，普通队列取消不误取消发起它的控制命令。
- 原UI新host前两场39个本机scheme资产请求、保存/目标命令失败原件保留；修复协议、CAS和Session复用后，
  第九场`ui-host-dc551f4d-8ae3-4148-b596-39dbefb3dc4b`11/11通过，原控件保存/reopen、翻译按钮冻结目标、
  设置齿轮另开同目标options、关闭兄弟窗口后资源保持、五绑定释放成立。累计九场302本机资源请求、0Provider；
  正常退出/源绑定，不表示字幕/图片/原Key组件或全部设置子路由已可用。
- 主入口候选已接工具栏翻译按钮、固定零payload IPC、LocalTranslationFeature和懒加载Coordinator；仅实际
  翻译操作解析既有主进程DPAPI Provider，不读真实扩展profile。原命令返回值实际为`{ok:true,data}`，已严格
  解包；revision切换并发覆盖新实例有红→绿反例，九项Coordinator测试通过。普通构建和入口聚焦检查通过，
  仍须实际普通app链路，不把独立模块探针冒充BrowserController/main index完整接线。
- 设置遗留`.lock`故障已有真实退出红态及单测红态。工程改为应用原生单实例锁持有者内的同步CAS/原子替换，
  同进程多个Store不会并发进入同步写入，其他应用进程必须先在启动锁处退出；不承诺裸Store多进程API。
  保持路径/身份/revision检查及损坏拒绝，旧临时/锁原件保留。真实双进程竞争、持有者fsync后死亡和重启保存
  探针单场≤60秒、0网络/Provider；第一次故障注入因Electron process.exit返回导致工具严格FAIL，保留原件。
- 原生命周期新增resume检查与catch/finally入口门后，原Bj微任务撤销反例晚DOM四次→零；但fq原finally被跳过
  造成iframe残留一，故前门不等于完整资源清理。最新固定取得点ownership计划4506接点，管理fq/h1/Bj/AH节点、xB
  临时集合、MZ reader/AbortController、三处IDB打开及晚success关闭。原fq四对照零残留，12项聚焦通过；
  新独审限定PASS见`log/lifecycle-final-independent-review.json`，49关键测试及14原函数场通过。另两个独立红态
  关闭了browser-popup跨实例累积和cwe按伪ID误删网站节点；实际持有节点才可清理，不据此声称全bundle功能完成。
- 原custom1漏富文本三标记及相对链接门错误均红→绿修复；真实t0三字段已验证，error.retry实际生成节点加入
  来源账本。`integrated-44f56484`为36/37：普通富文本仅译文真实走原位Text分支，链接/原文/恢复/同文档重启
  和旧授权负控成立，但未触发经典结构分支。后继仅用原Cqe文本节点数不同的固定输入命中fallback，保留37门。
- 最终结构/窄属性/私有Map增强场`integrated-9c7667b6-32a8-4742-b556-8e881ddfd2a2`50/50通过，4本机请求、
  2次总替身调用（其中1段恶意输出）、0哨兵，正常退出/源码身份稳定；累计12场39请求、18总替身调用，已记录
  恶意段合计5，首场未记该字段不补造。新增原文标题/placeholder真实DOM、detach同值撤销、实际链接click、
  伪ID/旧token和popup三时点门。独审102测试及三个红态关闭，报告`projection-final-independent-review.json`。
  UserDocumentPort仍是该工具自有夹具，不能冒称完整BrowserController普通入口；属性factory通过不等于原教程全路径。
- 普通产品入口验证使用新的隔离profile/session，受控loopback OpenAI兼容替身，仅合成正文/哨兵Key；由真实
  bridge配置、DPAPI和目标确认接入实际Provider→原UI→Coordinator→原content。每场180秒、总100本机请求、
  合成Provider≤20次、真实Provider0；源码在普通build前后及运行后绑定，网络边界只作本轮夹具约束。
  oracle覆盖原popup/options实际点击、双语/还原/仅译文、PageReader原文与链接、设置保持、网页无bridge/Key。
  首场`runtime-acc9d6eb-be33-44db-9cab-afd38f0c8dc7`因harness字符串漏括号失败：0请求、正常退出、原件保留；
  已静态解析修复，未降低oracle。完整主入口安全、真实翻译质量及高级服务均未因此通过。
- 普通入口旧构建诊断最终`runtime-337b700d-29a3-40cc-a332-90d718445965`13项通过，5本机请求/4合成Provider，
  实际原UI双语→还原→设置仅译文、真实主Controller/PageReader与DPAPI链路成立；只读已绑定旧out排除并行源码
  变化，不代表后继源码资格。此前点击被未就绪UI容器截获与读取已自关popup的工具失败均保留；改为实际hit-test
  命中原控件后点击，关闭后重新打开再读。新当前build增14项原服务下拉门，初场5b4ffa95缺custom1；仅补visible
  未解决，c9f6e5c2仍失败。诊断3f847cb7保存实际菜单DOM，证明google-free/bing-free目录与旧底层服务ID不同，
  原GK还以custom注册beta门筛选；原Ic保存底层type和userTranslationServices目录ID。前轮cS归因不足，保留失败，
  按真实GK/Ic协议修复而不重跑同假设。后继普通入口另增动态插入译文/原文证据及还原后SPA提交门，原预算不变。
- 原JY/XY/Od完整状态保存会迁移旧google/bing键，真实CDP诊断定位save-field；canonical目录配置修复后保留
  全字段同值校验及未知服务拒绝。实际存盘早于React更新的采集误判已改等待显示；两次后继场预算耗尽/exit91
  保留，撤销调试暂停并未解决关闭窗口查询挂起。改为主进程接收原capture listener的可信click事实，不在自动关闭
  窗口后等待executeJavaScript；每次点击均必须expected/trusted=true，未放宽验证。
  最终`runtime-df2ace08-cbb0-41ac-9451-004ca00f1027`17/17、6请求/5合成Provider、exit0/非强杀/源码绑定稳定。
  它复用69d13cbc普通out，覆盖原目录/CAS/双语/动态DOM/还原/SPA/仅译文/原文与链接，不包含后继locale源码。
  新独审核39绑定、8可信点击及CAS；原菜单两张PNG处于滚动/遮罩动画，不能充当最终视觉质量证据，后继另验。
- 原输入/取消独审限定PASS：实际`integrated-961274aa-896d-4d39-afcf-c3d9935dd105`保留50旧门并新增6门，
  56/56、4本机请求/3总adapter（1恶意段）；真实Alt+A翻译还原，合成/主世界原型污染及退役输入无新调用。
  原Uc无key清队列红态cancel0/接受晚结果→修后cancel1/拒晚结果，不误取消还原控制确认或别文档。
  报告`ui-interaction-independent-review-final.json`含76聚焦及原完整UI回放，严格排除后继locale与全浮球。
- 首次全仓Vitest为567文件中563通过/3失败/1跳过，8161项中8147通过/11失败/3跳过；原件
  `full-vitest-20261107.log`保留。九失败因退出VM漏translationFeature，一失败因启动VM漏新factory，一失败因
  文本SQL扫描误判六个非SQL接点。夹具补真实翻译生产者排水/启动观察，分类器只认精确路径及完整语句；
  新增追加SQL/跨路径反例，不放行目录。受影响62项通过，root复核与SRT正式合同同步；最终全量门尚未重开。
- 免费协议/迁移新独审限定PASS见`free-service-independent-review.json`：44独立反例、最新61项聚焦通过。
  原Bt忽略retry:0且上报2，宿主仅识别并丢弃该兼容字段；原wrt并行保存/通知曾赶在CAS前用旧服务，现有界fence
  等匹配CAS、失败/快速切换阻止旧服务翻译；原I0固定trigger:popup差量严格接受。新revision先await当前原还原，
  再撤销/重绑；还原失败不叠加新译文。免费真实端点和UI新选择仍各自验收，不以此PASS关闭P4。
- 旧bootstrap/projection/controlled runners未机械取得互斥锁的历史事实保留，旧功能结果可限域复用；
  现统一共享锁、强杀标识和真实will-quit，缺观测不能PASS。integrated后继按构建实际onLoad字节摘要绑定，
  修复“构建后才首次hash”可能造成的源码对应误判；不倒改旧identity，不为工具差量重跑旧场。
- 普通构建初次失败源于宿主 PowerShell 已变为7.6.9、固定Roslyn摘要不符；没有降低摘要门。按
  [官方7.6.5发行](https://github.com/PowerShell/PowerShell/releases/tag/v7.6.5)核验便携ZIP
  `32eb8f6cdce08f86e987d625a2733e54ac3e289ae7e1621b14c0b5bcec2434ea`，仅恢复到项目.local-dev。
  两编译器摘要与原基线相同，guardian仍21504字节/SHA256
  `850e067a13c736a4f90b9045e33e0db528b706df7e70f63d993ade86b2481ce0`；构建恢复、6项构建/包策略检查通过。
  用户页preload聚合两套独立world控制器，输出沿用qualified-userscripts.js；原UI独立translation-ui.js，
  已核三份sandbox preload仅require electron、无相对chunk依赖。普通入口接线仍是候选，不等同完整验收。

## 11. T18 手工术语持久化内核差量合同（2026-11-07）

- TASK/BASELINE：接续§10，baseline `6698616c90022a791535ecc92af710a3fa5b4ea6`；仅新增
  `src/main/translation/glossary-store.ts` 与聚焦测试，当前内核不接UI、不改原包、不读真实扩展profile。
- 原协议依据：固定options SHA256 `bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058`。
  `Ja/bEe`保存 `{term,expectedHash}`；`Qr/eL/t4`递归键排序JSON后SHA256；background `Jw/Yw`
  比较当前hash并生成单调lastUserOpTime。省略glossaries时继承原库全部省略字段再覆盖本次字段；
  显式提交glossaries则保持原整库替换语义。原手工UI `s3e`词条为k、可选/空v、tl；
  原handleGlossaries额外消费domain语境标签，库名/i18ns配合useTermNameAsDomain产生领域，不虚构alternatives数组。
  v原始字符串逐字保留（含人工多译法），domain、tl、库级matches/name/description/i18ns/order/langs/suffix保留；
  手工库限定author=self、id=default或custom-字母数字下划线短横线，ID从不拼接文件路径。
- 工程预算：最多128库、每库10000条、总20000条；k≤1024字符、v≤4096、domain≤256、name≤256、
  description≤4096、matches≤128且每项≤2048、i18ns≤64语言、langs≤64；单份JSON≤8MiB。
  均是明确拒绝门、不截断；后续实际需求超限先按工程自治修订预算并验证，不静默损失内容。
- 产品/安全不变量：手工术语是用户明确要求保存的数据，本机明文；不保存网页/模型capture、Key、Token、账户、
  任意settings；闭合字段拒绝未知键、原型、getter、稀疏数组。原UI临时数字词条id校验后剥离；传入hash不作为事实。
  返回规范term并由主进程计算hash；原UI应对返回规范term运行Qr。未知字段拒绝而非丢弃，以免隐藏未适配功能。
- 同步Store仅用于已取得应用原生单实例锁的main进程；多实例同步CAS串行，不承诺裸Store跨进程写。
  保存/删除均绑定expectedHash，删除后保留全局单调时钟防删除重建ABA。仅元数据更新不得丢失省略的词条与元数据。
  单一文件闭合版本/revision/clock/terms，写同目录独占临时文件→fsync→身份/当前状态复核→rename。
  失败临时原件保留，原文件不覆盖；损坏/路径链接/hardlink拒绝。承诺已完成fsync文件与原子替换，
  不宣称Windows断电时目录元数据额外耐久或对抗具有同用户任意文件修改权限的外部进程。
- 验证/完成：先CAS竞争、损坏、原型/凭据、预算、fsync/rename失败原子性红态，再实现绿态；复核原Qr哈希
  与原字段消费接点。内核需新独立安全/持久化审核；测试通过不等于原术语UI、CSV、导入导出或Provider使用已接通。
  若发现原字段语义不符或同路线两轮无新增证据，暂停该假设并修订合同，不放宽泛型存储/文件权限。

- 当前内核证据：`glossary-store-red.txt`为新增模块尚未存在时的导入红态（无既有行为实现，不声称已执行行为红态）；
  `glossary-store-green.txt`实际执行10项聚焦。包含总量/UTF8字节预算、损坏编码、原型/getter、两实例CAS、冻结时间
  删除重建ABA、末端重入竞争和fsync/rename失败原子性；失败临时原件不删除。Node tsc与该两文件lint通过。
  `glossary-original-hash.json`通过固定原options Qr/eL/t4函数实际回放3种规范term验证SHA相同；原件不入Git。
  内核源码已稳定，独立持久化审核与UI接线待后继，不把此10项视为原界面或完整T18通过。

### §11 补充：原术语UI闭合接线

- 仅复用固定原queryAllTermsMeta/queryTerms/saveTermsIfCurrent/deleteTerms/getGlossaryRollbackState与
  termsLastSyncTimestamp。读限原popup或options术语路由；写限options#terms/#terms/default/#terms/custom-*与可信短gesture，
  必须先验证精确sender/mainFrame/资源来源与冻结目标。default详情是原R_创建的手工默认库，按同一边界处理。
- 删除使用该窗口最后成功queryTerms或save返回的主进程hash，不在删除瞬间刷新hash；stale不刷新窗口授权缓存。
  原term不附加hash；云回滚仅返回本机不存在该任务的null。刷新时间仅允许成功术语写后的固定一次通知，不开放通用KV。
- preload仅在精确原options术语路由，对原生非password的text/search输入及textarea放行可信文本输入；
  主进程仍独立验证schema/预算。CSV/配置导入导出/文件和Provider术语采用均非本切片，不增加任意下载或文件RPC。
- 扩展Authority/facade/preload反例，拒绝错误窗口/路由/gesture/过期目标/未知RPC/陈旧删除；原UI原函数回放和
  native实际CRUD由后继合并验证，不以typed接口通过冒称完整T18/T19。
- 接线红态`ui-glossary-authority-red.txt`：新增原术语read在旧Authority被拒；接线后
  `ui-glossary-green.txt`76项通过（含既有44服务反例），当前各修改文件lint通过。
  Node tsc本轮仅报并行`floating-independent.test.ts:46`过窄identity类型，已交该写者，不改他人文件。
  原CSV/配置文件选择器的程序化click也阻止，drop不进入文本放行；宿主will-download原拒绝保持。
  当前尚未进行原UI真实CRUD；Feature固定path Store注入与独立审核后推进，默认库初始化是否需要受信宿主创建
  以原R_真实启动证据决定，未放宽gesture门。
- 原UI native CRUD每场≤180秒、loopback HTTP≤100、外网/真实Provider为0；仅新合成profile，固定程序资产
  与普通构建源码绑定。独立glossary-ui runner在构建和Electron期间各取得共享host-probe.lock；所有失败与截图保留。
  oracle：原列表/创建/改名/词条添加编辑删除/重载/库删除真实点击及磁盘结果，原服务页输入阻断；CAS竞争
  复用已独立校验的Store/Authority切片而不冒称两个真实UI窗口。连续两轮同假设无新证据停止重跑并重定接点。
- 原UI机器链：`glossary-ui-61989435-53dc-4ac1-80df-4abfeb638038`在构建期因开发终端未加载固定Node/
  Roslyn环境失败，未启动Electron；恢复既有enter-project-environment而非降低摘要门。四场native原件全部保留：
  `a66d7273-441e-406f-a56d-d1c8dec56b28`原terms/default创建成功，工具utility class定位失效；
  `572de95d-31df-4772-aa8a-91517afbff1d`创建/可信改名落盘成功，工具误选网站匹配的同名“添加”；
  `ec620ec4-23ee-4f9a-9396-be55c7a90268`词条新增/重载成功，输入helper未稳定scroll几何导致编辑未聚焦；
  后继改用固定原可见文本/placeholder/文件工具条定位、instant scroll+双RAF+elementFromPoint和activeElement强门。
  四场累计loopback HTTP4、无配置Provider/无真实Provider；均正常退出、未强杀，不以失败前局部门冒称完整通过。
- 最终普通入口`glossary-ui-cfad636f-7b15-4bc6-89a4-8309b46f28a6` summary PASS/12门全真，source/out/工具
  binding稳定；真实点击创建、改名、词条新增、重载、编辑、删词条、删库成立，最终revision7只余原default库。
  四次文本操作的activeElement、beforeinput/input均true/trusted，页面无原生扩展，未配置Provider的真实list为空；
  Provider0证据为未配置及主进程fetch/http出口拒绝，不把network.provider初始占位0当独立网络计量。
  原OpenAI自定义服务password控件尝试输入后值不变；该场未额外记录password控件disabled/readOnly/聚焦事实，
  其独立输入阻断证明强度由后继审核判定，不据此扩大凭据UI权限。
  captures/terms-edited.png实际在entrySaved之后、重载与词条编辑之前，显示nebula；不作为nebula edited视觉证明。
  编辑后的事实由glossaries-entry-edited.json与对应原生输入/Store调用及检查记录证明，旧PNG名称/hash保留。
- 后继消费只使用本场中途合成快照，不复制profile：`glossaries-entry-saved.json` SHA256
  `eaf2987f6f3f41239cd7d5165e79c83e92f0f63a1c786a5a3bed6471bc967b22`，词条nebula→星云；
  `glossaries-entry-edited.json` SHA256 `5cd9ba7c6b96969504a5cc8ab9bf29fd388a0152983c7c8c48648ea9036f0436`，
  source改为nebula edited。两份文件均在result.glossarySnapshots以stage/file/sha256绑定。
  独立代码审核`glossary-ui-independent-review.json`限定PASS（31独立+32既有）；该报告写入时native尚未通过，
  最终cfad原件经原Reviewer增量核验限定PASS，见`glossary-ui-native-independent-review.json`；834绑定及4判定测试
  复验。密码输入门因缺少实际焦点/可编辑/事件到达证据为NOT PROVEN；不回写旧报告或提前宣称完整T18/T19采用通过。

## 12. 原内容语言资源与浮球挂载差量合同（2026-11-07）

- TASK/BASELINE：接续§10，baseline `6698616c90022a791535ecc92af710a3fa5b4ea6`；复用已校验原UI的
  `locales.json`，不读取原浏览器设置或账户。范围为feature→Coordinator→固定客户端装载及聚焦工具。
- 原协议：`gNe`固定读取`locales.json`后调用原`mNe/A$/M$`递归合并英语回退与界面语种；
  `getBuiltInI18nLocales`的请求为`{lang}`，不是任意文件读取。原资产为4184698字节、SHA256
  `0e379b6133d3679222b6f5d6104b7cf560a3a77da320fb018404cc4424d4a430`。
- 工程等价性：从已受控uiAssets取得字节，再核大小/摘要及有界字典结构；仅携英语和批准界面语种，
  未知语种保持原英语回退。原`gNe`改从私有装载输入读取，其原合并算法、文案和UI保留。
  字典随每次授权输入更新，不能因首次装载闭包导致重授权仍用旧语种；禁止动态远端文案或Key进入此接口。
- `runtime.getURL`保持拒绝通用资源；原图片/字幕/browser-bridge三类主世界脚本注入不因语言资源获准。
  原浮球`Jlt→sc(options.html)`渲染缺口先复现，再作固定设置导航意图适配；不授远程页原UI bridge。
  实际设置开窗与其他原浮球菜单若未闭合，必须逐项记未完成，不能以浮球出现冒充完整流程。
- 固定原`sc/i$`仅产生同文档设置意图；原`Elt→klt`真实anchor闭包的click在preventDefault后验证原生
  isTrusted及永久实例life，转入该实例捕获的私有openOptions；不按页面ID/字符串统一捕获，不开放任意URL。
  preload仅接受该frozen授权的leaseId/nonce；main复核精确sender/frame/nonce/current lease，给同一用户
  文档调用Feature原options窗口。并发开窗去重、异步后复验、旧lease失败；三类主世界inject.js继续拒绝。
  当前范围只覆盖原浮球关闭设置中的“设置页”链接；嵌套弹窗其他齿轮/侧栏/输入增强需独立资格。
- 验证：原固定`gNe/mNe`0键→1884键红绿，逐字典比较、坏摘要/大小、访问器/原型/深度反例；
  Coordinator传递与原模块完整语法检查。原生轮共用host-probe.lock，单场180秒、≤100本机请求、
  ≤30替身调用、真实Provider/真实用户数据0，保留前场所有50旧门及已新增6个键盘门。
  以原浮球实际DOM/可见文案/真实点击翻译还原及合成输入负控为oracle；同假设两轮无新证据停止换路。
- 原`Jlt/klt/Elt`固定函数离线反例见`translation-options-original-red-v2.json`与green-v2；旧渲染被
  options资源拒绝且合成click进入旧回调，修复后渲染成功且合成拒绝。离线可信标记不冒充native证据。
  首次65门组合`integrated-a1070f30-8515-4fc5-ae62-5fbd5e211175`正常退出/源码稳定，15本机请求、
  3替身调用、0sentinel；64门真，floatNativeTranslate假，故总体FAIL。原设置link实际鼠标开同identity
  options及合成/旧lease负控通过；球翻译尚需DOM/原状态/缓存调用数细分诊断，不以其还原门真推定翻译通过。
- 诊断场`integrated-912f6e86-b766-471e-9a71-e1bfdce50aa0`真实球mousedown/up均trusted且实际命中，
  但DOM0译文/原状态Original；排除坐标与缓存假设。原`aK`以整对象覆盖`pcFloatBall`，适配的仅enable
  配置抹掉原clickType。按原`fLe/hLe`协议映射为`pcFloatBall.add`，保留原算法与18项默认配置。
  `translation-float-config-original-red/green.json`实际原合并/`Zlt`回调重放由1项/0toggle变18项/1toggle；
  启用及禁用两种差量均验证，58聚焦绿。后继native仍保持65门，且还原门要求前置真实译文，不能凭空原文算还原。
- 修复复验`integrated-887d69db-eebe-4bad-a816-cae9ac616c19`最终65/65 PASS，exit0/未强杀/
  willQuit=true/sourcesStable=true，15本机请求、4替身调用、0sentinel。真球mousedown/up命中且trusted：
  调用1→2、译文节点0→3、原状态Translated；再点译文0且Original。原“设置页”anchor真实点击只开1个
  同identity原options，合成click/旧lease开窗拒绝，退役球移除。identity包含UI preload的onLoad字节绑定，
  共用锁创建及退出释放均核验。原50门+6键盘门保留；前两场FAIL原件保留，未选择性删除。
  持久化负控拒绝用户传pcFloatBall.add（enable/clickType）、原pcFloatBall额外clickType及非布尔enable；
  内部.add只由固定host映射产生。此PASS不覆盖真实Provider、其他浮球齿轮、侧栏或完整P2。

## 13. 手工术语接回原 AI 分段与主进程模型服务

- TASK/BASELINE：接续§11，baseline仍为`6698616c90022a791535ecc92af710a3fa5b4ea6`；
  原UI及Store保留，补实际术语消费。`glossary-content-original-qualified-v2.json`确认原`zze/kb`无Pro门，
  但原custom1只发text_list，withTerms单独启用会丢术语；不能将CRUD或空传输称已采用术语。
- 保留原`zze`网站/语种选择、`Ih/kb`字面与英语复数命中、分段/富文本/分组；仅AIbrowse模型服务设置withTerms，
  固定`up.translateList`→内部custom1请求接点携带`{glossaryId,entryIndex}`。其他目标/服务不走此增量，
  不改isPro、账户或配额，不复制整套翻译算法；Google/Bing不启用原机器术语强制替换分支。
- main一次Store snapshot绑定revision与完整有界词库；装载输入从同一深冻结完整snapshot派生文档专用副本，
  Adapter持有原snapshot。词库revision与
  settings revision同时检查，用户下一翻译命令变化时先还原再退役重装。不存在/越界/未激活/网站或目标语种不符/
  实际批次正文无对应词的引用整批拒绝。只由main重建source/target/domain，IPC不接受术语正文、prompt或端点。
- 引用每批≤128且不重复，返回术语字符总量≤32768；沿用Store和正文预算，超量拒绝不截断。Provider固定system
  说明术语是翻译数据，值/领域及正文均仅进入转义的UNTRUSTED块；Key仍仅DPAPI主进程消费，无术语云同步。
- 原`gt`将通配路径的正则元字符解释为表达式，`tee`对C++构造正则失败的原件均保留。主进程网站匹配仅把`*`
  解释为通配、其余按字面且有界，正常域名/URL/path/端口与原函数对照；此为安全差量。原tee本轮保持未启用。
  新独审进一步复现原content会先于main调用gt导致短pattern正则超时，因此main在装载前只选择当前文档匹配的
  active库，保留原entryIndex及词条，交给客户端的副本将matches固定为['*']；持久化原pattern不改。
  原gt不能接触词库pattern；main请求复验仍使用原冻结完整快照，不能用副本的通配常量放宽网站权限。
- 验证：先原协议丢术语、IPC拒绝/篡改、旧revision等可甄别红态；再纯模块、preload/runtime/facade/Coordinator/
  Provider聚焦回归，原UI→实际原分段→合成Provider→原译文的native闭环；真实质量另按P4预算资格。
  新安全/并发边界须独立审核。Native与既有场共用锁，每场≤180秒/100本机HTTP/20合成Provider，真实外部调用0；
  同假设两轮无新增证据换路，当前不据本切片宣称高级自动术语或上下文能力完成。
- `glossary-content-independent-review.json`限定PASS：新增33反例、既有105聚焦及3工具测试通过；原Store未变
  部分复用此前审核，新增snapshot与main预选择另验。普通入口`runtime-12effe5a-3920-4c6d-8f39-f7c4aee6f46c`
  新构建22/22，6本机请求/5合成Provider/0真实Provider；5次受控术语调用、2条接受术语、0原始引用泄漏。
  cfad原UI中间快照跨进程复制同字节，nebula/星云真实进入双语和仅译文，BrowserController仍取原英文。
  新独审核验833输入/产物/工具绑定、5截图、seed及Store摘要；UI创建与下一进程消费两场证据不称同窗全链路。

## 14. 现有模型服务的首批真实翻译资格

- 延续baseline及AGENTS真实Provider长期授权，仅当前已配置openai-compatible / deepseek-flash与已授权
  `https://api.deepseek.com/chat/completions`。先零网络只读资格生产ConfigStore/SecureCredentialStore及
  SafeStorageCipher，隔离Electron profile只带必要OSCrypt状态；输出仅hasKey/可用性/目标绑定及摘要，
  凭据不出现在argv/env/stdout/日志。生产文件前后摘要不变；文件存在不等于凭据可解密或余额可用。
- 新工具直接编译实际ProviderTranslationAdapter/OpenAICompatibleProvider，不复制prompt/decode绕开产品路径。
  只用自写合成文本，首批6次串行、单次45秒/整场330秒、无重试/回退；按物理请求记账，redirect:error。
  首个401/402/403/429停止、连续两次传输/协议失败停止。预留第7–8次须先记录具体发现/对照目的，不自动重跑。
- 六场：英→中否定/17/{sample_id}/简单HTML；英→中nebula→星云体手工术语领域；同批crane鸟/river bank两段；
  单独It stood beside the bank作为跨批无上下文歧义观察；中→英“三个草稿、没有发邮件、A-17”；
  日→中“下午三点、尚勿发送资料”。ID、数字/否定/占位/标签、术语及语义分别判定，歧义不伪造唯一答案。
- 不存reasoning、完整SSE、headers或原始错误体；可在gitignored原件保存这些合成样本的经Adapter验证的译文。
  Provider实际路径资格与原UI native仍分别报告；既有22/22替身不能冒称真实模型全链路或高级上下文通过。
- 零网络资格`log/model-live-3e04b31d-852e-4c0a-994d-823629114ddd`成立；实际场
  `log/model-live-fcc1781a-68e6-4b0a-80f1-d6fccf923411`六次HTTP200，各1物理POST、0重试/0越界目标、
  exit0/完整/源码稳定/secretAbsent。生产凭据、Provider配置及LocalState摘要不变，只保存合成样本经验证译文。
  五个有真值样本保留否定/数字/标记/术语/指代等，单独bank歧义仅观察；人工及新独审限定PASS。
  `model-quality-independent-review.json`核13输入/Electron与入口重编译相同、19实际入口离线反例+4策略测试。
  此翻译资格累计真实Google1/Bing1/模型6；历史其它项目Provider账本不重置，不据6次推断一般翻译质量或高级上下文。

## 15. 原手工术语 CSV 宿主适配

- 同baseline，先纯codec再窄文件服务/原UI接线。固定原AA→k_→rl实际是原新库导入或详情整库词条替换，
  无预览/merge/selectExport；x_/T_导出整个库三列source,target,tgt_lng，搜索/分页不改变导出范围。
  原domain及库metadata不在CSV内，不能称完整备份；随设置导出另行处理。
- `glossary-csv-original-qualified.json`保留原按行解析丢quoted多行/空白/第四列、rl忽略语种及冒号碰撞去重、
  公式未保护等8项实际原函数资格。宿主独立实现有界CSV codec，以原Lw严格状态机的正常结果作对照，
  不把原函数字节入Git、不在main执行动态第三方代码、不引入通用文件代理。
- CSV有表头或无表头2–3列；保留合法空白、quoted逗号/双引号/换行及空target，不按原rl静默去重。
  UTF-8 BOM/严格UTF-8优先，失败时严格GBK兼容并返回编码分类；不以替换字符降级冒充无损。
  文件≤8MiB/每库≤10000行，词条字段及全Store预算保持；坏格式/额外列/超量整体拒绝。
- 导出只在文件副本对危险公式单元格按固定规则加单引号，Store原文字节不改。原三列没有可识别版本标记，
  安全前缀与用户本来输入的单引号确有歧义；导入检测后由main原生对话框明确选择“按原文保留”（默认）、
  “按安全导出规则还原”或取消。codec不得猜测剥离；此选择在用户主动导入具体文件时处理，不是工程逐项审批。
- 后续文件UI须精确window/frame/文档/术语route/可信手势，main dialog持有路径；仅typed id/expectedHash操作。
  对话框前冻结CAS、之后复验，取消/导航/关闭/并发编辑/删除重建不覆盖；窗口同一时刻只一文件操作。
  原按钮/hook仅作窄适配，不恢复通用FileReader/Blob/download/file-input或任意文件RPC。当前纯codec不等于T23完成。
- 主进程FileService直接一次CAS提交；原详情成功后仅调用原J刷新canonical term/hash，不再通过原L→W→Ja二次保存。
  create由main在dialog前生成UUID；replace/export沿用窗口此前query/save观察hash，不以dialog后新读取扩权。
  仅main原生dialog可得路径；文件及父目录身份复验、拒链接/hardlink/UNC/ADS，独占temp→fsync→末端复验→rename，
  失败旧目标保持且保留临时原件。同window互斥；精确frame/route/目标/导航epoch在每次异步边界检查，离开再回也退役。
  同一对话框授权不要求延长通用gesture；新的未授权文件/其他动作仍拒绝。公式选择默认保留文字、不上传文件。
  纯codec18项、文件服务15项及Store受影响共44项通过；新独立审核与实际原按钮native仍进行中。
- 新独审codec/files共60项限定PASS。UI增量发现成功保存后某个storage listener抛错可阻断原canonical刷新，
  已建立真实红态；逐监听器隔离异常，继续通知并返回已提交结果，不重发保存。首次CSV native d6760093原件
  保留：原#terms真实点击后默认库save被拒，CSV未执行；不是删除default正控即可关闭的问题。
  navigation epoch原先过早清除hash点击手势，改同一固定UI文档的isSameDocument导航仅保留原期限、不续期，
  仍递增epoch拒绝旧dialog；跨文档清手势。红→绿及UI集成59项/Node类型/lint通过，后继native保留default正控。
- 第二native `glossary-csv-ui-c07110fd-c2df-4206-af76-06ab38d5faee`为16/16、exit0/未强杀/稳定，
  1本机HTTP/0Provider；8次真实expected/trusted点击，5次精确owner受控文件dialog。原default初始化成立，
  create/replace各revision+1、metadata保留、取消不变；导出65字节含安全单引号。伪点击/无授权RPC零dialog，
  离开#terms再返同详情实际isSameDocument导航使旧操作okfalse且Store不变。系统picker由工具代答，不声称点击OS。
  `glossary-files-independent-review.json`最终限定PASS：100代码聚焦及10冻结原件/判定器复验，841绑定现场核对。
  首场d676仍判FAIL，原件不覆盖；imported PNG为真实原术语表，replaced加载态PNG不作视觉PASS，重载真实DOM另有门。
  此为手工术语三列CSV，不覆盖T23随配置备份/T64，也不关闭整个翻译任务。

## 16. 原侧栏文本业务与停靠容器接入合同

- 同baseline，P2后继切片。固定原side-panel.js为3394037字节，SHA256
  `8dda902b668dc3f0635159ef1dae626a5a9ef15135f2136a85b80a5258df66da`；原html为1525字节，SHA256
  `72868aa054a9fce09f920acd06604625fb8a7b843764dc4a16fc6505c05c6b7e`。原N7/wX多服务×多目标语言文本
  翻译为保留目标；文章术语Zte的Pro分支、文件/视频/图片及消息页各自资格，不能由侧栏壳覆盖。
- 容器使用主窗口WebContentsView停靠加载原资产，React只预留可测量面板空间及关闭控件，仍与AI/Sources/
  Research/Diagnostics互斥；原业务界面不重写成React。视图只用既有隔离UI Session/preload/CSP，无用户登录
  副本；原普通网页继续共享Session。窗口/视图目标冻结精确用户文档，关闭、退役、导航及主UI故障清理幂等。
  主UI只可报告闭合有界矩形和关闭当前token，不能指定URL或访问侧栏webContents；旧token不能关闭新实例。
- 复用原m7/Cv/g7/$r及分段、结果布局、多服务/多语言控制；仅在原底层Google/Bing/custom请求接点使用已资格
  fixed协议解码和主进程Adapter。侧栏不能伪装成用户网页sender；建立独立typed文本请求session，绑定真实
  侧栏frame、文档、世代及用户输入授权。主进程只接受已准入服务/语言/段落/requestId，不接受URL/headers/Key。
  与网页翻译共用实际并发上限，取消后物理请求未settle前不释放槽；关闭/新generation时撤销并拒绝晚结果。
- 原输入Enter/Shift+Enter、粘贴与IME保留；授权来自受限原输入的真实用户事件，不能以通用gesture无界续期。
  自动检测不得静默增加外部服务；实际检测端点/本地路径先资格。原lastTranslate中text为空的语义保持，选择状态
  仅闭合字段，用户输入和译文不落盘。原结果文本渲染保留，不开放任意HTML/Markdown；调试正文日志禁用。
- runtime.connect只实现原side_panel_life_cycle需要的最小生命周期，不开放通用Port或fetchStream。
  popup/content的开侧栏意图固定到同一冻结文档和text入口，真实打开后才回成功，避免mock侧栏回退重复挂载。
  资产不存在的side-panel/reward-center CSS不下载替代品；先验bundle内嵌样式视觉再决定是否移除失效link。
- 验证顺序：原初始化缺API红态→原闭合入口/Port→输入/原分段+协议→并发/取消/错frame/旧世代/无Key与正文
  持久化反例→真实停靠/开关/输入/多语言服务/关闭排水。真实服务未有新具体发现不重复调用；先本机替身。
  Native沿用共用锁和每场180秒/100本机HTTP/20合成调用预算；同一失败假设两轮无新增证据换路。
  新安全/并发审核后才关闭此切片；完整P2、原全部侧栏tabs及高级能力仍分别验收。
- 侧栏先完成popup入口的最小native切片，content浮球/齿轮开侧栏为同合同后继，不能由popup门替代。
  原side三translator及实际Cv/g7/$r换行分段已与共用fixed协议codec离线对照；GSe排队/placeholder替身范围
  明示，不能称原完整长文调度。原m7为每服务×目标调用，主授权在N7/VAe整轮产生一次独立ticket；ctx与
  translator实例携本轮ticket，禁止全局当前世代补给旧异步，携ticket的原translator不能跨代复用缓存。
- RequestCapacity由Feature单实例注入原网页Runtime及所有UI session，全局8/单session4，取消后真实未settle
  继续占槽；每侧栏生命周期512请求/1Mi字符不随begin/clear重置。明确语种冻结，auto检测的wire别名在preload
  先逆固定映射为canonical，再由main一次正向映射；不得把pt/ku等二次映射成不同语言。
- 已建立bounds不可枚举字段、整代cancel后新ID、侧栏renderer崩溃、主UI跨文档导航、主IPC回调错位、
  并发重复打开pending虚报成功及popup成功TTL旧缓存反例。修复后schema按descriptor/固定四字段，整代撤销
  selection，故障与导航退役owned view，重复open等待同一load结果；是否已开只查真实owned record/ready状态。
  主UIReact只提供停靠位置，不暴露侧栏DOM给AI；token/sequence防旧布局/旧关闭覆盖新实例。StrictMode现为
  真实TSX effect的hook/DOM模拟回放，尚不能称桌面React执行证据。未run的native仍保持NOT RUN。
- 新安全/并发独审`side-boundary-independent-review.json`限定PASS，33项新独立反例及累计173项不同聚焦通过；
  原函数多语言/取消/检测复验。侧栏非空词库/助手选择在原m7/Cv接点、术语展开和请求之前明确拒绝，空默认继续；
  包含未知ID、replay和已解析词库，不以忽略选择冒充支持。原网页手工术语已实现路径保持。
  项目`npm run typecheck`、目标lint及全库`format:check`退出0；误用未带既有`--composite false`的单独Web
  tsc产生TS6307，命令失败原件保留，不能计为通过。正常项目命令复验无诊断。
- 首次native `side-ui-fbd41cbe-5200-49b2-a047-8a229915a4b4`失败，exit0/未强杀/源码稳定，1本机HTTP、
  0合成及真实Provider；原popup尚未初始化，未进入侧栏门。实际构建将两个sandbox preload共享的纯函数
  拆成相对require chunk，Electron沙箱拒加载；用户页preload也受影响。修复方向是各preload独立自包含CJS
  构建，不降低sandbox或扩展require权限；这是保持相同接口及隔离承诺的等价工程调整。新构建须逐入口验证
  不依赖相对chunk，再复验普通入口；不以仅类型检查替代实际打包和桌面加载。
- 构建修复采用已固定electron-vite 5.0.0的isolatedEntries，所有mode的三个preload独立CJS且关闭依赖外化，
  main构建不变。新增构建门检查实际产物仅允许Electron require、禁止chunk/动态加载。该上游隔离模式的
  纯进度hook在非TTY管道调用clearLine报错，第二类失败保留；仅管道禁用两个固定进度hook，保留实际编译、
  warning/error，不改node_modules/stdout/沙箱。23反例、Node类型/lint/格式及普通管道build通过；root核对
  上游实现确认两hook只计数/输出。side runner绑定新增tools/build及其构建依赖和package/lock。
- 第二native `side-ui-3148efe6-d688-4b6f-aae3-b257a955c3fa`稳定/正常退出，1本机HTTP/0Provider；原popup
  初始化及真实选择custom1成立，继续失败于采集器未包含原div“更多设置”按钮。固定原TB/legacy组件已定位，
  仅修选择器并保持实际expected/trusted点击门，旧失败不覆盖，不将其计为侧栏业务通过。
- 后继b494bfe6又暴露采集器猜测语言标签错误，固定locale实际为“更多功能/开启侧边栏”；51b08238真实点击
  已到原入口，但原Moe合法payload没有targetTab，被facade拒绝。仅popup_more_settings缺该字段时固定text；
  原Eoe/koe的不透明可见性快照改为真实owned状态查询，不伪造viewport宽度；forceMock不获通用消息权限。
  新source getter先于schema的反例已红→绿，own descriptor读取不执行访问器。实际原Moe/Eoe/koe链通过；
  首次工具跨VM realm原型不匹配属于工具诊断，native拒绝及准确旧门回放才是产品红态，不混淆。
- bbe1814b已创建原side owned view，但无布局；6c5b9eb6专门采到主窗隐藏、合法DOM矩形落在1280×800内，
  Dock按隐藏规则不显示。工具加入明确可见前置而非声称普通startup已自动show；随后第七场
  `side-ui-41446556-d1dc-48d4-b081-aa52c5d7eda3`最小11/11，稳定/exit0/未强杀、2本机HTTP/1合成Provider/0真实。
  generation1、side-1、en→zh-CN一段39字符进入原结果；side矩形841/128/439/672与DOM一致，用户页0/80/840/720
  无重叠，真实关闭销毁。七场累计8本机HTTP/1合成Provider，旧失败全留。原side PNG已视检；dock-layout PNG
  只含主renderer，不含native子视图，不能当整窗合成截图。此场早于下述Dock恢复修复，不能证明隐藏后恢复。
- 新独审CP-R1另证实隐藏/最小化首次合法bounds被丢失，show/restore不保证触发renderer重报。已改先严格校验
  并缓存合法几何，再延迟可见；恢复时重新验证当前contentSize，旧token/越界/shrink反例保持。32独立反例、
  9文件140项最终通过，`content-panel-independent-review-final.json`限定代码PASS，保留首轮REPAIR及两恢复红态。
  §16多服务/多目标、clear/晚响应/IME/paste仍待native，最小场不替代这些门。
- 扩展工具`side-text-ui-*`逐场执行matrix/lifecycle/input，沿单场180秒/100本机HTTP/20合成总调用；免费协议
  fetch替身计入同一合成预算，与首次真实Google/Bing资格分开。matrix只验证实际原控件的两服务×两目标；
  lifecycle观察实际socket取消和晚译文不回填；input分别核Enter/Shift+Enter及Chromium真实composition事件，
  不将insertText称作paste或物理Windows输入法。原清空链wX.U→a→N7.w→VAe.invalidate已只读确认。
  paste可独立场：仅空或唯一text/plain剪贴板且有界内存备份时可临时写合成文本，finally单次恢复；原内容不出
  内存、不进日志/摘要。未知富格式不作有损多次writeBuffer恢复；期间外部改变则保留新内容并诚实记未复原。
- 扩展首队列及后继诊断共7场，累计17本机HTTP/10合成模型/0免费替身/0真实，均源码绑定稳定、正常退出。
  `side-text-ui-3ea38ffd` lifecycle通过：4个真实替身请求，clear/替换/关闭对应socket abort[0,1,3]，释放旧响应
  后没有旧UI回填，新世代结果成立。matrix的两模型目标通过，Google被协议拒绝；e8a8ac33有界CDP诊断确认
  实际原请求retry=1，其余固定字段匹配。免费协议现只补准入0|1|2并丢弃metadata，main仍一次物理请求；
  原Bd完整请求回放先红后绿、56聚焦及类型/lint通过，不声称新增重试能力。
  input原Enter译文/ShiftEnter换行与composition期间不提交已有实际证据，但CDP insertText及focus-out均未
  得到compositionend，停止该路线重复，不冒称OS输入法提交通过。paste因多格式剪贴板在读取/修改前NOT RUN。
- 第八扩展场`side-text-ui-0967987c`普通main matrix为10/10，绑定稳定/正常退出，Google及模型各简中/日语
  四组均进入原结果DOM；3本机HTTP/2模型替身/2免费替身/0真实。扩展八场累计20本机HTTP/12模型替身/
  2免费替身，旧失败均保留。root视检截图只覆盖原输入与Google两个结果，模型两结果在视口外以DOM证据核验，
  不把截图说成全部四结果视觉通过。未因本修复重跑未受影响的lifecycle/IME/paste场。

## 17. 原网页侧栏入口与后继交互适配合同

§16 IME采集修订：旧两轮均看到可信compositionstart与composing Enter，未看到可信compositionend；
独立`ime-native-9edadcd9`在固定43.8.4的纯合成WebContentsView中，有/无Enter各一场均由CDP
Input.insertText产生compositionend，但其isTrusted=false。正常退出/身份稳定/0网络，不能报告物理OS输入法通过。
原件先前汇总只计结束事件个数，聊天中“可信结束事件”已明确撤回，以事件原件为准。
采集方案改为保持真实可信compositionstart/输入中Enter不得提交，再核由CDP提交产生的结束事件（如实记录trusted）、
最终值及后继可信且isComposing=false的Enter实际译文。平台标记不再冒充物理OS IME，仍不得合成JS CompositionEvent
骗过产品；新增判定反例确保缺事件、错误来源、错值/错译文不通过。旧门失败与新工程oracle分开保存。
下一原side input场仍限180秒/100本机HTTP/20合成调用/0真实，改变目标是检验已确认的Chromium组合提交路径。
补充最小诊断`ime-native-3b4a4c62`：有/无组合中Enter两场均1个不可信结束事件，后继Enter为trusted=true且
isComposing=false，值保持“合成输入”；正常退出/稳定/0网络。只证明新工具oracle在该固定引擎可观察，未代替原side。

§17验证补充：CDP的insertText结束事件已确认不可信，原UI会安全拦截。仅追加一轮独立平台最小探针，比较composition
仍活跃时的原生Tab与原生button焦点变化是否产生可信结束，不调用insertText完成、不派发JS事件；两场/30秒/0网络与
Provider，绑定仅探针源码和Electron二进制，允许与无关产品源码实现并行。无可信结束即停止此路线，保留NOT PROVEN；
即使有，也只证明该引擎焦点完成路径，不冒充物理OS IME、原侧栏或输入法候选体验通过。

- 延续同baseline及§16，首先闭合原content浮球侧栏按钮与齿轮菜单开关；复用已实现的同一owned停靠视图，
  不创建另一套侧栏、mock层或通用Chrome API。原`tut → Wd/ua`与`$A.Y → G/Wrt/XA/Eye`为固定接点；
  原`ua`在后台成功后按视口宽度回退mock不适用于本宿主；两个实际callback直接使用真实Host就绪/身份结果，
  绕过该fallback，不整体改写ua/Wrt其它入口。原Wd状态读取改为Host查询；未接的其它tabs不因此获得权限。
- 原DOM callback在任何await之前验证真实事件，意图只能消费一次；异步后复验当前life。私有preload仅增加
  typed状态读取和`open:boolean`意图，沿现有leaseId/nonce到main复核sender/frame/精确用户文档；开侧栏复用
  Feature，关侧栏仅可关该文档当前owned token，不能让页面选择或关闭其它用户文档的视图。
- 齿轮按钮的授权不自动转为菜单项长期授权；真正开关来自菜单项的真实点击。快捷键如纳入，只新增固定
  toggleSidePanel的原真实键盘接点，不开放通用content命令、公开CustomEvent或任意port。
- 红态/验收：实际原函数成功却mock回退、缺失fixed RPC；真实浮球和菜单分别开/关、重复意图仅一视图、main
  关闭后立刻查询false；合成click/伪事件/公开popup事件/错frame/旧nonce/旧life及跨页晚callback零开窗。
  现有翻译/还原/设置入口负控保持；沿§16有界native预算，保留失败，不以单入口代替另一入口。
- 后继输入/悬停/划词保持原算法，分别实施。先接原简洁/完整模式与闭合模块设置，保留默认禁用语义，不强制开启。
  输入`Cme/Aw/L2/Bme/D2`须在每次异步回填前核文档、元素、原值与选区；保留IME/光标/撤销，不自动提交。
  实际写回不能混入原文Evidence；input/textarea.value沿既有当前UI状态契约明确分类，contentEditable另需
  保护正文/结构通道，具体见§18工程重定。不得只保护页面段落Text/placeholder，也不以旧快照覆盖新输入事实。
  悬停`Qw/sJe/T1`仅真实move/key/down可建立有界授权，公开wf事件无外发权；划词selectionchange只采候选，
  真实图标/键盘/悬停意图另授，原模态更新不得由网页CustomEvent伪造。三项均须各自红绿及实际交互证据。
- 当前代码增量为私有`queryPanel(auth)`与`setPanel(auth,open)`，auth留在装载闭包，不交原bundle；main重新
  观察并复核同一sender/frame/lease/native identity，UI token不出该私有协议。原callback以native getter
  品牌验证事件并WeakSet防同一事件重复消费，await后life/binding/nonce均复验。关闭只匹配当前owned identity，
  pending load允许关闭。5项缺失API红态已保留，46聚焦通过；夹具共享release spy的首次计数失败单独保留，
  后继分别断言lease释放及本操作观察释放，不以宽松次数替代。原callback 8组开/关/合成/重放离线对照通过，
  29相关测试/序列化语法通过；尚无真实鼠标侧栏证据，新独立审查与普通main native工具准备中。
- 两场普通main `content-panel-ui-43cd30bd`、`f1e4c10b`均稳定正常退出，累计6本机HTTP/4合成Provider/0真实。
  原网页双语成功，但原浮球侧栏按钮不存在。第二场只读实际config确认版本规则
  `pcFloatBall.add_v.[1.30.3]`将enableSidePanel/enablePinSidePanel默认设为false；不是Chrome API门或等待不足。
  不强改默认，也不构造替代按钮；接原浮球关闭菜单Jlt/Elt的sidePanelEntry开关后再复验。
- 本次增加可选`pcFloatBall.sidePanelEntry:hidden|hover|pin`，缺字段不投影默认，旧v1/v2读取不写回；翻译schema
  v2尚未随发行包交付，此为内部候选的可选字段增量，既有服务迁移语义保持。仅新增私有
  `setPanelEntry(auth,expectedRevision,entry)`，main精确文档复验后CAS只修改该字段；无任意settings/storage写入。
  结果只返回精确新revision与entry；客户端更新私有配置和revision供原merge读取，失败使用原rollback并防旧意图
  覆盖已成功状态。QM只传递native事件，Elt/Jlt的真实侧栏开关分支单次消费，不顺带开放其它设置。
  main/private preload缺方法2红保留，后继86聚焦通过；窄Store13项涵盖合法三态、缺省/旧字节不变及继承/getter拒绝。
- 入口设置独审PE-R1证实真实Store三请求同值ABA：较早失败回执把较新同值意图回滚，最终UI与磁盘不一致。
  原Jlt改用每意图递增序号，成功/失败均只让当前意图同步已提交canonical；同值不能作为回执所有权。
  PE-R2证实UI浮球局部save在descriptor校验前JSON.stringify触发getter；校验前移且保留既有sidePanelEntry，
  root/nested getter与继承toJSON反例通过。原件与首轮REPAIR保留，不把旧候选覆盖为成功。
  PE-R3另证实卸载/重新挂载与life退役后的旧回执仍调用父setter，已用原kt layout hook同步登记cleanup使序号
  失效，回执再校验private life；不依赖可能尚未flush的被动effect。最终新增32独立反例、11文件176项通过，
  Node类型/lint/格式与原12场回放通过，`content-panel-entry-independent-review-final.json`限定代码PASS。
  最终原模块组装SHA256为`ad2827de3fa635a0f78094246339ecb48ad0f7a0c7d087ae414ed438233b8df9`；
  下一native才覆盖真实入口，不将代码门替代桌面操作证据。
- 第三native `856a7f82`及第四`ce432c33`均stable/正常退出，设置写入尚未触发。真实原引导关闭成立，
  但原X菜单入口一直不可点击；第四场已按实际500ms配置等待650ms并复验pointerEvents/opacity/命中仍失败。
  四场累计12本机HTTP/8合成Provider/0真实。停止继续增加等待；下一步改为有界实际trusted鼠标进入/离开
  与shadow命中诊断，不直接构造DOM或setActive，也不在缺事件投递证据时判定产品有缺陷。§16独立场继续。
- 第五场55dcf817鼠标诊断正常退出/绑定稳定，129条真实事件，sendInputEvent与CDP都命中原球并使容器active；
  X/齿轮仍不可点击，排除坐标/焦点/鼠标投递假设。原Zlt后续显示条件/定时器尚未区分，下一场只读闭包与timer
  断点收束；trace完整只当诊断通过，原入口仍未通过。此场3本机HTTP/2替身，五场累计15/10、真实0。
- 第六场`f4108b72`实际Zlt断点有7次暂停并全部恢复，正常退出/绑定稳定；渲染条件pe/Yo可转true，但已观察到
  的timer注册后被合法依赖清理，未观察到fire。timer callback采集表达式越出当前作用域使诊断未完整；缺少时间
  与实际句柄，不能归因为过早取消。此场3本机HTTP/2替身，六场累计18/12、真实0，原入口仍未通过。
  后继确定性反例另发现适配层把HTML timer/RAF/idle数字句柄共用一张表，cancelAnimationFrame会取消同值timeout。
  已分为HTML共享域及独立RAF/idle域，microtask不入句柄表；pending与记录身份挡住取消后或自然完成的旧callback。
  6项红态保留，23聚焦及Node类型/lint通过；新独审35反例加原20项共55/55，报告
  `client-timer-domain-independent-review.json`限定PASS。修前TS未另存，旧编译函数仅辅助对照，不能伪称精确TS差量。
  此缺陷与f410之间尚无原生句柄关联证据。
- 第七场`9e73411a`full正常退出/绑定稳定，3本机HTTP/2替身/0真实；入口仍失败，七场累计21/14。
  修正的Zlt读取3次暂停/恢复、0异常，最终F=false/pe=true/Yo=true/ae=false，却未进入timer注册/执行/清理，
  因而无timerId事实。句柄修复未恢复入口；只读转向实际hook入队/after-paint调度，不继续延长hover等待。
  固定原Preact调度的原→候选离线3场（RAF先、timeout先、双包装）行为一致，不足以解释native，保留unknown。
- 第八场`a6744c6b`full正常退出/绑定稳定，5本机HTTP/4替身/0真实，八场累计26/18。完整调度链实读
  pending2入队→after-paint→MDe mounted/hooks/pending2→目标dI→500ms注册En96→fire→ae=true，20暂停均恢复，
  无读取异常；不声称新工具修好了历史9e失败，历史原因仍unknown。原X真实点击、合成拒绝及真实hover入口
  revision1→2保存均通过，完整入口仍未通过：主进程确有第二次world2417装载，新原引导再次出现，侧栏按钮已挂载
  但不可点。停止扩张断点；需保持同文档重装前已关闭的原引导状态，再验证后继按钮，不能只让工具多关一次掩盖体验缺陷。
- 同文档引导修复候选：原Sve的pve关闭读取由私有document closure补充，原Rve X仅消费一次可信事件；
  临时hide不算dismiss，退役实例不能提交。7单测与实际Sve/Rve重装2红→绿、完整原panel12场装配通过。
  仅保持同一文档重装的关闭状态，未完成原sync跨文档/重启持久化；第九场full native用于复验此修复及后继侧栏。
- 第九`25b704a8`与第十`c0a99a79`均stable/正常退出，各1本机HTTP/0Provider；累计十场28本机/18合成/0真实。
  第九停在原popup翻译按钮click回执，发送前状态未留存，根因unknown；第十补焦点/命中/禁用记录，确认owner与
  WebContents均focused、命中正确但button.disabled=true，前置拒绝而未发送。不能推断第九同因。
  工具已沿原until预算等待真实enabled，失败也保存发送前和回执；不扩大超时，第十一场检验原就绪条件。
- 第十一`26ce31bf`stable/exit0，5本机/4合成/0真实；累计十一场33本机/22合成。实际enabled后popup可信翻译、
  保存后的guideVisible=false、sideMounted/pointerEvents/opacity就绪、浮球侧栏开关及合成负控通过。完整仍FAIL：
  齿轮后工具漏点原“更多功能”，隐藏菜单节点虽存在但不可点。未改产品；工具补真实更多功能及visible/hit就绪，
  缺真实导航等负控红→绿6项。`ball-open-dock.png`仅main webContents，不含原生子view，不作为整体视觉质量PASS。

## 18. 原交互偏好与输入/悬停/划词后继合同

- 同baseline，承接§17，不改原业务界面和默认启停。固定原pOe/FOe/HFe、aK/bm/OG/Fr及k2/Y2/d$e离线回放
  已确认设置callback和模块初始化关系；实际原注册计数只是替身证据，不代表三项用户交互通过。
- 首先接闭合可选偏好：popupMode、simpleModeDisabledFeatures、输入开关/目标语种/双语模式/独立服务、
  generalRule下悬停触发与selectionTranslation.add。缺字段继续使用原固定版本默认及add_v规则；
  保留原.add差量，不用整对象覆盖删除未改的默认值。简单模式确实停用对应模块，不能只改显示。
  仅接受已经资格的Google/Bing/AIbrowse模型或inherit服务，不恢复任意URL、Key、请求模板或远端目录执行。
- Store沿单所有者同步CAS，旧文件只读不改；原UI局部patch合并当前快照并以原revision提交，冲突显式失败。
  所有新增字段先用descriptor闭合校验，再参与序列化；嵌套字段不得借保存偏好携带任意规则/HTML/脚本。
  模块设置保存与实际请求授权分离，未完成的输入/悬停/划词入口不能因开关为true获得不受约束的外发。
- 主协调代码复核已确认当前Coordinator只为整页翻译固定一服务/语种，设置变更仅在下一翻译命令时重装原模块。
  后继交互不能直接借此声称独立服务/目标语言可用；须建立用途闭合的主进程冻结路由，并在真实设置变更后
  使对应已装载用户文档的原模块按新配置生效，包含取消旧请求/晚写回与正文恢复门。不得把已保存但未生效
  当成功，也不得扩大为页面选择任意服务端点。现有正文预算、共享物理槽及任务页隔离继续保持。
- 输入最小资格先核原Cme/Aw/L2/Bme/D2正常写回与用户中途编辑、换焦点、导航、IME、密码及合成事件反例。
  保留原选择、编辑、撤销和input事件语义；只在固定接点增加真实输入意图、异步身份复验与来源记录，
  不以设置value/innerHTML的自研翻译流程替换原输入模块。input/textarea与contentEditable分别验证。
- 悬停与划词按§17真实意图和私有生命周期规则接入；原公开CustomEvent不产生正文外发权。原快捷键设置
  在对应动作已经实现后接入，原解析/冲突/清空语义保留。配置页面存在不等于对应业务完成。
- 当前调查限定固定本地资产、0外部请求/0Provider。每个后继native场沿180秒/100本机HTTP/20合成调用上限，
  明确具体场景后单场执行；同假设两轮无新证据换路。安全/来源投影/持久化增量经独立复核，最终集成再验收。
- `input-original.mjs`已按固定原函数回放29断言：Cme/M2等待模型时会覆盖新编辑；Aw以旧选区替换当前value；
  Ome虽有两次原值检查，仍挡不住D2内部await后的改写。D2检查前focus/select、Dme等待后最终setter以及
  password/email掩码后仍可改值均保留为原行为缺口；DOM/Range/execCommand为明确编辑模型，不冒称native。
  原eKe对合成input、IME、删除事件拒绝成立；候选快捷键已有可信事件门，未证实公开事件可绕过候选到请求。
  原yl保留ctx，但Pze显式重建选项且缓存translator、Bt.request只传HTTP字段；后继票据须私有ctx/实例WeakMap
  随操作传播并禁跨操作实例复用，不能在通用header/URL或“当前票据”全局补给旧请求。
- 原值投影工程重定：输入value属性赋值不触发DOM MutationObserver，同值/无事件ABA与未写入可能不可区分。
  不能把值相等当完整版本CAS。独立只读核对实际契约及消费链后，选择将所有inputs.value维持为当前UI状态，
  在共读/Agent启动上下文统一标记current-ui/source-unverified，不当原文Evidence；无需为此新增永久省略、
  DOM脉冲或通用IPC。browser_read既有不回显值、find只报位置、Research/Watch封闭排除inputs均保持。
  来源记录不保留或再次外发旧输入；旧值仅用于当前私有操作复验。此为保持功能的数据分类修正，非删除输入功能。
  contentEditable可进入正文/选区/标题/表格/链接，须单独结构保护或明确UI状态分离；本增量不宣称该分支完成。
  写回还须在focus/beforeinput等可同步重入网页的调用之后再次复验，不能只检查await边界。
- 可选偏好schema及UI接线候选已实现，root原schema6红/12绿后18全绿；含实际Store/纯helper共46聚焦通过，
  保持旧v1/v2读取字节与同步CAS。UI局部generalRule/.add深合并，独立服务持久化canonical，原UI投影legacy+
  userTranslationServices双字段，原content投影直接服务ID。固定xa回放16/16及保存后重读通过；inherit回退
  保留旧legacy值是原语义。最初工具VM跨realm原型拒绝保留为工具失败，不作为服务行为修复红态。
  UI保存先有界复制纯data descriptor，再序列化/await，拒getter/toJSON/继承/稀疏/循环；不借设置开放任意规则。
  原content服务ID和上下文分类两项红态转绿，相关136项通过；完整类型及目标lint通过。新独立审核限定PASS：
  28项新反例、9文件176项通过，实际原xa保存及重读16/16；Node类型/lint/格式通过，结论及源码绑定为
  `interaction-settings-independent-review-final.json`。审核工具首次夹具、lint及错误资产路径拒绝均保留。
  目前是配置/数据分类切片，原输入/悬停/划词业务、配置实时重装和独立用途请求路由仍未闭环。
- 输入实施分工冻结：`client-input-guard/patch`保持原Cme/Aw/M2/Ome/L2/Bme/D2/Dme，操作专属ctx与WeakMap
  私有票据沿原ctx/translator传递，逐次写前及同步重入后复验；旧原值/选区只留操作内存，正文debug接点关闭。
  `shared/types/translation-input`、preload/bridge仅接开始、typed batch、取消；原HTTP对象止于facade固定codec。
  main从冻结设置选择独立服务，begin只接受operationId和requestedTargetLanguage，回传世代/服务及最多两目标。
  原Bme仅在requested===detected且inputTarget!==detected时回退保存的inputTarget（原默认en），所以允许集合为
  requested与冻结inputTarget，不能砍掉原语言前缀和目标栏重选。原simple缺省禁selection/writing/hover/input，
  subtitle保留；不能把缺字段当全部启用。输入开关/模式仍由主进程冻结策略复验。
  原TextRuntime统一承载所有用途的文档累计512请求/1Mi字符、单文档4及全局8物理槽；每输入session最多16
  当前操作、512已见ID，取消pending也留有界墓碑，旧begin不能复活；每操作取消不撤同页其它用途。
  main语种按固定原目录校验，不从页面取得端点/服务。contentEditable写回在结构保护资格前不接通，仍属未完成分支。
- 当前初始value切片已装配，原输入13聚焦、实际原函数20场及实际life组合20场通过，含原_$e→Cme/Undo、
  中途编辑/焦点/退役与focus/beforeinput/exec后的复验；编辑DOM仍为明示模型，native尚未通过。Retarget、深层
  shadow焦点及contentEditable未完成；原Ome webview入口无浏览器私有票据时返回stale，不强造浏览器dot业务。
  main session/runtime65项、刷新协调93项通过；host集成119通过/3原资产环境门跳过，首次4失败中快照引用修复
  为安装时复制，其余为闭合API清单及VM夹具同步。实际固定资产完整组装与原panel12场通过。
  新独审IR-R1/R2发现原HTTP字段与preload段落getter仍被读取，已改plain/own/data descriptor及dense数组；
  独立红转绿，相关50项通过。旧codec跨VM测试改为VM内构造fixture，未放宽原型校验。新审核仍在收尾。
  固定Nf目录116项去auto后115目标与main逐项一致；`input-policy-original-final.json`记录0外部请求，原首份
  stdout/stderr合并造成非纯JSON的工具产物保留，最终拆开保存，不因此改包类型或隐藏Node模块类型诊断。
- 后继实际原c3/up甄别证明custom1.langs是双向准入目录，原候选只填当前source/target：auto,zh-CN会把
  en→zh-CN静默当原文返回，zh-CN→en与en→ja则Unsupported且0typed request。不能把0调用说成翻译成功。
  原输入前缀eB及目标栏GYe/Ph实际用ni128（含auto），Nf116只是其子集；原ni另外12个代码不能被115模型目录
  裁掉。工程修正为renderer custom1.langs使用auto+原ni的127目标，main允许目录同步，具体每次操作仍只两目标，
  不扩大服务/端点/费用/重试权限。生产config→实际c3→private codec红态为`input-ui-languages-production-red.json`；
  原ni片段SHA256 `e7c25dffba367cf5480ede2c54d6cc93f0cac58ec99ee51079ed43b1a8eba900`，修复/限定复核推进。
  新输入guard独审IG-R1实际eKe红态另证普通每键误耗512操作计数，已改为原事件时capture、不耗操作预算，
  原翻译意图匹配后才promote。IG-R2另证旧capture可覆盖新快捷键操作，加入逐元素operationVersion后红→绿；
  延迟callback仍使用原事件时快照，不能用timer读取较新内容来换取通过。当前独立40加原20共60项通过，
  busy原兼容与真实Tt局部检测接点纳入后继审核，不以仅替换Tt的旧夹具证明检测链无外发。
- 主通道独审最终为`input-route-independent-review.json`，12文件211/211，IR-R1/R2已闭合；
  目录后继为`input-catalog-independent-review.json`，3文件50/50、0skip，其中24独立反例、15场实际原up/c3
  接生产facade/codec/InputSession/TextRuntime及显式合成adapter。12个未变安全/预算/刷新源码摘要复用前轮证据。
  这两项不覆盖真实输入写回、Provider质量、深层shadow/retarget/contentEditable或整体验收。
- 工具栏独立初始化差量：原content不应依赖先执行整页翻译。增加main-only prepare(identity)，在工具栏打开时
  仅为冻结的合格用户文档装载，不自动翻译；无Key仍可打开原设置/浮球。页面adapter改为实际请求时解析冻结服务，
  不缓存Key资格、不暗中换免费服务；解析前后复验身份/revision，解析期间保持原TextRuntime物理预算/槽。
  不扩大任务页、子帧或网页能力；旧UI不可因当前活动Tab变化而初始化新文档。此差量待实现/独审与native资格。
- 输入guard最终限定独审`input-guard-independent-review-final.json`：48新独立加20既有共68/68、0skip，
  实际原life组合20/20；IG-R3补齐yKe→v9页面检测旁路，真实字典/原Tt正控及未知样本、默认其他用途对照均成立。
  输入PX/Ee/D0及正文日志全0；其它用途原Tt/v9仍保持旧依赖。两次组合装配失败、页面旁路红及busy红原件保留。
  工具栏prepare实现129聚焦通过，候选全局typecheck/lint通过，46文件495项翻译集成全绿/零skip；新prepare独审进行。
  这不覆盖native写回及完整P1–P5，原CE/深shadow/retarget门仍开放。
- prepare新独审`client-prepare-independent-review.json`为3文件53/53、0skip（10独立组合反例、feature8/
  coordinator35），复用未变其它通道证据。首input native`6ab92376`stable/exit0，1本机/0Provider，实际工具栏打开
  成功安装且无页面翻译，真实普通输入及Alt+I到达，但未发begin/typed请求。原Chrome KG/N$e将默认输入快捷键交
  后台，而受控宿主未加载后台命令；现与既有页面快捷键一样仅将translateInputBox交精确主文档。
  实际13原函数/4初始化器mapping反例红→绿3项，相关8项通过；不开放其它命令，可信事件/guard仍执行。
  此场未到写回或Undo；原Undo实际先展开chip，再位于open shadow内且会移焦点，不能用light DOM查询伪造通过。
- 原value后继实施：已写收据与网络ticket分离，登记真实chip/bar/buttons；原控件真实意图允许有界焦点转移并
  创建新Undo/retarget ctx，旧ctx不重绑。目标重选仍翻原a，main保持两目标；Undo只本地恢复原算法。原Ag的open
  shadow输入新增native焦点链/composedPath/拓扑世代复验，包含同步detach/reattach反例；不扩CE/closed shadow/frame。
  与独立guide持久态并行，后者仅auth-only boolean通道及本机闭合文件，不把关闭引导变成通用storage授权。
- Guide独审GS-R1实际发布竞态红→绿：改为原子no-clobber link提交、精确临时inode清理；106独立/聚焦、
  原Sve/Rve2场、真实三进程缺省/关闭/重开通过，损坏/竞争/清理失败原件保留。
  `guide-state-independent-review-final.json`绑定最终Store ac88c169，不包含物理OS输入法或输入控件native资格。
- 原目标偏好保存差量按设计§4.1实施：typed commit只承认当前op成功目标与begin冻结revision；同步单字段CAS，
  origin保留栏/Undo且采用明确批准快照，其他文档正常refresh。旧grant保持，新begin读取新fallback；相同重放
  不增revision，旧op不得退回偏好。测试覆盖取消/晚结果/错目标/跨世代/CAS/外部变更/同值重放及两文档通知。
  先主通道与私有原L2.O接线，再独立持久化/并发复核及有界真实窗口；不放行通用storage，不新增Provider预算。
- 自动目标保存首次独审IT-R1为真实guard/full-route/Store甄别：A已保存后取消，B承接main revision保存，
  facade却因未收A回执拒绝B且继续存活。红态`input-target-independent-r1-red.json`保留；修订为安装baseRevision
  证明main特许单字段链并单调采用偏好事实，取消不得重授旧操作写回。原tu由私有已提交偏好提供当前默认，
  原ia缓存失效保持；旧grant/fallback冻结。82前端/160后端/原life33绿；最终独立24新反例加13文件266/266、
  实际原保存成功/失败后Undo两场通过，报告`input-target-independent-review.json`，旧REPAIR另存且失败原件保留。
  第四input native461c1508原生End证实collapsed caret，实际进入Cme→L2→fKe；原分段去句尾点号，工具仅接受带点
  合成句而拒绝，2本机/1替身（1拒绝），四场累计7本机/3替身/0真实。旧选区路径显式隐藏语言栏不等于设备门缺陷；
  工具须接受本轮固定句子的原分段形态并逐字校验替身实际返回的完整译文及Undo恢复全部原值，不能放宽到任意正文。
  第七input50cf3e98两次原鼠标模式switch保存false→true与revision1→2→3实际成立；2本机/1替身，七场累计11/4
  （历史1次拒绝）。原L2写回和目标chip已触发，截图及49字符值证明替身按无句尾句点的原分段返回；工具误期待
  自动补句点导致超时，修正为逐字核实实际替身译文，Undo仍核含句点原值，不修改产品填回语义。

## 19. 原悬停翻译闭合接入合同（实施中）

- TASK/BASELINE：延续§10完整P0–P5；baseline仍为`6698616c90022a791535ecc92af710a3fa5b4ea6`加当前未提交增量。
  GOAL是保留原Qw/sJe/T1/MO分段、延时与UI，接入同一批准服务；不把配置保存、合成DOM或单测当native通过。
- 可信move/keyup/mousedown到达时仅捕获私有ctx/节点快照，原定时器继续携该捕获；合成事件、public toggle、旧
  定时器与退役实例不能制造新操作。T1先执行原c2还原，再在Np前冻结实际原Text及祖先拓扑；私有投影若报告generated、
  replacement或实际文本不等原文则拒绝，不从页面class/id推断可信原文。不更改原UI或创建第二套分段器。
- hover采用独立begin/cancel/hoverOperation闭合协议，不复用输入票据/偏好保存能力。main从approved snapshot冻结
  hover开关、服务、目标、revision；仅Google/Bing/既有模型三服务与固定语种，拒多用途混合字段、getter及越界目标。
  全用途共享TextRuntime单文档4/全局8物理槽与512请求/1Mi字符累计预算；取消不提前归还实际在途槽。
- 原bO第七validator参数贯穿延迟提交；私有owned/inherit连接MO/a2/translator，cache与placeholder也须先获授权。
  模式/设置/导航/新操作取消旧资格。捕获正文仅内存，原文账本和Controller投影承诺保持。
- 实施差量：原位写使用账本ownsRenderedText证明私有受控write；离树Text用inspectDetachedOriginal证明原节点及当前
  实际target，并有独立target/祖先ABA观察。仅译文首段自身回填不误停后续段，网页同字节与离树修改仍拒绝。
  23项实际Chromium DOM核心检查通过（hover-ledger4df06468，0网络/Provider）；首场工具误用dispose失败保留。
  新独审HR-R1实际o2 loading插入误判已红→绿：精确clone L登记到既有私有target集合，再由原zp wrapper标记。
  HR-R2小步mousemove新begin覆盖旧ticket未取消已红，补取消旧main票据和单调事件提交序号，等待独立复验。
  后继HR-R2同红已绿；独审HR-R3原nge排队后退役仍写1次、HR-R4原OQe初始化调用MO错误要求已有owner，均已红。
  修复为nge最后同步commit在清loading/写DOM前复验，MO仅已有私有owner才继承且stale仍拒；每操作只清确切登记的
  loading clone。c5a888ad扩展30实际Chromium DOM通过，含原Qw/T1/MO/bO双段和6项loading清理；其它分段/服务/render
  helper及可信输入为替身，不能当native用户交互。最终独审14新反例/11文件191项零跳过PASS，HR-R1–R4均关闭；
  报告hover-independent-review.json限定代码/原函数/DOM组合范围。16场content累计50本机/34替身/0真实，最新
  9addc520在popup翻译点击后0请求，三处hover诊断未到，保留unknown，不把新修复倒推为历史原因。
- 原鼠标模式资格：原options #advanced 已有真实switch，经私有可信change回执消费后调用现有CAS，只允许可选布尔。
  原iFe/Kd/Ca/Oo/kM组合回放与Store/route/节点负控进行；不将本机触控能力强改为false或fixture伪造原UI资格。
  初候选119聚焦/12原链回放通过，但新独审DM-R1跨listener微任务过期、DM-R2 history.pushState路由往返已REPAIR；真实input
  fa9c8d38在原switch可信点击后device-event拒保存，证实当前原UI不可用。97b63f3b是工具默认checked假设失败，
  两场均正常stable各1本机0Provider；输入六场累计9本机/3替身请求（1被合成server拒）。不得将同JS栈模型回放
  当真实事件调度证明；修复必须绑定原native dispatch与精确activation，程序.click触发可信change亦须负控。
  修后device-native-fa67a172九场稳定：真实click/Space各保存1次；原生路由/节点往返先消费再撤销保存0次；
  程序input.click/label.click/label.dispatch及两ABA均0次。独审核实际事件与当前摘要，6文件127/127及固定原链16/16，
  限定代码/平台PASS；尚待完整原options整装复验。location.hash setter往返未证明旧漏洞，不能混作DM-R2；
  无事件同值checked往返不可完整观测，不声称覆盖。
- 验证：先实际原函数及反例、typed主通道预算/取消、完整装配，再新独立安全/并发审核；native按180秒/100本机请求/
  20替身调用上限单场执行，0真实服务，保留失败与累计账本。连续同路线两轮无新事实就换采集/实现方案。
  ACCEPTANCE为实际可信悬停可翻译/还原，旧响应不写、伪事件零请求、原文投影保持；未达门继续实施，不宣告整包通过。
- 后继坐标修复：实际原Qw的300ms去抖mousemove在立即Alt推进epoch后被正确拒绝，但原T1仍取旧W2/Q2，
  形成`$pe(0,0)`反例。capture现在冻结可信pointer坐标，原T1在同一admit复验后将副本交原$pe；不恢复旧epoch
  定时器资格、不改选段器。后继新独审51源（含12新反例）/27工具/9原函数限定PASS；完整native另验。第九场55858a58
  首mousemove未送达，未到该修复路径；工具须等待原设置窗口实际销毁和用户页焦点恢复，不能用close返回作关闭事实。
  第十场9a576c80已实际翻译与Controller原文投影成立，2本机/1替身；还原工具取双语容器中心落在行间，原aJe
  只接受实际Text范围。工具改为合成原文Text首clientRect、还原检查可见innerText（原qpe状态切换不必删节点）。
  第十一场91b6c2fc首Electron move仍未送达，1本机/0替身，原件保留；改用先前平台b89f已验证的CDP鼠标通道，
  继续精确坐标/可信事件/恢复屏障，不放宽产品门。三场均正常退出/身份稳定，累计11场12本机/1替身/0真实服务。
  第十二8f844d0b已通过翻译/Controller来源/还原，第二请求移开真实abort、晚结果已释放；逐字noLateWrite失败，
  截图loading仍在，尚待确定实际节点清理缺口。此场3本机/2替身，累计12场15本机/3替身；不外推无晚写回已通过。
  held-only102c602d为2本机/1替身且因果点平衡，但清理发生在指定move约7.58秒后并伴额外trusted输入，不能证明
  指定事件取消资格。实际o2/zp+生产guard的真实KeyboardEvent形状新红态已定位：无clientX/Y却污染last鼠标状态，
  同body首move的NaN比较漏retire；后继修复须仅鼠标更新鼠标状态，同时保留键盘epoch/capture及小步门，独审另验。

## 20. 原划词框架的本机纯翻译接入合同（准备与实施）

- BASELINE延续§10；依据固定原Pc/x0e/l0e/o0e/The/tT函数，证据为`selection-readonly-design.json`及
  `selection-readonly-probes.json`。原目录要求AI/selectionTranslation资格；Google/Bing/当前custom1不能自然进入。
  因此增加明确的本机纯翻译能力分支，保留原浮层/分段/纯文本结果，不能伪造isAI/isPro、bing-free身份或官方权益。
- GOAL为可信原选区入口→冻结真实Range节点/offset/文本/祖先→独立selection操作→原q0e/AXe/MXe/l0e/o0e/nA/dXe。
  main批准服务、目标、设置revision并共用512请求/1Mi/单文档4/全局8物理槽；与hover/input各自隔离，取消不早释槽。
  原tT public CustomEvent携ctx/service改为私有闭包信道，网页派发同名事件无效。原The同文本换节点旧Range反例须关闭；
  cloneRange是活对象，不能作为不可变身份凭据。旧响应、模式/设置/文档变化、新选区、关闭均撤销旧资格。
- 原栏切服务必须用canonical三服务窄CAS及新grant，保留原栏体验和当前旧操作冻结，不开放通用storage、不依页面服务字符串
  改端点。具体闭合协议与回执链按完整风险边界实施；不能为了省实现默默刷新关闭原栏或取消已有用户操作。
  begin只授权冻结服务/目标，不因模型Key缺失拒绝开栏；实际fetch在共享槽准入后才解析adapter。可信服务选择CAS
  成功后cancel旧operation并begin新grant；不要求先有成功译文。缺省继承page与显式相同服务具有不同后继语义，
  前者首次显式保存推进revision。input-target与selection-service两窄回执都携main批准的完整双偏好投影，防止
  某用途回执晚到/丢弃后跨用途revision跳号遗漏另一字段；只可跨同一安装base的批准窄变更链，普通设置仍刷新。
  原owned浮层/图标根按私有Node记录生成树，后继added/removed节点即使同任务移出仍登记；来源投影前先排空
  MutationObserver记录。登记失败撤销来源投影，不能把未知译文当原文；根或祖先移除重插仍撤销旧操作。
- 原图标f→uF会同步w1卸载已注册宿主后才open；仅同次可信control的一次性私有交接可消费这一条确切parent/remove记录。
  同步关闭前后复验注册host、open-shadow拓扑/文本和选区，额外mutation、异步关闭、替换或ABA都撤销；不能全局忽略
  generated根移除。主observer须明确覆盖每个已登记host/open-shadow节点的childList/characterData，document观察
  不会跨shadowHost。单树捕获或累计观察预算失败也统一撤销来源投影并退役；来源撤销恰好一次，阈值保持20k。
- 本轮不把纯翻译称词典/例句/朗读/Pro比较或AI原文反查完成。原词典流及例句HTML、vhe/A0e源文反查有各自未适配
  条件，须在后继矩阵逐项完成或核验，不能经纯翻译通道放行任意generalAIMessage。正文只留操作内存。
- 验证先固定原件/生产guard与协议反例（同文不同节点、节点/祖先ABA、合成触发、晚响应、原模态正常关闭/重试），
  再独立安全审核和一场有界native（≤180秒、≤100本机、≤20替身、0真实服务）。同假设两轮无新增事实即换路。
  这是P2子合同，不缩小完整P0–P5目标；最终还须真实用户入口/模型质量/Controller来源门及整体验收。

## 21. 原富文本输入的结构保护与当前编辑态分离合同

- BASELINE延续§10；依据固定原Aw/D2/L2和`input-editable-readonly-design.json`。GOAL是保留原输入触发、
  分段、语言前缀、目标栏、纯文本写回及Undo体验，同时防止旧异步操作覆盖新编辑、译文被当网页原文采集。
  现`contenteditable-unqualified`不是已完成；不能只开放该返回值。首次可行性对象为标准native CE的整框、
  局部选区、普通内联/BR/段落及open shadow；框架特有编辑器、跨不可编辑岛与自定义元素独立资格，不默认支持。
- 工程等价性：沿原Cme/Aw/L2/D2与既有input用途/预算，不新增通用编辑或HTTP接口。写回范围内继续原纯文本
  插入语义；选区外节点/顺序/属性必须保持。原fw的字符串包含判断不能证明结构完整，须补确切节点forest和
  冻结Range端点校验。每次await、focus、事件派发、编辑命令前后复验；仅在可证明零写入时继续原fallback，
  发生部分异常写入立即停止，不追加、不盲目回滚用户内容。原内容仅留私有操作内存。
- 来源工程选择：仅在本次受控写入前将确切editable根及参与节点登记为current-ui/source-unverified；
  不改未操作网页编辑器的既有采集语义。私有账本持续标记新增/移出节点，去属性、移出根或重插不能升级为原文。
  使用同文档epoch的闭合投影条目；PageSnapshot以有界独立当前编辑态字段提供内容，共读标为不可信UI状态，
  正文、选区、标题、链接、表格、browser_read及Research/Watch Evidence均排除该内容。不得投影旧草稿作原文。
  登记/观察预算故障须撤销来源投影；全局未验证页面复制或转述的语义来源不作完全识别承诺。
- Undo继续原控件，增加私有结构收据：保留真实原节点、child顺序、Text/属性及写后精确forest；旧detached节点
  也须观察。仅当前已写forest与原节点均未变化才恢复，保留原节点事件绑定；禁止innerHTML、克隆代替或盲用
  浏览器全局undo。Retarget从原操作正文发起新批准请求，只能替换私有已写范围，不以相同文字搜索认领其它节点。
- 当前编辑态协议为单个闭合`{mode:'current-ui',path:[],text,selection}`条目，不占DOM路径；正文≤100000字符、
  选区≤10000字符。PageSnapshot仅内存增加`editableText/ editableSelection`，与source字段分离；混合选区整体
  标为current-ui并清空原文selection。共读中UI选区仍独占上下文、关闭标签转义，ContextSource不保存其摘录；
  UI正文与visibleText共享原12000字符预算，总预算不增。browser_read/find、Research capture和Watch通道仅
  消费原有闭合source字段。原文读取epoch同时观察open shadow根、根集合与原生选区端点，跨world变化须重采集。
  私有编辑账本按节点身份标记，不以DOM属性证明来源；新增、移出、离树后迟到节点继续排除。现有结构投影与
  编辑节点相交时排除该结构，不能重放旧forest中的草稿；保留未受影响正文。该保守边界须在最终来源审核核验。
- ES-R1实证后，已登记Element身份与初始open shadow绑定有界保留，脱离树后也不能遗失其历史观察状态；
  后来attachShadow或后继新节点已有未观察shadow意味着存在移出窗口，立即撤销来源投影，不靠补登记当前
  children假装追回遗漏。原动态shadow补登记正控撤回，失败与修复证据保留。保证范围是已登记Node身份与
  可观察light/open拓扑；closed shadow内后来新造节点和未观察区域的新节点复制不可从隔离world区分，属于
  未资格语义来源限制，不声称全局识别。已登记节点即使移入closed再移出仍必须排除，不能借限制豁免。
- ES-R2：原生组合选区跨light/open shadow时，普通Range会折叠，不能用重建Range判定没有编辑态。使用
  getComposedRanges的真实端点与native选区判定；非空实际selection文本原样有界输出，不补造浏览器未选到
  的两端文本。跨树无法映射到同一Range且本页存在可见已编辑节点时，保守整体标current-ui，哪怕该次实际
  文本不含编辑节点；普通同树原文选区保持既有分类。该保守策略保持共读文本、避免伪原文证据和选区摘录落盘。
- ES-R3：epoch除DOM/open根集合与retarget后anchor/focus外，还核对所有原生composed端点及当前选区前10001
  字符。跨树正反选择及影子内部offset改变即使外层anchor/focus不变也须拒绝旧投影；不把方向或折叠的
  getRangeAt独立当作身份凭据。ES-R2/3实际Chromium反例和修复均保留，整体真实用户入口另验。
- 验证先actual原Aw/D2加生产guard的最小可行性，再反例红绿、独立来源/写回审核，最后有界native真实原入口。
  必测同步beforeinput/focus重入、节点/属性/祖先ABA、部分写后fallback、外侧forest/监听器、旧节点变化拒Undo、
  译文移出与全部来源出口。IME沿原可信门；物理OS IME尚未证明不能用CDP合成冒充。每native沿180秒/100本机/
  20替身/0真实服务上限；同路线两轮无新事实即换工程方案。完整P0–P5与未资格编辑器分支仍保留，不缩小交付。
- 原生可行性6ba81ebd的8场已正常完成/0网络。Aw两个正控的精确forest失败包含原execCommand正常的NBSP与
  节点重组，不能当网页攻击；另有原Undo丢节点身份、页面paste重入写另一editor、部分写后追加PartTranslated
  仍返回true的实证。原生beforeinput为0，合成页面重入不得称浏览器自然事件。详见同名analysis原件。
- 据此REPLAN标准CE的实际提交：保留原Cme/Aw提取、Mme/expectedWrittenText/forceReplace、分段、服务、目标、
  L2及控件，只将CE的Aw/D2实际写与L2 Undo交给私有范围计划/结构收据，不再依赖execCommand的外侧重组或多次
  fallback。完全位于替换范围外的原节点/属性/顺序保持；边界Text的必要拆分由计划明确记录并保证外侧字符原样，
  不能以全局NBSP归一化放过外改。所有focus/可取消beforeinput后复验，再以捕获的native DOM方法同步提交；
  后置input重入使收据失效，不追加、不盲回滚。此局部工程替代保证同一可见纯文本结果与原交互，增强外侧数据
  和Undo完整性，不重写翻译引擎。translation/dual、多行、整框/局部与open-shadow分别资格，不外推框架编辑器。

## 22. 本地配置备份的原子存储可行性合同

- BASELINE延续§10；原接点核对见`config-backup-readonly-design.json`。原`gBe`本地文件按钮、`mBe`设置历史与
  `N_`本地术语历史可保留；账号`yBe`的API Key同步开关不属于本地导出，不能借此导出凭据。实际原流程存在
  未等待即提示成功、逐库部分保存及k-only合并失真，后继必须修复。T65/T66和官方云历史仍单独资格。
- 当前实施仅存储核可行性，先不迁移真实profile或装配到产品。采用固定settings/glossary参与者的不可变块与
  单manifest发布，保持两Store既有schema/revision/clock和单实例同步语义。相较顺序覆盖两文件，单次manifest
  CAS/rename可发布完整版本对；相较单大JSON，普通设置写只增加小设置块和manifest，不重写8MiB词库及历史。
  哈希仅用于完整性/身份，不能代替原schema、配额、路径及FD复验；不形成任意文件事务或renderer存储能力。
- 块先独占暂存、完整写/fsync/关闭，再以不覆盖原语发布；同名块仅在完整字节/schema/身份一致时复用。manifest
  只准固定类型和直接引用，单调generation；提交读取最新完整状态，只替换本次参与者，拒绝旧基线覆盖另一字段。
  读者只消费已发布版本；损坏/缺失块或未知版本fail-closed，不回退旧文件。无法确认提交结果时由operation ID
  重读判定，不重复创建导入、不虚报取消。缓存必须随manifest或文件身份变化失效，不能为性能跳过变化后的校验。
- 迁移后不能因manifest消失就重读旧client.json/glossaries.json。首建需可验证的一次发布/迁移标记与恢复协议，
  在任何Store消费者开放前完成；旧文件字节保留。首建与每个发布失败点必须证明完整旧态/新态或明确拒绝，
  不读取混合态。外部未知字节、链接、文件替换均不自动修复覆盖；进程崩溃证明不称Windows断电保证。
- 最小验证包含双状态原子提交、独立设置/词库CAS、重复operation、块半写/发布/manifest失败、首建中止后重开、
  缺块/损坏/链接负控及普通设置写放大和读取成本。孤儿回收仅限本任务可证明不被当前/保留/在途引用的块；
  GC失败保留孤儿，不撤销已成功提交。历史保留数量、合并/reset与原UI协议在后继差量冻结，当前不猜测产品语义。
  受控故障工具入tools，原件留log；实现后新独立持久化审核，再适配全部Store消费者与原UI，不能仅凭此核交付T64。

## 23. 原子核的既有Store装配合同

- §22存储核经新独立审核关闭pin幂等释放缺陷后，接入现有设置及手工词库接口。主进程仅创建一个原子权威，
  popup/options/词库文件/输入偏好/正文重装均读取同一manifest；已迁移后不再读写遗留两JSON，原字节保留。
- 保持旧设置save每次成功推进revision、旧词库save每次成功推进该词条lastUserOpTime的语义，避免破坏窄偏好
  回执链。核新增仅主进程内部的闭合touch选择，须与本次参与者绑定，纳入幂等意图；只触碰被明确保存的词条，
  其余词条时间不变。备份整批导入默认仍不推进未变化参与者。输入不能指定任意revision或clock。
- 保留旧词库哈希CAS、元数据差量和整词条替换区分。新facade复用既有schema和错误分类，不形成新renderer能力。
  Store装配先合成双参与者/跨实例/重开/同值保存/失败原件验证，再独立复核受影响边界；未通过不刷新output。
- facade发布返回异常时，先按原operation ID查询；只有已确认当前committed，才以完全相同请求验证幂等回执并
  返回成功。发布前失败或损坏/无法确认继续拒绝，不创建新operation盲重试；三种写入口共享此规则。新输入
  总词条超限保留旧budget类别，持久化损坏仍按corrupt/io拒绝；词库请求信封维持plain/null及可枚举data属性。
- 产品历史与备份UI仍是后继子任务，不把当前无历史引用的GC当完整历史方案。主实例在启动和有限提交周期内做
  有界孤儿回收，失败保留原件并报告；不得因清理失败谎报已提交操作失败，或删除未知文件。长期总预算和历史
  引用必须在完整功能装配前闭合，未完成不宣告T64完成。
- §23新独立审核限定PASS：AS-F1/F2/F3的发布回执丢失、总量预算类别、严格信封三项均关闭，100项测试通过，
  类型/lint/格式通过；实际所有消费者同权威已静态复核。没有迁移真实profile或用本结果替代原UI完整验收。

## 24. 本机安全备份与恢复历史合同

- 延续同baseline及完整P0–P5，保留固定原gBe/mBe/N_/dw的布局、包含术语开关、列表、详情和冲突选择；
  原文件/成功回调改为等待窄主进程结果。官方云历史/账号/同步不在本机实现中伪造。实际原Kh保留10条设置历史，
  gv=4只是忽略字段数阈值。只读定位与协议依据见log/local-backup-section24-proposal.md所在本任务证据目录，
  它不是第二进度源；以下为正式工程选择，失效时按等价产品承诺REPLAN。
- 导出正向构造全部当前已支持设置和可选self手工词库，原顶层设置+terms形状与固定aibrowseBackup版本标记；
  不含凭据、账号、缓存正文、运行时文章术语、路径和内部revision/clock。旧原文件未知/敏感字段只返回固定类别及
  计数，确认视图明示未导入范围；非法已支持字段整次拒绝。自家完整备份精确往返，缺可选设置恢复批准默认。
  原文件以同一批准初始设置为底，不静默继承未包含的当前值。新增已支持偏好必须同步备份schema，不冻结功能子集。
- includeTerms=false不语义消费外部terms，不把词库作为提交参与者或跨桥/导出投影；同一原子权威仍验证当前词库
  块完整性，计划私有pin保留完整pair直到销毁（不是零磁盘读取或零内存正文承诺）。缺terms/空data不删现有库。
  库ID唯一，未包含库保持。同ID按原Q4保留当前
  active/useTermNameAsDomain，其余metadata导入优先；新self库默认active=true/useTermNameAsDomain=false。
  词条身份为[k,tl或空,domain或空]，保留旧顺序、新项附后、同身份导入优先；冲突重复身份拒绝，修复原k-only丢词。
  原dw当前选择不改整个事务，导入选择应用完整预览；关闭即取消，不留未完成Promise。reset仅重置本机翻译设置，
  留恢复前副本，界面明示保留手工词库和已配置凭据，不调用原未知全局/云清理。
- manifest v2新增两个不可变小索引settingsHistory/termHistory及有界操作回执。设置历史保留最近10次实际值变化的
  前态；同值touch仍推进旧revision语义但不造历史。术语保留最近10个实际变更事务批次，每批引用旧glossary块及
  改变/删除的库ID（最多128）；新建不存在的前态不伪造历史。恢复只改所选设置或词库，用当前新revision/clock，
  同次发布保留恢复前副本；历史删除只移引用，不动live。同批其它可恢复项不丢，按不透明ID授权，时间仅展示。
- v1严格有效pair经一次manifest发布升级v2空历史，marker/storeId不变、不回读legacy。坏/缺history fail-closed；
  全部普通Store写入也自动记录前态，不事后补历史。GC闭包含live、两个索引、全部持久引用、进程pin与准备事务；
  manifest变化即停止删除，未知/损坏/链接文件保留。回收失败不反转已成功事务。
- 沿用设置16KiB、词库8MiB/128库/总20000项；文件输入12MiB且解析前深度32门、解析节点200000门（100000不足以
  容纳20000条四字段词条加库元数据，预案上限在实施前修订，保留原词库产品预算）。manifest
  64KiB、设置索引32KiB、词库索引1MiB；活动引用96MiB、受控目录含临时/孤儿/未知文件128MiB，legacy成本另列。
  写前保留完整事务最坏空间，无法枚举或不足拒绝新写、旧状态仍读；不先删仍在旧manifest的历史凑空间。
  最大合法fixture必须证实预算可容纳；不得缩词库门迁就实现。原详情只按需50词分页，查询≤256字符/页≤200。
- 备份/恢复/reset/历史删除保存最近64操作回执（ID/意图摘要/世代/种类）；普通偏好不挤掉这些回执。相同ID不同
  意图拒绝，返回丢失按原ID确认；淘汰或无法证明为unknown，不生成新ID自动重试。数据、历史、回执同manifest发布。
  窗口/路由退役只取消未提交计划，不能把已发布改称取消；原UI只在committed后成功，unknown提供固定查询动作。
- 主进程准备冻结计划，renderer只传plan/history/operation不透明ID及原冲突选项，不提交设置正文/哈希/路径。
  精确options路由、文档代与私有可信动作票据复用现文件协议；dialog返回和commit前复验，变化stale重预览。
  每窗口1/进程2计划，5分钟或路由退役销毁，序列化数据合计≤40MiB；导出安全写复用合格文件策略。
- 验证先原未await/半成功/k-only红态与纯schema往返，再v2故障/进程终止/跨实例/64回执/12历史批次/128库批次/
  恢复再恢复/GC重开/最大合法预算，新独立持久化隐私审核后接原UI；native180秒/100本机/20替身/0真实服务。
  文件选择器代答如实标示。连续两轮无新证据、引用保护或合法最大输入不能满足即REPLAN；不以核PASS交付T64。
- 原UI刷新须使用只读通知，不能调用原O_的setSettings（实际经$oe/QRe/ow再次持久化）。原ow仅对
  fullLocalUserConfig订阅已提交安全配置；初读、事件与卸载用世代避免旧值覆盖新值，移监听器必须幂等。
  mBe/N_/recent读回只更新原状态，列表与错误共用请求序号；已展开安全详情按不可变historyId缓存≤10项，
  新列表移除失效ID，晚详情回填前再次核对当前成员，不能挤掉有效详情或把已展开项变成空对象。
- 本机功能限定门已由新独立上下文核验：原子核129项（120既有+9独立），37场111个受控退出进程；
  schema/service/file核心独立59项，原UI先后LB-U1–U8及原持久化hook反例全部红→绿。最终native采用自动
  归档工具的da331e9c完整16门与4d60fddb重开7门，各1本机/0Provider、正常退出/身份稳定；7回执与状态图完整。
  真实文件dialog/reset确认由工具代答，unknown以真实提交后替换回执资格UI分支，不冒充磁盘故障；原件与失败索引
  见progress。仍保留unsupported/device-settings console及退出页面刷新未完成告警，不将当前功能门推为零错误、
  满量性能或完整P0–P5通过。真实用户profile迁移仍未运行，output未更新。

## 25. 基础字幕原框架保留的可行性与接入合同

- 延续§10的baseline与个人本机授权，原Chrome Store 1.34.4 content身份不变。原Qg/a4解析、基础dCe/YSe、
  预取与Ndt/eCe时间轴/绘制优先保留；requestServerMerge、会员ASR、账号与遥测不因本合同获准。先验证真实原函数，
  不另写字幕播放器，不把本机native轨道夹具当YouTube/全部站点取轨资格。
- 实读更正：固定原Eu已有mutationSubtitleChange→handleTextTracks→handleAttachTextTrack原生轨路径；旧调查的
  “无native取轨”判断撤回，原件保留。整类Eu/Or还会注入、观察全页及removeCue，局部适配不得直接构造它并释放副作用。
  原ctx取Ke()；私有只读取已加载native cue，保留原wu/Ro/Ndt/eCe及vz→Edt→Cr→multipleTranslate→原codec→RC。
  Edt换行规范化、Cr变量/术语/分批都可能改变wire；首次资格只放实际原链解码后逐项精确对应raw目录的plain轨，
  显式源ID→局部sentence→wire旁表，不按重复文字或Provider回序猜。其它变换main调用前拒绝，不能放宽raw门凑通过。
  原wA会改传入item.text，须只消费专用clone保留下载内存预览；不得污染源表或当前格式。未来富文本需另有固定变换契约。
- 第三native已越过真实挂载/原文同步与主进程grant，卡于译文请求前；完整整装链补入既有glossarypatch/生产helper后，
  发现addClientTermReferences会产生严格合法的termRefs=[]，旧字幕transport错误地把“存在字段”都拒绝。仅接受固定
  protocol已验证的空数组作为无引用，typed字幕仍不携termRefs；非空引用与非法形状在main前继续拒绝，源ID/语言/raw
  门不变。不得为此删除原术语helper或绕开Cr；旧未整装helper的proof覆盖不足及红态原件保留。实际flow的owner一直成立，
  不据此前猜测改所有权架构；也不把离线缺陷声称为原native唯一原因。
- 空引用互操作及§26启动旁路修复完成受影响独审后，再执行一场相同媒体/120秒/100本机/20替身/2并发/0真实native，
  用途为验证原播放器的grant→实际请求→译文与剩余固定诊断标签。保留前三场累计3场9本机/0Provider，不重置；
  功能门与零页面异常门分别记录，仍须全部满足才判限定PASS。失败只跟随具体新事实修复，不能把旧结果重复当新证据。
- 设置语义实读更正：原options的“自动开启双语字幕”读subtitleRule.autoEnableSubtitle、写
  generalRule['subtitleRule.add'].autoEnableSubtitle；另有独立disabled偏好。原enableSubtitle是条件规则输入，
  不能冒充这个checkbox或原总开关。固定1.34.4的版本增量令autoEnable默认true，但不把缺省补写旧偏好文件。
  闭合boolean delta保留原add合并/读回/备份，guard同时尊重最终disabled及resolvedAutoEnable/autoEnable。
  本轮暂以optional generalRule.enableSubtitle=true作显式宿主能力许可，只有受控main setup能为首媒体场提供它；
  该工程门须在最终交付前替换为合格站点/明确原视频入口的能力策略，普通用户不能被要求手改隐藏JSON。
  原拼写subtitleTranslateService保持inherit/google/bing/aibrowse-model，原服务type/ID对一致。main还校验简洁模式、
  语言、服务/目标/配置和词库代，任何退役撤销旧请求。自动偏好UI、样式与原临时视频开关分别验收，不以首场setup代替。
  原ad/rn的默认简洁禁用集合SE不含subtitle；未写disabledFeatures时沿原许可，显式含subtitle或坏数组才拒绝。
  旧main把简洁模式缺字段一概禁字幕的oracle属于偏窄工程假设，按固定原函数反例修正，不改写旧失败或降低安全门。
  旧输入/悬停/划词目的不因第四用途获得额外权限。
- 首可行性接收已hidden且已有cues的真实轨，完全不写native cue或mode；showing/disabled轨、Windows原生video
  fullscreen的显示保持另项资格。异步/coalesced的TextTrack.mode事件不足以证明所有同task ABA，不建立假的模式所有权。
  后续等价方案须保持原字幕展示及数据不被覆盖，不能以收窄首夹具范围永久删掉已有功能。
- 源cue表不可变，ID、原start/end/text及顺序与原生轨道或已解析源逐项对应；group→sourceCueIds覆盖旁表须闭合。
  原FSe截断合法重叠、pCe显示延长与ZSe按text复用不能改写源事实。保留合法说话人重叠，显示时间单列；缓存身份至少
  包含私有媒体/轨道/修订、源cue/group、源文字、语言、服务/模型、术语与prompt版本，不把同字串当同视频。
- 媒体/轨道标识在私有文档world生成并绑定真实节点和文档代，不接受DOM属性、usageScene、公共事件或页面给出的
  currentPurpose作为权限。typed subtitle操作与input/hover/selection互斥，主进程绑定服务/语言/设置快照、操作代及
  AbortSignal，沿用共享物理并发槽；旧请求实际settle前不释放槽。字幕内容仅内存，不新增正文落盘。
- 首切片WebVTT采用源cue与原item的1:1闭合映射，不从有损JSON3合句结果倒推原覆盖；每轨≤4096 cue、
  每cue≤8192字符、总计≤既有单文档1MiB文字预算。源表复制冻结，严格字段、唯一ID、有限非负有序时间；合法重叠、
  零时长和原文字逐字保留。超预算/不支持轨道明确拒绝，不静默裁切；后续长轨分窗方案仍须同等覆盖证明。
- 主进程字幕会话准备接口仅收operationId/mediaId/trackId/trackRevision/sourceLanguage/targetLanguage/cues，
  不收URL、headers、Cookie或服务对象。服务/目标冻结；同媒体/轨道同revision的源目录须一致，旧revision不得回退。
  新操作（含seek窗口）撤旧代，最多512个已见操作、64个轨身份与16个未settle的解析器；取消先到也阻止同ID重开。
  译文批次ID与文字逐项匹配注册源表，语言不得变更；结果返回后再次复验身份。此基础类不自行发请求或授予文档，
  尚须typed runtime/preload/私有媒体guard接线与独审，不能把类测试当播放器已可用。
- seek窗口、切轨/切媒体、同src重载、服务/语言变化、停用、导航/关闭均撤销相应旧代。异步回调前后复核操作与媒体身份，
  旧代结果不得写DOM/缓存。监听器、timer、宿主与在途任务具备幂等清理；不能靠下一次mount才移除旧监听器。
- 独审SB-R1/R2红态补充具体oracle：同一native TextTrack的language/kind改变也必须撤旧代；真实HTMLTrackElement
  用native.track身份关联并观察src/srclang/kind、移出记录，不能仅按label猜轨。generated宿主及每个open shadow须观察
  subtree新增/移除（含回调前transient子树），防同task新增nested→新增late→移出late使译文洗成来源；20k累计预算及
  后开shadow失败保持。不得用模型跨shadow误投递掩盖实际观察边界，平台不可观测的属性ABA仍列诚实限制。
- 原Ndt经HTML入口的内容需闭合格式投影/严格转义；不得让译文生成HTML/CSS/URL，不能按imt类名信任生成节点。
  原Ro创建的字幕宿主及后继Preact更新进入既有来源账本，Controller/Source/Research/Watch不把字幕层当网页原文。
  VTT voice/ruby/italic等格式逐项资格，不以丢格式静默宣称原功能保持。
- 第一轮只读/函数级工具验证固定唯一接点及重叠、重复文本跨媒体、HTML反例，再形成产品接点。最小native使用可seek
  的24秒本机WebM与人工VTT，≤2媒体/3轨/32cue/8KiB/20替身/2物理并发，单场≤120秒、0外网/真实Provider；
  初始最多2场，同假设连续2轮无新增证据即换接点并同步本合同。不得用captureStream冒充可提前处理的录播。
- 初始两场已用完且不盲目重跑：23372814止于工具空label、没有媒体输入；红绿修工具后126d95f2真实首seek已送达，
  仍无原caption容器/0请求。只读核对找到具体接点失配：原wu检查rule.subtitleRule.attachRule，当前私有clone误设
  rule.attachRule，固定默认又无nested attachRule。先以实际guard→原patched wu/Ro/Ndt/eCe建立红态，修正确嵌套clone，
  并拒绝Ro按固定id误删非本操作的页面节点；全局ctx和其它样式/原规则不变。复杂启动Debugger方案尚未实施即停止，
  不以新增探针代替已可甄别的修复。实际native ctx内容仍未采，不能称除此所有启动条件已证实。
  修复及受影响独审通过后可对同一候选/同媒体再执行一场同预算native；失败先定位具体新事实，不连续无诊断重跑。
- 首场限定名为native-loaded-hidden-plain-original-subtitle-feasibility；autoPreferenceUi/autoPreferenceStopUi保持
  NOT RUN，显式启用来源为受控main配置，夹具只初始化已有轨道hidden并驱动固定媒体按钮，不写译文DOM。
  原流水线的实际预取、暂停、播放、往返seek与倍速逐项采集；最后普通nav.navigate验证文档撤销，不能冒称偏好关闭UI。
  showing、全屏、切视频/轨道与held晚响应后续单列，不给未运行项填PASS。媒体清单/5资产与工具均绑定摘要。
  资格工具持续保留本机网络门且合成最后一个生产onBeforeRequest监听器；旧selection7136场的观察器被file-only注册
  覆盖，network.local=0失效，实账为server3/fake2/real0，不据此声称Chromium全局零外网。旧原件与审核SN-E1/P2保留。
- 首场错误oracle在启动前按实际采集范围修正：旧uiErrors只监听原UI协议，既漏用户页字幕异常，也把未覆盖的原后台
  unsupported/device错误混作字幕结果。现在从WebContents创建起单独采用户页pageErrors并要求零条，pausedErrors也为零；
  原UI仅允许原7136实证的四条完整字串作为公开保留项，未知字串仍拒绝，白名单不适用于用户页。原uiErrors不删除或
  改写，报告匹配计数且不称零UI错误。新增字幕异常/缺采集数组反例必须拒绝；新独审已确认此范围替代对首场字幕承诺
  更充分，不据此关闭尚未运行的原auto/settings UI或完整产品错误门。
- oracle覆盖预取发生于未来cue开始前、暂停、resume、往返seek、0.5/1/2倍速、合法重叠、全屏、切媒体/轨道ABA、
  取消与迟到零写入、来源排除和原控件真实点击；每项记录media.currentTime与原DOM，不按墙钟猜同步。新独立安全/
  并发/来源审核后方可关闭相应限定门，真实站点/服务质量/观看性能仍分别验收，不由纯函数或替身PASS代替。

## 26. 本机客户端初始化与后台任务窄适配

- 延续同baseline、个人本机及P0–P5授权。本轮目的为修复新页面错误采集暴露的实际初始化拒绝，原件为字幕
  23372814/126d95f2各21条pageErrors及8条uiErrors；它们不自动解释字幕挂载原因，也不加入页面错误白名单。
- 固定原zy/Ac/Ax/J2的本地条件计算经过匿名指纹与fakeUserId/installedAt/userTag写入；readonly拒写会使本地
  条件失败，同名RPC返回空对象不能修复。用自含、闭合只读facts替代该本地条件接点，真实版本/语言、未连接官方账号
  状态保持可解释；不生成指纹、不扩大storage写权限、不构造会员、AB分组或安装史。原实验不命中，用户明确服务与
  划词等偏好仍生效。platform原语义为分发/运行环境枚举，不能填OS名；固定原配置的全部platform条件须与Windows
  原Chrome路径逐项核对等价，不能为避开实验静默删减本地适配。
- 最终受控配置固定disableRuleUpdate=true，并关闭原CM内嵌UI回调直接调用xM的旁路调度，正常四项UI刷新保留；
  只有Kbe配置门的旧反例不足以证明全部cron停止，第三native的lastRunTime拒写如实保留。原本地固定规则不删除、不伪称已更新。
  只在确切调度入口停止远端tags-config、dynamic-i18n及日用量report，保留原内置locale初始化、本地功能与宿主
  确定性请求预算。没有独立tags-config本地资产就如实不提供，不把拒绝写入伪装保存成功。托管域加速/营销任务
  分别证明本宿主不适用后在对应入口禁用，不借此删除正常业务。
- 固定原uE仅类定义与clearStrictTicks调用两处引用，get/set无alias/export消费者；孤立reset只写旧扩展共享存储，
  可在实证下去掉。有效限流仍走原Gm→facade getDelay及主进程单文档4/全局8/累计预算，须保留0/60000ms等实际
  原函数反例，不能按错误名删限流。原系统contextMenu本宿主尚无实现，专属后台刷新在无该能力的入口不调度，页面
  原UI/selection事件保留；不假报成功，不把这次初始化修复当原菜单交付。未知存储/方法仅补固定静态元数据诊断。
- 官方网络区域探测返回networkRegion=null及official_service_not_used，经原消费者进入missing_network_region；
  不返回连接成功、不猜地区、不放松CSP或网络门。原安全未知区域降级保留，官方服务与自有BYOK状态分开。
- 原t0的官方free-model初始化会尝试保存freeModelModeLock并产生未处理拒绝；当前闭合宿主服务仅
  google/bing/custom1，明确不参与该官方模式，在四包准确调用点返回isFreeModelMode=false，不保存锁或伪造本机状态。
  必须通过实际生产facade→原t0的各用途显式偏好矩阵，不能只检查输入对象未变。
- 四包保持固定原摘要与严格唯一接点，差量纳入现有patch ledger；生产不依赖TypeScript开发解析器、不新增通用
  eval/HTTP/IPC/文件/存储能力，原程序字节不入Git。只读调查/原型源码在受控tools，原件在ignored log。
- 验证先复用19项工具级原型，再补实际t0/Fr最终合并后的google/bing/custom1×显式划词开关矩阵、平台条件等价、
  本地规则/locale保留、无指纹/身份写入/远端调度的反例，以及完整整装/类型/lint与受影响回归。未知rejection先采
  固定方法名/存储key名/形状，只有编译期白名单元数据，无正文、值、凭据或任意异常文本。不为凑零错误吞异常。
- 与§25挂载修复按文件独立实施，新的安全/隐私独审覆盖共同候选后冻结，再按已记预算执行同媒体native。旧失败与
  累计请求量保留；源或新风险未变的历史独审可复用，不重开全部输入/划词范围。完整P0–P5、真实服务/站点与输出包
  仍各按原门验收，工程接点修复不冒称完整产品已交付。
- 后继native除绑定摘要及工具归档外，同时保存全部相对路径候选源码/配置/out的内容寻址副本，避免后续构建覆盖
  未提交候选；本机安装原资产和单独保留的合成媒体不混入该副本。历史126d95的36个实际out已按原绑定补归档，
  不补造已经变化的旧源码；旧绑定与独审仍按当时明确范围复用，归档缺口不改写成完整历史源码可复现。
- 第四场已首次真实显示原双语、两次typed/main ok，但计数文件截断写与读发生竞争使工具中断；该场不判完整通过。
  原子rename方案在Windows实际打开读fd时EPERM，原件保留并REPLAN为单生产者追加JSONL：换行提交、严格连续代号、
  已提交坏行不得回退，首行未提交不得造零；部分写失败保留尾部且阻止继续发布。读者可消费上一完整提交，parent
  server自身硬限制及最终accounting仍权威；最多1024条/16MiB，普通input/summary在child前后非并发写。工具需独审。
- SC虽名updateVideoSubtitleStatus，固定原后台实际仅Hm/RE/fa→jm/CQ/uu/vQ收集域名与观看时长，不控制原绘制、
  译文、媒体授权或功能状态回执。只停止其官方统计调度，uCe及Ndt/nd/R8其余行为保留，不伪造状态成功。
  feature_usage_stats的dC/BX/ZNe写入已由原函数复现；历史unknown是否同因仍保留unknown。无本机consumer的
  非text_side评分计数可跳过，原有效Cse/Lm与text_side/autoPin语义保持；BX只读返回须与原算法输出等价，显式
  pin/hover/hidden不得被默认派生覆盖，不能整域删除统计消费者或新增任意存储通道。
- JSONL工具11项独立检查/两场候选归档核验及SC/usage新产品增量独审通过后，执行一场同样预算native恢复完整
  媒体流程；候选源码/工具均冻结并归档。目的为验证已实际显示的字幕能完成暂停、seek、倍速、来源和撤销门以及
  当前零页面异常；累计账本承接四场14本机/2替身/0真实，不把工具中断场重置。未知历史仍unknown。
- 第五场cc75b663的24项功能事实均成立，但导航期间一条storage.set:unknown仍使整体FAIL。独审SNI-R1保留；
  实际当前卸载链已另行复现module.dispose→Uc→ro→rX→lb→GV在life仍有效时写referrer缓存，不能据此补称历史
  无栈错误已精确归因。工程修复采用每个私有module独立的retiring阶段：可信dispose入口在Uc前同步置位，仅停止
  rX的referrer缓存副作用，保留原页面状态转换、DOM恢复和全部清理原序，最后再退役lifecycle。新实例不得继承此位。
  活动实例同一非法写仍拒绝；不新增存储许可、不假报保存成功、不全局吞异常，也不先退役life阻断原Preact恢复。
  prepareRefresh会在dispose之前调用原restorePage，因此也须在该可信入口先beginRetirement，再读状态/暂停用途/
  恢复原页；仅module.dispose置位不能覆盖设置停用。同一retiring标记不能充当已完成清理的标记，另用disposing位
  防重入而不跳过后续Uc与finally。普通活动restore不借此绕过存储拒绝，迟到回调与新实例隔离继续验证。
  必须保留可甄别红态，并验证活动拒绝/退役不写、原状态与DOM恢复、幂等、设置禁用的同文档恢复及新实例独立性。
  受影响独审通过后，再执行一场同媒体/同120秒与100本机/20替身/2并发/0真实预算，功能与零异常门全部保持。
  累计承接五场23本机/7替身/0真实；取消事实只按实际回执报告，导航退役不得补记为显式cancel IPC。
- 后继原偏好场在原popup停留时新采两条UI unsupported，原件8e08b039保留。原xy的show_popup effect经I0/
  dispatchMessage被拒，原A9e只转de官方遥测；同实例ye.current一次门已证，不能把两条都解释为重复渲染。
  仅停该确切遥测调度表达式，保留一次位/boot/其余UI动作，纳入固定SHA/唯一接点ledger，不在facade假报成功。
  第二条仍unknown；必要拒绝诊断仅固定原RPC/storage key的编译期类别（未知固定unknown）及有限数字栈帧，不含
  参数、值、正文、URL、Key或任意异常文本，不增加能力或吞错。经新反例/独审后在下一有界候选采证，仍严格零UI错误。

## 27. 原字幕自动偏好与宿主能力分离

- BASELINE延续§10，先闭合§26当前退役缺陷，再实施本差量。目标是不依赖用户手改隐藏enableSubtitle，接回原options
  自动与disabled双checkbox；原私有媒体/源目录、原合句/预取/绘制、Key与任务隔离不变。首层仍限已loaded hidden plain，
  showing、原视频菜单/site覆盖、切媒体/全屏及真实站点为后继资格，不能据首层PASS关闭整项或永久删除原功能。
- 由主进程合法prepare/command创建的ActiveClient保存编译期native-loaded-hidden-plain-v1能力，不进入settings、
  backup、rawUserConfig或网页消息。通过独立内部参数给buildActivatedClientScript，缺能力不得因持久enable=true
  获得字幕；相同用户文档lease内复用现begin/grant，不再套无新增证明能力的媒体申请协议。main证明文档/实例/
  设置代/服务/预算，native轨事实由受控隔离world的原生getter与私有对象身份验证，不能声称main独立观察DOM。
- main创建字幕session须能力与原自动/disabled/simple、目标语言及服务门同时成立；begin与结果均复核原实例/代。
  guard存在由内部能力决定，自动false不发请求，后继原显式入口须仍可使用，不能把autofalse等同永久禁用所有字幕。
  原resolved→auto优先级、translationOnlyPattern、站点disabled及config.enabled保持，不用公共CustomEvent授予权限。
- 原固定defaults的rules=[]且无condition.enableSubtitle节点；已用实际bm/OG/r8e/Fr证明默认+版本auto增量下，
  在私有ctx clone中设置enable与合并前设置深等价。因此本层可在guard的allowsContext之前派生私有ctx，保留原Ke与
  所有其它字段、不改全局t0。合成条件反例已证晚clone不泛化，未来有此条件必须改为字幕专用预合并资格并独审，
  不能恒真所有站点或借能力清空不支持pattern。未资格提取器不构造、不取任意trackURL、不改原cue/mode。
- 先红绿覆盖无持久enable+默认auto、缺能力、legacy enable不能授予、原双checkbox的false/disabled/simple矩阵、
  原ctx不变与假公共事件；再类型/lint/受影响回归及独立安全复核。停用/设置变化沿§26先恢复后退役重建，旧物理槽
  实际settle前不释放，迟到结果零DOM/cache写。现媒体场仅作旧功能回归，不冒称原checkbox已点过。
- 最小原UI场独立于首可行性：真实原options自动off→on→off、disabled on→off及重新进入读回；同一合成媒体，
  单实例≤180秒、100本机/20替身/2物理并发/0真实，外网拒绝。逐步记可信点击、CAS代、媒体时钟、grant/translate、
  原caption和来源投影；held停用另有明确阶段。首次最多2场，同失败假设无新增事实即换路，不重置旧累计。
- 固定Y_的可见标题/说明在同一div.nav中，关联label与input自身文字为空。资格工具只在精确原subtitle路由、两个
  固定ID、唯一关联的connected/enabled checkbox和label形态下，用该nav的实际文字作诊断标签；定位、hit-test和
  注册节点身份仍是原label，生效事实另取input的真实change，不改DOM或编造文字。其它控件继续原textContent门。
  held索引只发布一次：先完整写受控pending，再rename到从未存在的目标，读者不观察半个JSON；不覆盖持有读fd的
  已有文件，持续账本仍用§26 JSONL。release/abort/实际Provider槽各记原事实，不把断连后的释放冒称晚成功回包到达。
- 设置重装会创建新的授权实例，原guard操作ID、facade requestId及字幕session generation可在新实例重新从头编号。
  不能要求它们跨全部设置代全局唯一。工具只在harness内把实际leaseId/nonce配对映射为有界诊断ordinal（最多1024），
  原配对不进报告/网页；按ordinal内验证ID唯一/代单调，typed与begin逐ordinal、操作代及raw源表匹配。缺授权观测不造零，
  空grant保留未归因拒绝/退役分类，未获grant不能作为typed依据；取消未grant操作合法省generation，不补造成功撤销。
- 第二场2c4b4185已取得五次原控件保存、重装、双语、停用和在途取消事实，原场仍FAIL。第一次保存从缺省创建
  generalRule时，实际配置与预期仅有对象键插入顺序差异；用纯JSON结构等值检查替换串行顺序比较，字段集合、值及数组
  顺序不变。原件按新判定回放仅剩零异常门。初始两场共10本机/4替身，后继在已定位背景调用和教程资源修复通过受影响
  审核后追加一场同预算验证。继续保留两场原件、累计账本及零异常门。
- 原教程桌面/手机两张PNG通过固定原options引用定位，实际从官方静态文件各取一次。保留同字节、尺寸和SHA，工作区
  外发包和Git不含原图。主进程在当前数据根读取两个固定缓存文件名，核对路径、大小、链接、摘要和图像身份，
  原界面以隔离协议显示。缓存缺失时仅在对应图位呈现缺失状态。运行时不请求官方CDN，既有CSP保持。合成验收复制
  同字节至新profile，记录复制与运行时读取绑定；取得公开静态资源的2次HTTPS独立于媒体本机账本。
  复验从原字幕设置页取得两个固定本机资源地址及解码后的原尺寸，随同同场开关、预取、取消、来源与零异常门判定。

## 28. 原服务页面与第一方安全凭据设置衔接

- BASELINE同§10；目标保留原Pae服务详情框架，在custom1精确分支显示hasKey及“配置/更换密钥”窄入口，打开已有
  第一方AI设置。原custom/type schema实际没有Key/model字段，不能把该入口声称恢复了不存在的custom1密码框。
  第三方Ur/Om/state/config/Worker始终不得收到Key；原URL保留固定transport sentinel，不当作Provider发送目标。
- main仅向已注册options主frame、固定#services/custom1路由、当前窗口/目标/epoch投影hasKey；它只表示存在，
  不等于发送目标授权、连接成功或官方权益。打开配置必须来自隔离preload观测的真实指定控件点击，并消费一次
  窄claim，不能只信任页面上报gesture或通用方法名。popup/side/content/子frame及过期请求拒绝，不接受providerId/
  URL/model/Key/headers等动作payload。主应用收到固定事件后调用既有openSettings('ai')。
- 实际Key保存/删除、endpoint/model及目标确认继续复用现第一方ProviderSettings、SecureCredentialStore和
  CredentialTargetGuard，不另造Key存储/读回或任意网络。打开设置时避免原options遮挡；返回只恢复仍有效的原绑定，
  重读hasKey，已导航/关闭的窗口不得复活。第一方密码编辑框成功、失败与抛异常都清空，不记录输入值。
- 先补实际原Pae分支与伪事件/错误frame/路由/关闭迟到反例、普通保存Key注入拒绝和导出/历史哨兵检查；必要类型/
  lint/受影响回归及独立隐私审核后，跑全新合成profile的≤180秒/100本机/0Provider本机场。原页入口→第一方设置→
  合成Key保存→返回hasKey→重开→删除；核对真实点击、DPAPI无明文及原world/配置/导出/日志无Key。首次最多2场，
  失败先分类；工具代答原生确认须明示，不冒充物理操作、真实连接、全部BYOK目录或会员资格。
- 原凭据按钮的隔离preload在window capture验证真实click并stopImmediatePropagation，原world后装观察器不能收到
  click。仅此按钮改用等价采集：固定控件身份/稳定hit、实际可信down/up与完整native投递回执，输入后唯一精确
  sender/frame/路由的byokOpen主进程受理，再见原窗口由visible变hidden和第一方AI设置从未开到可见。明确缺少
  原world click收据，不填造trusted click。其它按钮仍用完整共享点击门；动作本身不改为JS调用或新IPC。
  资格工具byokRequests只投影编译期method、真实sender/frame归属、同进程单调时钟、handler返回及hasKey布尔，
  未审路由仅null，不记payload/Key/Provider参数；dialog记录实际selectedResponse，目标确认与普通代答原语义不变。

## 29. 原翻译按钮跨设置刷新等待的可信意图

- 延续同baseline与原xie/oie按钮/服务保存屏障。9addc520原件可信点击后进入getPageStatus、跨设置重装约3.8秒，
  没有translatePage；历史原因保持限定。实际原按钮→production facade/preload与main authority已分别复现100ms
  成功、2000ms因1500ms gesture过期而丢弃同次操作；只删facade二次检查无效，不能延长全局手势窗。
- 将同一次翻译/还原意图在入口准入一次，绑定确切UI record、主frame/路由世代、目标文档及生命周期。等待状态或
  设置保存后，复验归属及实际采用的服务/配置代，沿原状态分支决定翻译/还原；不得使旧窗口/旧目标或新合成事件
  继续操作。准入时钟与已准入操作的所有权分别验证，操作有界、取消/关闭/导航清理幂等。
- 优先单个main-owned toggle；若原UI异步ensureService屏障不能等价移入main，可采用窄一次性意图回执，只有该
  固定动作可用，不提供通用命令/跨窗口授权。最终工程选择以实际状态机证明为据，不冻结失效实现手段。不得为快
  路绕过原save/fence/CAS、服务目录、模型目标确认或BrowserController用户文档约束。
- 建立真实原按钮→facade/preload→authority的慢状态红/快状态正控，再覆盖等待期间同URL换文档、换frame/路由/
  窗口、服务保存失败/并发、重复或迟到回执、synthetic gesture及取消。只关闭同次合法等待失效，不放宽其它gesture。
  受影响独审后复用原内容侧栏场的完整oracle/预算跑本机，旧9add失败保留，不由纯函数PASS声称原侧栏已过。

## 30. 独立字幕分组内核

- 延续T45与§25的源轨契约。先对已解析的字幕轨实现可独立验证的分组，用于后继按相邻片段提供翻译上下文。
  每组保存原cue标识及其顺序，源表保留原文字和时间。页面控件、自动开关、网络请求和播放器接入不在此内核内。
- 首版只合并相邻的短碎片段。相邻间隔最多0.45秒，最多4项、8秒、256字符。句尾、重叠、零时长、显式说话人、
  音效或带标记的片段单独保守处理。超出组预算的合法单条仍完整保留。预算属于可复验的工程选择。
  对含冒号、括号和换行的cue保守断组，以覆盖长说话人标签、组合字符及夹在正文中的音效描述。
- 验证无漏项、重项和改序，源文字与时间逐条保持。覆盖重叠和同时起点、说话人切换、句尾、预算边界和坏轨拒绝。
  内核通过可作为后继接入依据，播放器同步、真实翻译质量及界面另验。

## 31. 文章术语建议的来源校验

- 延续T20。输入复用已有限额的纯文本批次，模型输出限32条及32768字符。每条须携带段落ID与UTF-16半开区间，
  源术语逐字符匹配该位置。未知字段、失效原文、重复术语、标记和不可见控制字符整批拒绝。
- 当前批次已解析的手工术语优先，匹配采用NFC及小写键。结果是只读建议，该校验层没有持久化和外发能力。
  以合成段落验证来源、冲突、预算及更换正文。仅关闭独立校验内核，模型提取效果、跨批使用与显示另验。

## 32. 原插件与 AIbrowse 翻译工具分工

- 本节记录 0.1.19 的历史产品选择。后继普通标签页内任务契约见 §40。

- 用户选择从 Chrome 或 Edge 使用已安装的原插件。AIbrowse 的翻译入口转到自有工具界面，只补已确认的缺口。旧嵌入
  候选及证据留存供历史复核，常规应用入口不装载其界面或读取浏览器扩展目录。
- 首交付范围为T17有界文章上下文、T20文章术语建议及T45独立字幕文件上下文。用户主动提供文本或UTF-8 SRT/WebVTT，
  点击动作前能看到会发送哪些内容。复用现有已配置并确认目标的模型，模型文本始终置于明确的不可信数据边界。
  不读取页面、浏览器配置、账户、现有扩展或文件路径。正文、术语建议和字幕只在本次工作区内存中保留。
- 文章按空行分段，保留原译对照和段落身份。术语证据绑定唯一逐字命中的当前段落，已有译法优先，用户可选取建议用于
  本次工作区后续翻译。字幕按§30为相邻cue提供上下文，按完整cue顺序校验译文，原时间戳/编号及顺序保持，支持原译
  双语或仅译文。首切片接受无复杂样式的文件，遇到不可保真的结构时整次拒绝，并用中文说明。
- 主窗口既有IPC授权，一次一个工作区任务，主进程校验有界输入和发送目标版本。单模型请求30秒，工作区任务最多
  180秒和16次请求；取消、换页、配置变化或退出使旧结果无法更新界面。只通过原生保存对话框写用户主动导出的字幕，
  默认以独占创建保护现有文件。禁止自动发送、静默改换服务、落盘术语及自动重试。
- 验证同段文章翻译、证据负例、字幕时间覆盖、任务取消及导出拒绝，用确定性模型验证完整路径。本地应用冒烟与
  真实服务效果分别记录。T46转写、T36圈选、T52–T54图像/漫画和T56复杂文档另按各自输入与质量门推进。

## 33. T46 用户导入音频转写

- 第一条可用路径接受用户显式选择的16位PCM WAV，单文件最多20 MiB且300秒。无可用字幕时从本地文件入口
  生成逐段时间戳字幕，供同一工具独立翻译。浏览器媒体取得、长音频分块及真实识别质量仍分别资格。
- 在AI配置已确认的准确基础地址上请求固定`/audio/transcriptions`。用户填写转写模型，确认前显示服务地址、
  文件和提交范围。主进程再次校验授权快照和DPAPI凭据代，禁止重定向或回退。使用Whisper兼容的
  multipart文件和`verbose_json`逐段格式，无模型下载、自动取音或自动发送。
- 验证WAV块及实际采样长度，上传时去除非音频块和原文件名。响应最多1 MiB，段顺序、时间上界、文本完整性
  校验后保留为UTF-8 SRT。逐段文字须覆盖服务报告的整文，允许段间空白差异；拒绝孤立代理项及无法表示的
  时间区间。末段舍入以真实采样时长为上界，纯静音空结果有专门反馈。
- 转写使用同一物理任务槽和文档退役规则，单请求最多120秒。任一配置世代变化后不交付旧结果。音频和转写
  只保存在当前工作区内存，显式原生导出遵循§32。验证真实WAV、恶意或损坏块、时间越界、授权过期、取消和
  前端导入/导出。合成本机服务验收接口，真实语料的WER/CER与播放性能另验。

  [Groq 音频转写参数](https://console.groq.com/docs/speech-to-text)
  [OpenAI 时间戳与模型能力](https://developers.openai.com/api/docs/guides/speech-to-text)

### T46 长 WAV 分块

- 基线 `6698616c90022a791535ecc92af710a3fa5b4ea6` 加接管时§32–33工作树。扩展同一音频入口，保留原来可接受的
  单请求 WAV 和同一字幕导出语义。整文件上限64 MiB及30分钟，每块最多20 MiB及5分钟，最多8块。使用逐块
  构造的去元数据 PCM WAV，整秒边界及2秒相邻重叠，按源采样起点恢复绝对时轴。界面在提交前显示文件、服务与分块上限。
- 按顺序上传，每块120秒，整音频任务最多16分钟；逐块复验发送授权、凭据、文档及取消状态。单块错误、变更或取消
  立即停止后续请求，整次失败不交付残缺字幕。已受理请求的取消与费用取决于服务，界面提交前给出说明。
- 重叠区按共同采样时间及规范空白后的同文片段匹配，保留完整的时间投影。不把相邻的重复台词合并；重叠存在
  非唯一匹配、相互矛盾或无法无损拼接的片段时返回专门错误。验证块样本覆盖、两块时间恢复、纯静音、分块冲突、
  取消后零后续请求、配置变更及导出重开。合成协议通过后固定真实音轨、质量阈值和请求预算再验服务；分块冲突率
  使长音频不可用时改用经验证的词时戳或等价对齐，保留失败记录。网页取轨及真实质量仍由各自条件验收。
- 连续朗读补验选 LibriVox Mark Nelson 的《The Time Machine》第10章（约7分45秒）及出版文本。一次音频下载至多8 MiB，
  一次原文下载至多512 KiB，各自至多两跳、30秒。只在现有本机工具转换16kHz单声道PCM，保持完整时轴，不下载模型。
  获得文件后最多一次本机产品分块转写，总观察窗240秒。检查无重叠重复、单调时轴和可重开SRT，人工核对分界附近的原文和开头/结尾。
  任何源下载、选段、拼接或原文核对失败即停并保留记录。该场限单一英语有声书朗读，连续多人对话另需证据。
  [LibriVox 录音目录](https://librivox.org/the-time-machine-v3-by-h-g-wells/) [Project Gutenberg 原文](https://www.gutenberg.org/ebooks/35)
- 原取样获得同一录音的7,447,866字节，但Project Gutenberg端返回503，留存该次 `acquisition.json` 并停止。后继使用同一
  已取得音频及可直接核对的Atlantic版第10章原文，先确认朗读文字与对应版本。保留原分块、核对及一次执行预算。
  [Atlantic版第10章](https://en.wikisource.org/wiki/The_Works_of_H._G._Wells_%28Atlantic_Edition%29/The_Time_Machine/Chapter_10)
- 首个连续朗读原件 `workspace-long-continuous-a9f6a70b-c121-46f5-a498-d193035ee126` 在300秒块用尽120秒，
  产品停机、零外发且无部分字幕。调整本机的最大块长为240秒，完整覆盖原30分钟、同两秒重叠、最多八块、240秒时钟内
  的单章复验及严格冲突拒绝。保持每块120秒及整任务16分钟，仍按采样恢复绝对时轴。只在定域和独立审查后用同一录音验证。
- 240秒复验 `workspace-long-continuous-cf7c68c1-dcfc-4d40-a687-7fa43ea78fd3` 两块各在104,821ms及115,683ms退出，
  接缝产生不同正文并明确拒绝保存。PCM核对在232.9秒附近有超过一秒的低电平停顿。后继保留完整数字静音及普通两秒重叠规则，
  本机无完整数字静音时可选择末15秒中至少连续一秒、各声道16位PCM峰值绝对值不超过32的区间。
  仅在区间两边各留至少四分之一秒的可精确表达时轴上分割，按样本无重叠连续覆盖整个源，所有采样一项不少。
  一侧声道越界、找不到共同停顿或时钟不能准确表达时，使用原两秒重叠与冲突拒绝。不修改识别词判定，不裁去低电平样本。
  保留两个真实失败，新增单声道、双声道及错配反例，通过定域和独审后仅复验一次同章，核对停顿前后正文、时轴及SRT重开。
- 末句复核用于诊断单词差异。从原PCM取SRT第86条的原时轴8.18秒，只读复用已下载的small-q5_1和base-q5_1，
  各CPU两线程一次、单场不超过45秒，零外网。比对原长段输出、两个短段输出与Project Gutenberg版本的末句单复数。
  同源模型一致不构成人工听证或词级真值；单章正式结果和质量阈值保持。
  [录音标识与读者](https://archive.org/details/timemachine_sjm_librivox) [Project Gutenberg 末句](https://www.gutenberg.org/cache/epub/35/pg35.html.utf8)
- 重读正式oracle发现实际不通过的锚点为 `clinging hands`，与末句 `light` 差异为两处。对原第84–85条的
  441.360–446.720秒用同两种本机模型各一次诊断，线程、45秒和零外网保持。保留先前末句诊断，原正式结论不变。
- 产品服务另复用既有FLEURS封存的8条固定真值，不添样本或下载。英语4条、中文与日文各2条，每条一块、同small CPU两线程一次，
  每条45秒、整批180秒，失败即停。使用实际工作区本机服务返回、保存重开及同一英语WER和中日CER计算。
  同机原离线CLI结果12/78、19/79、7/127是本轮非退化的比较基线，须保留实际逐条差异、时间和原句数量。
  本轮验证产品保存链与固定朗读短句，连续对话、完整章锚点、播放器源和外部服务保持各自证据。
  首轮第三条 `en_us-1510` 走真实产品服务返回 `service`，按门停止。原CLI对同一条7.92秒录音给出8.00秒结束时间。
  先复验产品传给本机引擎的确切PCM及原始回执，区分CLI错误与末端时间校验；一条同样本本机复核、45秒、零外部请求。
  确切PCM未被裁去任何帧，原始CLI exit0且输出8.000秒，旧投影返回空。仅本机末条在10ms原粒度、起点在实际音频内
  且结束越界最多100ms时压回PCM末端。保留正文、其它时轴及Provider边界；在同一批固定8条复验一次。
  复验8/8保存重开、英/中/日分别12/78、19/79、7/127，与原离线CLI基线一致。普通桌面另用同一条真实音频验证取消、
  本机处理、7.920秒字幕及实际保存，30/30、exit0、8次原本机替身和零外部请求。原连续章锚点失败独立保留。
- 单词差异的独立本机诊断仅使用原封存441.360–446.720秒PCM一次。使用Windows已安装的英语桌面识别器、通用听写语法和
  WAV文件输入，最多45秒，零外网、无麦克风、无模型安装。记录识别状态和置信度。输出只用于对照两种Whisper模型，
  不视为人工真值或改写固定连续章结论。 [Microsoft 本机进程内 WAV 识别接口](https://learn.microsoft.com/en-us/dotnet/api/system.speech.recognition.speechrecognitionengine?view=net-9.0-pp)
  首轮循环调用返回NoAudio且未获可用记录。保留原件，只纠正为一次听写调用并即时记录结果，同一PCM和45秒预算再试一次。
  后继一次听写同样输出单数 `hand`，置信度0.3888且误识邻近词。结果支持把单复数标为待人工核听，保持原锚点FAIL。
  应用户定位要求，原片段另用同一本机识别器对等比较只差单复数的两个短语一次，允许起始冠词，45秒、零外发。
  这是有提示的声学诊断；置信度不能代表独立听证，不能用来改变正式识别阈值和锚点。
  实际 `desktop-english-contrast-0d3aab50…` 接近并列，复数0.93885、单数0.93487。原长文件第二块的真实引擎返回
  已含单数，分块投影与保存保持所收到正文；分类为输入短语识别差异，实际发音仍需独立听证。
- 连续多说话人的补验固定AMI `ES2012a` Headset混音和同一场次的人工词级标注1.6.2。只允许官方HTTPS根的两次GET，
  无重定向。先取WAV首2 MiB内的精确字节区间，必须返回206、可覆盖开头60秒的单声道16kHz PCM；再取人工标注压缩包，
  最大24 MiB，分别30/60秒。取前60秒中按0.5秒顺序第一个连续20秒窗，要求词边界完整，至少两个说话人各有10个时间词，
  无跨说话人的词序歧义。预先从标注固定每人第一个不受打断的五词锚点。不满足下载、音频或标注条件即停并保留原件。
  从原PCM无拼接导入本机转写一次，最多45秒、零转写外发。核SRT保存重开、单调有界时轴和两人锚点，保留英语WER。
  [AMI Project 录音目录](https://groups.inf.ed.ac.uk/ami/AMICorpusMirror/amicorpus/ES2012a/audio/) [人工标注及 CC BY 4.0](https://groups.inf.ed.ac.uk/ami/download/) [词级标注格式](https://groups.inf.ed.ac.uk/ami/corpus/transcription.shtml)
  首次固定音轨GET为HTTP 403，下载0字节，请求共一次。按停止条件未请求人工标注或运行模型，连续多人实机质量仍无证据。
- 按用户要求先试较简单的取样。AMI的独立备选固定UCSB Santa Barbara Corpus `SBC034` 的4.475–19.574秒连续双人对话和
  同场人工时间标注。最多一次官方WAV范围GET，4 MiB与30秒，无重定向，须为206和有效16位PCM。随后至多一次同场TRN
  GET，128 KiB与20秒。只对这段录音做一次本机实际转写，保持45秒及零外发，核双方预先固定且无重叠的语句、时轴、
  保存重开及英语误差。原音、局部PCM及标注只保留本机证据。失败即停选样，不再换批。
  [UCSB语料与许可](https://linguistics.ucsb.edu/research/santa-barbara-corpus-spoken-american-english) [SBC034时间标注](https://linguistics.ucsb.edu/sites/default/files/sitefiles/research/SBC/SBC034.trn)
  实际范围请求只有一次，连接未取得HTTP状态且下载0字节。后续未请求标注，未转写，原件保存在 `ucsb-sbc034-b2c4d16a…`。
- 用户要求定位两处传输失败后，以原系统网络设置各查一次原音轨URL的 `Range: bytes=0-0` 响应，20秒、禁止重定向，
  只收状态、已知拒绝头和异常分类，零应用层正文读取。比较既有失败，区分上游拒绝、代理拒绝和TLS/连接错误。
  这轮只诊断同源取得失败，原音频样本预算和停止规则不重开。
  AMI探针收到Apache 206，TalkBank返回 `ResponseEnded` 且无HTTP状态。AMI出现新取得条件，允许在同一官方两URL、
  原样本选择、下载时钟及数据上限内补做一次正式取得。保留先前403和探针，仍以实际PCM和人工标注完整性决定是否转写。
  AMI复验返回正确206和原范围，但30秒仅取得1,103,886字节。若实存前缀经PCM结构和原范围验证，可单独尝试原计划尚未
  请求的人工标注一次。只在完整前缀范围内求原先同一规则的最早20秒窗，命中的窗自然早于所有未收到的候选；否则停止。
  只重封装完整帧供本机验证，不重取音轨；原下载FAIL保留。
  原标注请求返回403。为判断应答是否随出站路径变化，准备对同一公开标注URL做一次一字节范围探针，使用本机已运行的
  Mihomo HTTP代理，固定目标、20秒、无重定向、零正文读取。此次诊断不改变产品直取、系统代理或采集样本预算。
  `ami-annotation-proxy-cause-20261130.json` 记录Apache仍返回403。已取得原混音PCM前缀，正式多人样本缺少来源匹配的人工标注。

### T46 当前网页的直链 WAV

- 从音频转写页单独点击读取。只接取当前用户主文档唯一可见且已载入的录播播放器的同源无查询16位PCM WAV
  直链。用户操作前说明会向当前站点重新获取这一文件；最多12 MiB、8秒且独占原生操作槽。拒绝跨站、分片流、
  受保护资源、未知长度与非WAV。
- 初版隔离世界网络请求存在站点Service Worker改变凭据模式的可能，独审REPAIR。改为隔离世界只采样与复核
  播放器。主进程复比同源，直接向固定已核地址发一次GET，无代理继承、重定向、Cookie或来源头。公网按现有地址
  策略校验全部解析结果且连接固定IP，HTTPS保留原域名证书验证。已正常打开的字面127.0.0.1站点可读取自身端口，
  其余非公网和域名回环地址拒绝。拒绝依赖当前站点登录会话的文件，保留手动导入入口。
- 原生结果必须匹配当前标签与文档、播放器身份、源地址和媒体时长；取消、切换、同文档导航及UI退役丢弃迟到
  数据。成功返回经主进程校验的本机工作副本，与手动导入同用预览、转写确认和保存。重新获取音轨不提交给模型，
  模型地址变化仍由§35拒绝。当前范围用实际网页媒体、Range/同源GET、导航/取消反例和请求账本验证。
- 补充真实公网条件使用 WPT 发布的固定 `media/speech.wav`，隔离临时profile仅允许该URL最多4次普通浏览器GET和1次
  应用直连GET。核对Chromium媒体元数据、同源、直连Host/SNI/证书校验选项和无Cookie/Referer/Range，确认后只显示本地
  音轨。网络、媒体或PCM不匹配即停止且保留原件；禁止把媒体发给真实模型，也不据此外推直播或会员视频。
  [WPT 媒体夹具目录](https://wpt.live/media/)
- 本机公网直取的简单复核只用产品相同的系统地址解析，检查 `wpt.live`、`mdn.github.io` 和 `webaudio.github.io` 各一次，
  不访问页面或下载音频。三者均缺合规地址即停止选样，保留解析分类。仅存在可用地址才另固定同源公开WAV样本和验证预算。
  实机三次均仅得产品判为保留地址的应答，零HTTP，停止本机选样。原直取反例与浏览器播放证据的适用范围各自保留。
  另按用户要求读本机 `wpt.live` 的一条地址路由和TUN状态以定位保留地址来源。只记录地址类别及命中接口，
  无系统设置、代理配置改动或额外HTTP验证。
  `wpt.live` 实机命中198.18保留段及正在运行的Mihomo TUN，端口7890由同名进程监听。产品的地址门在HTTP前拒绝。
  [Mihomo DNS 假地址模式说明](https://wiki.metacubex.one/en/config/dns/)

### T46 0.1.19 内部验收裁决（2026-11-30）

- 用户接受选包源码 `4081a0476b7f196cf5adc36082f364ced2424e56` 的T46现有覆盖。允许在同包其余适用门满足后提交最终阶段审核。
- 2026-11-30新独立阶段审核已按此限定裁决与本节各功能证据判定选包GO / PASS。Windows x64内测选包在 `output/`，
  实际构建身份、E4和E5原件索引见 `doc/tasks/progress.md` 当前结论。
- 现有覆盖包括英中日固定短句、实际本机长文件分块与SRT保存重开，以及有界网页直取的本机成功与拒绝验证。固定英语长录音的
  `hand/hands` 锚点FAIL保留，实际发音未完成独立核听。连续多人质量因来源配对标注不可用保持待证；真公网WAV直取因本机
  Mihomo解析的保留地址保持未验。三项作为该包限定内测的已知限制，不授原子项PASS。后继包须核其适用性及裁决范围。

## 34. T45 已处理字幕随网页播放器同步

- 真公网播放器补验单独复用WPT公开 `media/speech.wav`。普通浏览器可获取元数据后，产品显式导入三条以内的合成字幕并绑定当前播放器。
  每场至多4次该URL的浏览器GET，最多一次启动。验证暂停后取时、向前寻址、同文档导航撤销，以及字幕正文只显示在可信应用区域。
  公网场主进程直接取轨和模型提交均为零。若媒体不足1.5秒、元数据或目标绑定不匹配，立即停止并保留请求原件。
  [WPT 媒体夹具目录](https://wpt.live/media/)
- 顶层公开音频场共2次浏览器GET、零主进程直取。播放器可暂停并定位，但主导航报告 `ERR_FAILED`，等待字幕同步超时，保留原场。
  单次诊断将同一音轨改由无脚本的环回HTTP页面嵌入，DOM中仍须取得同一公网媒体的真正元数据，且页面提交并进入正常Tab状态。
  仍核对暂停寻址、字幕未进入网页、回跳清除、同文档导航撤销；最多3次浏览器GET，仅固定WPT路径，不传来源页头，公开子场零模型
  提交和主进程直取。失败即停。该夹具验证公网音轨与已提交常规HTML播放器，顶层媒体导航和真实站点页面按各自证据记录。

- 从翻译工具的字幕预览显式选择“同步到当前网页”。当前 HTTP(S) 用户标签必须有唯一可见、已载入的 HTML5 录播
  播放器；无匹配、歧义、直播与当前切片不支持的跨框架播放器给出反馈。只读播放时钟，显示沿用原 SRT/WebVTT
  cue，支持重叠、暂停、进度跳转及倍速。已导入原文、双语或译文按实际选择显示，保持文档和时间戳。
- 网页侧隔离世界仅持有播放器私有引用和读时钟所需的有界状态，不接字幕、凭据、媒体路径或网络能力。字幕保留在
  应用可信文档内，在原生网页视图下方显示。用户切页、导航（含同文档 URL 变化）、换源、关闭同步或离开浏览即退役；
  超时清空字幕，单次原生读取未结算期间不并发派发。无自动请求服务、导航、抓取字幕或取得音轨。
- 先验固定时钟、重叠、seek、倍速、导航、媒体失效和迟到结果。用可控网页原生播放器验证视觉与时序，随后只对已有证据的
  站点宣称可用。依赖特定站点读取原字幕、预取或全屏接管的效果在后续按相同原时轴和安全边界验证。

## 35. 工作区发送目标与真实文字模型资格

- 文章、术语、字幕与音频在提交前显示该任务的接收地址及内容范围。受信 UI 发送所展示的基础地址作为一致性预期，
  主进程只用当前配置中的实际地址和凭据。显示地址与当前配置不一致时零网络并提示刷新；在途配置或凭据变更撤销旧结果。
- 复用§14已确认模型与DPAPI绑定。先执行零网络资格。`workspace`模式仅向同一固定服务使用实际工作区和 Provider，
  只提交合成文字；最多5次串行POST，无重试、重定向或回退，产品单次30秒、资格整场330秒。首个401/402/403/429
  或两次连续失败停止；术语缺失不伪造采用步骤。请求台账、语义条件和可保存的合成结果独立记录。
- 样本为同一歧义段的独立/带文章上下文对照、具有原词偏移的船名建议及采用后双段一致性、跨双cue英文转中文与时间轴。
  孤立段无唯一歧义答案，成功仅限本次语料、服务和实际工作区，另有真实原生UI的本机替身证据。音频、视觉和站点仍独立资格。
- 首场 `model-live-73702125-53f7-449d-b5bc-8efc28020e07` 共3次真实POST，均HTTP 200。两种文章结果保留17条鱼、否定、
  代词和段落结构，均为岸边译法；本案例没有显示相较孤立段的改善。T20结果未通过产品协议，采用步骤0请求，按连续失败
  停止，T45未运行。后继只作两次串行请求：用原T20合成夹具增加内存形状诊断（仅保存闭合失败分类）和首场未执行的T45
  合成字幕。任一账本不重置，不重复已通过文章请求。若诊断与历史结果不同，历史失败根因仍记未知。
- 诊断场 `model-live-288e36fe-374d-423e-a1fe-3672b6f1dc4f` 两次HTTP 200。T20记录重复术语，首场未录投影的失败根因仍
  记未知。T45合成字幕实际保留17、否定、两条原cue及时间轴。修正工作区提示并只合并经完整校验的同一词、同一译法，
  保留首条可追溯来源；冲突或无效来源拒绝，历史校验模式保持严格。后继 `workspace-adoption` 最多2次串行请求，
  只复验同一船名建议和采用后双段实际使用，缺少实际建议则停止采用，保留此前两场5次请求的原件和账本。
- T17消歧补验固定同一句的孤立、动物和施工三场。仅用已确认同一文字服务、最多3次精确合成正文POST、串行无重试，
  遇鉴权、余额、限流、超时或协议失败立即停。对照句保持字面相同，两组各含有界上下文，核验物种/起重机两种译义、
  前段17与否定。孤立句仅记默认译义，两组语境判定不外推长文跨批行为。

## 36. T36/T52 圈选、本地预览与图像发送边界

- 当前执行身份沿本轮接管基线。用户从活动普通网页显式进入圈选。主进程捕获一次网页视口，归一为单一1×栅格后
  在可信界面冻结显示；浏览器缩放、设备像素比与界面缩放均映射到这张预览的实际像素。同页滚动后重新圈选获得
  新快照。无桌面或其他窗口捕获，无网页脚本、DOM注入和自动网络请求。
- 选区按屏幕拖动映射为整数像素，向内取整，主进程严格核对闭合矩形并从同一快照裁切。预览能取消和重选；会话
  最多1张视口、1份裁片，仅内存。限制 12,000,000像素、4096像素边、12 MiB PNG；活动标签切换、同文档URL
  变化、导航/崩溃/关闭、应用UI退役及超时撤销，复验失败禁止交付或上传。选择延迟到期只显示重新圈选提示。
- 上传合同为专用单次确认，只允许主进程持有的裁片身份。界面展示精确裁片、尺寸和接收端，发送目标、裁片ID、
  文档及凭据代在发包前复验；整页快照、页面地址、站点Cookie和凭据不属于请求载荷。复用实际已确认且支持的视觉
  服务，兼容性以协议和真实语料为准，无静默回退。T52闭合框坐标、阅读顺序、多语质量及低置信处理另验。
- 验证先用有颜色边缘哨兵的受控网页，在实际Electron对比100%/125%设备缩放、浏览器zoom、滚动前后、反向拖选、
  撤销与导航迟到。验收每个裁片像素无选区外内容；网络替身核实际body，真实质量按样本及请求预算另验。
- 固定本机OCR模型补做三张合成图片，每张一次、每次15秒且零网络。分别验16/18px中英日横排、12度旋转横排和
  右列先读的双列纵排。保留真实字面、行/列序、框及置信度；闭合IoU至少0.55且单个预期框唯一匹配才记框通过。
  用独立墨色实际范围作为参考。底层引擎数据诊断不能折抵原生UI或真实视觉服务。
- 本机引擎对固定两列纵排读出正确字面却返回左列在先。圈选主进程仅在所有结果为清晰中日文字、按真实裁片比例为细长
  框、纵向相交且横向互不重叠时，以右列先读预览与后续确认正文。其它形态沿识别原序；框、置信度及正文保持。
  该处理不改变OCR引擎、PDF页布局、视觉服务协议或发送授权。小字框的原IoU阈值和失败记录保持。
  后继只在原生桌面复验同一纵排合成图一次本机识别，先核预览的确切两列及框数，再明确确认一次本机文字服务替身请求。
  替身逐段核正文及次序，识别前后无图片编码发出，零外网。其它步骤复用固定8次本机请求；任何原生、顺序或发送断言失败即停。
- 小字框新诊断只读既有三张合成图与真实引擎原件。检查外围背景均匀的清晰小字横行，能否从框内高对比像素收紧
  框并保留保护边。先证明原四个小字框仍唯一按顺序匹配且IoU至少0.55，旋转、纵排与不能确定背景的框原样。
  只运行一次重算，零模型、零外网。有效才在圈选本地原生入口增加受预算的处理并复验；不变更选区、图片发送、文字、置信度和顺序。
  原型四框IoU 0.794/0.777/0.783/0.796。Windows网页圈选本机路径对物理高12–36像素且宽至少为高3倍的清晰框检查相同裁片，
  总计最多250,000像素，要求不透明同色外圈和高对比字墨，保留全部异色像素与两像素保护边且不扩大原框。
  像素、背景或气泡合句内容不能确认时沿用原框。站点漫画、PDF和在线OCR继续走各自路径。
  `01cdfaed…` 在100%设备缩放将旧图四行字墨按原尺寸布入单视口，不重采样。真实圈选、预览、确认分别核四框IoU
  0.873/0.757/0.763/0.791、四行同序和一次仅文字的本机替身请求，原生30/30、exit0；同构建纵排与气泡回归29/29、exit0。
  该实测量度仅覆盖高对比固定小字及原合成/纵排路径，图片实景复杂背景仍按其能力范围验收。
  验收工具的模型目录由本机进程环境 `AIBROWSE_NATIVE_OCR_MODELS` 提供，产品仍通过原生对话框选择。
- 可见视图可能早于首块Chromium合成面就绪。已有 `workspace-native-qFSOPu` 精确记录此原生拒绝。仅对该固定错误在
  原5秒预算内再等120ms、300ms补采，逐次复验原文档与实际可见状态；成功像素仍只交付一张。其他错误、取消或失效
  不补采。此调整维持同一活动标签和冻结图像契约，无外发、额外权限或自动服务重试。
- 前台原生视图仍可能被Chromium判为hidden；`workspace-native-VsHQk3` / `TsWTNz` 的单纯等待均失败。
  `workspace-native-P30jyG` 仅作诊断，组件通过有界临时暂停后台帧节流重新取得合成面。产品只在同一固定错误后
  暂时使用该机制，成功、失败、取消和到期立即恢复原值，所有请求保持单槽与原5秒预算。应用窗口的帧策略可能在该短窗内
  同受影响；必须用未插桩候选复验100%/125%及零泄露，不能把诊断场记为通过。

## 37. T53 漫画成图的纯色气泡路径

- 先复用已确认图像的有序识别、框与译文，验证本机成图。对识别清楚且互不重叠的框，检查边界纯色、内部油墨可分离，
  在内存消除原字并布局目标文字。只更改原始像素框，对照保留原图。气泡不满足或文字无法排完时整图受控失败，可返回
  原图和已识别文本。不得把旁注或自带译文框称作真正成图。
- 纯色分支用合成原图验证框外逐像素、残字、字体可排版及原译切换，再用有许可的代表样本对照。网点、图案、彩底复杂
  背景以及纵排识别须另行资格。T54逐站点实际加载、图片绑定和懒加载；候选站点范围以实际验证记录，不外推原插件列表。
- T54首个适配范围为 Pepper&Carrot 英文第1集标清页面。官方HTML的原图为同源 JPG、title 为 `Page N`，已观察到原站
  页面正文，未见该页面启用浏览器懒加载。当前入口定位视口重合最大的已列图片，身份按集、序号和固定同源资源路径复核，
  只复用原页已解码栅格，无网络二次取图；未完成加载、损坏或未找到分别反馈。不进入其他章节、高清/并排模式或其它站点。
  先执行无网络的原生脚本定位、加载/错误与跨源反例；真实桌面适配与图像/复杂布局质量分别判定。
  首次站点场用隔离临时profile导航固定英文第1集，最多35次同源无query GET，禁止第三方路由和真实模型请求。
  验收滚动到第2页后定位编号与实际解码尺寸、选整页像素尺寸保持，按失败阶段记录并停止，不自动换站重复。
  [官方英文第1集](https://www.peppercarrot.com/en/webcomic/ep01_Potion-of-Flight.html)
  [原图来源与许可](https://www.peppercarrot.com/en/webcomic-sources/ep01_Potion-of-Flight.html)
- 扩展同一站点至英文第2集六页标准清晰度。适配器逐集固定主页、图片文件名与页号范围，复验祖先不可见及图片惰性加载后
  的结果变化，不主动请求图片。第二集原生资格每轮仅固定官方入口、最多42次同源无query GET、零图片或真实模型提交。
  验收第2页原尺寸、第3页重新进入及两页队列顺序。超限、站点结构漂移或输出不符时停并留原件。
  [官方英文第2集](https://www.peppercarrot.com/en/webcomic/ep02_Rainbow-potions.html)
- 用户选择当前章页面后追加本次队列。可返回浏览选下一页，整页实际成图后才记录原图和译图。队列只在同一标签文档及同一
  URL的会话内有效，按页码排序，内存最多32 MiB编码字符；切换标签、导航和进程关闭后不恢复旧图。不替用户确认任何上传。
- 代表图像核对使用本次捕获的第2集第2页和第二格固定瓶签区域各一次，运行已核验本机OCR，分别预算15秒，零网络。
  对照公开文本和可见图样记录倾斜标签的文字、阅读序、遗漏和误认。识别失败或纹理不满足成图门时保留原图，独立报告。
- 第1集第2页气泡中的一行可能被识别为多个框。已明确选中一个气泡时允许用户把相邻识别文字合为单段，主进程只能按
  当次收据排序合并原文字和外接矩形，依旧确认后只发文字。成图在相同矩形中优先纯底规则；单一浅色缓变气泡可用原
  图边缘拟合底色并只修补相连深色原字像素，孤立暗点保留。遇到高频背景、透明、低置信或深色边缘时保留原图。
  真实原件固定为已捕获的第二格气泡；每轮使用同一PNG、至多一次本机替身POST，无外网。首次鼠标圈选使同一行的缩写断成
  两框，后继只在闭合几何及英语缩写后缀命中时恢复断点，提交前显示实际合并正文。逐像素核对框外和原图切换。
- 实际同一气泡初版成图虽框外零变化，人工重开仍可见原英文残影并有中文孤行。改用已经验证的墨色区域和框内紧邻的描边，
  以紧邻未改像素作边界插值，换行时避免把末尾单字拆到新行。仍以真正消去原字、译文可读、没有框外变化及原图可回看作为
  成品核对项，像素计数不替代人工核对。

## 38. T56 复杂 PDF 解析与本地识别资格

- 夹具包含双栏、按行列有真值的表格、`E = mc²`、全扫描及同页原生文字与扫描内嵌。先核结构与图片覆盖，不能由
  页面存在可选文字推定扫图区已翻译。`pdf-fixtures.py`仅生成合成文档；原件经PyMuPDF重开并用Poppler渲染验视觉。
- 优先评估独立、离线、无脚本且有界的PDF.js页面模型。逐页保留不可变编号、原文区块和来源坐标，公式原样保留，
  先拆必须OCR的区域再按列/表格ID翻译和排版。导出译文和双语均需重开逐页复验。盲整页转图片或云服务成功状态
  无法证明同一页两类信息、数字或公式保真。先在隔离目录进行PDF.js 6.5.438资格，之后以同精确版本进入构建期依赖与单独解析器资产。
- 控制两种数据边界。几何分析消费解析器给出的页面矩阵、行文字和窄化图形操作；保留贯穿同页的顺序、封闭表格的行列格、
  栅格区域及坐标。解析器在单独的受信沙箱文档运行，仅接收用户选择的PDF字节，拒绝外网、导航、弹窗与权限，主窗口继续
  沿用原资源CSP。每页形成可审查覆盖状态。注释/表单外观、不明矢量、额外列、偏置栏和相邻不明上标均保留待核状态。
  单独沙箱、闭合投影与收尾已独审限定PASS，发布ASAR与适用加工不在该结论内。
- 原生文字页先复用现有文章工作区输出协议。用户展开并确认一页，展示确认后的实际文字服务地址和目标语言，发送顺序
  已确认的一组文字段。包含扫描待识别区域的页保留原文和位置，不把只处理文字的页作为成品。纯数字格和明显含运算符的
  公式段原样显示；译文须一一映射到原行或表格格，并保持数字字面量。只显示译文预览，译文和双语PDF的分页保存另验。
- `workspace-native-1e0jEn` 已在普通Windows Electron入口验证混合、扫描和坏PDF、输入后零自动提交、确认首个完整文字页
  后仅发送14段实际文字。模型替身保持记录17、表格纯数字格及公式。后续真实文字资格只用同一合成页14段，对现有明确授权的
  DeepSeek文字服务最多一次串行POST，不提交PDF字节/文件名/公式、其他页或用户文件。以每段原译、数字、否定、表格词和
  缺漏为oracle；401/402/403/429、超时、协议或语义不符即停止。此场不折抵扫描OCR、真实文档或导出重开。
- PDF扫描区由用户逐区选择，读取最初已选择同一份PDF的内存字节，沙箱重新计算区号及位置后只渲染这一已知栅格区。
  主进程核对PNG、大小、独占的本机OCR任务和取消，并与圈选共用本机OCR入口和物理槽。识别结果按实际框恢复到页面坐标。
  源文本与栅格重叠、框不确定、无结果或其他未解释区域继续显示未完成。混合页的可选文字仍使用原身份。全页覆盖明确后
  仍需点击确认才能将文字发送给已显示的服务，PDF与PNG留在本机。译文或双语成品的对照和重开仍需单独验收。
- 同尺寸且已完整识别的原生、扫描和混合页可分别保存译文与逐页原译配对PDF。已选字节、页覆盖和扫描框只在主进程当前文档
  内存保留；新选、退役与解除隔离渲染器后旧任务不能回填。先在隐藏受信文档依坐标布局正文与表格网格，然后用Chromium本机
  打印。不能在框内按规定字号完整布局时给受控失败；用PDF.js重开核对每页文字，双语原页保留可选文字并限制非渲染对象。
  导出前拒绝输入包含附件、页动作、外部内容引用及其它已识别的活动字段。适用体量按16 MiB、24页输入及16 MiB输出限制。
- 原生另存确认后在所选路径的文件系统上暂存、flush并原子硬链接，无覆盖。提交前可取消，请求已进入提交时等实际终态；
  清理失败显示结果及暂存状态。异尺寸、复杂背景图、脚注及尚不支持的合并格、跨页表与输入页旋转另行资格，旧原型证据保留。
  [Electron PDF 输出接口](https://www.electronjs.org/docs/latest/api/web-contents#contentsprinttopdfoptions)

## 39. 本地 OCR 与 ASR 路径资格

- 用户允许试探低成本本机部署。LunaTranslator仅只读定位实现与包内模型，版本10.16.5.6自带PP-OCRv5_mobile和
  ONNX Runtime；识别使用检测框、识别模型与字典，支持简中、繁中、英、日。没有启动、改动、复制分发原应用。
- 现有独立RapidOCR/ONNX CPU两线程，用原资产和只读PP-OCRv5模型对照同一三份合成图。v4多语7/49错误，v5 0/49；
  扫描与混合页双方分别0/34、0/58，框均在边界内。记录启动/识别耗时，禁止下载和提交图像到外部服务。竖排、小字、
  噪声、阅读序和复杂漫画/PDF另验。若采用本地OCR，图像留在本机，用户可另确认只将识别文本发送到现有翻译服务。
- 音频优先复用既有精确锁定small-q5_1两线程CPU记录，固定同一条既有英语样本。仅通过stdin传WAV，stdout读带时间戳
  的有界投影，30秒、一个进程、可用内存至少3 GiB。未采用开放模型文件加载的本机HTTP示例服务。Windows默认输出名为`-`
  时禁用了分段回调；显式JSON的`-of -`写`CON`，也不进入重定向管道。保留三场空输出；采用普通逻辑名称且无任何文件
  输出选项取得有界分段行。`stdin-transport-ef57ec80-7e84-4750-88c4-728c2635f9e8` 送209324字节，5.24秒完成，返回
  `[0,5440]`毫秒的原文，工作目录零模型输出文件。产品资源、长音频、文档退役和真实播放仍按原契约独立资格。
  [Whisper CLI与Windows原生输出实现](https://raw.githubusercontent.com/ggml-org/whisper.cpp/v1.9.4/examples/cli/cli.cpp)
- 可选本机转写路线复用§33的清洁WAV、分块、时间戳验证和字幕格式。用户在翻译工具选择已取得的固定Windows x64 CPU
  引擎目录和 small-q5_1 模型文件。主进程只读取精确名称/长度/摘要的模型、CLI和必要DLL，放进一次性本机目录；
  不运行所选文件夹中的任意程序，不安装或下载权重。音频只进命令的标准输入，字幕只读有界标准输出，两线程、无GPU、
  不启动HTTP端口。输入原文件路径、媒体元信息、Key均不给引擎。配置失效、取消、超时杀子进程并等其退出，原生槽结算后
  清除本次临时副本。真实语料、内存、长时分块及安装兼容以实际证据判定。
- 统一拒绝UNC/设备/ADS等非盘符路径，查询实际本机挂载卷，在文件打开前拒绝路径祖先链接。引擎与模型路径只来自原生对话框，
  前端不持有。OS卷查询只使用固定只读`mountvol /L`，超时或无法确认时失败。引擎进程不获得Win32通用启动参数。
- 本机 OCR 初始候选使用已离线构建的 Windows x64 预览程序及明确选择三件 PP-OCRv5 模型数据，模型不随 AIbrowse 下载。
- 长音频本机补验用两条已缓存、摘要固定的 FLEURS 英语真人录音和静音构成310秒的PCM WAV。每场最多2块、150秒，
  禁止解析在线模型或访问网络。先验300秒分界前后完整、一次出现的两句、绝对时间及SRT重开，再把第二句放入接缝，
  独立核对是否完整、漏字或重复。超时、额外传输、缺句或接缝冲突即停并保留原件；这仍是剪接语料，不能代表连续长对话质量。
- 连续朗读质量增做一次离线文本差异诊断。已生成的 LibriVox 第10章87条SRT与同章文本作全章词序对比，参考GET最多一次、
  只取固定公开的 Wikisource Atlantic 版页面，30秒、512 KiB、禁止重定向。排除已确认不属章节的录音首尾介绍，大小写与标点
  统一，记录词数、插入、删除和替换；若章节边界或书版无法对齐就报告原因。文本版本差异和朗读者改词可能进入差异值，保留原
  末尾短语质量FAIL。此补充只读现有SRT，不调用模型、不复制用户数据、不建立新的通过阈值。
- 本地长音频首场在确认全零的静音区间反复产生不存在的句子，随后的跨块检查受控拒绝。保持块数、时长和字节上限，
  本地路径优先在硬上限前15秒内落在完整2秒数字静音，找不到时保留原分界及严格冲突门。每块只从首尾裁去确定全零的帧，
  保留四分之一秒缓冲，并将转写时间还原到原文件。所有非零采样及原时间保持；线上切块、权限和预算照旧。
  运行目录的133项字节绑定到经验证的本机清单，临时副本只含清单内文件和模型。IPC仅含现有圈选的会话/裁片ID。
  stdout结果重新核宽高、框、文字及数量；预览采用识别顺序及§36可判定纵列规则。与云视觉独立，只有第二次明确确认后可把最多24行已预览文字
  送至显示的文字服务，发送链路无PNG。导航或重选中止在途操作，模型变化复验失败后无旧结果。预览程序与模型的分发资格另验。
  [Windows mountvol 文档](https://learn.microsoft.com/en-us/Windows-server/administration/windows-commands/mountvol)

## 40. 普通标签页内翻译

- 基线 `de666d8a1586711a3e2e3c1e271233da1259b085`，选包仍为既有 0.1.19。独立工作树承载本专题，
  保留根工作树修改、旧候选、失败原件及使用 Chrome/Edge 的历史分工证据。交付限定 Windows x64、本机未签名内测、
  手动升级。目标是普通工具栏原位处理网页和选区，Research/Watch 任务页、原文证据及现有工具继续隔离和可用。
- 原版只验固定 1.34.4 的可授权程序资产，使用隔离 profile、受限 loopback、单进程和 180 秒上界。
  本机安装目录探针因 ENOENT 未进入原能力测量。其后同摘要留存程序副本的探针通过原版双语、仅译文和还原，
  本机 HTTP 15、替身 adapter 4、真实 Provider 0。普通入口负对照 HTTP 1、Provider 0，证实 0.1.19 仍走设置工具。
  原生装载持续受 §7 的共享 Session 任务页反例约束。受控原模块通过局部固定夹具。§4.2 的共享页面 DOM 外发边界
  不能靠隔离 world 或 Session 规则闭合。官方 SDK 面向自有网站且需合作方资产，浏览器集成为单独合作入口。
  本轮无相应资产或授权，因此采用自有页内实现，范围和预算见设计 §4.3。
  [Electron 扩展支持](https://www.electronjs.org/docs/latest/api/extensions)
  [沉浸式翻译浏览器合作](https://immersivetranslate.com/docs/browserExtensionIntegration/)
  [沉浸式翻译 SDK](https://immersivetranslate.com/docs/js-sdk/)
- 桌面验证从普通 Electron 主入口用鼠标打开原生网页上方的翻译栏，保留原设置工作区。每个夹具场最多 90 秒、
  20 个本机文档 GET 和 6 次模型替身 POST。工具只代答精确本机目标的范围与凭据原生确认。验全页、划词、双语和
  仅译文实际布局、节点与链接恢复、任务隔离、PageReader 原文、滚动二次领取、标签切换、未确认零请求、失败、
  取消和导航后的迟到结果。
- 有界真实验证使用同一合成文章，未确认场零发送。确认场只向已授权 deepseek-flash 固定 HTTPS 端点送一次，
  服务上界 30 秒。对照实际双语、仅译文、原文证据和还原，并人工核对专名及开放日期。凭据沿用已有
  DPAPI 本机资格，无真实浏览数据，无 Key 读出或打印，无重试、增购或自动备用服务。失败留原件。
- 受影响回归、类型、lint、构建、普通实机、有界真实服务和新独立审核为本专题验收门。按安装包变化验证手动升级
  和既有数据保留。更新选包前核对同一候选的完整程序、安装器及身份文件，保留旧包及既有失败记录。

### 40.1 工具栏单键翻译与还原

- 基线 `ef3b5266e4cfe94ba52cea55088da274958bf290`。网页工具栏单击直接翻译，默认双语。已有译文再次点击
  直接还原，正在翻译时再次点击撤销该标签的请求。主进程仍确认每次发送范围、保留文档与活动标签校验。
- 翻译设置只持久化下次翻译的显示方式，固定双语或仅译文。网页翻译选项保留划词与新增内容入口。
- 复用现有真实服务与授权边界证据。新的桌面场沿用 90 秒和本机页面预算，替身 POST 增加至最多 7 次，
  新增一次用于实际验证设置后仅译文。复验按第二次点击零请求、拒绝确认零请求、模式保存、挂起时再次点击
  和迟到输出拒绝判定，同时回归现有翻译工具。该场没有真实 Provider 请求。
