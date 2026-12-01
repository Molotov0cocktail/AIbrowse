import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Notification,
  protocol,
  session,
  clipboard,
  nativeTheme,
  Tray,
  Menu,
  nativeImage,
} from 'electron';
import { installWindowAppearance, titlebarColors } from './ui/window-appearance';
import { TrayController } from './ui/tray-controller';
import { TrayPreferences } from './ui/tray-preferences';
import { createUserScriptFeature } from './userscript-ui';
import { createIdmFeature } from './idm-ui';
import { TranslationWorkspaceService } from './translation/translation-workspace-service';
import { PageTranslation } from './translation/page-translation';
import { ProviderTranslationAdapter } from './translation/provider-adapter';
import type { PageTranslationRequest } from '../shared/types/page-translation';
import { transcribeWave } from './translation/audio-transcription';
import { translateImageRegion } from './translation/vision-translation';
import { SubtitlePlaybackClock } from './browser/subtitle-playback-clock';
import { WebAudioImport } from './browser/web-audio-import';
import { PdfReader } from './translation/pdf-reader';
import { stageWhisper } from './translation/local-whisper';
import { recognizeLocalOcr } from './translation/local-ocr';
import { translateRecognizedRegion } from './translation/recognized-region-text';
import { TranslationRegionCapture } from './browser/translation-region-capture';
import type {
  PdfWorkspaceExportRequest,
  PdfWorkspaceRecognizeRequest,
  WorkspaceTabRequest,
} from '../shared/types/translation-workspace';
import type { PdfSaveReply } from '../shared/translation-pdf-layout';
import type {
  RegionCropRequest,
  RegionSelectionReference,
  RegionTranslateRequest,
  RegionTextTranslateRequest,
} from '../shared/types/translation-region';
import {
  createQualifiedScriptFeature,
  type QualifiedScriptFeature,
} from './userscripts-qualified/feature';
import type { QualifiedScriptId } from '../shared/types/qualified-userscripts';
import type { IdmDownloadService } from './downloads/idm-service';
import type { UserScriptService } from './userscripts/service';
import type {
  CreateTabGroupPayload,
  UpdateTabGroupPayload,
  SetTabGroupPayload,
} from '../shared/types/browser';
import type { Appearance, TraySettings } from '../shared/types/app';
import type { ThemeColor } from '../shared/theme-colors';
import { dispatchBrowserLibrary, browserPageForLibrary } from './browser-library-ipc';
import { browserBookmarkGroupFromTabs } from './browser-bookmark-group';
import type { BrowserLibraryService } from './browser-library/browser-library-service';
import {
  openBrowserLibraryStore,
  assembleVerifiedTransferBrowserLibraryStore,
} from './browser-library/browser-library-store';
import { copyResearchTable } from './research/research-copy';
import { resolveNativeDataRoot } from './storage/native-data-root';
import { DatasetStartup } from './storage/dataset-startup';
import { createDataTransferRuntime } from './storage/data-transfer-runtime';
import { startLifecycleGuardian, type LifecycleGuardianHandle } from './storage/lifecycle-guardian';
import { inspectNativeRestoreInput } from './storage/native-transfer-selection';
import type { DataTransferStatus, DataTransferAction } from '../shared/types/data-transfer';
import type { NativeTransferSelection } from './storage/data-transfer-service';
import { createRecoveryTransferRuntime } from './storage/recovery-transfer-runtime';
import { createPartialRecoveryEntry } from './storage/partial-recovery-entry';
import { ensureRecoveryGate } from './storage/dataset-replacement';
import { createStartupDataPreparation } from './storage/startup-data-preparation';
import { TransferBudget, TRANSFER_WORK_MS } from './storage/transfer-budget';
import { transferSpaceAllocation } from './storage/transfer-space';
import { statfs } from 'node:fs/promises';
import { assembleVerifiedTransferSourcesStore } from './sources/sources-store';
import { assembleVerifiedTransferResearchStore } from './research/research-store';
import { assembleVerifiedTransferWatchStore } from './watch/watch-store';
import { MaintenanceAdmission } from './storage/maintenance-admission';
import type { MaintenanceCoordinator } from './storage/maintenance-coordinator';
import {
  createRuntimeMaintenance,
  MAINTENANCE_UNAVAILABLE_MESSAGE,
  runWithMaintenanceAdmission,
} from './storage/runtime-maintenance';
import { RuntimeShutdown, type ShutdownProducer } from './storage/runtime-shutdown';
import { NormalQuitCoordinator, snapshotQuitMessage } from './storage/normal-quit';
import { runtimeQualification } from '../../tools/data-qualification/runtime/harness';
import { RUNTIME_PING, RUNTIME_SAMPLE } from '../../tools/data-qualification/runtime/ui-protocol';
import type { UiDocumentGuard } from './security/ui-document-guard';
import { installUiDocumentSecurity } from './security/ui-document-security';
import { UiRendererRecovery } from './security/ui-renderer-recovery';
import { isCurrentUiFrame } from './security/current-ui-frame';
import { MainFailureShutdown } from './security/main-failure-shutdown';
import { DiagnosticService } from './diagnostics/diagnostic-service';
import { validateCoreIpcPayload } from './security/core-ipc-payload';
import {
  APP_ENTRY_URL,
  registerAppAssetScheme,
  installAppAssetProtocol,
  type AppAssetManifest,
} from './security/asset-protocol';
import { installSessionSecurity } from './security/session-security';
import { getQualificationContext } from './watch/qualification/context';
import { hasQualificationLaunchArgument } from './watch/qualification/launch-mode';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { link, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { setTimeout as waitForFileHandle } from 'node:timers/promises';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { BrowserControllerImpl } from './browser/browser-controller';
import { handleUiBrowserContentVisible } from './browser/content-visible-ipc';
import { AppSessionManager } from './browser/session-manager';
import {
  getCurrentLogFilePath,
  getDiagnosticErrorCounts,
  initLogger,
  logDebug,
  logEnvironment,
  logError,
  logInfo,
  logStructured,
  logWarn,
} from './logger';
import {
  runSessionSmokeScenario,
  runSmokeScenario,
  runSourcesSmokeScenario,
  runSourcesUiSmokeScenario,
  smokeAgentLimits,
  smokeAgentSearchProvider,
  smokeCsvExportPath,
  smokeResearchScript,
  smokeResearchServiceOverride,
  smokeUiFake,
  smokeWatchCsvExportPath,
  smokeWatchMarkdownExportPath,
} from './smoke';
import { removeSmokeDirWithRetry } from './smoke-cleanup';
import type { LiveProviderSmoke } from './smoke';
import { resolveResearchGate } from './smoke-research-gate';
import { resolveWatchD10Mode } from './smoke-watch-gate';
import { runH3aCampaign, runH3aFeedBudgetDiagnostic } from './smoke-watch-h3a-runner';
import { initialH3aHistoricalUsageSources } from './smoke-watch-h3a-usage';
import { addWatchSubscriptionDestroyedListener, WatchIpcAdmission } from './watch/ipc-admission';
import type { WatchLiveRunnerOptions } from './smoke-watch-live-runner';
import { createProductWatchResourcePort } from './smoke-watch-live-resource';
// Sixth Stage D4：Watch 存储/生命周期装配（observer 恒 active + 延迟端口绑定 +
// AIBROWSE_WATCH_SMOKE 跨进程门控 + 8.21 store 冒烟）。
import {
  openWatchStore,
  recoverAndStartWatchRuntime,
  sanitizeWatchError,
  type WatchStoreOutcome,
} from './watch/watch-store';
import {
  WatchLifecycleCoordinator,
  type SourceProjectionReader,
} from './watch/watch-lifecycle-coordinator';
import type { WatchRepository } from './watch/repository/watch-repository';
import { runWatchSmokeGate } from './smoke-watch-store';
// Watch uses the shared host gate and acquisition pipeline. Permanent shutdown
// joins all producer operations before closing any database or browser handle.
import { HostRequestGate } from './watch/host-request-gate';
import { WatchRunCoordinator, type WatchAcquisitionPort } from './watch/watch-run-coordinator';
import { WatchScheduler } from './watch/watch-scheduler';
import { createSystemClock } from '../shared/watch/clock';
import { WatchQueryService } from './watch/watch-query-service';
import { WatchIpcAdapter } from './watch/watch-ipc';
import { WatchExportService } from './watch/watch-export-service';
import { WatchNotificationService } from './watch/watch-notification-service';
import { WatchPreviewStore } from './watch/watch-preview-store';
import { WatchPreviewService } from './watch/watch-preview-service';
import { WatchCommandService } from './watch/watch-command-service';
import {
  qualifyWindowsNotification,
  WindowsNotificationSink,
} from './watch/windows-notification-sink';
import { configureWindowsNotificationIdentity } from './watch/windows-notification-bootstrap';
import {
  WATCH_IPC_CHANNELS,
  validateWatchIpcOutput,
  validateWatchIpcPayload,
} from '../shared/watch/watch-ipc-validator';
import type { InAppNotificationDto, WatchPushDto } from '../shared/types/watch-ipc';
// Sixth Stage D6：页面 Region/Session 授权/有界 PageProjection 装配（FIXED
// DECISIONS 12）：同一 HostRequestGate 下构造 D3 public stack + Session
// Workspace/Reader + 主进程内存 grant store + PageAcquisitionRouter；失败
// 全部 fail-closed，D6 零 DB 写入；smoke bundle 供 8.23 默认矩阵驱动。
// D7：统一 WatchAcquisitionService（Feed/Page 路由）与 WatchProcessingServiceImpl
//（Diff/Condition/Event 结果事务编排）。
import {
  createPublicWatchHttpStack,
  type TargetGatedClient,
  type WatchRequestLike,
} from './watch/public-watch-http-client';
import { WatchTaskTabWorkspace } from './watch/watch-task-tab-workspace';
import { BrowserWatchReader } from './watch/browser-watch-reader';
import { SessionGrantStore } from './watch/session-grant-store';
import { FeedAcquisitionService } from './watch/feed-acquisition-service';
import { PageAcquisitionRouter, WatchAcquisitionService } from './watch/watch-acquisition-service';
import { WatchProcessingServiceImpl } from './watch/watch-processing-service';
import type { WatchPageSmokeBundle } from './smoke-watch-page-session';
import { createWatchPageSmokeBundle } from './smoke-watch-page-session';
import type { UiNavigationPolicy } from './ui-navigation-policy';
import { redactUrlForLog, resolveAddressBarInput } from '../shared/url';
import { IPC } from '../shared/types/ipc';
import type { AppInfo } from '../shared/types/app';
import type {
  AskResult,
  ConversationMessage,
  ConversationSession,
  ContextPreview,
  ProviderInfo,
} from '../shared/types/conversation';
import type { ChangeEvidencePair, WatchEvent, WatchRule } from '../shared/types/watch';
import { MIN_HOST_REQUEST_GAP_MS } from '../shared/types/watch';
import type {
  AgentAskPayload,
  AgentConfirmPayload,
  ConfigProvidersSetKeyPayload,
  ContentBounds,
  ConversationAskPayload,
  ConversationCreatePayload,
  ConversationSetEphemeralPayload,
  NavNavigatePayload,
  RequestIdPayload,
  SessionIdPayload,
  TabIdPayload,
  TabsCreatePayload,
} from '../shared/types/ipc';
// Second Stage（S3 最小装配 → S4 完整 IPC/bridge）：AI 共读子系统装配——
// 事件回调转发主窗口 send（§3.1/§4，事件只发主窗口）；invoke 通道 S4 全部落地（§4.1）。
import { CredentialTargetGuard } from './ai/credential-target-guard';
import { ConfigStore, isProviderAuthorized, validateProviderConfig } from './ai/config-store';
import { SecureCredentialStoreImpl, type SecureCredentialStore } from './ai/credential-store';
import { SafeStorageCipher } from './ai/safe-storage-cipher';
import { ConversationServiceImpl } from './ai/conversation-service';
import { ConversationStore } from './ai/conversation-store';
import { CONTEXT_BUDGET, truncateWithMark } from './ai/context-budget';
import { FakeProvider } from './ai/provider/fake-provider';
import {
  PROVIDER_KIND_OPENAI_COMPATIBLE,
  listProviderKinds,
  registerProviderFactory,
  resolveProvider,
} from './ai/provider/llm-provider';
import type { LLMProvider } from './ai/provider/llm-provider';
// Third Stage A2/A3：工具层装配（只读/导航 8 工具 + A3 交互 4 工具 + 确认状态机 +
// 审计 + 执行管线）。A3 的 click/fill 语义来源（getElementSemantics/recordSnapshot）
// 为 A5 AgentLoop 历史提取接线点——本阶段由冒烟场景注入快照语义存储驱动验证。
import { createAuditLogger, type AuditEntry } from './ai/audit-log';
import { ConfirmManager } from './ai/confirm-manager';
import { BingSearchProvider, type SearchProvider } from './ai/search/search-provider';
import { BROWSER_TOOL_DEFINITIONS } from './ai/tools/browser-tools';
import { INTERACTION_TOOL_DEFINITIONS } from './ai/tools/interaction-tools';
import { createSearchTool } from './ai/tools/search-tool';
import { ToolExecutor } from './ai/tools/tool-executor';
import { registerTool } from './ai/tools/tool-registry';
// Fourth Stage B4：Source 子系统装配（<userData>/sources/sources.db + migration v1）
// + Source 工具注册（13 → 17）。初始化失败 → Source 工具安全返回 source-unavailable，
// 不拖垮浏览器其余能力；退出时幂等释放句柄（B4 红线：Source Tool 只经 SourceService）。
// B7：装配改用 openSourcesStore（probe → 迁移前备份 → 逐级迁移 → 完整性/外键检查 →
// normal | readonly-recovery | unavailable——恢复态为真实生产装配能力，非 SMOKE
// override；未知高版本/损坏/截断/坏 magic/备份失败/迁移失败/迁移后检查失败均保留
// 原库与已有备份进入只读恢复态，浏览器其余能力不受影响）。
import { mkdirSync, rmSync } from 'node:fs';
import { openSourcesStore } from './sources/sources-store';
import { SourceServiceImpl } from './sources/source-service';
import type {
  DigestMembershipProjectionProvider,
  DigestSharingProjectionProvider,
  SourceWatchProjectionProvider,
} from './sources/source-service';
import { DigestService } from './watch/digest-service';
import { DigestScheduler } from './watch/digest-scheduler';
import type { SourceService, SourcesState } from '../shared/types/sources';
import { createSourceTools } from './sources/tools/source-tools';
import { computeSourceLocatorFingerprint } from '../shared/watch/watch-rule-state';
// B6：usage 接线（决议 #79/#81）——SourceSearchHintStore 每 run 独立 + browser_open
// 打开后比对写 usage；写入失败安全 no-op，不影响工具结果与 Agent 终态。
import { SourceUsageTracker, type SourceUsageWriter } from './sources/usage/usage-tracker';
// B5：Sources IPC 适配器（参数严格白名单 + audience 硬编码 user + 状态门控 +
// 独立 manual 审计 + sources:changed 仅成功后触发）
import { createSourcesAdapter, SourcesIpcAdmission } from './sources/source-ipc';
// C5（决议 #139）：Research 子系统最小生产装配——store/service 生命周期；生产不建立
// RuntimeFactory（C6/C7 端口缺失 fail-closed）；SMOKE 注入确定性 stub 工厂；
// RESEARCH_SMOKE set/check 双进程门控；退出走安全 shutdown。
import { openResearchStore } from './research/research-store';
import { ResearchServiceImpl } from './research/research-service';
import { createProductionResearchRuntimeFactory } from './research/research-runtime-factory';
import { createResearchIpcAdapter } from './research/research-ipc';
import type { ResearchService } from '../shared/types/research';
import {
  SmokeSearchFixture,
  createSmokeResearchRuntimeFactory,
  makeSmokeGateScript,
  runResearchSmokeGate,
} from './smoke';

let windowsNotificationIdentityConfigured = false;
// Electron permits every page to close a window by default. Restore Chromium's
// normal script-closable checks without changing opener or page JavaScript.
app.commandLine.appendSwitch('blink-settings', 'allowScriptsToCloseWindows=false');
// Preserve the existing product data identity before any profile or writer setup.
if (__RELEASE__) {
  registerAppAssetScheme(protocol);
  app.setName('aibrowse');
  app.setPath('userData', join(app.getPath('appData'), 'aibrowse'));
  app.setPath('sessionData', app.getPath('userData'));
  if (process.platform === 'win32') {
    windowsNotificationIdentityConfigured = configureWindowsNotificationIdentity((appId) =>
      app.setAppUserModelId(appId),
    );
  }
  for (const flag of [
    'remote-debugging-port',
    'remote-debugging-pipe',
    'inspect',
    'inspect-brk',
    'inspect-port',
  ]) {
    app.commandLine.removeSwitch(flag);
  }
}
if (app.isPackaged && !__RELEASE__) {
  app.exit(1);
  throw new Error('打包应用必须使用发行构建');
}

// Reject before any main-body path lookup, logger, profile, or credential-store setup.
if (!__RELEASE__ && !__WATCH_QUALIFICATION__ && hasQualificationLaunchArgument(process.argv)) {
  app.exit(1);
  throw new Error('普通构建拒绝资格启动参数');
}

// 冒烟模式 AI 子系统数据目录（进程专属临时目录，不触碰用户真实 userData）——S4 起
// UI 端到端矩阵经真实 IPC/bridge 链路驱动同一实例；路径经 SmokeOptions 传给冒烟场景断言。
const qualification = __WATCH_QUALIFICATION__ ? getQualificationContext() : null;
if (qualification !== null && Object.keys(process.env).some((key) => key.startsWith('AIBROWSE_'))) {
  qualification.fail('qualification-mixed-mode');
}
const SMOKE_AI_DATA_DIR = __RELEASE__
  ? ''
  : join(app.getPath('temp'), `aibrowse-smoke-ai-${process.pid}`);

// 冒烟自检模式：窗口创建 + 渲染进程就绪后驱动浏览器核心场景（smoke.ts），全部断言通过后正常退出
const SMOKE_MODE = !__RELEASE__ && !app.isPackaged && process.env.AIBROWSE_SMOKE === '1';

// S5 真实 Provider 冒烟（§6 可选验证，需用户提供 Key——询问边界）：AIBROWSE_LIVE_PROVIDER=1
// 时冒烟装配走生产 Provider 链路（openai-compatible + 真实 resolveProvider）；baseUrl/model
// 写入进程专属临时配置，Key 只经 AIBROWSE_TEST_API_KEY 环境变量进入并立即从 process.env
// 移除（零暴露扫描由冒烟场景在进程内完成，Key 绝不写入日志/文件/DOM）。
const LIVE_WATCH_REQUESTED =
  !__RELEASE__ && SMOKE_MODE && process.env['AIBROWSE_LIVE_WATCH'] === '1';
const LIVE_PROVIDER_MODE =
  !__RELEASE__ && SMOKE_MODE && process.env['AIBROWSE_LIVE_PROVIDER'] === '1';
const LIVE_PROVIDER_SETUP_MODE = LIVE_PROVIDER_MODE || LIVE_WATCH_REQUESTED;
// S6 真实 Provider 多网站共读验证（§10 Exit Gate）：AIBROWSE_LIVE_SITES=1 时冒烟改跑
// 多网站场景（多个真实站点各对应一个明确验收项，见 smoke.ts LIVE_SITES）
const LIVE_SITES_MODE = LIVE_PROVIDER_MODE && process.env['AIBROWSE_LIVE_SITES'] === '1';
// A7：真实 Provider Agent 验证门控（AIBROWSE_LIVE_AGENT=1；需用户授权——询问边界，
// 沿用仓库外 DPAPI harness：AIBROWSE_LIVE_PROVIDER=1 + AIBROWSE_TEST_API_KEY 注入）
const LIVE_AGENT_MODE = LIVE_PROVIDER_MODE && process.env['AIBROWSE_LIVE_AGENT'] === '1';
// A7 补验：最小 tools 兼容性预检（AIBROWSE_LIVE_AGENT_PRE=1；需用户授权）——仅场景 1
// + 零泄漏终检 + 台账；完整场景 2–7 需用户二次授权后以 AIBROWSE_LIVE_AGENT=1 执行
const LIVE_AGENT_PRE_MODE =
  LIVE_PROVIDER_MODE && process.env['AIBROWSE_LIVE_AGENT_PRE'] === '1' && !LIVE_AGENT_MODE;
// A7 补验补证：定向补验门控（AIBROWSE_LIVE_AGENT_SUPPLEMENT=1；需用户授权）——仅修订
// 场景 2（真实长页面 read/find/scroll 工具链）+ 场景 3（真实搜索后两个不同 origin 公开
// 来源）+ 零泄漏终检 + 台账；与 LIVE_AGENT/LIVE_AGENT_PRE 互斥
const LIVE_AGENT_SUPPLEMENT_MODE =
  LIVE_PROVIDER_MODE &&
  process.env['AIBROWSE_LIVE_AGENT_SUPPLEMENT'] === '1' &&
  !LIVE_AGENT_MODE &&
  !LIVE_AGENT_PRE_MODE;
// B6：真实 Provider AI 自然语言管理验证（AIBROWSE_LIVE_AGENT_SOURCES=1；需用户授权——
// 询问边界；与 LIVE_AGENT/LIVE_AGENT_PRE/LIVE_AGENT_SUPPLEMENT 互斥，同时设置报错
// 退出）。未提供 Key 时回退离线矩阵（离线可测路由），不发起付费请求。
const LIVE_AGENT_SOURCES_MODE =
  LIVE_PROVIDER_MODE &&
  process.env['AIBROWSE_LIVE_AGENT_SOURCES'] === '1' &&
  !LIVE_AGENT_MODE &&
  !LIVE_AGENT_PRE_MODE &&
  !LIVE_AGENT_SUPPLEMENT_MODE;
// C9（决议 #169 + 恢复校准）：真实 Provider/真实主题 Research 验证门控——
// AIBROWSE_LIVE_RESEARCH=1 请求标志**独立读取**（不得因缺 SMOKE 被静默忽略）；
// 从属校验（SMOKE+LIVE_PROVIDER）与全部既有 LIVE/SESSION/SOURCES/SOURCES_UI/
// RESEARCH 门控确定性互斥由纯函数 resolveResearchGate 判定（单测覆盖；失败
// 在 whenReady 装配前明确退出，失败路径零临时目录/零 DB/零进程残留）。
// LIVE_RESEARCH 模式下 Research 子系统装配生产 RuntimeFactory（真实执行经
// 产品 Service/Runtime/C6/C7/C8 路径）。
const researchGate = __RELEASE__
  ? { ok: true as const, mode: 'normal' as const }
  : resolveResearchGate({
      smoke: process.env.AIBROWSE_SMOKE,
      liveProvider: process.env['AIBROWSE_LIVE_PROVIDER'],
      liveResearch: process.env['AIBROWSE_LIVE_RESEARCH'],
      liveSites: process.env['AIBROWSE_LIVE_SITES'],
      liveAgent: process.env['AIBROWSE_LIVE_AGENT'],
      liveAgentPre: process.env['AIBROWSE_LIVE_AGENT_PRE'],
      liveAgentSupplement: process.env['AIBROWSE_LIVE_AGENT_SUPPLEMENT'],
      liveAgentSources: process.env['AIBROWSE_LIVE_AGENT_SOURCES'],
      sessionSmoke: process.env['AIBROWSE_SESSION_SMOKE'],
      sourcesSmoke: process.env['AIBROWSE_SOURCES_SMOKE'],
      sourcesUiSmoke: process.env['AIBROWSE_SOURCES_UI_SMOKE'],
      researchSmoke: process.env['AIBROWSE_RESEARCH_SMOKE'],
    });
const LIVE_RESEARCH_MODE = !__RELEASE__ && researchGate.ok && researchGate.mode === 'live-research';
let liveSmoke: LiveProviderSmoke | undefined = undefined;
let liveStreamChunkCount = 0; // 真实 Provider 场景 delta 计数（流式证据，index.ts 装配侧统计）

// B-05 Sources UI 跨进程门控（AIBROWSE_SOURCES_UI_SMOKE=set|check）：两独立生产进程
// 共用同一已核验系统 TEMP 临时 userData——生产 SourceService 须指向 userData/sources
// （共享库），而非默认矩阵的 pid 专属临时目录。
const SOURCES_UI_GATE_MODE =
  !__RELEASE__ &&
  SMOKE_MODE &&
  (process.env['AIBROWSE_SOURCES_UI_SMOKE'] === 'set' ||
    process.env['AIBROWSE_SOURCES_UI_SMOKE'] === 'check');

// C5 双进程门控（决议 #139）：AIBROWSE_RESEARCH_SMOKE=set|check——两独立生产
// 进程共用受控共享临时 userData（AIBROWSE_USER_DATA_DIR）；set 经产品 Service/
// Runtime 路径创建完成任务 + 遗留 running；check 读回 + interrupted 标记路径。
const RESEARCH_GATE_MODE =
  !__RELEASE__ &&
  SMOKE_MODE &&
  (process.env['AIBROWSE_RESEARCH_SMOKE'] === 'set' ||
    process.env['AIBROWSE_RESEARCH_SMOKE'] === 'check');

// D4 跨进程门控（HLD §7/§15.3）：AIBROWSE_WATCH_SMOKE=set|check——两独立生产
// 进程共用受控共享临时 userData；set 经 Store/Coordinator 路径写入 Rule/
// Baseline/Event + 遗留非终态 Run + 未决 intent；check 读回 + interrupted
// 标记 + 启动 reconciliation 判定。D4 阶段断言限于 store 级。
const WATCH_GATE_MODE =
  !__RELEASE__ &&
  SMOKE_MODE &&
  (process.env['AIBROWSE_WATCH_SMOKE'] === 'set' ||
    process.env['AIBROWSE_WATCH_SMOKE'] === 'check');
const watchD10Gate = __RELEASE__
  ? { ok: true as const, mode: 'normal' as const }
  : resolveWatchD10Mode({
      smoke: process.env.AIBROWSE_SMOKE,
      watchSmoke: process.env['AIBROWSE_WATCH_SMOKE'],
      sessionSmoke: process.env['AIBROWSE_SESSION_SMOKE'],
      sourcesSmoke: process.env['AIBROWSE_SOURCES_SMOKE'],
      sourcesUiSmoke: process.env['AIBROWSE_SOURCES_UI_SMOKE'],
      researchSmoke: process.env['AIBROWSE_RESEARCH_SMOKE'],
      liveProvider: process.env['AIBROWSE_LIVE_PROVIDER'],
      liveWatch: process.env['AIBROWSE_LIVE_WATCH'],
      liveSites: process.env['AIBROWSE_LIVE_SITES'],
      liveAgent: process.env['AIBROWSE_LIVE_AGENT'],
      liveAgentPre: process.env['AIBROWSE_LIVE_AGENT_PRE'],
      liveAgentSupplement: process.env['AIBROWSE_LIVE_AGENT_SUPPLEMENT'],
      liveAgentSources: process.env['AIBROWSE_LIVE_AGENT_SOURCES'],
      liveResearch: process.env['AIBROWSE_LIVE_RESEARCH'],
      h3a: process.env['AIBROWSE_WATCH_H3A'],
      h3aDiagnostic: process.env['AIBROWSE_WATCH_H3A_DIAGNOSTIC'],
    });
const LIVE_WATCH_MODE =
  !__RELEASE__ && SMOKE_MODE && watchD10Gate.ok && watchD10Gate.mode === 'live';
const H3A_MODE = !__RELEASE__ && SMOKE_MODE && watchD10Gate.ok && watchD10Gate.mode === 'h3a';

// Session 冒烟/测试隔离（§十四 Session 验收）：指定临时 userData 目录，避免触碰用户真实数据。
// 必须在 app ready 前设置（Electron 官方 API）；仅测试/验证环境使用（AIBROWSE_SESSION_SMOKE）。
const userDataOverride =
  __RELEASE__ || app.isPackaged ? undefined : process.env['AIBROWSE_USER_DATA_DIR'];
if (userDataOverride !== undefined && userDataOverride !== '') {
  app.setPath('userData', userDataOverride);
}

// Lock ownership and native path validation precede every persistent writer.
let nodeDataRoot: string | null = null;
const startupLogScan = { file: '', offsetBefore: 0 };
function requireNodeDataRoot(): string {
  if (nodeDataRoot === null) throw new Error('本地数据目录尚未完成核验');
  return nodeDataRoot;
}

// 单窗口假设（detailed-design 决议 #14）：当前阶段仅一个 UI 窗口；IPC 调用时解引用。
// 内部持有实现类：setContentBounds（§6 UI 接线）是类方法，不属于 §2.1 AI 契约接口
let browserController: BrowserControllerImpl | null = null;
let mainWindow: BrowserWindow | null = null;
let browserLibraryService: BrowserLibraryService | null = null;
let startupDataInitializing = false;
const windowAppearances = new WeakMap<
  BrowserWindow,
  (appearance: Appearance, themeColor?: ThemeColor) => boolean
>();
let diagnosticTabCount: number | null = null;
const uiDocuments = new WeakMap<BrowserWindow, UiDocumentGuard>();
const uiRecoveries = new WeakMap<BrowserWindow, UiRendererRecovery>();
let conversationService: ConversationServiceImpl | null = null;
const mainRootAdmission = new MaintenanceAdmission();
const researchIpcAdmission = new MaintenanceAdmission();
let runtimeMaintenance: MaintenanceCoordinator | null = null;
let startupHealthOnly = false;
const datasetStartup = new DatasetStartup({
  assertNoWriters(mode) {
    if (startupPreparation?.ownsDataProcess()) throw new Error('启动数据子进程尚未退出');
    if (
      !lifecycleGuardian ||
      !mainRootAdmission.isOpen() ||
      runtimeShutdown !== null ||
      dataAdmissionOpen
    )
      throw new Error('启动数据进程状态不可验证');
    if (mode === 'read-only-health') {
      if (!startupHealthOnly) throw new Error('启动图不是只读健康图');
      return;
    }
    const hasStores =
      browserLibraryService !== null ||
      sourceService !== null ||
      researchService !== null ||
      watchRepo !== null ||
      assemblingWatch !== null ||
      conversationService !== null;
    if (hasStores && !(startupHealthOnly && !datasetStartup.hasOpenHealthHandles()))
      throw new Error('旧数据句柄尚未关闭');
  },
});
let dataAdmissionOpen = false;
let finalizeStartupWatch: (() => Promise<boolean>) | null = null;
let researchStoreReady = false;
let startupAssemblyFailed = false;
let startupAdmissionFailed = false;
let dataTransferRuntime: ReturnType<typeof createDataTransferRuntime> | null = null;
let lifecycleGuardian: LifecycleGuardianHandle | null = null;
let recoveryTransferRuntime: ReturnType<typeof createRecoveryTransferRuntime> | null = null;
let partialRecoveryEntry: ReturnType<typeof createPartialRecoveryEntry> | null = null;
let startupPreparation: ReturnType<typeof createStartupDataPreparation> | null = null;
let startupTransferMessage = '本地数据尚未就绪或需要恢复，数据维护暂不可用，原件已保留';
let guardianFinished: Promise<void> | null = null;
const smokePendingChannels = new Map<string, number>();
let smokeWindowReady = false;
let smokeScenarioFailed = false;
let resumeSmokeAfterAssembly: (() => void) | null = null;
let sourceMaintenance: SourceServiceImpl | null = null;
let researchMaintenance: ResearchServiceImpl | null = null;
let sourceUsageTracker: SourceUsageTracker | null = null;
let runtimeShutdown: RuntimeShutdown | null = null;
let shutdownQuitReady = false;
let trayController: TrayController | null = null;
let trayPreferences: TrayPreferences | null = null;
let userScriptService: UserScriptService | null = null;
let idmService: IdmDownloadService | null = null;
let qualifiedScripts: QualifiedScriptFeature | null = null;
let translationWorkspace: TranslationWorkspaceService | null = null;
let pageTranslation: PageTranslation | null = null;
let subtitlePlaybackClock: SubtitlePlaybackClock | null = null;
let webAudioImport: WebAudioImport | null = null;
let pdfReader: PdfReader | null = null;
let pdfFileJob: {
  id: string;
  owner: string;
  controller: AbortController;
  publishing: boolean;
} | null = null;

async function removePdfTemporaryEntry(operation: () => Promise<void>): Promise<boolean> {
  for (const delay of [0, 10, 20, 40]) {
    if (delay) await waitForFileHandle(delay);
    try {
      await operation();
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') return true;
      if (
        process.platform !== 'win32' ||
        (code !== 'EPERM' && code !== 'EBUSY' && code !== 'ENOTEMPTY')
      )
        return false;
    }
  }
  return false;
}
let localOcrBusy = false;

async function recognizeWithChosenOcr(
  win: BrowserWindow,
  png: Buffer,
  signal: AbortSignal,
  isCurrent: () => boolean,
) {
  const current = () => !signal.aborted && isCurrent() && !win.isDestroyed();
  if (localOcrBusy || !current() || process.platform !== 'win32' || process.arch !== 'x64')
    return null;
  localOcrBusy = true;
  try {
    const runtime = await dialog.showOpenDialog(win, {
      title: '选择已核验的本机 OCR 运行目录',
      properties: ['openDirectory'],
    });
    if (!current() || runtime.canceled || runtime.filePaths.length !== 1) return null;
    const model = await dialog.showOpenDialog(win, {
      title: '选择 PP-OCRv5 模型目录',
      properties: ['openDirectory'],
    });
    if (!current() || model.canceled || model.filePaths.length !== 1) return null;
    return await recognizeLocalOcr(
      app.getPath('temp'),
      runtime.filePaths[0],
      model.filePaths[0],
      png,
      signal,
      current,
    );
  } finally {
    localOcrBusy = false;
  }
}
let translationRegionCapture: TranslationRegionCapture | null = null;
let trayError: string | null = null;
// S4：config:providers:* handler 需要直接引用生产 ConfigStore/凭据实例
let configStore: ConfigStore | null = null;
let credentialTargetGuard: CredentialTargetGuard | null = null;
let credentials: SecureCredentialStore | null = null;
// Third Stage A2/A3：工具执行管线（A5 AgentLoop 接线复用；本任务由冒烟工具层探针驱动验证）。
// confirmManager 暴露给冒烟场景程序化驱动 L2 approve/deny（A6 起接 UI）。
let toolExecutor: ToolExecutor | null = null;
let confirmManager: ConfirmManager | null = null;
// Fourth Stage B4：SourceService 唯一实例（UI/B5 与 Source 工具共享；冒烟模式使用
// 系统 TEMP 下 pid 专属目录——不触碰真实 userData 的 Sources 库）
let sourceService: SourceService | null = null;
let smokeSourcesDir: string | null = null;
let researchService: ResearchService | null = null;
let smokeResearchDir: string | null = null;
// D4：Watch 生命周期协调器（构造先于 Sources 装配——observer 恒注入 active
// coordinator，无论 watch.db 是否存在；缺失库由 Store 正常创建，corrupt/
// future/unavailable 必须返回失败，绝不因文件缺失静默退化为 no-op）
let watchCoordinator: WatchLifecycleCoordinator | null = null;
let watchRepo: WatchRepository | null = null;
let watchSubscriptionSender: Electron.WebContents | null = null;
let watchSubscriptionCurrent: () => boolean = () => false;
let watchSubscriptionDestroyedCleanup: (() => void) | null = null;
let watchRevision = 0;
let pushWatchStatus: () => void = () => undefined;
let watchWindowsNotificationsQualified = false;
let watchNotifications: WatchNotificationService | null = null;
let watchWindowsNotifications: WatchNotificationService | null = null;
const watchD10NotificationCapture: InAppNotificationDto[] = [];
let smokeWatchDir: string | null = null;
// D5：生产调度运行时（FIXED DECISIONS 10/12）——单例 HostRequestGate + Coordinator +
// Scheduler；before-quit 先排水（stop-admission→abort→drain）再 dispose repo。
let watchHostGate: HostRequestGate | null = null;
let watchRunCoordinator: WatchRunCoordinator | null = null;
let watchScheduler: WatchScheduler | null = null;
let digestService: DigestService | null = null;
let digestScheduler: DigestScheduler | null = null;
let watchShutdownStarted = false;
let sourceIpcAdmissionOpen = true;
const sourceIpcAdmission = new SourcesIpcAdmission();
let assemblingWatch: {
  repo: WatchRepository;
  coordinator: WatchRunCoordinator | null;
  scheduler: WatchScheduler | null;
  hostGate: HostRequestGate | null;
  startupDrainFailed: boolean;
} | null = null;
// D6：Session 页面采集装配（workspace/grant/router）——before-quit 顺序：
// Coordinator stop → workspace cleanupAll drain → grant clear → robots cache
// clear → host gate clear。
let watchWorkspace: WatchTaskTabWorkspace | null = null;
let watchGrantStore: SessionGrantStore | null = null;
let watchAcquisitionService: WatchAcquisitionService | null = null;
let watchPublicTarget: TargetGatedClient | null = null;
let watchPreviewReader: BrowserWatchReader | null = null;
let watchPreviewStore: WatchPreviewStore | null = null;
let watchPreviewService: WatchPreviewService | null = null;
let watchExportService: WatchExportService | null = null;
let watchIpcAdapter: WatchIpcAdapter | null = null;
const watchIpcAdmission = new WatchIpcAdmission();
let watchPublicStackRobots: { clearCache(): void } | null = null;
let watchWindowsSink: WindowsNotificationSink | null = null;
let watchLiveRequestCount = 0;
let watchLiveProviderRequestCount = 0;
let liveProviderActive = false;
// Product-owned resource registry consumed by the D10 live probe. Watch does
// not create a server or child process in the desktop runtime, so the live
// value is the registry size rather than a probe fixture or a hard-coded
// residual result.
const watchRuntimeOwnership = {
  servers: new Set<object>(),
  children: new Set<object>(),
};
// 8.23 冒烟 holder：index.ts 装配后注入（SMOKE_MODE 消费；生产零行为）
const smokeWatchPageSession: { current: WatchPageSmokeBundle | null } = { current: null };
// B5 冒烟注入点（仅 SMOKE_MODE 消费，生产行为不变）：恢复态/不可用态 UI 断言——
// sources:state 与全部读写入口经适配器 stateOverride 门控（决议 #74 测试落点）
let smokeSourcesStateOverride: { current: SourcesState | null } | null = null;
// B6/B8 补验（2026-08-15）：SMOKE_MODE 审计收集探针——真实 SRT-02 观察场景
// 「审计工具名全部为注册表工具」机器断言用；生产不收集（决议 #84 同精神测试设施）
const smokeAuditCollector: AuditEntry[] = [];

const diagnosticService = new DiagnosticService({
  snapshot: {
    snapshot: () => ({
      application: { version: app.getVersion(), buildId: __BUILD_ID__ },
      runtime: {
        electron: process.versions.electron,
        node: process.versions.node,
        chromium: process.versions.chrome,
      },
      features: {
        browser: browserController === null ? 'unavailable' : 'available',
        ai: conversationService === null ? 'unavailable' : 'available',
        sources: sourceService?.getState().mode === 'normal' ? 'available' : 'unavailable',
        research: researchStoreReady ? 'available' : 'unavailable',
        watch: watchCoordinator?.getState().mode === 'normal' ? 'available' : 'unavailable',
        storage: dataAdmissionOpen ? 'available' : 'degraded',
      },
      errors: getDiagnosticErrorCounts(),
      counts: {
        tabs: diagnosticTabCount,
        sessions: null,
        sources: null,
        researchTasks: null,
        watchRules: null,
        pendingOperations: null,
      },
      durationsMs: {
        startup: null,
        pageSnapshot: null,
        sourceSearch: null,
        researchRun: null,
        watchCycle: null,
      },
    }),
  },
  isOwnerCurrent: (token) => {
    const win = mainWindow;
    if (
      win === null ||
      win.isDestroyed() ||
      win.webContents.isDestroyed() ||
      !mainRootAdmission.isOpen() ||
      runtimeShutdown !== null ||
      mainFailureShutdown.isActive() ||
      !(runtimeMaintenance?.admission.isOpen() ?? true)
    )
      return false;
    const frame = win.webContents.mainFrame;
    return (
      uiDocuments.get(win)?.accepts({ owner: win.webContents, frame, url: frame.url }, token) ===
      true
    );
  },
  save: {
    showSaveDialog: async (defaultFileName) => {
      const win = mainWindow;
      if (win === null || win.isDestroyed()) throw new Error('诊断保存窗口不可用');
      const result = await dialog.showSaveDialog(win, {
        title: '导出诊断信息',
        defaultPath: defaultFileName,
        filters: [{ name: '诊断信息 JSON', extensions: ['json'] }],
      });
      return result.canceled ? null : (result.filePath ?? null);
    },
    write: async (path, bytes) => {
      await writeFile(path, bytes);
    },
  },
});

const mainFailureShutdown = new MainFailureShutdown({
  stopAdmission: () => {
    trayController?.beginQuit();
    normalQuit.interrupt();
    dataAdmissionOpen = false;
    stopRendererAdmissions();
    const pending = confirmManager?.getPending();
    if (pending) confirmManager?.cancelAll(pending.runId);
    conversationService?.interruptUiRequests();
    interruptWatchUiRequests();
  },
  notify: async (reason, signal) => {
    logError(
      'main',
      reason === 'main-error'
        ? '主进程发生不可恢复错误，已关闭操作入口并开始安全退出'
        : '应用界面无法恢复，已关闭操作入口并开始退出',
    );
    if (!app.isReady() || guardianFinished !== null) return;
    await dialog.showMessageBox({
      type: 'error',
      title: 'AIbrowse 需要退出',
      message:
        reason === 'main-error'
          ? '应用发生异常，无法确认所有操作已保存。'
          : '应用界面无法恢复，正在退出；未提交的界面输入可能丢失。',
      detail: '应用将在十秒内退出。请重新启动以检查和恢复本地数据；不要删除或移动原数据。',
      buttons: ['知道了'],
      noLink: true,
      signal,
    });
  },
  drain: shutdownRuntime,
  hasGuardianFinishStarted: () => guardianFinished !== null,
  finishGuardian: () => finishGuardianShutdown('failure'),
  exit: (code) => app.exit(code),
});

const normalQuit = new NormalQuitCoordinator({
  closeSnapshotAdmission: () => browserController?.beginSnapshotShutdown(),
  pendingSnapshots: () => browserController?.getPendingSnapshotCount() ?? 0,
  askToStop: async (count, signal) => {
    const options = snapshotQuitMessage(count, signal);
    const win = mainWindow;
    const result = await (win !== null && !win.isDestroyed()
      ? dialog.showMessageBox(win, options)
      : dialog.showMessageBox(options));
    return result.response === 0 && !signal.aborted ? 'stop' : 'wait';
  },
  stopSnapshots: async () => {
    await browserController?.stopSnapshotsForShutdown();
  },
  shutdown: shutdownRuntime,
  finish: async () => {
    if (mainFailureShutdown.isActive()) return;
    await cleanupSmokeDirectories();
    if (mainFailureShutdown.isActive()) return;
    await finishGuardianShutdown();
    if (mainFailureShutdown.isActive()) return;
    logInfo('main', '应用退出');
    shutdownQuitReady = true;
    app.quit();
  },
  isFailureActive: () => mainFailureShutdown.isActive(),
  reportFailure: reportShutdownFailure,
});

function interruptWatchUiRequests(): void {
  if (watchPreviewService !== null) watchPreviewService.interruptUiRequests();
  else {
    watchPreviewStore?.dispose();
    watchGrantStore?.clear();
  }
}

function mainRootIsOpen(): boolean {
  return (
    dataAdmissionOpen &&
    mainRootAdmission.isOpen() &&
    (runtimeMaintenance?.admission.isOpen() ?? true)
  );
}

function openSourcesForStartup(options: Parameters<typeof openSourcesStore>[0]) {
  return datasetStartup.isChecking()
    ? assembleVerifiedTransferSourcesStore(options, datasetStartup.open('sources'))
    : openSourcesStore(options);
}
function openResearchForStartup(options: Parameters<typeof openResearchStore>[0]) {
  return datasetStartup.isChecking()
    ? assembleVerifiedTransferResearchStore(options, datasetStartup.open('research'))
    : openResearchStore(options);
}
function openWatchForStartup(options: Parameters<typeof openWatchStore>[0]) {
  return datasetStartup.isChecking()
    ? assembleVerifiedTransferWatchStore(options, datasetStartup.open('watch'))
    : openWatchStore(options);
}

function openBrowserLibraryForStartup(): void {
  if (browserLibraryService !== null || !mainRootAdmission.isOpen() || runtimeShutdown !== null)
    return;
  const options = { dbPath: join(requireNodeDataRoot(), 'browser', 'browser.db') };
  const outcome = datasetStartup.isChecking()
    ? assembleVerifiedTransferBrowserLibraryStore(options, datasetStartup.open('browser'))
    : openBrowserLibraryStore(options);
  browserLibraryService = outcome.service;
  if (outcome.mode !== 'normal') throw new Error('浏览历史与书签未能安全打开');
}

function runMainRoot<T>(
  work: (isCurrent: () => boolean) => T | Promise<T>,
  isOwnerCurrent: () => boolean = () => true,
): Promise<T> {
  return runWithMaintenanceAdmission(
    mainRootAdmission,
    work,
    () => mainRootIsOpen() && isOwnerCurrent(),
  );
}

function runMainBackground(work: () => void | Promise<unknown>): void {
  if (!mainRootIsOpen()) return;
  void runMainRoot(work).catch(() => logWarn('main', '后台数据操作未完成（详见所属域诊断）'));
}

function stopWatchIpcAdmission(): void {
  watchIpcAdmission.beginShutdown();
  watchWindowsSink?.dispose();
  watchWindowsSink = null;
  watchSubscriptionDestroyedCleanup?.();
  watchSubscriptionDestroyedCleanup = null;
  watchSubscriptionSender = null;
  watchSubscriptionCurrent = () => false;
  pushWatchStatus = () => undefined;
}

function stopRendererAdmissions(): void {
  // This function only closes admission. Cancellation starts after every
  // producer has also closed its own admission in RuntimeShutdown.
  mainRootAdmission.beginShutdown();
  void diagnosticService.invalidateAndDrain();
  researchIpcAdmission.beginShutdown();
  sourceIpcAdmission.beginShutdown();
  sourceIpcAdmissionOpen = false;
  watchShutdownStarted = true;
  stopWatchIpcAdmission();
  runtimeMaintenance?.shutdown();
}

function shutdownRuntime(): Promise<void> {
  trayController?.beginQuit();
  if (runtimeShutdown === null) {
    lifecycleGuardian?.beginShutdown();
    // Keep the same dataset and ownership references through every await.
    // Startup resources are retained here before their normal publication.
    const conversation = conversationService;
    const library = browserLibraryService;
    const research = researchMaintenance;
    const source = sourceService;
    const usage = sourceUsageTracker;
    const watch = assemblingWatch?.coordinator ?? watchRunCoordinator;
    const repository = assemblingWatch?.repo ?? watchRepo;
    const scheduler = assemblingWatch?.scheduler ?? watchScheduler;
    const hostGate = assemblingWatch?.hostGate ?? watchHostGate;
    const digest = digestService;
    const digestDue = digestScheduler;
    const workspace = watchWorkspace;
    const lifecycle = watchCoordinator;
    const browser = browserController;
    const previewStore = watchPreviewStore;
    const grants = watchGrantStore;
    const adapter = watchIpcAdapter;
    const robots = watchPublicStackRobots;
    const startup = assemblingWatch;
    const maintenance = runtimeMaintenance;
    const browserTranslation = pageTranslation;
    const producers: Array<ShutdownProducer | null> = [
      dataTransferRuntime?.service ?? null,
      recoveryTransferRuntime,
      partialRecoveryEntry,
      startupPreparation,
      conversation,
      research,
      watchPreviewService,
      watchExportService,
      watchNotifications,
      watchWindowsNotifications,
      translationWorkspace,
      {
        beginShutdown: () => browserTranslation?.dispose(),
        drainBeforeClose: () => Promise.resolve(),
      },
      {
        beginShutdown: () => {
          void diagnosticService.invalidateAndDrain();
        },
        drainBeforeClose: () => diagnosticService.invalidateAndDrain(),
      },
      {
        beginShutdown: () => scheduler?.stop(),
        drainBeforeClose: () => Promise.resolve(),
      },
      {
        beginShutdown: () => digestDue?.stop(),
        drainBeforeClose: () => Promise.resolve(),
      },
      {
        beginShutdown: () => watch?.beginShutdown(),
        drainBeforeClose: () => watch?.stop() ?? Promise.resolve(),
      },
      {
        beginShutdown: () => digest?.stopAdmission(),
        drainBeforeClose: async () => {
          try {
            digest?.abort();
          } finally {
            await digest?.drain();
          }
        },
      },
    ];
    const activeProducers = producers.filter(
      (producer): producer is ShutdownProducer => producer !== null,
    );
    const producerNames = [
      'data-transfer',
      'recovery-transfer',
      'partial-recovery',
      'startup-data',
      'conversation',
      'research',
      'preview',
      'export',
      'notifications',
      'windows-notifications',
      'translation',
      'diagnostics',
      'scheduler',
      'digest-scheduler',
      'watch',
      'digest',
    ].filter((_, index) => producers[index] !== null);
    runtimeShutdown = new RuntimeShutdown({
      roots: [
        {
          beginShutdown: stopRendererAdmissions,
          drain: async () => {
            await mainRootAdmission.drain();
            if (startup?.startupDrainFailed || startupAdmissionFailed)
              throw new Error('Watch 原启动排水失败，句柄保持保留');
          },
        },
        sourceIpcAdmission,
        researchIpcAdmission,
        watchIpcAdmission,
        {
          beginShutdown: () => maintenance?.shutdown(),
          drain: () => maintenance?.waitForIdle() ?? Promise.resolve(),
        },
      ],
      producers: activeProducers,
      waitForUsage: () => usage?.waitForIdle() ?? Promise.resolve(),
      cleanupWorkspace: () =>
        workspace?.cleanupAll() ?? Promise.resolve({ ok: true, retainedCount: 0 }),
      closeResources: async () => {
        // Research shutdown is now close-only in effect: its owned drain already
        // succeeded together with every other domain and original IPC operation.
        await research?.shutdown();
        digest?.dispose();
        grants?.clear();
        previewStore?.dispose();
        adapter?.dispose();
        robots?.clearCache();
        hostGate?.clear();
        lifecycle?.dispose();
        repository?.dispose();
        if (watchRepo === repository) watchRepo = null;
        if (assemblingWatch?.repo === repository) assemblingWatch = null;
        source?.dispose();
        library?.dispose();
        browser?.dispose();
      },
    });
    if (!__RELEASE__ && SMOKE_MODE) {
      const observed = runtimeShutdown;
      // One bounded observation of fixed assembly names; never a user payload.
      const timer = setTimeout(() => {
        if (observed.getPhase() !== 'draining') return;
        const pending = observed.getPending();
        const roots = ['main', 'sources-ipc', 'research-ipc', 'watch-ipc', 'maintenance'];
        logWarn(
          'main',
          `冒烟退出仍在排水：${JSON.stringify({
            roots: pending.roots.map((index) => roots[index]),
            producers: pending.producers.map((index) => producerNames[index]),
            conversation: conversation?.getPendingOperationCounts(),
            channels: Object.fromEntries(smokePendingChannels),
          })}`,
        );
      }, 5_000);
      void observed.shutdown().then(
        () => clearTimeout(timer),
        () => clearTimeout(timer),
      );
    }
  }
  return runtimeShutdown.shutdown();
}

function reportShutdownFailure(): void {
  logWarn('main', '退出排水失败：剩余数据句柄和任务所有权已保留，未正常退出');
}

function finishGuardianShutdown(owner: 'normal' | 'failure' = 'normal'): Promise<void> {
  if (mainFailureShutdown.isActive() && owner !== 'failure')
    return Promise.reject(new Error('异常退出已接管，不能启动正常退休'));
  if (lifecycleGuardian === null) return Promise.resolve();
  if (runtimeShutdown?.getPhase() !== 'closed')
    return Promise.reject(new Error('业务清理尚未完成，不能确认正常退出'));
  guardianFinished ??= lifecycleGuardian.finishShutdown();
  return guardianFinished;
}

function exitAfterRendererAdmissionDrain(code: number, cleanup: () => void | Promise<void>): void {
  void shutdownRuntime()
    .then(async () => {
      if (mainFailureShutdown.isActive()) return;
      await cleanup();
      if (mainFailureShutdown.isActive()) return;
      await finishGuardianShutdown();
      if (mainFailureShutdown.isActive()) return;
      app.exit(code);
    })
    .catch(reportShutdownFailure);
}

function shutdownRendererSubsystems(): Promise<void> {
  return shutdownRuntime();
}

async function chooseNativeTransfer(
  action: DataTransferAction,
): Promise<NativeTransferSelection | null> {
  const win = mainWindow;
  if (win === null) return null;
  if (win.isDestroyed()) return null;
  const filters = [{ name: 'AIbrowse 备份', extensions: ['aibak'] }];
  if (action === 'backup') {
    const choice = await dialog.showSaveDialog(win, {
      title: '保存本地数据备份',
      defaultPath: 'AIbrowse-backup.aibak',
      filters,
    });
    return choice.canceled || !choice.filePath ? null : { action, destination: choice.filePath };
  }
  const choice = await dialog.showOpenDialog(win, {
    title: '选择要恢复的 AIbrowse 备份',
    properties: ['openFile'],
    filters,
  });
  if (choice.canceled || choice.filePaths.length !== 1) return null;
  return { action, ...(await inspectNativeRestoreInput(choice.filePaths[0]!)) };
}

async function confirmNativeRestore(message: string): Promise<boolean> {
  const win = mainWindow;
  if (win === null) return false;
  if (win.isDestroyed()) return false;
  const answer = await dialog.showMessageBox(win, {
    type: 'warning',
    title: '确认恢复本地数据',
    message,
    buttons: ['恢复并重新启动', '取消'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  return answer.response === 0;
}

async function requestDataRelaunch(deadline: number): Promise<boolean> {
  if (
    mainFailureShutdown.isActive() ||
    runtimeShutdown !== null ||
    performance.now() >= deadline ||
    !lifecycleGuardian
  )
    return false;
  await lifecycleGuardian.requestRelaunch();
  if (mainFailureShutdown.isActive() || runtimeShutdown !== null || performance.now() >= deadline)
    return false;
  // Service must leave its own start promise before shutdown joins it.
  setImmediate(() => {
    void shutdownRuntime()
      .then(async () => {
        if (mainFailureShutdown.isActive()) return;
        if (performance.now() >= deadline) throw new Error('恢复关闭额度已耗尽');
        await finishGuardianShutdown();
        if (mainFailureShutdown.isActive()) return;
        if (performance.now() >= deadline) throw new Error('恢复关闭额度已耗尽');
        shutdownQuitReady = true;
        app.quit();
      })
      .catch(() => {
        dataTransferRuntime?.relaunchFailed();
        recoveryTransferRuntime?.relaunchFailed();
        partialRecoveryEntry?.relaunchFailed();
        startupTransferMessage = '数据准备已登记，但重新启动未完成，业务保持关闭';
        reportShutdownFailure();
      });
  });
  return true;
}

function assertStartupNoStores(): void {
  if (
    !lifecycleGuardian ||
    !mainRootAdmission.isOpen() ||
    runtimeShutdown !== null ||
    dataAdmissionOpen ||
    sourceService !== null ||
    researchService !== null ||
    watchRepo !== null ||
    assemblingWatch !== null ||
    conversationService !== null ||
    browserLibraryService !== null ||
    dataTransferRuntime !== null
  )
    throw new Error('启动数据图尚未静止');
}

function installRecoveryTransfer(): void {
  try {
    assertStartupNoStores();
    if (startupPreparation?.ownsDataProcess()) throw new Error('数据子进程退出状态不明');
    recoveryTransferRuntime = createRecoveryTransferRuntime({
      userDataRoot: requireNodeDataRoot(),
      productVersion: app.getVersion(),
      guardian: lifecycleGuardian!,
      assertNoStores() {
        assertStartupNoStores();
        if (startupPreparation?.ownsDataProcess()) throw new Error('数据子进程尚未退出');
      },
      chooseNative: chooseNativeTransfer,
      confirmRestore: confirmNativeRestore,
      requestRelaunch: requestDataRelaunch,
    });
  } catch {
    startupTransferMessage = '本地数据恢复仍在等待旧操作结束，请关闭应用后重新启动；原件已保留';
  }
}

function installPartialRecovery(): void {
  dataAdmissionOpen = false;
  stopStartupSchedulers();
  if (partialRecoveryEntry !== null || !mainRootAdmission.isOpen() || runtimeShutdown !== null)
    return;
  const original = {
    guardian: lifecycleGuardian,
    source: sourceService,
    research: researchService,
    conversation: conversationService,
    library: browserLibraryService,
    watch: watchRepo,
    assembling: assemblingWatch,
    preparation: startupPreparation,
    browser: browserController,
  };
  partialRecoveryEntry = createPartialRecoveryEntry({
    assertPartialGraph() {
      if (
        !original.guardian ||
        lifecycleGuardian !== original.guardian ||
        !mainRootAdmission.isOpen() ||
        runtimeShutdown !== null ||
        dataAdmissionOpen ||
        sourceService !== original.source ||
        researchService !== original.research ||
        conversationService !== original.conversation ||
        browserLibraryService !== original.library ||
        watchRepo !== original.watch ||
        assemblingWatch !== original.assembling ||
        startupPreparation !== original.preparation ||
        browserController !== original.browser
      )
        throw new Error('原数据服务图已改变，恢复准备不可继续');
    },
    confirmRestart: confirmNativeRestore,
    async ensureRecoveryGate(context) {
      context.assertCurrent();
      await ensureRecoveryGate(requireNodeDataRoot(), {
        check: context.assertCurrent,
        requireRollbackSpace() {
          throw new Error('恢复入口不能复制活数据');
        },
      });
      context.assertCurrent();
    },
    requestRelaunch: requestDataRelaunch,
  });
  startupTransferMessage = '本地数据服务未完整启动，请确认重新启动到恢复界面；原件已保留';
}

function stopStartupSchedulers(): void {
  // Observe both stops even when the first throws; preserve a real admission
  // failure for unified shutdown rather than replacing it with a later success.
  for (const scheduler of [assemblingWatch?.scheduler ?? watchScheduler, digestScheduler]) {
    try {
      scheduler?.stop();
    } catch {
      startupAdmissionFailed = true;
    }
  }
}

function startupGraphReady(requireLibrary = true, requireMaintenance = true): boolean {
  return (
    mainRootAdmission.isOpen() &&
    !startupAssemblyFailed &&
    !startupAdmissionFailed &&
    runtimeShutdown === null &&
    lifecycleGuardian !== null &&
    (!requireMaintenance || runtimeMaintenance !== null) &&
    (!requireLibrary || browserLibraryService?.isOpen() === true) &&
    sourceService?.getState().mode === 'normal' &&
    researchStoreReady &&
    researchMaintenance !== null &&
    watchCoordinator?.getState().mode === 'normal' &&
    watchRunCoordinator?.getState().mode === 'running' &&
    watchScheduler !== null &&
    digestScheduler !== null &&
    conversationService?.getStorageStatus().state === 'ready' &&
    finalizeStartupWatch !== null
  );
}

async function finalizeStartupDataGraph(prepareMaintenance: () => void): Promise<boolean> {
  dataAdmissionOpen = false;
  const checking = datasetStartup.isChecking();
  const needsBrowserHealth = !checking || datasetStartup.includesDomain('browser');
  const healthGraphReady = () => startupGraphReady(needsBrowserHealth, false);
  try {
    if (!healthGraphReady() || !(await finalizeStartupWatch!()) || !healthGraphReady())
      throw new Error('数据服务图尚未完整就绪');
    if (checking) {
      // Index preparation above is read-only and both schedulers remain held.
      await new Promise<void>((resolve) => setTimeout(resolve, MIN_HOST_REQUEST_GAP_MS));
      if (!healthGraphReady() || !(await datasetStartup.complete(healthGraphReady)))
        throw new Error('恢复数据健康确认未完成');
    }
    // A v1 journal owns only its original three databases. Add the independent
    // library after that commit, before admitting users or scheduler producers.
    if (browserLibraryService === null && !datasetStartup.isChecking())
      openBrowserLibraryForStartup();
    prepareMaintenance();
    if (!startupGraphReady()) throw new Error('数据服务图已停止');
    // No await may split this final release. A failure closes both producers
    // before the event loop can dispatch a newly armed scheduler callback.
    dataAdmissionOpen = true;
    if (
      !watchScheduler!.releaseStartup() ||
      !startupGraphReady() ||
      !digestScheduler!.releaseStartup() ||
      !startupGraphReady()
    )
      throw new Error('数据调度未能共同开放');
    return true;
  } catch {
    dataAdmissionOpen = false;
    stopStartupSchedulers();
    if (checking && mainRootAdmission.isOpen() && runtimeShutdown === null) {
      await datasetStartup.fail();
    }
    installPartialRecovery();
    return false;
  }
}

async function cleanupSmokeDirectories(): Promise<void> {
  if (smokeScenarioFailed) {
    logWarn('main', '冒烟失败合成证据已保留');
    return;
  }
  if (smokeResearchDir !== null) {
    await removeSmokeDirWithRetry(smokeResearchDir);
    smokeResearchDir = null;
  }
  if (smokeSourcesDir !== null) {
    await removeSmokeDirWithRetry(smokeSourcesDir);
    smokeSourcesDir = null;
  }
  if (smokeWatchDir !== null) {
    await removeSmokeDirWithRetry(smokeWatchDir);
    smokeWatchDir = null;
  }
  if (!__RELEASE__ && SMOKE_MODE) await removeSmokeDirWithRetry(SMOKE_AI_DATA_DIR);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  try {
    nodeDataRoot =
      qualification === null
        ? resolveNativeDataRoot(app.getPath('userData'))
        : app.getPath('userData');
  } catch {
    dialog.showErrorBox(
      '本地数据目录无法安全打开',
      '无法确认本地数据目录的一致性。本次未打开业务数据库。请保留现有目录，关闭应用后重试；若仍失败，请提供诊断信息，勿删除或移动原数据。',
    );
    app.exit(1);
    throw new Error('本地数据目录核验失败');
  }
  initLogger(
    qualification?.paths.localAppDataRoot ??
      (app.isPackaged ? requireNodeDataRoot() : app.getAppPath()),
  );
  // Include all later startup logs in the existing live-provider zero-leak scan.
  startupLogScan.file = getCurrentLogFilePath();
  startupLogScan.offsetBefore = existsSync(startupLogScan.file)
    ? statSync(startupLogScan.file).size
    : 0;
  logEnvironment();
  app.on('second-instance', () => {
    const win = mainWindow;
    if (win === null || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  logInfo('main', !__RELEASE__ && SMOKE_MODE ? '应用启动（冒烟自检模式）' : '应用启动');

  let smokeStarted = false;

  // 冒烟模式兜底：30 秒内渲染进程未就绪视为失败。渲染进程就绪后必须清除
  // （AppRendererReady 处理内）——否则超 30 秒的冒烟场景（如真实 Provider 多网站
  // 验证）会被误杀（S6 验收时实测触发；场景自身有各自的超时与断言）。
  let smokeReadyTimer: ReturnType<typeof setTimeout> | null = null;
  if (!__RELEASE__ && SMOKE_MODE && !H3A_MODE) {
    smokeReadyTimer = setTimeout(() => {
      logError('main', '冒烟超时：渲染进程未在 30 秒内就绪');
      app.exit(1);
    }, 30_000);
  }

  app.whenReady().then(async () => {
    if (!__RELEASE__ && !watchD10Gate.ok) {
      logError('main', watchD10Gate.reason);
      app.exit(1);
      return;
    }
    // C9（决议 #169 + 恢复校准）：LIVE_RESEARCH 门控失败 → 在装配前明确退出
    // （请求标志独立读取——缺 SMOKE/LIVE_PROVIDER/非法值/与既有门控冲突一律
    // 明确失败，不静默选路；此时尚无临时目录/DB/子进程，失败路径零残留）
    if (!__RELEASE__ && !researchGate.ok) {
      logError('main', researchGate.reason);
      app.exit(1);
      return;
    }
    if (H3A_MODE) {
      try {
        if (process.env.NODE_ENV !== 'production') {
          throw new Error('H3a 只允许 production preview 构建运行');
        }
        const candidateSha = process.env['AIBROWSE_WATCH_H3A_CANDIDATE_SHA'] ?? '';
        const buildHash = createHash('sha256').update(readFileSync(__filename)).digest('hex');
        const logRoot = join(app.getAppPath(), 'log');
        const diagnostic = watchD10Gate.mode === 'h3a' ? watchD10Gate.h3aDiagnostic : undefined;
        const evidenceDir = join(
          logRoot,
          diagnostic === 'nasa-feed-budget-first-v1'
            ? `h3a-${candidateSha.slice(0, 12)}-nasa-feed-budget-first-v1`
            : `h3a-${candidateSha.slice(0, 12)}`,
        );
        const campaignOptions = {
          candidateSha,
          buildHash,
          rootDir: join(app.getPath('temp'), `aibrowse-h3a-${process.pid}`),
          evidenceDir,
          mode: 'production-preview' as const,
          workflowDir: join(logRoot, 'h3a-workflow-usage'),
          historicalUsageSources: initialH3aHistoricalUsageSources(logRoot),
          requireExistingWorkflow: true,
        };
        if (diagnostic === 'nasa-feed-budget-first-v1') {
          const result = await runH3aFeedBudgetDiagnostic(campaignOptions);
          if (
            result.validationErrors.length === 0 &&
            result.report.executionStatus === 'recorded'
          ) {
            logInfo('main', 'NASA 单次诊断已记录，未判定 H3a 资格');
            app.exit(0);
          } else {
            logError(
              'main',
              `NASA 单次诊断未闭合（状态=${result.report.executionStatus}，校验=${result.validationErrors.length}）`,
            );
            app.exit(1);
          }
          return;
        }
        const result = await runH3aCampaign({
          ...campaignOptions,
        });
        if (result.validationErrors.length > 0) {
          logError(
            'main',
            `H3a 资格失败（${result.validationErrors.length} 项；详见受控证据目录）`,
          );
          app.exit(1);
          return;
        }
        logInfo(
          'main',
          `H3a 三项真实产品门通过（物理请求=${result.report.requests.actualCount}；详见受控证据目录）`,
        );
        app.exit(0);
      } catch (error) {
        logError('main', 'H3a 资格执行失败', sanitizeWatchError(error));
        app.exit(1);
      }
      return;
    }
    try {
      lifecycleGuardian = await startLifecycleGuardian({
        userDataRoot: requireNodeDataRoot(),
        executablePath: process.execPath,
        ...(!app.isPackaged ? { developmentAppRoot: app.getAppPath() } : {}),
      });
      lifecycleGuardian.onFailure(() => {
        dataAdmissionOpen = false;
        stopRendererAdmissions();
        void shutdownRuntime().catch(reportShutdownFailure);
      });
    } catch {
      dialog.showErrorBox(
        '数据进程无法安全启动',
        '无法核验上次数据进程是否已退出。本次未打开业务数据库，原有数据和恢复现场已保留。',
      );
      app.exit(1);
      return;
    }
    if (__RELEASE__) {
      const assets = JSON.parse(
        readFileSync(join(__dirname, '../renderer/asset-manifest.json'), 'utf8'),
      ) as AppAssetManifest;
      installAppAssetProtocol(
        session.defaultSession.protocol,
        join(__dirname, '../renderer'),
        assets,
      );
    }
    registerIpcHandlers();
    logDebug('main', app.isPackaged ? '日志使用已核验的产品数据目录' : '日志使用开发工作区目录');
    await createBrowserWindow();
    qualification?.start();
    app.on('activate', () => {
      // macOS 惯例：点击 Dock 图标且无窗口时重建窗口（当前目标平台为 Windows，保留兼容）
      if (BrowserWindow.getAllWindows().length === 0) void createBrowserWindow();
      else trayController?.showWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', (event) => {
    trayController?.beginQuit();
    if (mainFailureShutdown.isActive()) {
      event.preventDefault();
      return;
    }
    if (shutdownQuitReady) return;
    event.preventDefault();
    normalQuit.request();
  });
  app.on('will-quit', () => trayController?.dispose());

  // 纵深防御（§3.2）：React UI 主窗口是 IPC 的唯一合法调用方；sender 为主窗口且为主帧
  function isTrustedSender(
    event: IpcMainInvokeEvent | IpcMainEvent,
    win: BrowserWindow,
    token: unknown,
  ): boolean {
    try {
      const frame = event.senderFrame;
      return (
        !mainFailureShutdown.isActive() &&
        !win.isDestroyed() &&
        frame !== null &&
        isCurrentUiFrame(event, win.webContents) &&
        (uiDocuments.get(win)?.accepts({ owner: event.sender, frame, url: frame.url }, token) ??
          false)
      );
    } catch {
      return false;
    }
  }

  function registerIpcHandlers(): void {
    if (__E2_RUNTIME_QUALIFICATION__) {
      for (const channel of [RUNTIME_PING, RUNTIME_SAMPLE]) {
        ipcMain.handle(channel, (event, payload: unknown, token: unknown) => {
          if (mainWindow === null || !isTrustedSender(event, mainWindow, token))
            throw new Error('未授权的资格 UI 调用');
          return channel === RUNTIME_PING
            ? runtimeQualification().ping(payload)
            : runtimeQualification().sample(payload);
        });
      }
    }
    // invoke 通道：未授权调用一律拒绝 + warn（handler 只注册一次，调用时解引用当前窗口）
    ipcMain.handle(IPC.UiDocumentOpen, (event) => {
      const win = mainWindow;
      if (mainFailureShutdown.isActive()) return null;
      try {
        const frame = event.senderFrame;
        if (
          win === null ||
          win.isDestroyed() ||
          frame === null ||
          !isCurrentUiFrame(event, win.webContents)
        )
          return null;
        return uiDocuments.get(win)?.token({ owner: event.sender, frame, url: frame.url }) ?? null;
      } catch {
        return null;
      }
    });
    const handle = (
      channel: string,
      fn: (payload: unknown, isCurrent: () => boolean, ownerToken: string) => unknown,
    ): void => {
      ipcMain.handle(channel, (event, payload: unknown, token: unknown) => {
        if (mainWindow === null || !isTrustedSender(event, mainWindow, token)) {
          logWarn('main', `拒绝非主窗口的 IPC 调用：${channel}`);
          throw new Error('未授权的 IPC 调用');
        }
        if (!validateCoreIpcPayload(channel, payload)) throw new Error('IPC 参数无效');
        const win = mainWindow;
        const ownerToken = token as string;
        if (
          channel === IPC.DataTransferStatus ||
          channel === IPC.DataTransferStart ||
          channel === IPC.DataTransferCancel ||
          channel === IPC.DataTransferRecoverOriginal ||
          channel === IPC.TranslationWorkspaceCancel ||
          channel === IPC.SubtitleClockCancel ||
          channel === IPC.WebAudioImportCancel ||
          channel === IPC.PdfWorkspaceCancel ||
          channel === IPC.PdfWorkspaceRelease ||
          channel === IPC.TranslationRegionCancel ||
          channel === IPC.BrowserLibraryStatus ||
          channel === IPC.AppPreferencesGet ||
          channel === IPC.ConversationStorageStatus
        ) {
          // Maintenance controls must not hold a business lease while draining it.
          return fn(
            payload,
            () =>
              runtimeShutdown === null && mainWindow === win && isTrustedSender(event, win, token),
            ownerToken,
          );
        }
        if (
          !dataAdmissionOpen &&
          (/^(?:tabs|nav):/.test(channel) ||
            channel === IPC.PageSnapshot ||
            channel === IPC.AppGetInfo ||
            channel === IPC.UiAppearance ||
            channel === IPC.DiagnosticPreview ||
            channel === IPC.DiagnosticExport)
        ) {
          return runWithMaintenanceAdmission(
            mainRootAdmission,
            (isCurrent) => fn(payload, isCurrent, ownerToken),
            () => mainWindow === win && isTrustedSender(event, win, token),
          );
        }
        return runMainRoot(
          async (isCurrent) => {
            if (__RELEASE__ || !SMOKE_MODE) return fn(payload, isCurrent, ownerToken);
            smokePendingChannels.set(channel, (smokePendingChannels.get(channel) ?? 0) + 1);
            try {
              return await fn(payload, isCurrent, ownerToken);
            } finally {
              const remaining = (smokePendingChannels.get(channel) ?? 1) - 1;
              if (remaining === 0) smokePendingChannels.delete(channel);
              else smokePendingChannels.set(channel, remaining);
            }
          },
          () => mainWindow === win && isTrustedSender(event, win, token),
        );
      });
    };
    const on = (
      channel: string,
      fn: (event: IpcMainEvent, payload: unknown, token: unknown) => void,
    ): void => {
      ipcMain.on(channel, (event, payload: unknown, token: unknown) => {
        if (!mainRootAdmission.isOpen() || !(runtimeMaintenance?.admission.isOpen() ?? true))
          return;
        const release = mainRootAdmission.enter();
        if (release === null) return;
        try {
          fn(event, payload, token);
        } finally {
          release();
        }
      });
    };

    handle(IPC.AppPreferencesGet, () => getTraySettings());
    handle(IPC.AppPreferencesSet, (payload) => {
      const enabled = (payload as { runInTray: boolean }).runInTray;
      if (!getTraySettings().available) return getTraySettings();
      try {
        trayController!.setEnabled(enabled);
        trayError = null;
      } catch {
        trayError = '托盘运行设置未能保存或应用，请重试。';
      }
      return getTraySettings();
    });

    for (const channel of [
      IPC.BrowserLibraryStatus,
      IPC.BrowserHistoryList,
      IPC.BrowserHistoryDelete,
      IPC.BrowserHistoryClear,
      IPC.BrowserBookmarksList,
      IPC.BrowserBookmarkGroupsList,
      IPC.BrowserBookmarkGroupSave,
      IPC.BrowserBookmarkAddCurrent,
      IPC.BrowserBookmarkUpdate,
      IPC.BrowserBookmarkRemove,
      IPC.BrowserBookmarkGetCurrent,
    ]) {
      handle(channel, (payload) =>
        dispatchBrowserLibrary(
          channel,
          payload,
          browserLibraryService,
          () => browserController?.getActiveUserPage() ?? null,
          startupDataInitializing,
          (groupId) =>
            browserBookmarkGroupFromTabs(browserController?.getTabsState() ?? null, groupId),
        ),
      );
    }
    handle(IPC.UiAppearance, (payload) => {
      const { appearance, themeColor } = payload as {
        appearance: Appearance;
        themeColor?: ThemeColor;
      };
      return (
        mainWindow !== null &&
        (windowAppearances.get(mainWindow)?.(appearance, themeColor) ?? false)
      );
    });

    const readTabId = (payload: unknown): string | null =>
      typeof payload === 'object' &&
      payload !== null &&
      typeof (payload as TabIdPayload).tabId === 'string'
        ? (payload as TabIdPayload).tabId
        : null;

    const readSessionId = (payload: unknown): string | null => {
      const id =
        typeof payload === 'object' &&
        payload !== null &&
        typeof (payload as SessionIdPayload).sessionId === 'string'
          ? (payload as SessionIdPayload).sessionId
          : null;
      return id === null || id === '' ? null : id;
    };

    const readRequestId = (payload: unknown): string | null => {
      const id =
        typeof payload === 'object' &&
        payload !== null &&
        typeof (payload as RequestIdPayload).requestId === 'string'
          ? (payload as RequestIdPayload).requestId
          : null;
      return id === null || id === '' ? null : id;
    };

    // 参数无效的 ask 拒绝（§4.1/§5）：与 service 相同的 AskResult 失败形状，安全返回不抛异常
    const askFail = (): AskResult => ({
      ok: false,
      error: {
        code: 'internal',
        message: '内部错误，详情见日志',
        retryable: false,
        providerId: null,
        model: null,
        requestId: '',
      },
    });

    handle(IPC.AppGetInfo, (): AppInfo => ({
      appVersion: app.getVersion(),
      electron: process.versions.electron ?? '',
      chrome: process.versions.chrome ?? '',
      node: process.versions.node ?? '',
      platform: `${process.platform}-${process.arch}`,
    }));
    handle(IPC.DiagnosticPreview, (_payload, _isCurrent, ownerToken) => {
      const result = diagnosticService.preview(ownerToken);
      logStructured({
        level: 'INFO',
        component: 'diagnostics',
        operation: 'diagnostic-preview',
        context: { result: result.ok ? 'ok' : 'rejected' },
      });
      return result;
    });
    handle(IPC.DiagnosticExport, async (payload, _isCurrent, ownerToken) => {
      const started = performance.now();
      const result = await diagnosticService.export(ownerToken, payload);
      logStructured({
        level: 'INFO',
        component: 'diagnostics',
        operation: 'diagnostic-export',
        durationMs: Math.min(86_400_000, Math.round(performance.now() - started)),
        context: {
          result: result.ok ? 'ok' : result.errorCode === 'cancelled' ? 'cancelled' : 'failed',
          ...(result.ok ? { bytes: result.byteLength } : {}),
        },
      });
      return result;
    });

    const transferStatus = (): DataTransferStatus =>
      partialRecoveryEntry?.getStatus() ??
      recoveryTransferRuntime?.getStatus() ??
      dataTransferRuntime?.getStatus() ?? {
        operationId: null,
        action: null,
        state: startupDataInitializing ? 'initializing' : 'recovery-required',
        code: startupDataInitializing ? 'none' : 'recovery',
        message: startupDataInitializing ? '正在准备本地数据' : startupTransferMessage,
        canCancel: false,
        canRecoverOriginal: false,
        availableActions: [],
      };
    handle(IPC.DataTransferStatus, transferStatus);
    handle(
      IPC.ConversationStorageStatus,
      () =>
        conversationService?.getStorageStatus() ??
        (startupDataInitializing
          ? { state: 'initializing', code: null }
          : { state: 'recovery-required', code: 'io' }),
    );
    handle(IPC.DataTransferStart, async (payload, isCurrent) => {
      if (!isCurrent()) return transferStatus();
      const action = (payload as { action: 'backup' | 'restore' }).action;
      if (partialRecoveryEntry) return partialRecoveryEntry.start(action, { isCurrent });
      if (recoveryTransferRuntime) return recoveryTransferRuntime.start(action, { isCurrent });
      if (!dataTransferRuntime) return transferStatus();
      const result = await dataTransferRuntime.service.start(action, { isCurrent });
      return result.code === 'busy' || result.code === 'stale-document'
        ? result
        : dataTransferRuntime.getStatus();
    });
    handle(IPC.DataTransferCancel, (payload, isCurrent) => {
      if (partialRecoveryEntry) return transferStatus();
      if (recoveryTransferRuntime && isCurrent())
        return recoveryTransferRuntime.cancel((payload as { operationId: string }).operationId, {
          isCurrent,
        });
      if (!dataTransferRuntime || !isCurrent()) return transferStatus();
      return dataTransferRuntime.service.cancel((payload as { operationId: string }).operationId, {
        isCurrent,
      });
    });
    handle(IPC.DataTransferRecoverOriginal, async (payload, isCurrent) => {
      if (partialRecoveryEntry) return transferStatus();
      if (!dataTransferRuntime || !isCurrent()) return transferStatus();
      return dataTransferRuntime.service.recoverOriginal(
        (payload as { operationId: string }).operationId,
        { isCurrent },
      );
    });

    handle(IPC.TabsList, () => browserController?.getTabs() ?? []);
    handle(
      IPC.TabsGetState,
      () =>
        browserController?.getTabsState() ?? {
          tabs: [],
          activeTabId: null,
          groups: [],
          userTabIds: [],
        },
    );
    handle(
      IPC.TabsCreateGroup,
      (payload) => browserController?.createTabGroup(payload as CreateTabGroupPayload) ?? false,
    );
    handle(
      IPC.TabsUpdateGroup,
      (payload) => browserController?.updateTabGroup(payload as UpdateTabGroupPayload) ?? false,
    );
    handle(
      IPC.TabsSetGroup,
      (payload) => browserController?.setTabGroup(payload as SetTabGroupPayload) ?? false,
    );
    handle(
      IPC.TabsUngroup,
      (payload) =>
        browserController?.ungroupTabs((payload as { groupId: string }).groupId) ?? false,
    );
    const scriptsUnavailable = () => ({
      ok: false as const,
      code: 'unavailable' as const,
      message: '用户脚本服务暂不可用。',
    });
    handle(IPC.IdmGetStatus, () => idmService?.getStatus() ?? { available: false });
    handle(IPC.QualifiedScriptsList, () => qualifiedScripts?.store.list() ?? []);
    handle(
      IPC.QualifiedScriptsInstall,
      (payload, isCurrent) =>
        qualifiedScripts?.install((payload as { id: QualifiedScriptId }).id, isCurrent) ??
        scriptsUnavailable(),
    );
    handle(
      IPC.QualifiedScriptsInstallFile,
      (payload, isCurrent) =>
        qualifiedScripts?.install((payload as { id: QualifiedScriptId }).id, isCurrent, true) ??
        scriptsUnavailable(),
    );
    handle(IPC.QualifiedScriptsSetEnabled, (payload, isCurrent) => {
      const input = payload as { id: QualifiedScriptId; enabled: boolean };
      return (
        qualifiedScripts?.setEnabled(input.id, input.enabled, isCurrent) ?? scriptsUnavailable()
      );
    });
    handle(
      IPC.QualifiedScriptsRemove,
      (payload) =>
        qualifiedScripts?.remove((payload as { id: QualifiedScriptId }).id) ?? scriptsUnavailable(),
    );
    handle(IPC.QualifiedScriptsMenu, () => qualifiedScripts?.showMenu() ?? false);
    handle(
      IPC.TranslationWorkspaceRun,
      (payload, isCurrent, owner) =>
        translationWorkspace?.start(payload, owner, isCurrent) ?? {
          ok: false,
          code: 'unconfigured',
        },
    );
    handle(
      IPC.TranslationWorkspaceCancel,
      (payload, _isCurrent, owner) =>
        translationWorkspace?.cancel((payload as { id: string }).id, owner) ?? false,
    );
    handle(
      IPC.PageTranslation,
      (payload, isCurrent) =>
        pageTranslation?.run(payload as PageTranslationRequest, isCurrent) ?? {
          status: 'unavailable',
        },
    );
    handle(
      IPC.TranslationWorkspaceSave,
      (payload, isCurrent, owner) =>
        translationWorkspace?.save((payload as { id: string }).id, owner, isCurrent) ??
        'unavailable',
    );
    handle(IPC.SubtitleClockStart, (payload, isCurrent, owner) => {
      const { id, tabId } = payload as WorkspaceTabRequest;
      return (
        subtitlePlaybackClock?.start(id, tabId, owner, isCurrent) ?? {
          ok: false,
          code: 'unavailable',
        }
      );
    });
    handle(
      IPC.SubtitleClockRead,
      (payload, isCurrent, owner) =>
        subtitlePlaybackClock?.read((payload as { id: string }).id, owner, isCurrent) ?? {
          ok: false,
          code: 'expired',
        },
    );
    handle(
      IPC.SubtitleClockCancel,
      (payload, _isCurrent, owner) =>
        subtitlePlaybackClock?.cancel((payload as { id: string }).id, owner) ?? false,
    );
    handle(IPC.WebAudioImport, (payload, isCurrent, owner) => {
      const { id, tabId } = payload as WorkspaceTabRequest;
      return (
        webAudioImport?.read(id, tabId, owner, isCurrent) ?? { ok: false, code: 'unavailable' }
      );
    });
    handle(
      IPC.WebAudioImportCancel,
      (payload, _isCurrent, owner) =>
        webAudioImport?.cancel((payload as { id: string }).id, owner) ?? false,
    );
    handle(IPC.PdfWorkspaceRead, (payload, isCurrent, owner) => {
      const { id, bytes } = payload as { id: string; bytes: ArrayBuffer };
      if (!isCurrent()) return { ok: false, code: 'cancelled' };
      if (pdfFileJob) return { ok: false, code: 'unavailable' };
      if (!pdfReader) {
        const workerSession = session.fromPartition('aibrowse-pdf-reader', { cache: false });
        const root = join(__dirname, '../renderer');
        let entry = pathToFileURL(join(root, 'pdf-reader.html')).href;
        if (__RELEASE__) {
          const assets = JSON.parse(
            readFileSync(join(root, 'asset-manifest.json'), 'utf8'),
          ) as AppAssetManifest;
          installAppAssetProtocol(workerSession.protocol, root, assets);
          entry = new URL('./pdf-reader.html', APP_ENTRY_URL).href;
        } else if (process.env['ELECTRON_RENDERER_URL'] && !app.isPackaged) {
          entry = new URL('/pdf-reader.html', process.env['ELECTRON_RENDERER_URL']).href;
        }
        pdfReader = new PdfReader(
          workerSession,
          join(__dirname, '../preload/pdf-reader.js'),
          entry,
        );
      }
      return pdfReader.read(id, owner, bytes, isCurrent);
    });
    handle(IPC.PdfWorkspaceRecognize, async (payload, isCurrent, owner) => {
      const { id, documentId, page, region } = payload as PdfWorkspaceRecognizeRequest;
      const win = mainWindow;
      const reader = pdfReader;
      if (!win || !reader || !isCurrent()) return { ok: false, code: 'unavailable' };
      if (pdfFileJob || localOcrBusy) return { ok: false, code: 'busy' };
      const currentDocument = reader.bind(documentId, owner);
      if (!currentDocument()) return { ok: false, code: 'expired' };
      const job = { id, owner, controller: new AbortController(), publishing: false };
      pdfFileJob = job;
      const deadline = AbortSignal.timeout(45_000);
      const signal = AbortSignal.any([deadline, job.controller.signal]);
      const current = () =>
        pdfFileJob === job && !signal.aborted && isCurrent() && currentDocument();
      try {
        const raster = await reader.rasterize(id, owner, documentId, page, region, current);
        if (raster.ok && current()) {
          const boxes = await recognizeWithChosenOcr(win, Buffer.from(raster.png), signal, current);
          if (
            boxes &&
            current() &&
            reader.recordRecognition(documentId, owner, page, region, boxes)
          )
            return { ok: true, boxes, preview: raster.png };
        }
      } catch {
        // File details and local runtime output stay in the sandboxed task.
      } finally {
        if (pdfFileJob === job) pdfFileJob = null;
      }
      return {
        ok: false,
        code: deadline.aborted
          ? 'timeout'
          : job.controller.signal.aborted || !isCurrent() || !currentDocument()
            ? 'expired'
            : 'unavailable',
      };
    });
    handle(IPC.PdfWorkspaceExport, async (payload, isCurrent, owner): Promise<PdfSaveReply> => {
      const { id, documentId, rows, format } = payload as PdfWorkspaceExportRequest;
      const win = mainWindow;
      const reader = pdfReader;
      if (!win || !reader || !isCurrent() || pdfFileJob) return 'unavailable';
      const currentDocument = reader.bind(documentId, owner);
      if (!currentDocument()) return 'expired';
      const job = { id, owner, controller: new AbortController(), publishing: false };
      pdfFileJob = job;
      const current = () =>
        pdfFileJob === job &&
        !job.controller.signal.aborted &&
        isCurrent() &&
        win === mainWindow &&
        currentDocument();
      try {
        const result = await reader.export(id, owner, documentId, rows, format, current);
        if (!current()) return 'expired';
        if (!result.ok) return 'unavailable';
        const choice = await dialog.showSaveDialog(win, {
          title: '保存翻译 PDF',
          defaultPath: format === 'translated' ? '译文.pdf' : '双语对照.pdf',
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        });
        if (!current()) return 'expired';
        if (choice.canceled) return 'cancelled';
        if (!isAbsolute(choice.filePath) || !/^[^:]+\.pdf$/iu.test(basename(choice.filePath)))
          return 'unavailable';
        const temporary = await mkdtemp(join(dirname(choice.filePath), '.aibrowse-pdf-'));
        const file = join(temporary, 'completed.pdf');
        let outcome: 'expired' | 'saved' | 'unavailable' = 'expired';
        try {
          if (current()) {
            await writeFile(file, new Uint8Array(result.pdf), { flag: 'wx', flush: true });
            if (current()) {
              job.publishing = true;
              await link(file, choice.filePath);
              outcome = 'saved';
            }
          }
        } catch {
          outcome = 'unavailable';
        }
        await removePdfTemporaryEntry(() => unlink(file));
        if (await removePdfTemporaryEntry(() => rmdir(temporary))) return outcome;
        logWarn('main', 'PDF 导出的暂存目录清理失败');
        return outcome === 'saved' ? 'saved-cleanup-failed' : 'cleanup-failed';
      } catch {
        return 'unavailable';
      } finally {
        if (pdfFileJob === job) pdfFileJob = null;
      }
    });
    handle(IPC.PdfWorkspaceCancel, (payload, _isCurrent, owner) => {
      const { id } = payload as { id: string };
      const reading = pdfReader?.cancel(id, owner) ?? false;
      if (pdfFileJob?.id !== id || pdfFileJob.owner !== owner) return reading;
      if (pdfFileJob.publishing) return false;
      pdfFileJob.controller.abort();
      return true;
    });
    handle(
      IPC.PdfWorkspaceRelease,
      (payload, _isCurrent, owner) =>
        pdfReader?.release((payload as { id: string }).id, owner) ?? false,
    );
    handle(IPC.TranslationRegionStart, (payload, isCurrent, owner) => {
      const { id, tabId } = payload as WorkspaceTabRequest;
      return (
        translationRegionCapture?.start(id, tabId, owner, isCurrent) ?? {
          ok: false,
          code: 'unavailable',
        }
      );
    });
    handle(IPC.TranslationComicStart, (payload, isCurrent, owner) => {
      const { id, tabId } = payload as WorkspaceTabRequest;
      return (
        translationRegionCapture?.start(id, tabId, owner, isCurrent, 'comic') ?? {
          ok: false,
          code: 'image-missing',
        }
      );
    });
    handle(
      IPC.TranslationRegionCrop,
      (payload, isCurrent, owner) =>
        translationRegionCapture?.crop(payload as RegionCropRequest, owner, isCurrent) ?? {
          ok: false,
          code: 'expired',
        },
    );
    handle(
      IPC.TranslationRegionTranslate,
      (payload, isCurrent, owner) =>
        translationRegionCapture?.translate(
          payload as RegionTranslateRequest,
          owner,
          isCurrent,
        ) ?? { ok: false, code: 'unconfigured' },
    );
    handle(
      IPC.TranslationRegionRecognize,
      (payload, isCurrent, owner) =>
        translationRegionCapture?.recognize(
          payload as RegionSelectionReference,
          owner,
          isCurrent,
        ) ?? { ok: false, code: 'unavailable' },
    );
    handle(
      IPC.TranslationRegionTranslateText,
      (payload, isCurrent, owner) =>
        translationRegionCapture?.translate(
          payload as RegionTextTranslateRequest,
          owner,
          isCurrent,
          'text',
        ) ?? { ok: false, code: 'unconfigured' },
    );
    handle(
      IPC.TranslationRegionDiscard,
      (payload, isCurrent, owner) =>
        translationRegionCapture?.discard((payload as { id: string }).id, owner, isCurrent) ??
        false,
    );
    handle(
      IPC.TranslationRegionValid,
      (payload, isCurrent, owner) =>
        translationRegionCapture?.valid((payload as { id: string }).id, owner, isCurrent) ?? false,
    );
    handle(
      IPC.TranslationRegionCancel,
      (payload, _isCurrent, owner) =>
        translationRegionCapture?.cancel((payload as { id: string }).id, owner) ?? false,
    );
    handle(
      IPC.IdmSend,
      (payload, isCurrent) =>
        idmService?.send((payload as { url: string }).url, isCurrent) ?? {
          ok: false,
          code: 'unavailable',
          message: 'IDM 下载工具暂不可用，请稍后重试。',
        },
    );
    handle(IPC.UserScriptsList, () => userScriptService?.list() ?? scriptsUnavailable());
    handle(
      IPC.UserScriptsImport,
      (_payload, isCurrent) => userScriptService?.importScript(isCurrent) ?? scriptsUnavailable(),
    );
    handle(
      IPC.UserScriptsSetEnabled,
      (payload) => userScriptService?.setEnabled(payload) ?? scriptsUnavailable(),
    );
    handle(
      IPC.UserScriptsRemove,
      (payload) => userScriptService?.remove(payload) ?? scriptsUnavailable(),
    );

    handle(IPC.TabsCreate, (payload) => {
      // §9：原始地址栏输入在 main 侧统一规范化；无法解析 → 创建空白 Tab + warn
      const input =
        typeof payload === 'object' &&
        payload !== null &&
        typeof (payload as TabsCreatePayload).url === 'string'
          ? (payload as TabsCreatePayload).url
          : undefined;
      const url = input === undefined ? undefined : resolveAddressBarInput(input);
      if (input !== undefined && url === '') {
        logWarn('main', 'tabs:create 输入无法解析，创建空白标签页（原始输入已省略）');
      }
      return browserController?.createTab(url === '' ? undefined : url);
    });

    handle(IPC.TabsClose, (payload) => {
      const tabId = readTabId(payload);
      if (tabId === null) return false;
      return browserController?.closeTab(tabId) ?? false;
    });

    handle(IPC.TabsActivate, (payload) => {
      const tabId = readTabId(payload);
      if (tabId === null) return false;
      return browserController?.activateTab(tabId) ?? false;
    });

    handle(IPC.NavNavigate, (payload) => {
      const p = payload as NavNavigatePayload;
      const tabId = typeof p?.tabId === 'string' ? p.tabId : null;
      const input = typeof p?.input === 'string' ? p.input : null;
      if (tabId === null || input === null) return false;
      const url = resolveAddressBarInput(input); // §9：导航输入在 main 侧统一规范化
      if (url === '') {
        logWarn('main', 'nav:navigate 输入无法解析（原始输入与 tabId 已省略）');
        return false;
      }
      return browserController?.navigate(tabId, url) ?? false;
    });

    handle(IPC.NavBack, (payload) => {
      const tabId = readTabId(payload);
      return tabId !== null ? (browserController?.goBack(tabId) ?? false) : false;
    });
    handle(IPC.NavForward, (payload) => {
      const tabId = readTabId(payload);
      return tabId !== null ? (browserController?.goForward(tabId) ?? false) : false;
    });
    handle(IPC.NavReload, (payload) => {
      const tabId = readTabId(payload);
      return tabId !== null ? (browserController?.reload(tabId) ?? false) : false;
    });

    handle(IPC.PageSnapshot, (payload) => {
      const tabId = readTabId(payload);
      return tabId !== null ? browserController?.getPageSnapshot(tabId) : null;
    });

    // —— Second Stage（§4.1，S4 落地）：conversation/config invoke 通道。
    // 全部复用 handle() 的 sender+主帧校验；逐参数验证，非法参数安全返回不抛异常。
    // service/store 方法均为 async——handler 统一返回 Promise（ipcMain.handle 自动 await）。

    handle(
      IPC.ConversationList,
      (): Promise<ConversationSession[]> =>
        conversationService?.listSessions() ?? Promise.resolve([]),
    );

    handle(IPC.ConversationCreate, (payload): Promise<ConversationSession | null> => {
      const ephemeral =
        typeof payload === 'object' &&
        payload !== null &&
        typeof (payload as ConversationCreatePayload).ephemeral === 'boolean'
          ? (payload as ConversationCreatePayload).ephemeral
          : false;
      return conversationService?.createSession({ ephemeral }) ?? Promise.resolve(null);
    });

    handle(IPC.ConversationHistory, (payload): Promise<ConversationMessage[] | null> => {
      const sessionId = readSessionId(payload);
      if (sessionId === null) return Promise.resolve(null);
      return conversationService?.getHistory(sessionId) ?? Promise.resolve(null);
    });

    handle(IPC.ConversationDelete, (payload): Promise<boolean> => {
      const sessionId = readSessionId(payload);
      if (sessionId === null) return Promise.resolve(false);
      return conversationService?.deleteSession(sessionId) ?? Promise.resolve(false);
    });

    handle(IPC.ConversationSetEphemeral, (payload): Promise<boolean> => {
      const p = payload as ConversationSetEphemeralPayload;
      const sessionId = typeof p?.sessionId === 'string' && p.sessionId !== '' ? p.sessionId : null;
      const ephemeral = typeof p?.ephemeral === 'boolean' ? p.ephemeral : null;
      if (sessionId === null || ephemeral === null) return Promise.resolve(false);
      return conversationService?.setEphemeral(sessionId, ephemeral) ?? Promise.resolve(false);
    });

    handle(IPC.ConversationAsk, (payload): Promise<AskResult> => {
      const p = payload as ConversationAskPayload;
      const sessionId = typeof p?.sessionId === 'string' && p.sessionId !== '' ? p.sessionId : null;
      let question: string | null = typeof p?.question === 'string' ? p.question : null;
      if (sessionId === null || question === null || question.trim() === '') {
        // §4.1：空串/非串 → 参数无效安全返回（internal），不抛异常
        logWarn('main', 'conversation:ask 参数无效（sessionId 或 question 缺失/为空）');
        return Promise.resolve(askFail());
      }
      if (question.length > CONTEXT_BUDGET.questionMaxChars) {
        // §4.1：> 16 000 字符确定性截断（截断标记 + warn）
        question = truncateWithMark(question, CONTEXT_BUDGET.questionMaxChars);
        logWarn(
          'main',
          `conversation:ask 问题超长，已确定性截断（上限 ${CONTEXT_BUDGET.questionMaxChars} 字符）`,
        );
      }
      return conversationService?.ask({ sessionId, question }) ?? Promise.resolve(askFail());
    });

    handle(IPC.ConversationAbort, (payload): Promise<boolean> => {
      const requestId = readRequestId(payload);
      if (requestId === null) return Promise.resolve(false);
      // abort 为同步方法（§3.1），统一包成 Promise 与其余 handler 一致
      return Promise.resolve(conversationService?.abort(requestId) ?? false);
    });

    handle(
      IPC.ConversationPreview,
      (): Promise<ContextPreview | null> =>
        conversationService?.previewContext() ?? Promise.resolve(null),
    );

    // —— Third Stage A6（§11.1）：Agent 任务与确认 invoke 通道（sender+主帧校验复用 handle()）——
    // 逐字段验证安全返回不抛异常；goal 校验/截断与共读 ask 同款纪律（§8.5/§11.1）。

    handle(IPC.AgentAsk, (payload): Promise<AskResult> => {
      const p = payload as AgentAskPayload;
      const sessionId = typeof p?.sessionId === 'string' && p.sessionId !== '' ? p.sessionId : null;
      let goal: string | null = typeof p?.goal === 'string' ? p.goal : null;
      if (sessionId === null || goal === null || goal.trim() === '') {
        // 空串/非串 → 参数无效安全返回（internal），不抛异常
        logWarn('main', 'conversation:agent-ask 参数无效（sessionId 或 goal 缺失/为空）');
        return Promise.resolve(askFail());
      }
      if (goal.length > CONTEXT_BUDGET.questionMaxChars) {
        // > 16 000 字符确定性截断（截断标记 + warn；service 内为纵深防御）
        goal = truncateWithMark(goal, CONTEXT_BUDGET.questionMaxChars);
        logWarn(
          'main',
          `conversation:agent-ask 任务目标超长，已确定性截断（上限 ${CONTEXT_BUDGET.questionMaxChars} 字符）`,
        );
      }
      return conversationService?.agentAsk({ sessionId, goal }) ?? Promise.resolve(askFail());
    });

    handle(IPC.AgentConfirm, (payload): Promise<boolean> => {
      const p = payload as AgentConfirmPayload;
      const toolCallId =
        typeof p?.toolCallId === 'string' && p.toolCallId !== '' ? p.toolCallId : null;
      const approve = typeof p?.approve === 'boolean' ? p.approve : null;
      if (toolCallId === null || approve === null) {
        logWarn('main', 'conversation:agent-confirm 参数无效（toolCallId/approve 缺失）');
        return Promise.resolve(false);
      }
      // 未知/迟到/已终结 id → ConfirmManager 幂等返回 false（不抛异常）
      return conversationService?.confirmTool(toolCallId, approve) ?? Promise.resolve(false);
    });

    // —— Fourth Stage B5（决议 #69/#70/#72/#73/#74/#76）：Sources 面板通道 ——
    // 全部复用 handle() 的 sender+主帧校验；业务校验/audience 硬编码/状态门控/审计/
    // changed 事件在 source-ipc 适配器内（零 Electron import，可单测）。
    // onChanged 只发主窗口（事件只发主窗口纪律）；审计经 logInfo('audit', …) 脱敏链。
    // service 与 stateOverride 均为 getter 调用时解引用：handler 注册早于
    // createBrowserWindow 内的 SourceService 装配与冒烟注入点装配（B-05 dev 冒烟
    // 实测抓出两处构造期捕获 null 的同类缺陷，均已单测固化）。
    const sourcesAdapter = createSourcesAdapter({
      service: () => sourceService,
      audit: (message) => logInfo('audit', message),
      onChanged: () => {
        if (
          mainWindow !== null &&
          !mainWindow.isDestroyed() &&
          !mainWindow.webContents.isDestroyed()
        ) {
          mainWindow.webContents.send(IPC.SourcesChanged, { reason: 'sources-changed' });
        }
      },
      isAdmitted: () => sourceIpcAdmissionOpen && dataAdmissionOpen,
      admission: sourceIpcAdmission,
      stateOverride:
        !__RELEASE__ && SMOKE_MODE
          ? () => {
              const holder = smokeSourcesStateOverride; // 调用时解引用（装配时序）
              return holder === null ? null : holder.current;
            }
          : undefined,
    });

    handle(IPC.SourcesList, (payload) => sourcesAdapter.list(payload));
    handle(IPC.SourcesGet, (payload) => sourcesAdapter.get(payload));
    handle(IPC.SourcesSearch, (payload) => sourcesAdapter.search(payload));
    handle(IPC.SourcesGroups, (payload) => sourcesAdapter.groups(payload));
    handle(IPC.SourcesAdd, (payload) => sourcesAdapter.add(payload));
    handle(IPC.SourcesUpdate, (payload) => sourcesAdapter.update(payload));
    handle(IPC.SourcesDisable, (payload) => sourcesAdapter.disable(payload));
    handle(IPC.SourcesRestore, (payload) => sourcesAdapter.restore(payload));
    handle(IPC.SourcesUndoable, () => sourcesAdapter.undoable());
    handle(IPC.SourcesUndo, (payload) => sourcesAdapter.undo(payload));
    // 决议 #72：quick-add 不接收 renderer 提供的 URL/标题——main 在点击时读取当前
    // 活动 Tab（仅 http/https，其余由服务层 unsupported-url 结构化拒绝）。
    handle(IPC.SourcesQuickAdd, async (_payload, isCurrent) => {
      const browser = browserController;
      const tab = (await browser?.getActiveTab()) ?? null;
      if (!isCurrent()) throw new Error(MAINTENANCE_UNAVAILABLE_MESSAGE);
      return sourcesAdapter.quickAdd(tab);
    });
    handle(IPC.SourcesState, () => sourcesAdapter.state());
    handle(IPC.SourcesPrepareHardDelete, (payload) => sourcesAdapter.prepareHardDelete(payload));
    handle(IPC.SourcesHardDelete, (payload) => sourcesAdapter.hardDelete(payload));
    // B7 决议 #91：FTS 诊断性 rebuild——无 payload（零 SQL/路径参数通道）；
    // 状态门控在适配器内（仅 normal 放行）
    handle(IPC.SourcesRebuildIndex, () => sourcesAdapter.rebuildIndex());

    // —— Fifth Stage C8（决议 #156/#157/#162）：Research 八通道 ——
    // 全部复用 handle() 的 sender+主帧校验；payload 严格白名单 fail-closed/
    // 状态门控/审计/export 窄端口在 research-ipc 适配器内（零 Electron import，
    // 可单测）；exportPort 生产装配 = Electron dialog.showSaveDialog + fs 写入
    // （仅主进程；renderer 零路径参数）。audit 经 logInfo('audit', …) 脱敏链。
    const researchIpcAdapter = createResearchIpcAdapter({
      admission: researchIpcAdmission,
      // C8（8.19-B）：SMOKE 专属 override——场景自建受控 service 经真实
      // IPC/preload/bridge 链路驱动 UI；生产/其余冒烟路径 = researchService
      service: () =>
        (!__RELEASE__ && SMOKE_MODE ? smokeResearchServiceOverride.current : null) ??
        researchService,
      audit: (message) => logInfo('audit', message),
      exportPort: {
        // 决议 #162(2)：生产装配才包装 Electron dialog 和文件写入（仅主进程；
        // renderer 零路径参数）；defaultFileName 由 adapter 传入（安全固定前缀
        // + taskId 短段——不使用 goal/Result title）
        showSaveDialog: async (defaultFileName) => {
          // C8（8.19-B）：SMOKE_MODE 注入 dialog 桩——写系统 TEMP 受控文件
          // （场景读取做字节断言后精确清理；不弹真实对话框）
          if (!__RELEASE__ && SMOKE_MODE && smokeCsvExportPath.current !== null) {
            return smokeCsvExportPath.current;
          }
          if (mainWindow === null || mainWindow.isDestroyed()) return null;
          const result = await dialog.showSaveDialog(mainWindow, {
            title: '导出研究表格',
            defaultPath: defaultFileName ?? 'research-export.csv',
            filters: [{ name: 'CSV 文件', extensions: ['csv'] }],
            properties: ['createDirectory'],
          });
          return result.canceled ? null : (result.filePath ?? null);
        },
        writeCsv: async (path, bytes) => {
          await writeFile(path, bytes);
        },
      },
    });
    handle(IPC.ResearchCreate, (payload) => researchIpcAdapter.create(payload));
    handle(IPC.ResearchStart, (payload) => researchIpcAdapter.start(payload));
    handle(IPC.ResearchStop, (payload) => researchIpcAdapter.stop(payload));
    handle(IPC.ResearchGet, (payload) => researchIpcAdapter.get(payload));
    handle(IPC.ResearchResult, (payload) => researchIpcAdapter.result(payload));
    handle(IPC.ResearchList, (payload) => researchIpcAdapter.list(payload));
    handle(IPC.ResearchDelete, (payload) => researchIpcAdapter.delete(payload));
    handle(IPC.ResearchExportCsv, (payload) => researchIpcAdapter.exportCsv(payload));

    // Sixth Stage D9：Watch 精确 invoke 白名单。renderer 只传闭合 payload；
    // 查询/导出均在主进程重投影，文件路径永不穿过 bridge。
    const windowsQualificationResult = qualifyWindowsNotification({
      platform: process.platform,
      packaged: app.isPackaged,
      identityConfigured: windowsNotificationIdentityConfigured,
      supported: Notification.isSupported(),
    });
    watchWindowsNotificationsQualified = windowsQualificationResult.available;
    const windowsQualification = (): ReturnType<typeof qualifyWindowsNotification> =>
      windowsQualificationResult;
    const resolveWatchSourceName = (sourceId: string): string | null => {
      const provider = sourceService as (SourceService & DigestMembershipProjectionProvider) | null;
      const resolved = provider?.resolveDigestMembership({ sourceIds: [sourceId] });
      return resolved?.status === 'ok' ? (resolved.members[0]?.displayName ?? null) : null;
    };
    const watchQuery = new WatchQueryService(
      () => watchRepo,
      () => watchRunCoordinator?.getState() ?? { mode: 'unavailable', activeCount: 0 },
      () => {
        const result = windowsQualification();
        return result.available
          ? { windowsNotification: 'available', windowsReason: null }
          : { windowsNotification: 'unavailable', windowsReason: result.reason };
      },
      resolveWatchSourceName,
    );
    const currentWatchSender = (): Electron.WebContents | null => {
      if (!mainRootIsOpen() || !watchSubscriptionCurrent()) return null;
      const sender = watchSubscriptionSender;
      if (sender === null || sender.isDestroyed()) return null;
      // A same-dataset pause invalidates the gate's subscription. Reattach only
      // the still-current trusted document; no old preview or grant is revived.
      if (watchIpcAdmission.currentSender() !== sender && !watchIpcAdmission.subscribe(sender))
        return null;
      return sender;
    };
    pushWatchStatus = (): void => {
      if (!watchIpcAdmission.isOpen()) return;
      const sender = currentWatchSender();
      if (sender === null) return;
      const push: WatchPushDto = {
        type: 'status',
        revision: ++watchRevision,
        status: watchQuery.status(),
      };
      if (validateWatchIpcOutput(push)) sender.send(IPC.WatchSubscribe, push);
    };
    const watchExporter = new WatchExportService(watchQuery, {
      showSaveDialog: async (kind, defaultFileName) => {
        if (__E2_RUNTIME_QUALIFICATION__) return runtimeQualification().saveDialog();
        if (!__RELEASE__ && SMOKE_MODE) {
          const target =
            kind === 'csv' ? smokeWatchCsvExportPath.current : smokeWatchMarkdownExportPath.current;
          if (target !== null) return target;
        }
        if (mainWindow === null || mainWindow.isDestroyed()) return null;
        const extension = kind === 'csv' ? 'csv' : 'md';
        const result = await dialog.showSaveDialog(mainWindow, {
          title: kind === 'csv' ? '导出监控事件' : '导出监控摘要',
          defaultPath: defaultFileName,
          filters: [
            { name: kind === 'csv' ? 'CSV 文件' : 'Markdown 文件', extensions: [extension] },
          ],
          properties: ['createDirectory'],
        });
        return result.canceled ? null : (result.filePath ?? null);
      },
      write: async (path, bytes) => {
        await writeFile(path, bytes);
      },
    });
    watchExportService = watchExporter;
    watchPreviewStore = new WatchPreviewStore();
    const watchPreview = new WatchPreviewService({
      store: watchPreviewStore,
      repository: () => watchRepo,
      source: (sourceId) => {
        const provider = sourceService as (SourceService & SourceWatchProjectionProvider) | null;
        return provider?.getSourceWatchProjection(sourceId) ?? { status: 'unavailable' };
      },
      acquisition: () => watchAcquisitionService,
      discoveryTarget: () => watchPublicTarget,
      browser: () => browserController,
      reader: () => watchPreviewReader,
      grants: () => watchGrantStore,
    });
    watchPreviewService = watchPreview;
    const watchCommands = new WatchCommandService(
      watchPreviewStore,
      (sourceId) => {
        const provider = sourceService as (SourceService & SourceWatchProjectionProvider) | null;
        return provider?.getSourceWatchProjection(sourceId) ?? { status: 'unavailable' };
      },
      () => watchRepo,
      () => watchGrantStore,
    );
    watchNotifications = new WatchNotificationService(
      () => watchRepo,
      (notification) => {
        if (!__RELEASE__ && SMOKE_MODE) watchD10NotificationCapture.push(notification);
        const sender = currentWatchSender();
        if (sender === null) return false;
        const push: WatchPushDto = {
          type: 'notification',
          revision: ++watchRevision,
          notification,
        };
        if (!validateWatchIpcOutput(push)) return false;
        sender.send(IPC.WatchSubscribe, push);
        qualification?.onNotification(notification);
        pushWatchStatus();
        return true;
      },
      (result) => logInfo('audit', `watch-notification result=${result}`),
      'in-app',
      resolveWatchSourceName,
      qualification?.registry,
    );
    const windowsSink = windowsQualificationResult.available
      ? new WindowsNotificationSink(
          {
            create: (options) => new Notification(options),
          },
          (subjectType, subjectId) => {
            runMainBackground(() => {
              if (!mainRootIsOpen() || !watchIpcAdmission.isOpen()) return;
              const sender = currentWatchSender();
              if (sender === null || mainWindow === null || mainWindow.isDestroyed()) return;
              const push: WatchPushDto = {
                type: 'activation',
                revision: ++watchRevision,
                subjectType,
                subjectId,
              };
              if (!validateWatchIpcOutput(push)) return;
              if (mainWindow.isMinimized()) mainWindow.restore();
              mainWindow.show();
              mainWindow.focus();
              sender.send(IPC.WatchSubscribe, push);
            });
          },
          (result) => logInfo('audit', `watch-windows-notification result=${result}`),
          () => {
            const ownerWatch = watchRepo;
            const ownerSource = sourceService;
            return () =>
              ownerWatch !== null &&
              ownerSource !== null &&
              watchRepo === ownerWatch &&
              sourceService === ownerSource &&
              mainRootIsOpen() &&
              watchIpcAdmission.isOpen();
          },
        )
      : null;
    watchWindowsSink = windowsSink;
    watchWindowsNotifications =
      windowsSink === null
        ? null
        : new WatchNotificationService(
            () => watchRepo,
            (notification) =>
              windowsSink.show({
                subjectType: notification.subjectType,
                subjectId: notification.subjectId,
                title: notification.title,
                body: notification.body,
                important: notification.importance === 'important',
              }),
            (result) => logInfo('audit', `watch-windows-delivery result=${result}`),
            'windows',
            resolveWatchSourceName,
          );
    const watchIpc = new WatchIpcAdapter({
      repository: () => watchRepo,
      coordinator: () => watchRunCoordinator,
      query: watchQuery,
      exporter: watchExporter,
      preview: watchPreview,
      commands: watchCommands,
      digest: () => digestService,
      resolveDigestSources: (selector) => {
        if (selector.targetIds !== undefined) {
          if (
            watchRepo === null ||
            selector.targetIds.length < 1 ||
            selector.targetIds.length > 100
          )
            return null;
          const targets = [...new Set(selector.targetIds)].map((id) =>
            watchRepo!.getIndependentTarget(id),
          );
          if (targets.some((target) => target === null)) return null;
          return targets.flatMap((target) =>
            target === null ? [] : [{ sourceId: target.id, displayName: target.displayName }],
          );
        }
        const provider = sourceService as
          (SourceService & DigestMembershipProjectionProvider) | null;
        const resolved = provider?.resolveDigestMembership(selector);
        return resolved?.status === 'ok'
          ? resolved.members.map((member) => ({
              sourceId: member.sourceId,
              displayName: member.displayName,
            }))
          : null;
      },
      audit: (message) => logInfo('audit', message),
      onStateChanged: () => {
        watchRunCoordinator?.syncSchedule();
        pushWatchStatus();
      },
      isAdmitted: () =>
        dataAdmissionOpen && watchIpcAdmission.isOpen() && (qualification?.admissionOpen() ?? true),
      admission: watchIpcAdmission,
    });
    watchIpcAdapter = watchIpc;
    for (const channel of WATCH_IPC_CHANNELS) {
      if (channel !== IPC.WatchSubscribe)
        handle(channel, (payload) => {
          if (qualification === null) return watchIpc.invoke(channel, payload);
          if (!qualification.admissionOpen()) return { ok: false, code: 'watch-unavailable' };
          const allowed: readonly string[] = [
            IPC.WatchListRules,
            IPC.WatchGetRule,
            IPC.WatchListEvents,
            IPC.WatchListDigestSchedules,
            IPC.WatchListDigests,
            IPC.WatchGetStatus,
          ];
          if (!allowed.includes(channel)) return { ok: false, code: 'watch-unavailable' };
          return qualification.registry.track(() => watchIpc.invoke(channel, payload));
        });
    }

    on(IPC.WatchSubscribe, (event, payload: unknown, token: unknown) => {
      if (
        mainWindow === null ||
        !watchIpcAdmission.isOpen() ||
        !(qualification?.admissionOpen() ?? true) ||
        !isTrustedSender(event, mainWindow, token) ||
        !validateWatchIpcPayload(IPC.WatchSubscribe, payload).ok
      )
        return;
      const action = (payload as { action: 'start' | 'stop' }).action;
      if (action === 'stop') {
        if (watchSubscriptionSender === event.sender) {
          watchSubscriptionDestroyedCleanup?.();
          watchSubscriptionDestroyedCleanup = null;
          watchSubscriptionSender = null;
          watchSubscriptionCurrent = () => false;
          watchIpcAdmission.unsubscribe(event.sender);
        }
        return;
      }
      const subscribedWindow = mainWindow;
      const currentDocument = (): boolean =>
        mainWindow === subscribedWindow && isTrustedSender(event, subscribedWindow, token);
      if (watchSubscriptionSender === event.sender) {
        if (!watchIpcAdmission.subscribe(event.sender)) return;
        watchSubscriptionCurrent = currentDocument;
        const notifications = watchNotifications;
        runMainBackground(() => notifications?.drain());
        return;
      }
      if (watchSubscriptionSender !== null) return;
      if (!watchIpcAdmission.subscribe(event.sender)) return;
      watchSubscriptionSender = event.sender;
      watchSubscriptionCurrent = currentDocument;
      pushWatchStatus();
      const notifications = watchNotifications;
      runMainBackground(() => notifications?.drain());
      watchSubscriptionDestroyedCleanup = addWatchSubscriptionDestroyedListener(
        event.sender,
        () => {
          watchSubscriptionDestroyedCleanup = null;
          watchIpcAdmission.unsubscribe(event.sender);
          if (watchSubscriptionSender === event.sender) {
            watchSubscriptionSender = null;
            watchSubscriptionCurrent = () => false;
          }
        },
      );
    });
    // research:progress / research:task-done 事件出口（决议 #157：Service 转发 +
    // 终态时序；只发主窗口；事件零敏感内容——payload 形状已由 Service 保证）。
    // ⚠️ 注册必须位于 Research 装配之后（见 forwardResearchEvents——装配前
    // researchService 为 null，`?.` 会静默 no-op——C9 真实运行发现并修复）。

    handle(
      IPC.ConfigProvidersList,
      (): Promise<ProviderInfo[]> => configStore?.list() ?? Promise.resolve([]),
    );

    handle(
      IPC.ConfigProvidersHasKey,
      (payload) =>
        credentials?.has((payload as { providerId: string }).providerId) ?? Promise.resolve(false),
    );

    handle(IPC.ResearchCopyTable, (payload, isCurrent) =>
      copyResearchTable(payload, researchService, (text) => clipboard.writeText(text), isCurrent),
    );

    handle(IPC.ConfigProvidersSet, async (payload, isCurrent): Promise<boolean> => {
      // 逐参数校验（baseUrl 仅 http/https、providerId/model 非空）——复用 config-store 纯校验
      const valid = validateProviderConfig(payload);
      if (valid === null) {
        logWarn(
          'main',
          'config:providers:set 参数校验失败（baseUrl 仅 http/https、providerId/model 非空）',
        );
        return false;
      }
      return credentialTargetGuard?.updateConfig(valid, { isCurrent }) ?? false;
    });

    handle(IPC.ConfigProvidersSetKey, (payload): Promise<boolean> => {
      // API Key 只写不回读（§10）：无任何读回通道；apiKey='' = 删除（§4.1）
      const p = payload as ConfigProvidersSetKeyPayload;
      const providerId =
        typeof p?.providerId === 'string' && p.providerId !== '' ? p.providerId : null;
      const apiKey = typeof p?.apiKey === 'string' ? p.apiKey : null;
      if (providerId === null || apiKey === null) {
        logWarn('main', 'config:providers:set-key 参数无效（providerId/apiKey 缺失）');
        return Promise.resolve(false);
      }
      if (apiKey === '') {
        return credentials?.delete(providerId) ?? Promise.resolve(false);
      }
      return credentials?.set(providerId, apiKey) ?? Promise.resolve(false);
    });

    // send 通道（单向无回执）：未授权消息忽略 + warn
    on(IPC.UiContentBounds, (event, payload: unknown, token: unknown) => {
      if (mainWindow === null || !isTrustedSender(event, mainWindow, token)) {
        logWarn('main', `拒绝非主窗口的 IPC 消息：${IPC.UiContentBounds}`);
        return;
      }
      if (!validateCoreIpcPayload(IPC.UiContentBounds, payload)) return;
      browserController?.setContentBounds(payload as ContentBounds); // 非法值在 controller 内忽略 + warn
    });
    // C8 决议 #158(4)：受控 UI send 通道——payload 白名单只允许 {visible:boolean}；
    // 其余形态拒绝 + warn（fail-closed）；仅供受信 UI 切换 WebContentsView 可见性。
    // 校验边界为纯逻辑（content-visible-ipc.ts——零 Electron import 单测全矩阵）；
    // 此处只做事件解包与依赖委托（isTrustedSender/browserController），语义恒等
    on(IPC.UiBrowserContentVisible, (event, payload: unknown, token: unknown) => {
      handleUiBrowserContentVisible(payload, {
        isTrusted: mainWindow !== null && isTrustedSender(event, mainWindow, token),
        warn: (message) => logWarn('main', message),
        setContentVisible: (visible) => {
          if (!visible) subtitlePlaybackClock?.stop();
          browserController?.setContentVisible(visible);
        },
      });
    });
    const rendererReady = (event: IpcMainEvent, payload: unknown, token: unknown): void => {
      if (!validateCoreIpcPayload(IPC.AppRendererReady, payload)) return;
      if (watchShutdownStarted || !sourceIpcAdmissionOpen) return;
      if (mainWindow === null || !isTrustedSender(event, mainWindow, token)) {
        logWarn('main', '拒绝非主窗口的 renderer-ready 消息');
        return;
      }
      logInfo('main', '渲染进程就绪（React 已挂载，preload bridge 链路正常）');
      uiRecoveries.get(mainWindow)?.rendererReady();
      qualification?.isRendererReady();
      if (smokeReadyTimer !== null) {
        clearTimeout(smokeReadyTimer); // 已就绪：取消 30 秒兜底，场景自身超时接管
        smokeReadyTimer = null;
      }
      if (!__RELEASE__ && SMOKE_MODE && !smokeWindowReady) {
        resumeSmokeAfterAssembly ??= () => rendererReady(event, payload, token);
        return;
      }
      if (!__RELEASE__ && SMOKE_MODE && !smokeStarted && browserController !== null) {
        smokeStarted = true;
        const loadUrl = process.env['AIBROWSE_SMOKE_URL'];
        const sessionMode = process.env['AIBROWSE_SESSION_SMOKE'];
        const sourcesMode = process.env['AIBROWSE_SOURCES_SMOKE'];
        const sourcesUiMode = process.env['AIBROWSE_SOURCES_UI_SMOKE'];
        const watchMode = process.env['AIBROWSE_WATCH_SMOKE'];
        // Session 跨进程持久化冒烟（T5）：set/check 两进程共用临时 userData（§十四 Session 验收）
        // B-02 Sources 跨进程冒烟（B2，决议 #57）与 B-05 Sources UI 跨进程冒烟（B5 专属
        // 门控）与 D4 WATCH 门控：四者互斥（同时设置报错退出）
        const exclusiveModes = [sessionMode, sourcesMode, sourcesUiMode, watchMode].filter(
          (m) => m !== undefined,
        );
        if (exclusiveModes.length > 1) {
          logError(
            'main',
            'AIBROWSE_SESSION_SMOKE / AIBROWSE_SOURCES_SMOKE / AIBROWSE_SOURCES_UI_SMOKE / AIBROWSE_WATCH_SMOKE 互斥，请只选其一',
          );
          // 失败路径清理（app.exit 不触发 before-quit；B6 会话实测同类 LIVE 互斥
          // 路径残留 pid 专属目录——此处为同缺陷预防性补齐）
          exitAfterRendererAdmissionDrain(1, async () => {
            await shutdownRendererSubsystems();
            if (smokeSourcesDir !== null) {
              rmSync(smokeSourcesDir, { recursive: true, force: true });
              smokeSourcesDir = null;
            }
            rmSync(SMOKE_AI_DATA_DIR, { recursive: true, force: true });
          });
          return;
        }
        // B6：AIBROWSE_LIVE_AGENT_SOURCES 与 LIVE_AGENT/PRE/SUPPLEMENT 互斥（决议 #85；
        // 与既有 LIVE 门控同纪律——同时设置报错退出，不静默择一）
        if (
          process.env['AIBROWSE_LIVE_AGENT_SOURCES'] === '1' &&
          (LIVE_AGENT_MODE || LIVE_AGENT_PRE_MODE || LIVE_AGENT_SUPPLEMENT_MODE)
        ) {
          logError(
            'main',
            'AIBROWSE_LIVE_AGENT_SOURCES 与 AIBROWSE_LIVE_AGENT / LIVE_AGENT_PRE / LIVE_AGENT_SUPPLEMENT 互斥，请只选其一',
          );
          // 失败路径清理（app.exit 不触发 before-quit；同 B5 532ea78 修复的
          // SESSION/SOURCES 互斥路径——否则每次失败运行残留 pid 专属冒烟目录）
          exitAfterRendererAdmissionDrain(1, async () => {
            await shutdownRendererSubsystems();
            if (smokeSourcesDir !== null) {
              rmSync(smokeSourcesDir, { recursive: true, force: true });
              smokeSourcesDir = null;
            }
            rmSync(SMOKE_AI_DATA_DIR, { recursive: true, force: true });
          });
          return;
        }
        // B6/B8 补验（2026-08-15）：AIBROWSE_LIVE_AGENT_SOURCES 与 LIVE_SITES 互斥
        // （决议 #85 仅声明与 LIVE_AGENT/PRE/SUPPLEMENT 互斥；smoke.ts 分支顺序使
        // 同设时静默择一——确定性互斥原则补齐，不静默择一）
        if (LIVE_AGENT_SOURCES_MODE && LIVE_SITES_MODE) {
          logError('main', 'AIBROWSE_LIVE_AGENT_SOURCES 与 AIBROWSE_LIVE_SITES 互斥，请只选其一');
          // 失败路径清理（app.exit 不触发 before-quit；同现有互斥路径纪律）
          exitAfterRendererAdmissionDrain(1, async () => {
            await shutdownRendererSubsystems();
            if (smokeSourcesDir !== null) {
              rmSync(smokeSourcesDir, { recursive: true, force: true });
              smokeSourcesDir = null;
            }
            rmSync(SMOKE_AI_DATA_DIR, { recursive: true, force: true });
          });
          return;
        }
        // C5（决议 #139）：AIBROWSE_RESEARCH_SMOKE 与 SESSION/SOURCES/SOURCES_UI
        // 门控确定性互斥（互斥先于一切，不静默择一）
        const researchMode = process.env['AIBROWSE_RESEARCH_SMOKE'];
        if (
          RESEARCH_GATE_MODE &&
          (sessionMode !== undefined || sourcesMode !== undefined || sourcesUiMode !== undefined)
        ) {
          logError(
            'main',
            'AIBROWSE_RESEARCH_SMOKE 与 AIBROWSE_SESSION_SMOKE / AIBROWSE_SOURCES_SMOKE / AIBROWSE_SOURCES_UI_SMOKE 互斥，请只选其一',
          );
          // C8 定向修复（2026-08-17）：本互斥分支缺冒烟临时目录清理（与
          // SESSION/SOURCES 互斥分支 532ea78 同款缺陷）——失败路径残留
          // aibrowse-smoke-ai-<pid>/aibrowse-smoke-sources-<pid> 目录
          exitAfterRendererAdmissionDrain(1, async () => {
            await shutdownRendererSubsystems();
            if (smokeSourcesDir !== null) {
              rmSync(smokeSourcesDir, { recursive: true, force: true });
              smokeSourcesDir = null;
            }
            rmSync(SMOKE_AI_DATA_DIR, { recursive: true, force: true });
            if (smokeResearchDir !== null) {
              try {
                rmSync(smokeResearchDir, { recursive: true, force: true });
              } catch {
                // research db 句柄可能未关（EPERM）——不阻塞退出
              }
              smokeResearchDir = null;
            }
          });
          return;
        }
        if (researchMode !== undefined && !RESEARCH_GATE_MODE) {
          logError('main', `AIBROWSE_RESEARCH_SMOKE 值非法：${researchMode}（仅支持 set|check）`);
          exitAfterRendererAdmissionDrain(1, shutdownRendererSubsystems);
          return;
        }
        // D4：AIBROWSE_WATCH_SMOKE 与其余四组门控确定性互斥（互斥先于一切，
        // 不静默择一——与 RESEARCH 门控同纪律）
        if (
          WATCH_GATE_MODE &&
          (sessionMode !== undefined ||
            sourcesMode !== undefined ||
            sourcesUiMode !== undefined ||
            researchMode !== undefined)
        ) {
          logError(
            'main',
            'AIBROWSE_WATCH_SMOKE 与 AIBROWSE_SESSION_SMOKE / AIBROWSE_SOURCES_SMOKE / AIBROWSE_SOURCES_UI_SMOKE / AIBROWSE_RESEARCH_SMOKE 互斥，请只选其一',
          );
          // 失败路径清理（app.exit 不触发 before-quit；与既有互斥路径同纪律）
          exitAfterRendererAdmissionDrain(1, async () => {
            await shutdownRendererSubsystems();
            if (smokeSourcesDir !== null) {
              rmSync(smokeSourcesDir, { recursive: true, force: true });
              smokeSourcesDir = null;
            }
            if (smokeWatchDir !== null) {
              rmSync(smokeWatchDir, { recursive: true, force: true });
              smokeWatchDir = null;
            }
            rmSync(SMOKE_AI_DATA_DIR, { recursive: true, force: true });
            if (smokeResearchDir !== null) {
              try {
                rmSync(smokeResearchDir, { recursive: true, force: true });
              } catch {
                // research db 句柄可能未关（EPERM）——不阻塞退出
              }
              smokeResearchDir = null;
            }
          });
          return;
        }
        if (watchMode !== undefined && !WATCH_GATE_MODE) {
          logError('main', `AIBROWSE_WATCH_SMOKE 值非法：${watchMode}（仅支持 set|check）`);
          exitAfterRendererAdmissionDrain(1, shutdownRendererSubsystems);
          return;
        }
        let run: Promise<void>;
        if (RESEARCH_GATE_MODE) {
          run = runResearchSmokeGate(researchMode as 'set' | 'check');
        } else if (WATCH_GATE_MODE) {
          run = runWatchSmokeGate(watchMode as 'set' | 'check', {
            browserController,
          });
        } else if (sourcesUiMode === 'set' || sourcesUiMode === 'check') {
          run = runSourcesUiSmokeScenario(sourcesUiMode, {
            uiWindow: mainWindow,
            sourcesService: sourceService ?? undefined,
          });
        } else if (sourcesUiMode !== undefined) {
          logError(
            'main',
            `AIBROWSE_SOURCES_UI_SMOKE 值非法：${sourcesUiMode}（仅支持 set|check）`,
          );
          exitAfterRendererAdmissionDrain(1, shutdownRendererSubsystems);
          return;
        } else if (sourcesMode === 'set' || sourcesMode === 'check') {
          run = runSourcesSmokeScenario(sourcesMode);
        } else if (sourcesMode !== undefined) {
          logError('main', `AIBROWSE_SOURCES_SMOKE 值非法：${sourcesMode}（仅支持 set|check）`);
          exitAfterRendererAdmissionDrain(1, shutdownRendererSubsystems);
          return;
        } else if (sessionMode === 'set' || sessionMode === 'check') {
          run = runSessionSmokeScenario(browserController, sessionMode);
        } else {
          run = runSmokeScenario(browserController, {
            loadUrl: loadUrl === '' ? undefined : loadUrl,
            uiWindow: mainWindow, // T3：导航保护拦截与 bounds 上报生效验证
            aiSmokeDir: SMOKE_AI_DATA_DIR, // S4：UI 端到端矩阵断言/清理用
            liveSmoke, // S5：AIBROWSE_LIVE_PROVIDER=1 时非 undefined（真实 Provider 场景）
            liveSites: LIVE_SITES_MODE, // S6：AIBROWSE_LIVE_SITES=1 时启用多网站共读验证
            liveAgent: LIVE_AGENT_MODE, // A7：AIBROWSE_LIVE_AGENT=1 时启用真实 Provider Agent 验证
            liveAgentPre: LIVE_AGENT_PRE_MODE, // A7 补验：AIBROWSE_LIVE_AGENT_PRE=1 时启用最小 tools 兼容性预检
            liveAgentSupplement: LIVE_AGENT_SUPPLEMENT_MODE, // A7 补验补证：AIBROWSE_LIVE_AGENT_SUPPLEMENT=1 时启用定向补验（仅修订场景 2/3 + 零泄漏终检）
            liveAgentSources: LIVE_AGENT_SOURCES_MODE, // B6：AIBROWSE_LIVE_AGENT_SOURCES=1 时启用真实 Provider 自然语言管理验证（未提供 Key 回退离线矩阵）
            liveResearch: LIVE_RESEARCH_MODE, // C9：AIBROWSE_LIVE_RESEARCH=1 时启用真实 Provider/真实主题 Research 验证（决议 #169）
            researchService: LIVE_RESEARCH_MODE ? researchService : undefined, // C9：LIVE_RESEARCH 生产 factory 装配的 Service（真实执行经产品路径）
            liveWatch: LIVE_WATCH_MODE
              ? ({
                  // This is the production target-gated client assembled above. No
                  // fake HTTP response or alternate request path is accepted here.
                  publicPort: {
                    run: async (scenario, signal) => {
                      if (watchPublicTarget === null || scenario.url === undefined) {
                        return {
                          requestCount: 0,
                          httpClass: 'Watch Public target unavailable',
                          errorCode: 'product-defect',
                        };
                      }
                      const requestCountBefore = watchLiveRequestCount;
                      if (scenario.id === 'wl-public-rss') {
                        const baseRule = watchRepo
                          ?.listRules()
                          .find((rule) => rule.kind === 'feed');
                        if (watchAcquisitionService === null) {
                          return {
                            requestCount: 0,
                            httpClass: 'Watch Feed acquisition 运行时不可用',
                            errorCode: 'product-defect',
                          };
                        }
                        const now = new Date().toISOString();
                        const feedRule: WatchRule = {
                          ...(baseRule ?? {
                            id: randomUUID(),
                            version: 1,
                            bindingKind: 'source' as const,
                            sourceId: randomUUID(),
                            kind: 'feed' as const,
                            state: 'enabled' as const,
                            pauseReason: null,
                            desiredEnabled: true,
                            muted: true,
                            accessMode: 'public' as const,
                            schedule: { kind: 'interval' as const, intervalMinutes: 60 },
                            target: {
                              type: 'feed' as const,
                              feedUrl: scenario.url,
                              format: 'rss2' as const,
                            },
                            condition: null,
                            notificationLevel: 'normal' as const,
                            showDetails: false,
                            sourceRowVersion: 1,
                            sourceLocatorFingerprint: '0'.repeat(64),
                            nextDueAt: now,
                            lastConsumedScheduledFor: null,
                            lastDailyLocalDate: null,
                            consecutiveFailures: 0,
                            backoffUntil: null,
                            baselineVersion: 0,
                            createdAt: now,
                            updatedAt: now,
                          }),
                          id: randomUUID(),
                          kind: 'feed',
                          target: { type: 'feed', feedUrl: scenario.url, format: 'rss2' },
                          baselineVersion: 0,
                        };
                        const acquired = await watchAcquisitionService.run({
                          rule: feedRule,
                          baselineHint: { kind: 'none', expectedBaselineVersion: 0 },
                          signal,
                          deadline: new Date(Date.now() + 30_000),
                        });
                        const requestCount = watchLiveRequestCount - requestCountBefore;
                        if (acquired.ok) {
                          return {
                            requestCount,
                            status: acquired.responseMetadata?.httpStatus ?? 200,
                            httpClass: `Feed acquisition ${acquired.kind}`,
                          };
                        }
                        return {
                          requestCount,
                          httpClass: `Feed acquisition ${acquired.health}`,
                          errorCode:
                            acquired.health === 'unavailable'
                              ? 'environment-unavailable'
                              : 'product-defect',
                        };
                      }
                      const result = await watchPublicTarget.get({
                        url: scenario.url,
                        purpose: scenario.id === 'wl-public-rss' ? 'feed' : 'page',
                        signal,
                      });
                      if (result.kind === 'ok' || result.kind === 'unchanged-http') {
                        return {
                          requestCount: watchLiveRequestCount - requestCountBefore,
                          status: result.meta.statusCode,
                          httpClass: `${result.meta.statusCode} ${result.meta.statusMessage}`,
                        };
                      }
                      return {
                        requestCount: watchLiveRequestCount - requestCountBefore,
                        httpClass: result.kind === 'failed' ? result.health : result.kind,
                        errorCode:
                          result.kind === 'failed' && result.health === 'unavailable'
                            ? 'environment-unavailable'
                            : result.kind === 'aborted'
                              ? 'timeout'
                              : 'product-defect',
                      };
                    },
                  },
                  providerPort: {
                    credentialAvailable: async () => {
                      if (!liveProviderActive || configStore === null) return false;
                      const providers = await configStore.list();
                      return providers.some(
                        (provider) =>
                          provider.providerId === PROVIDER_KIND_OPENAI_COMPATIBLE &&
                          provider.hasKey,
                      );
                    },
                    runOnce: async () => {
                      if (!liveProviderActive || configStore === null || credentials === null) {
                        return {
                          requestCount: 0,
                          httpClass: 'Provider 凭据不可用',
                          errorCode: 'credential-unavailable',
                        };
                      }
                      const providerInfo = (await configStore.list()).find(
                        (provider) =>
                          provider.providerId === PROVIDER_KIND_OPENAI_COMPATIBLE &&
                          provider.hasKey,
                      );
                      if (providerInfo === undefined) {
                        return {
                          requestCount: 0,
                          httpClass: 'Provider 凭据不可用',
                          errorCode: 'credential-unavailable',
                        };
                      }
                      if (digestService === null || watchRepo === null || sourceService === null) {
                        return {
                          requestCount: 0,
                          httpClass: 'DigestService 运行时不可用',
                          errorCode: 'product-defect',
                        };
                      }
                      let rule = watchRepo
                        .listRules()
                        .find((candidate) => candidate.state === 'enabled');
                      let ownedSourceId: string | null = null;
                      let ownedRuleId: string | null = null;
                      if (rule === undefined) {
                        const source = await sourceService.addManual({
                          scope: 'page',
                          url: 'https://example.com/d10-live-source',
                          name: 'D10 live provider source',
                          shareMode: 'full',
                        });
                        if (!source.ok) {
                          return {
                            requestCount: 0,
                            httpClass: `D10 live Source fixture 创建失败：${source.errorCode}`,
                            errorCode: 'product-defect',
                          };
                        }
                        const now = new Date().toISOString();
                        ownedSourceId = source.source.id;
                        rule = {
                          id: randomUUID(),
                          version: 1,
                          bindingKind: 'source',
                          sourceId: source.source.id,
                          kind: 'feed' as const,
                          state: 'enabled' as const,
                          pauseReason: null,
                          desiredEnabled: true,
                          muted: true,
                          accessMode: 'public' as const,
                          schedule: { kind: 'interval' as const, intervalMinutes: 60 },
                          target: {
                            type: 'feed' as const,
                            feedUrl: 'https://example.com/d10-live-feed.xml',
                            format: 'rss2' as const,
                          },
                          condition: null,
                          notificationLevel: 'normal' as const,
                          showDetails: false,
                          sourceRowVersion: source.source.version,
                          sourceLocatorFingerprint: computeSourceLocatorFingerprint({
                            sourceId: source.source.id,
                            scope: source.source.scope,
                            canonicalKey: source.source.canonicalKey,
                            kind: 'feed',
                            canonicalTargetUrl: 'https://example.com/d10-live-feed.xml',
                          }),
                          nextDueAt: null,
                          lastConsumedScheduledFor: null,
                          lastDailyLocalDate: null,
                          consecutiveFailures: 0,
                          backoffUntil: null,
                          baselineVersion: 0,
                          createdAt: now,
                          updatedAt: now,
                        };
                        if (!watchRepo.insertRule(rule).ok) {
                          const token = sourceService.issueDeleteConfirmToken(source.source.id);
                          await sourceService.hardDeleteManual(source.source.id, token);
                          return {
                            requestCount: 0,
                            httpClass: 'D10 live Watch fixture 写入失败',
                            errorCode: 'product-defect',
                          };
                        }
                        ownedRuleId = rule.id;
                      }
                      const cleanupFixture = async (): Promise<void> => {
                        if (ownedRuleId !== null) {
                          watchRepo?.deleteRule(ownedRuleId);
                          ownedRuleId = null;
                        }
                        if (ownedSourceId !== null) {
                          const token = sourceService?.issueDeleteConfirmToken(ownedSourceId);
                          if (token !== undefined)
                            await sourceService?.hardDeleteManual(ownedSourceId, token);
                          ownedSourceId = null;
                        }
                      };
                      try {
                        const eventId = randomUUID();
                        const observedAt = new Date().toISOString();
                        const evidenceText = 'D10 live Digest observation';
                        const evidenceHash = createHash('sha256')
                          .update(evidenceText, 'utf8')
                          .digest('hex');
                        const item: ChangeEvidencePair = {
                          itemId: `d10-live-${eventId}`,
                          fieldKey: 'title',
                          label: 'D10 live Digest observation',
                          before: { kind: 'absent' },
                          after: {
                            kind: 'present',
                            excerpt: evidenceText,
                            valueHash: evidenceHash,
                            normalizedBytes: Buffer.byteLength(evidenceText, 'utf8'),
                            truncated: false,
                          },
                          beforeCapturedAt: observedAt,
                          afterCapturedAt: observedAt,
                          beforeFinalUrl: 'https://example.com/d10-live',
                          afterFinalUrl: 'https://example.com/d10-live',
                          beforeDocumentId: null,
                          afterDocumentId: null,
                          feedItemKey: null,
                        };
                        const event: WatchEvent = {
                          id: eventId,
                          ruleId: rule.id,
                          sourceId: rule.sourceId,
                          eventKind: 'added',
                          importance: 'normal',
                          idempotencyKey: randomUUID(),
                          changeFingerprint: evidenceHash,
                          firstObservedAt: observedAt,
                          lastObservedAt: observedAt,
                          itemCount: 1,
                          readAt: null,
                        };
                        const scheduleId = randomUUID();
                        const now = new Date();
                        const hhmm = now.toISOString().slice(11, 16);
                        const created = await digestService.createSchedule({
                          id: scheduleId,
                          selector: { sourceIds: [rule.sourceId] },
                          localTime: hhmm,
                          timeZone: 'UTC',
                          aiEnabled: true,
                        });
                        if (!created.ok) {
                          await cleanupFixture();
                          return {
                            requestCount: 0,
                            httpClass: 'DigestService schedule 创建失败',
                            errorCode: 'product-defect',
                          };
                        }
                        const schedule = digestService.getSchedule(scheduleId)?.schedule;
                        if (schedule === undefined) {
                          await cleanupFixture();
                          return {
                            requestCount: 0,
                            httpClass: 'DigestService schedule 读回失败',
                            errorCode: 'product-defect',
                          };
                        }
                        const written = watchRepo.writeEventTransaction({
                          event,
                          items: [item],
                          identity: {
                            sourceId: rule.sourceId,
                            expectedSourceLocatorFingerprint: rule.sourceLocatorFingerprint,
                            expectedBaselineVersion: rule.baselineVersion,
                          },
                        });
                        if (!written.ok) {
                          digestService.delete(scheduleId, schedule.version);
                          await cleanupFixture();
                          return {
                            requestCount: 0,
                            httpClass: `DigestService 事件写入失败：${written.code}`,
                            errorCode: 'product-defect',
                          };
                        }
                        const requestCountBefore = watchLiveProviderRequestCount;
                        let handled: { ok: boolean; nextDueAt: string | null };
                        let providerState: string;
                        try {
                          handled = await digestService.handleDue({
                            scheduleId,
                            expectedNextDueAt: schedule.nextDueAt,
                            logicalDate: schedule.nextDueAt.slice(0, 10),
                          });
                          providerState =
                            digestService.getSchedule(scheduleId)?.artifacts[0]?.providerState ??
                            'missing';
                        } finally {
                          const current = digestService.getSchedule(scheduleId)?.schedule;
                          if (current !== undefined)
                            digestService.delete(scheduleId, current.version);
                        }
                        const requestCount = watchLiveProviderRequestCount - requestCountBefore;
                        if (handled.ok && requestCount === 1) {
                          await cleanupFixture();
                          return {
                            requestCount,
                            status: 200,
                            httpClass: 'DigestService -> Provider.stream complete',
                            providerState,
                          };
                        }
                        await cleanupFixture();
                        return {
                          requestCount,
                          httpClass: `DigestService provider outcome=${providerState}`,
                          errorCode: requestCount === 1 ? 'provider' : 'product-defect',
                          providerState,
                        };
                      } finally {
                        await cleanupFixture();
                      }
                    },
                  },
                  windowsPort: {
                    isWindows: process.platform === 'win32',
                    isPackaged: app.isPackaged,
                    probe: async () => {
                      const qualification = windowsQualification();
                      if (!qualification.available)
                        return {
                          httpClass: qualification.reason,
                          errorCode: 'condition-unavailable',
                          classification: 'condition-unavailable' as const,
                        };
                      if (watchWindowsSink === null)
                        return {
                          httpClass: 'Windows identity qualified but notification sink unavailable',
                          errorCode: 'product-defect',
                          classification: 'product-defect' as const,
                        };
                      const shown = watchWindowsSink.show({
                        subjectType: 'event',
                        subjectId: randomUUID(),
                        title: 'AIbrowse Watch D10 qualification',
                        body: 'Windows notification sink qualification probe',
                        important: false,
                      });
                      return shown
                        ? {
                            httpClass: 'Windows identity notification sink shown',
                            classification: 'pass' as const,
                          }
                        : {
                            httpClass: 'Windows notification sink rejected probe',
                            errorCode: 'product-defect',
                            classification: 'product-defect' as const,
                          };
                    },
                  },
                  resourcePort: createProductWatchResourcePort(watchWorkspace, {
                    isAvailable: () =>
                      watchRepo !== null && watchScheduler !== null && digestService !== null,
                    metrics: () => {
                      const memory = process.memoryUsage();
                      const cpu = process.cpuUsage();
                      return {
                        rssBytes: memory.rss,
                        heapUsedBytes: memory.heapUsed,
                        cpuUserMicros: cpu.user,
                        cpuSystemMicros: cpu.system,
                      };
                    },
                    shutdown: async () => {
                      await shutdownRuntime();
                      if (smokeWatchDir !== null) {
                        await removeSmokeDirWithRetry(smokeWatchDir);
                        smokeWatchDir = null;
                      }
                    },
                    residuals: () => ({
                      servers: watchRuntimeOwnership.servers.size,
                      timers: (watchScheduler?.size ?? 0) + (digestScheduler?.size ?? 0),
                      databases: watchRepo === null ? 0 : 1,
                      taskTabs: watchWorkspace?.getOwnedCount() ?? 0,
                      children: watchRuntimeOwnership.children.size,
                      tempDirs: smokeWatchDir !== null && existsSync(smokeWatchDir) ? 1 : 0,
                    }),
                  }),
                } satisfies WatchLiveRunnerOptions)
              : undefined,
            watchD10: LIVE_WATCH_MODE
              ? undefined
              : {
                  logFile: getCurrentLogFilePath(),
                  auditEntries: smokeAuditCollector,
                  pageSnapshot: async (canary, signal) => {
                    const browser = browserController;
                    const reader = watchPreviewReader;
                    if (browser === null || reader === null)
                      throw new Error('Watch BrowserWatchReader product path unavailable');
                    const html = `<html><body><p>${canary}</p></body></html>`;
                    const server = createServer((_request, response) => {
                      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
                      response.end(html);
                    });
                    await new Promise<void>((resolve, reject) => {
                      const onError = (error: Error): void => reject(error);
                      server.once('error', onError);
                      server.listen(0, '127.0.0.1', () => {
                        server.removeListener('error', onError);
                        resolve();
                      });
                    });
                    const address = server.address();
                    if (address === null || typeof address === 'string') {
                      await new Promise<void>((resolve) => server.close(() => resolve()));
                      throw new Error('Watch PageSnapshot product server address unavailable');
                    }
                    let tabId: string | null = null;
                    try {
                      const tab = await browser.createTab(
                        `http://127.0.0.1:${address.port}/d10-page-snapshot`,
                      );
                      tabId = tab.id;
                      const captured = await reader.read({
                        tabId,
                        signal,
                        deadline: new Date(Date.now() + 5_000),
                      });
                      if (!captured.ok)
                        throw new Error(`PageSnapshot read failed: ${captured.code}`);
                      return {
                        snapshot: Buffer.from(JSON.stringify(captured), 'utf8'),
                        source: 'BrowserController.getPageSnapshot -> BrowserWatchReader',
                      };
                    } finally {
                      try {
                        if (tabId !== null) await browser.closeTab(tabId);
                      } finally {
                        await new Promise<void>((resolve) => server.close(() => resolve()));
                      }
                    }
                  },
                  rendererDom:
                    mainWindow !== null && !mainWindow.webContents.isDestroyed()
                      ? async (identity) => {
                          const eventId = JSON.stringify(identity?.eventId ?? '');
                          const digestId = JSON.stringify(identity?.digestId ?? '');
                          return (await mainWindow!.webContents.executeJavaScript(
                            `
                              (async () => {
                                const expectedEventId = ${eventId};
                                const expectedDigestId = ${digestId};
                                const wait = async (predicate, label) => {
                                  const deadline = Date.now() + 5000;
                                  while (Date.now() < deadline) {
                                    if (await predicate()) return;
                                    await new Promise((resolve) => setTimeout(resolve, 25));
                                  }
                                  throw new Error(
                                    'D10 renderer capture timeout: ' +
                                      (typeof label === 'function' ? label() : label),
                                  );
                                };
                                const watchButton = document.querySelector('button.watch-open');
                                if (watchButton instanceof HTMLElement) watchButton.click();
                                await wait(
                                  () => document.querySelector('.watch-workspace') !== null,
                                  'workspace',
                                );
                                const navButton = (label) =>
                                  [...document.querySelectorAll('.watch-workspace nav button')]
                                    .find((candidate) => candidate.textContent?.trim() === label);
                                const eventsButton = navButton('事件');
                                if (!(eventsButton instanceof HTMLElement))
                                  throw new Error('D10 renderer capture missing events view');
                                eventsButton.click();
                                let eventResultSummary = 'not queried';
                                await wait(
                                  async () => {
                                    const response = await window.aibrowse.watch.listEvents({
                                      page: 1,
                                      pageSize: 50,
                                      filter: {
                                        ruleId: null,
                                        sourceId: null,
                                        eventKind: null,
                                        importance: null,
                                        readState: 'all',
                                        fromInclusive: null,
                                        toExclusive: null,
                                      },
                                      selectedEventId: null,
                                    });
                                    if (!response.ok) {
                                      eventResultSummary = 'error=' + response.errorCode;
                                      return false;
                                    }
                                    const items =
                                      response.value && Array.isArray(response.value.items)
                                        ? response.value.items
                                        : [];
                                    eventResultSummary =
                                      'ok total=' + String(response.value?.total ?? '?') +
                                      ' has=' + String(items.some((item) => item?.id === expectedEventId));
                                    return (
                                      items.some((item) => item?.id === expectedEventId) &&
                                      document.querySelector(
                                        'input[aria-label="选择事件 ' + expectedEventId + '"]',
                                      ) !== null
                                    );
                                  },
                                  () => 'event ' + eventResultSummary,
                                );
                                const eventInput = document.querySelector(
                                  'input[aria-label="选择事件 ' + expectedEventId + '"]',
                                );
                                const eventArticle = eventInput?.closest('article');
                                const eventButton = eventArticle?.querySelector('button');
                                if (!(eventButton instanceof HTMLElement))
                                  throw new Error('D10 renderer capture missing event detail');
                                eventButton.click();
                                const digestsButton = navButton('摘要');
                                if (!(digestsButton instanceof HTMLElement))
                                  throw new Error('D10 renderer capture missing digest view');
                                digestsButton.click();
                                let digestIndex = -1;
                                let digestResultSummary = 'not queried';
                                await wait(
                                  async () => {
                                    const response = await window.aibrowse.watch.listDigests({
                                      page: 1,
                                      pageSize: 50,
                                      scheduleId: null,
                                    });
                                    if (!response.ok) {
                                      digestResultSummary = 'error=' + response.errorCode;
                                      return false;
                                    }
                                    const items =
                                      response.value && Array.isArray(response.value.items)
                                        ? response.value.items
                                        : [];
                                    digestIndex = items.findIndex(
                                      (item) => item && item.id === expectedDigestId,
                                    );
                                    const digestArticles = [
                                      ...document.querySelectorAll('[data-watch-view="digests"] article'),
                                    ].filter((article) =>
                                      [...article.querySelectorAll('button')].some(
                                        (candidate) =>
                                          candidate.textContent?.trim() === '查看事实与引用状态',
                                      ),
                                    );
                                    digestResultSummary =
                                      'ok total=' + String(response.value.total) +
                                      ' index=' + String(digestIndex) +
                                      ' dom=' + String(digestArticles.length);
                                    return digestIndex >= 0 && digestArticles.length > digestIndex;
                                  },
                                  () => 'digest ' + digestResultSummary,
                                );
                                const digestArticles = [
                                  ...document.querySelectorAll('[data-watch-view="digests"] article'),
                                ].filter((article) =>
                                  [...article.querySelectorAll('button')].some(
                                    (candidate) =>
                                      candidate.textContent?.trim() === '查看事实与引用状态',
                                  ),
                                );
                                const digestArticle = digestArticles[digestIndex];
                                const digestButton = digestArticle
                                  ? [...digestArticle.querySelectorAll('button')].find(
                                      (candidate) =>
                                        candidate.textContent?.trim() === '查看事实与引用状态',
                                    )
                                  : null;
                                if (!(digestButton instanceof HTMLElement))
                                  throw new Error('D10 renderer capture missing digest detail');
                                digestButton.click();
                                await wait(
                                  () =>
                                    [...document.querySelectorAll('[data-watch-view="digests"] pre')]
                                      .some((pre) => pre.textContent?.includes(expectedEventId)),
                                  'digest facts',
                                );
                                const html = document.documentElement.outerHTML;
                                const backButton = document.querySelector('.watch-header button');
                                if (backButton instanceof HTMLElement) backButton.click();
                                const aiButton = document.querySelector('button.ai-toggle');
                                if (aiButton instanceof HTMLElement) aiButton.click();
                                const restoreDeadline = Date.now() + 5000;
                                while (
                                  Date.now() < restoreDeadline &&
                                  document.querySelector('.ai-panel') === null
                                ) {
                                  await new Promise((resolve) => setTimeout(resolve, 25));
                                }
                                return { html, selectedDigestId: expectedDigestId };
                              })()
                            `,
                          )) as { html: string; selectedDigestId: string };
                        }
                      : undefined,
                  watchRepository: () => watchRepo,
                  watchNotification: {
                    drain: async () => {
                      await watchNotifications?.drain();
                    },
                    values: () => watchD10NotificationCapture,
                  },
                },
            toolExecutor: toolExecutor ?? undefined, // A2/A3：工具层探针（注册表/校验/权限/执行/审计全链路）
            confirmManager: confirmManager ?? undefined, // A3：L2 确认程序化驱动（approve/deny）
            sourcesService: sourceService ?? undefined, // B5：8.11 UI 矩阵后台写/冲突/清理断言
            sourcesStateOverride: smokeSourcesStateOverride, // B5：恢复态/不可用态注入点
            sourcesDbPath:
              smokeSourcesDir !== null && sourceService !== null
                ? join(smokeSourcesDir, 'sources.db')
                : undefined, // B6：8.13 UI 场景 usage_events 只读探针（决议 #84；仅 SMOKE_MODE 注入）
            auditEntries: !__RELEASE__ && SMOKE_MODE ? smokeAuditCollector : undefined, // B6/B8 补验：真实 SRT-02 观察场景审计探针
            // D6：8.23 Page/Session 冒烟 bundle holder（index.ts Watch 装配注入）
            watchPageSession: !__RELEASE__ && SMOKE_MODE ? smokeWatchPageSession : undefined,
            watchD9:
              !__RELEASE__ && SMOKE_MODE
                ? {
                    repository: () => watchRepo,
                    previewStore: () => watchPreviewStore,
                    notifications: () => watchNotifications,
                    digest: () => digestService,
                  }
                : undefined,
          });
        }
        run
          .then(async () => {
            if (RESEARCH_GATE_MODE && researchMode === 'set') {
              // Deliberate crash-recovery fixture: preserve the running task.
              // Do not close any live handles before this explicit process exit.
              stopRendererAdmissions();
              logInfo(
                'main',
                'Research set 异常恢复夹具：准入已关闭，保留 running 任务，请求故意异常退出',
              );
              app.exit(0);
              return;
            }
            logInfo('main', '冒烟自检通过，正常退出');
            app.quit();
          })
          .catch((err: unknown) => {
            smokeScenarioFailed = true;
            logError('main', '冒烟场景失败（调度层）', err);
            exitAfterRendererAdmissionDrain(1, cleanupSmokeDirectories);
          });
      }
    };
    on(IPC.AppRendererReady, rendererReady);
  }
}

async function createBrowserWindow(): Promise<void> {
  const release = mainRootAdmission.enter();
  if (release === null) return;
  startupDataInitializing = true;
  try {
    await assembleBrowserWindow();
    if (!__RELEASE__ && SMOKE_MODE) {
      smokeWindowReady = true;
      const resume = resumeSmokeAfterAssembly;
      resumeSmokeAfterAssembly = null;
      if (resume) setImmediate(resume);
    }
  } catch {
    // Keep the original partially assembled resources owned by shutdownRuntime.
    // Never await that shutdown while this assembly still holds the root lease.
    installPartialRecovery();
    logWarn('main', '数据服务装配未完成，业务保持关闭，恢复入口和原件已保留');
    const browser = browserController;
    if (browser && mainRootAdmission.isOpen()) {
      try {
        const tabs = await browser.getTabs();
        if (tabs.length === 0 && mainRootAdmission.isOpen() && browserController === browser)
          await browser.createTab();
      } catch {
        logWarn('main', '恢复界面浏览器未能创建空白标签页，原数据保持关闭');
      }
    }
  } finally {
    startupDataInitializing = false;
    release();
  }
}

async function assembleBrowserWindow(): Promise<void> {
  if (!mainRootAdmission.isOpen()) return;
  const win = createMainWindow();
  mainWindow = win;
  const scripts = createUserScriptFeature(
    win,
    !__RELEASE__ && SMOKE_MODE ? SMOKE_AI_DATA_DIR : requireNodeDataRoot(),
  );
  userScriptService = scripts.service;
  idmService = createIdmFeature(win);
  qualifiedScripts = createQualifiedScriptFeature({
    win,
    dataRoot: !__RELEASE__ && SMOKE_MODE ? SMOKE_AI_DATA_DIR : requireNodeDataRoot(),
    isOpen: mainRootIsOpen,
    canInitialize: () => mainRootAdmission.isOpen() && !win.isDestroyed(),
    getActiveUserContentsId: () => browserController?.getActiveUserWebContentsId() ?? null,
    openUserTab: (url) => {
      void browserController?.createTab(url);
    },
  });
  await qualifiedScripts.ready;
  if (!mainRootAdmission.isOpen() || win.isDestroyed()) return;
  const controller = new BrowserControllerImpl({
    qualifiedScriptPreload: join(__dirname, '../preload/qualified-userscripts.js'),
    onUserTabCreated: (webContents) => {
      scripts.runtime.attach(webContents);
      qualifiedScripts?.runtime.attach(webContents);
    },
    onNavigationCommitted: (input) => {
      if (!mainRootIsOpen()) return null;
      const page = browserPageForLibrary(input);
      if (page === null) return null;
      const release = mainRootAdmission.enter();
      if (release === null) return null;
      try {
        const result = browserLibraryService?.recordNavigation(page);
        return result?.ok ? result.value.id : null;
      } finally {
        release();
      }
    },
    onVisitTitleChanged: (input) => {
      if (!mainRootIsOpen()) return;
      const page = browserPageForLibrary(input);
      if (page === null) return;
      const release = mainRootAdmission.enter();
      if (release === null) return;
      try {
        browserLibraryService?.updateVisitTitle({ ...page, id: input.id });
      } finally {
        release();
      }
    },
    ownerWindow: win,
    sessionManager: new AppSessionManager(),
    getFallbackBounds: () => {
      // chrome 高度上报（T3）前按窗口内容区兜底设 bounds（§6）
      const [width, height] = win.getContentSize();
      return { x: 0, y: 0, width, height };
    },
    onTabsStateChanged: (state) => {
      diagnosticTabCount = Math.min(1_000_000, state.tabs.length);
      subtitlePlaybackClock?.updateActiveTab(state.activeTabId);
      webAudioImport?.updateActiveTab(state.activeTabId);
      translationRegionCapture?.updateActiveTab(state.activeTabId);
      pageTranslation?.activeTabChanged(state.activeTabId);
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(IPC.TabsUpdated, state);
      }
    },
  });
  browserController = controller;
  subtitlePlaybackClock?.stop();
  subtitlePlaybackClock = new SubtitlePlaybackClock((tabId) =>
    controller.observeActiveUserDocument(tabId),
  );
  webAudioImport?.stop();
  webAudioImport = new WebAudioImport((tabId) => controller.observeActiveUserDocument(tabId));
  const workspaceProvider = () => {
    const store = configStore;
    const credentialStore = credentials;
    if (!mainRootIsOpen() || !store || !credentialStore) return null;
    const config = store.get(PROVIDER_KIND_OPENAI_COMPATIBLE);
    if (!config) return null;
    const version = store.getVersion();
    const generation = credentialStore.getGeneration?.(config.providerId);
    const mutation = credentialStore.getMutationVersion?.(config.providerId);
    const isCurrent = () =>
      mainRootIsOpen() &&
      configStore === store &&
      credentials === credentialStore &&
      store.getVersion() === version &&
      credentialStore.getMutationVersion?.(config.providerId) === mutation;
    const isCredentialCurrent = () =>
      credentialStore.getGeneration?.(config.providerId) === generation;
    return { config, credentialStore, isCurrent, isCredentialCurrent };
  };
  translationRegionCapture?.clear();
  pageTranslation?.dispose();
  pageTranslation = new PageTranslation({
    browser: controller,
    target: () => {
      const snapshot = workspaceProvider();
      if (!snapshot || !isProviderAuthorized(snapshot.config, snapshot.credentialStore))
        return null;
      const { config, credentialStore, isCurrent, isCredentialCurrent } = snapshot;
      return {
        target: config.baseUrl,
        model: config.model,
        isCurrent: () => isCurrent() && isCredentialCurrent(),
        resolve: async () => {
          const provider = await resolveProvider(config, credentialStore);
          return provider ? new ProviderTranslationAdapter(provider, config.model) : null;
        },
      };
    },
    confirm: async (scope) => {
      if (win.isDestroyed() || !mainRootIsOpen()) return false;
      const result = await dialog.showMessageBox(win, {
        type: 'question',
        title: '确认发送网页文字',
        message: scope.selection ? '翻译选中文字' : '翻译当前网页文字',
        detail: [
          '网页来自 ' + scope.origin,
          '发送给 ' + scope.target + ' · ' + scope.model,
          '本次发送 ' +
            scope.count +
            ' 个可见文本片段，共 ' +
            scope.characters +
            ' 个字符，译为简体中文。',
          ...(scope.remaining ? ['本次范围有上限，其余内容可另行选择翻译。'] : []),
        ].join('\n'),
        buttons: ['取消', '发送并翻译'],
        cancelId: 0,
        defaultId: 0,
        noLink: true,
      });
      return result.response === 1;
    },
  });
  translationRegionCapture = new TranslationRegionCapture(
    (tabId) => controller.getRegionCaptureTarget(tabId),
    (png) => nativeImage.createFromBuffer(png, { scaleFactor: 1 }),
    () => {
      const snapshot = workspaceProvider();
      if (!snapshot || !isProviderAuthorized(snapshot.config, snapshot.credentialStore))
        return null;
      const { config, credentialStore, isCurrent, isCredentialCurrent } = snapshot;
      return {
        target: config.baseUrl,
        model: config.model,
        isCurrent: () => isCurrent() && isCredentialCurrent(),
        translate: (...args) => translateImageRegion(config, credentialStore, ...args),
        translateText: (boxes, language, signal, current) => {
          const workspace = translationWorkspace;
          return workspace
            ? translateRecognizedRegion(workspace, boxes, config.baseUrl, language, signal, current)
            : Promise.resolve(null);
        },
      };
    },
    (png, signal, isCurrent) => recognizeWithChosenOcr(win, png, signal, isCurrent),
  );
  translationWorkspace = new TranslationWorkspaceService({
    resolveLocalAudio: async (signal, isCurrent) => {
      const current = () => !signal.aborted && isCurrent() && !win.isDestroyed();
      if (!current() || process.platform !== 'win32' || process.arch !== 'x64') return null;
      const engine = await dialog.showOpenDialog(win, {
        title: '选择 Whisper v1.9.4 Windows CPU x64 引擎目录',
        properties: ['openDirectory'],
      });
      if (!current() || engine.canceled || engine.filePaths.length !== 1) return null;
      const weights = await dialog.showOpenDialog(win, {
        title: '选择 ggml-small-q5_1.bin 本地模型',
        properties: ['openFile'],
        filters: [{ name: 'Whisper 模型', extensions: ['bin'] }],
      });
      if (!current() || weights.canceled || weights.filePaths.length !== 1) return null;
      return stageWhisper(
        app.getPath('temp'),
        engine.filePaths[0],
        weights.filePaths[0],
        signal,
        current,
      );
    },
    resolveModel: async () => {
      const snapshot = workspaceProvider();
      if (!snapshot) return null;
      const { config, credentialStore, isCurrent, isCredentialCurrent } = snapshot;
      const provider = await resolveProvider(config, credentialStore);
      return provider && isCurrent() && isCredentialCurrent()
        ? {
            provider,
            model: config.model,
            target: config.baseUrl,
            isCurrent,
            isCredentialCurrent,
            transcribe: (...args) => transcribeWave(config, credentialStore, ...args),
          }
        : null;
    },
    saveSubtitle: async (file, isCurrent) => {
      if (win.isDestroyed() || !isCurrent()) return 'expired';
      const result = await dialog.showSaveDialog(win, {
        title: '保存翻译字幕',
        defaultPath: '翻译字幕.' + file.extension,
        filters: [{ name: '字幕文件', extensions: [file.extension] }],
      });
      if (!isCurrent()) return 'expired';
      if (result.canceled || !result.filePath) return 'cancelled';
      if (!result.filePath.toLowerCase().endsWith('.' + file.extension)) return 'unavailable';
      await writeFile(result.filePath, file.text, { encoding: 'utf8', flag: 'wx' });
      return 'saved';
    },
  });
  // Background work must never turn page popups into unowned user tabs.
  const taskBrowser = {
    createTab: (url: string) => controller.createTaskTab(url),
    closeTab: (id: string) => controller.closeTab(id),
    activateTab: (id: string) => controller.activateTab(id),
    getTabs: () => controller.getTabs(),
    getActiveTab: () => controller.getActiveTab(),
    getPageSnapshot: (id: string) => controller.getPageSnapshot(id),
  };
  win.on('close', (event) => {
    if (shutdownQuitReady) return;
    if (trayController?.handleClose(event)) return;
    event.preventDefault();
    if (!mainFailureShutdown.isActive()) normalQuit.request();
  });
  win.on('closed', () => {
    trayController?.dispose();
    void shutdownRuntime().catch(reportShutdownFailure);
    if (mainWindow === win) mainWindow = null;
    logInfo('main', '主窗口已关闭');
  });
  win.on('query-session-end', () => trayController?.beginQuit());
  installTrayController(win);
  dataAdmissionOpen = false;
  const startupState = await datasetStartup.prepare(requireNodeDataRoot());
  startupHealthOnly = startupState === 'checking';
  if (startupState === 'recovery-required') {
    logWarn('main', '本地数据需要恢复，关联业务写入保持关闭，原件已保留');
    installRecoveryTransfer();
    void controller.createTab();
    return;
  }
  if (startupState === 'normal') {
    assertStartupNoStores();
    startupTransferMessage = '正在检查本地数据，相关业务暂未开放';
    startupPreparation = createStartupDataPreparation({
      userDataRoot: requireNodeDataRoot(),
      productVersion: app.getVersion(),
      guardian: lifecycleGuardian!,
      assertNoStores: assertStartupNoStores,
      async requireSpace(check) {
        check();
        const volume = await statfs(requireNodeDataRoot(), { bigint: true });
        check();
        if (
          volume.bsize <= 0n ||
          volume.bavail < 0n ||
          volume.bavail > volume.blocks ||
          volume.bavail * volume.bsize < transferSpaceAllocation(volume.bsize, 'restore').userData
        )
          throw new Error('整批迁移所需空间不足，原件已保留');
      },
      requestRelaunch: requestDataRelaunch,
    });
    const deadline = performance.now() + TRANSFER_WORK_MS;
    const prepared = await startupPreparation.prepare({
      budget: new TransferBudget(),
      absoluteDeadline: deadline,
    });
    if (prepared.state !== 'normal') {
      startupTransferMessage =
        prepared.state === 'awaiting-restart'
          ? '整批数据迁移已登记，正在重新启动以验证完整数据集'
          : '本地数据检查未通过，原件和现场已保留';
      if (prepared.state === 'recovery-required') installRecoveryTransfer();
      void controller.createTab();
      return;
    }
    assertStartupNoStores();
  }
  if (!datasetStartup.isChecking() || datasetStartup.includesDomain('browser'))
    openBrowserLibraryForStartup();
  // Third Stage A2/A3/A4：工具层装配——注册表 8 个只读/导航 + 4 个交互 + search_web
  // （工具实现只经 BrowserController/SearchProvider 接口执行，不 import Electron）+
  // 确认状态机 + 审计薄封装 + ToolExecutor 管线。A5 AgentLoop 接线复用本实例；本任务
  // 由冒烟工具层探针驱动验证全链路（校验→权限→确认→执行→审计）。
  // A4：SearchProvider 生产装配（Bing 搜索页实现，临时 Tab 精确所有权 + finally 清理）；
  // 冒烟受控夹具经 ctx.searchProvider 注入（同一 executor、同一管线，仅 URL 基准指向
  // 本地受控页——离线确定性）。A3 的 click/fill 语义来源接线为 A5 历史提取——
  // 本阶段冒烟注入快照语义存储驱动。
  // B4：Source 子系统装配——生产用 <userData>/sources/sources.db + 既有 migration v1；
  // 冒烟模式用系统 TEMP 下 pid 专属目录（不触碰真实 userData，退出时整体清理）。
  // B5 双进程门控（AIBROWSE_SOURCES_UI_SMOKE）例外：两进程共用同一已核验系统 TEMP
  // 临时 userData（isPathInside 断言），生产 SourceService 指向 userData/sources——
  // 共享库才是跨进程读回/Undo/永久删除的验证对象（B-05 dev 冒烟实测抓出 pid 目录
  // 绕开共享状态的缺陷）。
  // B7：openSourcesStore 装配——恢复态 service 也装配（db=null 门控拒绝全部读写），
  // 适配器三态（normal/readonly-recovery/unavailable）经 getState/惰性解引用正确
  // 呈现；初始化失败 → sourceService 保持 null，Source 工具安全返回 source-unavailable
  // （不拖垮浏览器其余能力；中文诊断入日志）。
  // D4（§10.3）：coordinator 先于 Sources 装配构造并作为内部 observer 恒注入
  //（无论 watch.db 是否存在——缺失库由 Store 正常创建；corrupt/future/unavailable
  // 由 coordinator 的 unavailable 状态 fail-closed，绝不静默退化 no-op）。
  watchCoordinator = new WatchLifecycleCoordinator({});
  try {
    const sourcesDir =
      !__RELEASE__ && SMOKE_MODE && !SOURCES_UI_GATE_MODE
        ? join(app.getPath('temp'), `aibrowse-smoke-sources-${process.pid}`)
        : join(requireNodeDataRoot(), 'sources');
    if (!__RELEASE__ && SMOKE_MODE && !SOURCES_UI_GATE_MODE) smokeSourcesDir = sourcesDir;
    if (!__RELEASE__ && SMOKE_MODE) smokeSourcesStateOverride = { current: null }; // B5：冒烟注入点装配
    mkdirSync(sourcesDir, { recursive: true });
    const outcome = openSourcesForStartup({
      dbPath: join(sourcesDir, 'sources.db'),
      backupsDir: join(sourcesDir, 'backups'),
      observer: watchCoordinator, // D4：恒注入 active coordinator
    });
    if (outcome.mode === 'normal') {
      sourceService = outcome.service;
      sourceMaintenance = outcome.service instanceof SourceServiceImpl ? outcome.service : null;
      logInfo('main', 'Sources 子系统就绪（使用已核验的数据目录）');
    } else if (outcome.mode === 'readonly-recovery') {
      // 只读恢复态：service 已装配（读写全拒），浏览器其余能力继续可用
      sourceService = outcome.service;
    } else {
      sourceService = null;
    }
  } catch (err) {
    startupAssemblyFailed = true;
    logError('main', 'Sources 子系统初始化失败（Source 工具将返回 source-unavailable）', err);
  }
  // Bind the usage writer to this dataset. A late old write must never resolve
  // a newly published SourceService through a mutable global.
  const usageSource = sourceService;
  const usageWriter: SourceUsageWriter = (sourceId, outcome) =>
    usageSource?.recordUsage(sourceId, outcome) ?? Promise.resolve();
  const usageTracker = new SourceUsageTracker(
    __E2_RUNTIME_QUALIFICATION__ ? runtimeQualification().usageWriter(usageWriter) : usageWriter,
  );
  sourceUsageTracker = usageTracker;
  for (const def of BROWSER_TOOL_DEFINITIONS) registerTool(def);
  for (const def of INTERACTION_TOOL_DEFINITIONS) registerTool(def);
  // B4：Source 四工具注册（13 → 17；executor 零 Electron import，只经 ctx.sourceService）
  for (const def of createSourceTools(sourceService)) registerTool(def);
  // A5：SearchProvider 实例化后同时用于工具注册与 Agent 运行时装配（决议 #32⑥ 注入点）
  const searchProvider = new BingSearchProvider({ browser: taskBrowser });
  registerTool(createSearchTool(searchProvider));
  // A6 UI 矩阵（仅冒烟模式）：委托 Provider——每次 search() 调用时读取受控夹具 holder
  // （离线确定性；生产模式直用 Bing 实现，行为不变）
  const agentSearchProvider: SearchProvider = {
    id: searchProvider.id,
    search: (query, signal) =>
      (!__RELEASE__ && SMOKE_MODE
        ? smokeAgentSearchProvider.current?.search(query, signal)
        : undefined) ?? searchProvider.search(query, signal),
  };
  confirmManager = new ConfirmManager();
  // B6/B8 补验：审计落盘（logInfo）与 SMOKE_MODE 收集探针共用同一出口——
  // 生产行为不变（仅 logInfo）；真实观察场景经 SmokeOptions.auditEntries 断言
  const auditSink = createAuditLogger();
  const auditWithProbe = (entry: AuditEntry): void => {
    auditSink(entry);
    if (!__RELEASE__ && SMOKE_MODE) smokeAuditCollector.push(entry);
  };
  toolExecutor = new ToolExecutor(confirmManager, auditWithProbe);
  // S4 完整装配（§3.1/§4）：AI 共读子系统接线——事件回调转发主窗口 send（事件只发
  // 主窗口，§4）。生产走真实 userData + resolveProvider（openai-compatible）；
  // 冒烟模式走进程专属临时目录（不触碰用户 userData）+ FakeProvider 注入（§13.2
  // UI 端到端矩阵经真实 IPC/bridge 链路驱动同一实例；场景 10 凭据文件同样落临时目录）。
  const aiDir = !__RELEASE__ && SMOKE_MODE ? SMOKE_AI_DATA_DIR : requireNodeDataRoot();
  credentials = new SecureCredentialStoreImpl(aiDir, new SafeStorageCipher());
  configStore = new ConfigStore(aiDir, credentials);
  if (__E2_RUNTIME_QUALIFICATION__)
    await runtimeQualification().configure(configStore, credentials);
  credentialTargetGuard = new CredentialTargetGuard({
    configStore,
    credentials,
    confirm: async (proposal) => {
      if (win.isDestroyed()) return false;
      if (!__RELEASE__ && SMOKE_MODE && !LIVE_PROVIDER_SETUP_MODE) return true;
      const response = await dialog.showMessageBox(win, {
        type: 'warning',
        title: '确认 API Key 的发送目标',
        message: '允许向此接口地址发送已保存的 API Key？',
        detail: [
          '原目标：' + (proposal.previousTarget ?? '尚未绑定'),
          '新目标：' + proposal.target,
          proposal.transport === 'https'
            ? '传输方式：HTTPS（加密传输）'
            : '传输方式：HTTP（明文传输，网络中间方可能读取密钥）',
          '只有确认后才会提交配置。取消则保留原配置。',
        ].join('\n'),
        buttons: ['取消', '确认发送目标'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return response.response === 1;
    },
  });

  // C7（决议 #155）：Research 子系统生产装配——<userData>/research/research.db
  // （store 两态：normal|unavailable；Research 不可用不得破坏 Browser/Sources/Agent）。
  // 装配顺序调整（决议 #155(5)）：本块位于 Sources + SearchProvider +
  // ConfigStore + CredentialStore 装配之后——生产 RuntimeFactory 接入真实
  // SearchProvider/SourceService/BrowserController/Provider config+credential
  // 解析与真实 C6+C7 端口（research-runtime-factory，决议 #140 解除——生产
  // startTask 不再固定 research-runtime-unavailable）；SMOKE 注入确定性 stub
  // 工厂（决议 #139(3)，仅测试设施）。状态查询不谎报（决议 #155(4)）：
  // getSourcesState 同步查询 Sources normal；getProviderState 同步仅报能同步
  // 证明的粗粒度状态（Provider kind 工厂已注册）——真正 Key/Provider/tool
  // capability 由异步 resolve 权威判定。退出走安全 shutdown（before-quit）。
  try {
    const researchDir =
      !__RELEASE__ && SMOKE_MODE && !RESEARCH_GATE_MODE
        ? join(app.getPath('temp'), `aibrowse-smoke-research-${process.pid}`)
        : join(requireNodeDataRoot(), 'research');
    if (!__RELEASE__ && SMOKE_MODE && !RESEARCH_GATE_MODE) smokeResearchDir = researchDir;
    mkdirSync(researchDir, { recursive: true });
    const researchOutcome = openResearchForStartup({
      dbPath: join(researchDir, 'research.db'),
      // 决议 #155(4)：真实状态查询（Service 构造注入；闭包解引用——本块已位于
      // Sources/SearchProvider/ConfigStore/CredentialStore 装配之后，变量就绪）
      getSourcesState: () =>
        sourceService !== null && sourceService.getState().mode === 'normal'
          ? 'normal'
          : 'unavailable',
      getProviderState: () => ({
        configured: listProviderKinds().length > 0, // 同步可证明的粗粒度状态
        supportsToolCalling: true, // 乐观粗粒度——真实 capability 由异步 resolve 权威判定
      }),
      // C9（决议 #169(5)）：LIVE_RESEARCH 模式装配生产 RuntimeFactory——真实执行
      // 经产品 ResearchService/ResearchRuntime/C6/C7/C8 路径（真实 SearchProvider/
      // SourceService/config+credential 解析）；其余 SMOKE 模式仍注入确定性 stub
      buildRuntimeFactory:
        !__RELEASE__ && SMOKE_MODE && !LIVE_RESEARCH_MODE
          ? (db) =>
              createSmokeResearchRuntimeFactory({
                db,
                browser: taskBrowser,
                sourceService,
                searchProvider: new SmokeSearchFixture(null),
                // C8（8.19-B）：懒解析——场景设置 smokeResearchScript.current 驱动
                // 四阶段完成；缺省回退 makeSmokeGateScript（确定性空候选研究）
                providerScript: () => smokeResearchScript.current ?? makeSmokeGateScript(),
                model: 'smoke-model',
              })
          : (db) => {
              // 本块位于装配之后：configStore/credentials 非空（TS 局部解引用收窄）
              if (configStore === null || credentials === null) {
                throw new Error('程序缺陷：Research 装配先于 Provider 配置');
              }
              const factory = createProductionResearchRuntimeFactory({
                db,
                browser: taskBrowser,
                sourceService,
                searchProvider,
                configStore,
                credentials,
              });
              return __E2_RUNTIME_QUALIFICATION__
                ? runtimeQualification().factory(factory)
                : factory;
            },
    });
    researchService = researchOutcome.service;
    researchStoreReady = researchOutcome.mode === 'normal';
    researchMaintenance =
      researchOutcome.service instanceof ResearchServiceImpl ? researchOutcome.service : null;
    if (researchOutcome.mode === 'normal') {
      logInfo('main', `Research 子系统就绪（${join(researchDir, 'research.db')}）`);
    }
    // C9 真实运行发现（2026-08-18，先测后修）：原 research:progress/task-done
    // 转发注册位于 Research 装配**之前**——`researchService?.` 在 null 时静默
    // no-op，生产/真实链路的事件从未到达渲染层（面板不随任务完成自动刷新）。
    // 修复：装配完成后注册（service 实例已就绪；LIVE_RESEARCH 实测渲染层
    // task-done 计数 0 → 修复后 = 场景数）。
    const forwardResearchEvents = (): void => {
      const svc = researchService;
      if (svc === null) return;
      svc.onProgress((event) => {
        if (
          mainWindow !== null &&
          !mainWindow.isDestroyed() &&
          !mainWindow.webContents.isDestroyed()
        ) {
          mainWindow.webContents.send(IPC.ResearchProgress, event);
        }
      });
      svc.onTaskDone((event) => {
        if (
          mainWindow !== null &&
          !mainWindow.isDestroyed() &&
          !mainWindow.webContents.isDestroyed()
        ) {
          mainWindow.webContents.send(IPC.ResearchTaskDone, event);
        }
      });
    };
    forwardResearchEvents();
  } catch (err) {
    startupAssemblyFailed = true;
    researchStoreReady = false;
    logError('main', 'Research 子系统初始化失败（研究功能全拒，其余能力不受影响）', err);
  }

  // D4：Watch 存储/生命周期生产装配（FIXED DECISION 12 装配顺序：coordinator
  // 已先构造 → openSourcesStore 已注入 observer → openWatchStore 注入 Source
  // 窄投影读取端口 → bind coordinator↔store）。Sources 为 null 或非 normal →
  // Watch unavailable（fail-closed：coordinator 保持未绑定，后续 prepare 恒
  // watch-unavailable）。缺失 watch.db 由 Store 正常创建；corrupt/future/
  // unavailable 绝不静默退化。D5（FIXED DECISIONS 10）：normal + schedulerReady
  // 时构造并启动 Scheduler/Coordinator（见下方装配块）。
  try {
    if (!__RELEASE__ && SMOKE_MODE && WATCH_GATE_MODE) {
      // WATCH 门控：本进程不装配 Watch 存储——门控 runner 以注入的 Source 窄
      // 投影 reader 独占驱动 openWatchStore/coordinator（生产装配函数本身），
      // 避免装配期 reconciliation 使用真实 Sources 事实破坏门控夹具状态
      //（coordinator 保持未绑定 → 任何 Source 写 prepare 恒 fail-closed）。
      logInfo('main', 'AIBROWSE_WATCH_SMOKE 门控：跳过常驻 Watch 装配（门控 runner 独占）');
    } else if (sourceService === null || sourceService.getState().mode !== 'normal') {
      logWarn('main', 'Watch 子系统不可用：Sources 子系统非 normal（Scheduler 不启动）');
    } else {
      const watchDir =
        !__RELEASE__ && SMOKE_MODE && !WATCH_GATE_MODE
          ? join(app.getPath('temp'), `aibrowse-smoke-watch-${process.pid}`)
          : join(requireNodeDataRoot(), 'watch');
      if (!__RELEASE__ && SMOKE_MODE && !WATCH_GATE_MODE) smokeWatchDir = watchDir;
      mkdirSync(watchDir, { recursive: true });
      // D4-R：Source 投影三态协议——服务缺失/不可用映射 unavailable，绝不冒充 missing
      const sourceProjectionReader: SourceProjectionReader = (sourceId) => {
        const provider = sourceService as (SourceService & SourceWatchProjectionProvider) | null;
        return provider === null
          ? { status: 'unavailable' as const }
          : provider.getSourceWatchProjection(sourceId);
      };
      const watchOutcome: WatchStoreOutcome = openWatchForStartup({
        ownership: qualification?.registry,
        dbPath: join(watchDir, 'watch.db'),
        backupsDir: join(watchDir, 'backups'),
        reconcile: (repo) => watchCoordinator!.reconcileOnStartup(repo, sourceProjectionReader),
        windowsNotificationsEnabled: watchWindowsNotificationsQualified,
      });
      if (watchOutcome.mode === 'normal') {
        assemblingWatch = {
          repo: watchOutcome.repo,
          coordinator: null,
          scheduler: null,
          hostGate: null,
          startupDrainFailed: false,
        };
        // D5（FIXED DECISIONS 10）：watchOutcome normal + schedulerReady + Sources
        // normal + 协调器已 bind → 构造单例 HostRequestGate + Coordinator +
        // Scheduler 并 start。acquisition port 以确定性 fail-closed stub
        //（dependency_unavailable，零网络零能力）为生产缺省——D7 在 Run
        // pipeline 接线时消费 D6 PageAcquisitionRouter 并替换该注入点；
        // D6 禁止把 Projection 写入当前 {ok:true} 端口（会被 Coordinator
        // 误判 unchanged 丢弃）。默认无 Rule → 零 timer 新增行为。
        const watchClock = qualification?.clock('coordinator') ?? createSystemClock();
        const hostGate = new HostRequestGate({
          clock: qualification?.clock('host-gate') ?? watchClock,
          onGrant: qualification?.grant,
        });
        assemblingWatch.hostGate = hostGate;
        // D7：统一 acquisition 端口（Feed/Page 路由）与 processing service。
        // browserController 可用时装配真实网络/Session 能力；否则 fail-closed stub
        //（dependency_unavailable，零网络零能力）。
        const processingService = new WatchProcessingServiceImpl({
          repo: watchOutcome.repo,
          clock: watchClock,
          observer: qualification?.processingObserver,
          onNotificationReady: () => {
            const inApp = watchNotifications;
            const windows = watchWindowsNotifications;
            if (watchSubscriptionSender !== null) runMainBackground(() => inApp?.drain());
            runMainBackground(() => windows?.drain());
          },
          onStateChanged: pushWatchStatus,
          windowsNotificationsEnabled: watchWindowsNotifications !== null,
        });
        let acquisitionPort: WatchAcquisitionPort;
        if (browserController !== null) {
          // D6（FIXED DECISIONS 12）：同一 HostRequestGate 下装配 D3 public stack
          //（target-gated，robots 生命周期窄端口）与 Session task-tab 采集依赖。
          // 失败全 fail-closed；D6 零 DB 写入、零 Diff/Event。
          const publicStack = createPublicWatchHttpStack({
            hostGate,
            request: LIVE_WATCH_MODE
              ? (options) => {
                  watchLiveRequestCount += 1;
                  const request =
                    options.protocol === 'https:' ? httpsRequest(options) : httpRequest(options);
                  return request as unknown as WatchRequestLike;
                }
              : undefined,
          });
          watchPublicTarget = publicStack.target;
          watchPublicStackRobots = publicStack.robots;
          watchWorkspace = new WatchTaskTabWorkspace({
            browser: qualification?.workspaceBrowser(browserController) ?? taskBrowser,
            ownership: qualification?.workspaceOwnership(browserController),
            onCleanupFailure: () => {
              try {
                watchCoordinator?.markUnavailable('Session 任务标签页清理失败（Watch 不可用）');
              } catch {
                // 幂等；不掩盖原始失败
              }
            },
          });
          watchGrantStore = new SessionGrantStore({});
          const reader = new BrowserWatchReader({ browser: browserController, clock: watchClock });
          watchPreviewReader = reader;
          const pageRouter = new PageAcquisitionRouter({
            publicTarget: publicStack.target,
            workspace: watchWorkspace,
            reader,
            hostGate,
            clock: watchClock,
          });
          const feedService = new FeedAcquisitionService({
            target: publicStack.target,
          });
          const actualAcquisition = new WatchAcquisitionService({
            feed: feedService,
            page: pageRouter,
          });
          const unified = __E2_RUNTIME_QUALIFICATION__
            ? runtimeQualification().acquisition(actualAcquisition)
            : actualAcquisition;
          watchAcquisitionService = unified;
          acquisitionPort = {
            run: async (input) =>
              unified.run({
                rule: input.rule,
                baselineHint: input.baselineHint,
                signal: input.signal,
                deadline: input.deadline,
              }),
          };
          if (qualification !== null)
            acquisitionPort = qualification.createAcquisition(hostGate, watchWorkspace);
          if (!__RELEASE__ && SMOKE_MODE && !WATCH_GATE_MODE) {
            smokeWatchPageSession.current = createWatchPageSmokeBundle(browserController);
          }
        } else {
          acquisitionPort = {
            run: async () => ({
              ok: false,
              health: 'dependency_unavailable',
              retryable: false,
              retryAfterSeconds: null,
              disposition: 'dependency',
            }),
          };
        }
        const runHolder: { current: WatchRunCoordinator | null } = { current: null };
        const scheduler = new WatchScheduler({
          startupHold: true,
          clock: qualification?.clock('watch-scheduler') ?? watchClock,
          onDue: (entries) => {
            const current = runHolder.current;
            if (current !== null) runMainBackground(() => current.handleDue(entries));
          },
        });
        assemblingWatch.scheduler = scheduler;
        const coordinator = new WatchRunCoordinator({
          repo: watchOutcome.repo,
          revalidator: watchCoordinator!,
          acquisition: acquisitionPort,
          processing: processingService,
          hostGate,
          scheduler,
          clock: watchClock,
          observer: qualification?.runObserver,
        });
        runHolder.current = coordinator;
        assemblingWatch.coordinator = coordinator;
        // DigestScheduler owns only Clock/timer capabilities. Repository, Source,
        // and Provider access stays in DigestService. Recover frozen cycles first.
        const sourceDigestProvider = sourceService as SourceService &
          DigestSharingProjectionProvider &
          DigestMembershipProjectionProvider;
        const digestHolder: { current: DigestService | null } = { current: null };
        const digestDue = new DigestScheduler(
          qualification?.clock('digest-scheduler') ?? watchClock,
          (entry) => {
            const current = digestHolder.current;
            if (current === null) return;
            runMainBackground(() => current.handleDue(entry));
          },
          { startupHold: true },
        );
        const digest = new DigestService({
          ownership:
            qualification === null
              ? undefined
              : {
                  track: <T>(work: () => Promise<T>) => qualification.registry.track(work),
                  admissionOpen: () => qualification.admissionOpen(),
                },
          repository: watchOutcome.repo,
          clock: watchClock,
          sharing: {
            get: async (sourceIds) => {
              const result = sourceDigestProvider.getDigestSharingProjections(sourceIds);
              return result.status === 'ok' ? result.projections : [];
            },
          },
          provider: {
            resolve: async () => {
              if (__E2_RUNTIME_QUALIFICATION__) return runtimeQualification().digestProvider();
              if (qualification !== null) return qualification.fail('provider-unexpected');
              if (configStore === null || credentials === null) return null;
              const config = configStore.get(PROVIDER_KIND_OPENAI_COMPATIBLE);
              if (config === null) return null;
              const provider = await resolveProvider(config, credentials);
              if (provider === null) return null;
              if (!LIVE_WATCH_MODE) return { provider, model: config.model };
              const observedProvider: LLMProvider = {
                ...provider,
                async *stream(request, signal) {
                  watchLiveProviderRequestCount += 1;
                  yield* provider.stream(request, signal);
                },
              };
              return { provider: observedProvider, model: config.model };
            },
          },
          membership: {
            resolve: async (selector) => {
              if (selector.targetIds === undefined)
                return sourceDigestProvider.resolveDigestMembership(selector);
              if (selector.targetIds.length < 1 || selector.targetIds.length > 100)
                return { status: 'unavailable', members: [] };
              const targets = [...new Set(selector.targetIds)].map((id) =>
                watchOutcome.repo.getIndependentTarget(id),
              );
              if (targets.some((target) => target === null))
                return { status: 'unavailable', members: [] };
              return {
                status: 'ok',
                bindingKind: 'watch-target',
                members: targets.flatMap((target) =>
                  target === null
                    ? []
                    : [
                        {
                          sourceId: target.id,
                          displayName: target.displayName,
                          canonicalUrl: target.canonicalUrl,
                        },
                      ],
                ),
              };
            },
          },
          scheduleControl: digestDue,
          windowsNotificationsEnabled: watchWindowsNotifications !== null,
          onArtifactReady: () => {
            const inApp = watchNotifications;
            const windows = watchWindowsNotifications;
            if (watchSubscriptionSender !== null) runMainBackground(() => inApp?.drain());
            runMainBackground(() => windows?.drain());
          },
        });
        digestHolder.current = digest;
        // 启动恢复期间只发布关闭控制句柄，不发布 repo/coordinator 正常入口；
        // before-quit 可据此 stop-admission/abort/drain，避免恢复竞态产生新 claim。
        digestService = digest;
        digestScheduler = digestDue;
        if (qualification !== null) {
          if (browserController === null) qualification.fail('browser-unavailable');
          await qualification.attach({
            repo: watchOutcome.repo,
            source: sourceService,
            coordinator,
            scheduler,
            digestScheduler: digestDue,
            browser: browserController,
            shutdown: shutdownRuntime,
          });
        }
        if (!mainRootAdmission.isOpen()) return;
        const startupPorts = {
          repo: watchOutcome.repo,
          digest,
          digestScheduler: digestDue,
          watchScheduler: scheduler,
          runCoordinator: coordinator,
          lifecycle: {
            bind: (repo: WatchRepository) => watchCoordinator!.bind(repo, sourceProjectionReader),
            markUnavailable: (reason?: string) => watchCoordinator!.markUnavailable(reason),
          },
          publish: () => {
            watchRepo = watchOutcome.repo;
            watchHostGate = hostGate;
            watchScheduler = scheduler;
            watchRunCoordinator = coordinator;
          },
          unpublish: () => {
            watchRepo = null;
            watchHostGate = null;
            watchScheduler = null;
            watchRunCoordinator = null;
          },
          shuttingDown: () => watchShutdownStarted,
        };
        // These are private ownership references. Both schedulers remain held
        // until the complete graph has passed its final admission checks.
        startupPorts.lifecycle.bind(watchOutcome.repo);
        startupPorts.publish();
        const startupOwner = assemblingWatch;
        const checking = datasetStartup.isChecking();
        finalizeStartupWatch = async () => {
          if (!mainRootAdmission.isOpen() || runtimeShutdown !== null || dataAdmissionOpen)
            return false;
          if (checking) {
            coordinator.start();
            digestDue.initialize(
              watchOutcome.repo
                .listActiveDigestSchedules()
                .filter(
                  (schedule) => watchOutcome.repo.getNonterminalDigestRun(schedule.id) === null,
                )
                .map((schedule) => ({
                  scheduleId: schedule.id,
                  expectedNextDueAt: schedule.nextDueAt,
                  timeZone: schedule.timeZone,
                })),
            );
            return coordinator.getState().mode === 'running';
          }
          const started = await recoverAndStartWatchRuntime(startupPorts);
          if (!started.ok) {
            // A constructor failure is not a drain receipt. Only an actual
            // failed cleanup remains sticky across the later unified shutdown.
            if (started.drainFailed) startupOwner.startupDrainFailed = true;
            if (!started.retained && assemblingWatch === startupOwner) assemblingWatch = null;
            return false;
          }
          return mainRootAdmission.isOpen() && coordinator.getState().mode === 'running';
        };
        logInfo('main', 'Watch 服务已装配，调度保持暂停，等待完整数据服务图确认');
      }
      // unavailable 分支：coordinator 保持未绑定 → prepare 恒 fail-closed
      //（调度也不启动——schedulerReady=false）
    }
  } catch (err) {
    startupAssemblyFailed = true;
    qualification?.assemblyFailure(err);
    logError(
      'main',
      'Watch 子系统初始化失败（Watch 功能全拒、Scheduler 不启动）',
      sanitizeWatchError(err),
    );
  }

  if (!mainRootAdmission.isOpen()) return;

  // S5 真实 Provider 装配（AIBROWSE_LIVE_PROVIDER=1 + AIBROWSE_TEST_API_KEY，§6）：
  // baseUrl/model 写入进程专属临时配置（非机密，供冒烟场景对照断言）；Key 经
  // credentials.set 以密文落入临时目录，随后立即从 process.env 移除——Key 只经环境
  // 变量进入一次，此后仅存在于内存引用（零暴露扫描用），绝不出进程。
  const liveKey = LIVE_PROVIDER_SETUP_MODE ? (process.env['AIBROWSE_TEST_API_KEY'] ?? '') : '';
  const liveBaseUrl = LIVE_PROVIDER_SETUP_MODE ? (process.env['AIBROWSE_TEST_BASE_URL'] ?? '') : '';
  const liveModel = LIVE_PROVIDER_SETUP_MODE ? (process.env['AIBROWSE_TEST_MODEL'] ?? '') : '';
  liveProviderActive = LIVE_PROVIDER_SETUP_MODE && liveKey !== '';
  const liveActive = LIVE_PROVIDER_MODE && liveKey !== '';
  if (LIVE_PROVIDER_SETUP_MODE && !liveProviderActive) {
    logWarn('main', '真实 Provider 冒烟跳过：未提供 AIBROWSE_TEST_API_KEY（回退离线矩阵）');
  }
  if (LIVE_SITES_MODE && !liveActive) {
    logWarn('main', '多网站共读验证跳过：未提供 AIBROWSE_TEST_API_KEY（回退离线矩阵）');
  }
  if (!__RELEASE__ && SMOKE_MODE && !liveProviderActive) {
    // 冒烟：注册 'fake' kind 并写入 fake 配置（决议 #20：选择依赖已注册 kind 集合，
    // 与生产 openai-compatible 同路径；注入 resolver 仅替换流式实现）
    registerProviderFactory({ kind: 'fake', create: () => new FakeProvider({}) });
    configStore.set({
      providerId: 'fake',
      baseUrl: 'https://fake.example/v1',
      model: 'fake-model',
    });
  }
  if (!__RELEASE__ && liveProviderActive) {
    const valid = validateProviderConfig({
      providerId: PROVIDER_KIND_OPENAI_COMPATIBLE,
      baseUrl: liveBaseUrl,
      model: liveModel,
    });
    if (valid === null) {
      logError(
        'main',
        '真实 Provider 冒烟配置无效（baseUrl 仅 http/https、model 非空），不发起网络请求',
      );
    } else if (!configStore.set(valid)) {
      logError('main', '真实 Provider 冒烟配置写入临时目录失败，不发起网络请求');
    } else {
      // Key 密文落盘（进程专属临时目录）；场景等待 ready 后才允许提问
      const fixtureCredentials = credentials;
      const fixtureConfig = configStore;
      const ready = fixtureCredentials.set(valid.providerId, liveKey).then(async (saved) => {
        if (!saved) return false;
        const guard = new CredentialTargetGuard({
          configStore: fixtureConfig,
          credentials: fixtureCredentials,
          confirm: async () => true,
        });
        return guard.updateConfig(valid, { isCurrent: () => !win.isDestroyed() });
      });
      if (LIVE_PROVIDER_MODE) {
        liveSmoke = {
          key: liveKey,
          baseUrl: valid.baseUrl,
          model: valid.model,
          ready,
          logScan: startupLogScan, // 零暴露扫描起点：早于环境变量读取（见上方 startupLogScan）
          getStreamChunkCount: () => liveStreamChunkCount,
        };
      }
    }
  }
  if (LIVE_PROVIDER_SETUP_MODE) {
    delete process.env['AIBROWSE_TEST_API_KEY'];
    delete process.env['AIBROWSE_TEST_BASE_URL'];
    delete process.env['AIBROWSE_TEST_MODEL'];
  }
  conversationService = new ConversationServiceImpl({
    browser: controller, // SnapshotSource 结构兼容：getActiveTab/getPageSnapshot
    store: __E2_RUNTIME_QUALIFICATION__
      ? runtimeQualification().store(new ConversationStore(aiDir))
      : new ConversationStore(aiDir),
    configStore,
    credentials,
    // 冒烟注入（决议 #17 async 签名同形）：每 ask 新 FakeProvider 实例，脚本由冒烟场景设置；
    // 真实 Provider 模式不注入——走生产 resolveProvider（已注册 openai-compatible 工厂）
    resolveProviderFn:
      !__RELEASE__ && SMOKE_MODE && !liveActive
        ? async () => {
            const provider = new FakeProvider(smokeUiFake.script);
            smokeUiFake.holder = provider;
            return provider;
          }
        : undefined,
    onStreamChunk: (e) => {
      if (liveActive) liveStreamChunkCount += 1; // S5：真实事件链路 delta 计数（流式证据）
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(IPC.ConversationStreamChunk, e);
      }
    },
    onTurnDone: (e) => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(IPC.ConversationTurnDone, e);
      }
    },
    // Third Stage A5/A6：Agent 运行时装配（§8.1 构造注入复用 A2–A4 实例）+ 事件出口
    // （A6 起接 conversation:agent-* 事件通道——只发主窗口；日志可见性保持）。
    // SMOKE_MODE 下 limits 为冒烟可注入 holder（A6 UI 矩阵 step-limit/timeout 场景）——
    // 生产模式不传（默认 12 步/420s）；受控 searchProvider 注入同理（离线确定性）。
    agent: {
      browser: controller, // ToolExecutionContext 唯一浏览器通道
      confirmManager, // L2 确认状态机（A2 实例复用）
      searchProvider, // ctx.searchProvider 注入点（决议 #32⑥；冒烟服务自建实例注入受控夹具）
      ...(sourceService !== null ? { sourceService } : {}), // B4：ctx.sourceService 注入点
      usageBridge: (runId) => usageTracker.bridge(runId), // B6：run 级 usage 桥（决议 #79/#81）
      audit: auditWithProbe, // 每次工具调用恰好一条审计（ToolExecutor 单出口保证）
      auditRun: (message) => logInfo('audit', message), // run 开始/终止条目（§10.1）
      // A6 UI 矩阵（仅冒烟模式）：limits 为可注入 holder（step-limit/timeout 场景，每 run
      // 启动时读取）；searchProvider 为委托实现（调用时读取受控夹具 holder——离线确定性）
      ...(!__RELEASE__ && SMOKE_MODE
        ? { limits: smokeAgentLimits, searchProvider: agentSearchProvider }
        : {}),
    },
    onAgentStep: (e) => {
      logInfo(
        'agent',
        `工具步骤（requestId=${e.requestId}，tool=${e.step.name}，ok=${String(e.step.ok)}，decision=${e.step.decision}${e.step.errorCode !== undefined ? `，errorCode=${e.step.errorCode}` : ''}）`,
      );
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(IPC.AgentStep, e);
      }
    },
    onAgentConfirmRequest: (e) => {
      logInfo(
        'agent',
        `确认请求（requestId=${e.requestId}，tool=${e.toolName}，toolCallId=${e.toolCallId}）`,
      );
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(IPC.AgentConfirmRequest, e);
      }
    },
    onAgentRunDone: (e) => {
      logInfo(
        'agent',
        `Agent run 终态（requestId=${e.requestId}，status=${e.run.status}，步数=${e.run.stepsUsed}/${e.run.maxSteps}）`,
      );
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(IPC.AgentRunDone, e);
      }
    },
    onAgentStatus: (e) => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(IPC.AgentStatus, e);
      }
    },
  });
  const prepareMaintenance = (): void => {
    if (
      conversationService !== null &&
      sourceMaintenance !== null &&
      researchMaintenance !== null &&
      watchRunCoordinator !== null &&
      digestService !== null &&
      watchPreviewService !== null &&
      watchExportService !== null &&
      watchNotifications !== null &&
      watchWorkspace !== null &&
      watchCoordinator !== null &&
      browserLibraryService !== null
    ) {
      const originalWatchPreview = watchPreviewService;
      runtimeMaintenance = createRuntimeMaintenance({
        rootAdmission: mainRootAdmission,
        browserLibrary: browserLibraryService,
        sourceIpcAdmission,
        researchIpcAdmission,
        watchIpcAdmission,
        conversation: conversationService,
        research: researchMaintenance,
        sources: sourceMaintenance,
        usage: usageTracker,
        watch: watchRunCoordinator,
        digest: digestService,
        preview: {
          pauseForMaintenance: (generation) => {
            void diagnosticService.invalidateAndDrain();
            return originalWatchPreview.pauseForMaintenance(generation);
          },
          drainForMaintenance: async (generation) => {
            await diagnosticService.invalidateAndDrain();
            await originalWatchPreview.drainForMaintenance(generation);
          },
          prepareResumeAfterMaintenance: (generation) =>
            originalWatchPreview.prepareResumeAfterMaintenance(generation),
          resumeAfterMaintenance: (generation) =>
            originalWatchPreview.resumeAfterMaintenance(generation),
        },
        exporter: watchExportService,
        notifications: watchNotifications,
        windowsNotifications: watchWindowsNotifications,
        workspace: watchWorkspace,
        lifecycle: watchCoordinator,
      });
      if (!mainRootAdmission.isOpen()) runtimeMaintenance.shutdown();
    }
  };
  if (!__RELEASE__ && SMOKE_MODE && WATCH_GATE_MODE && !datasetStartup.isChecking()) {
    // This isolated fixture owns Watch itself and intentionally omits the product
    // Watch graph. The branch is absent from every release artifact.
    prepareMaintenance();
    dataAdmissionOpen = mainRootAdmission.isOpen();
  } else {
    await finalizeStartupDataGraph(prepareMaintenance);
  }
  if (
    runtimeMaintenance !== null &&
    dataAdmissionOpen &&
    runtimeShutdown === null &&
    lifecycleGuardian !== null
  ) {
    const originalLibrary = browserLibraryService;
    const originalSources = sourceService;
    const originalResearch = researchMaintenance;
    const originalWatch = watchRepo;
    const originalConversation = conversationService;
    dataTransferRuntime = createDataTransferRuntime({
      userDataRoot: requireNodeDataRoot(),
      guardian: lifecycleGuardian,
      productVersion: app.getVersion(),
      maintenance: runtimeMaintenance,
      isDatasetCurrent: () =>
        browserLibraryService === originalLibrary &&
        sourceService === originalSources &&
        researchMaintenance === originalResearch &&
        watchRepo === originalWatch &&
        conversationService === originalConversation,
      chooseNative: chooseNativeTransfer,
      confirmRestore: confirmNativeRestore,
      requestRelaunch: requestDataRelaunch,
    });
  }
  if (dataAdmissionOpen) {
    const inApp = watchNotifications;
    const windows = watchWindowsNotifications;
    if (watchSubscriptionSender !== null) runMainBackground(() => inApp?.drain());
    runMainBackground(() => windows?.drain());
  }
  void controller.createTab(); // 初始空白标签页（浏览器常驻形态）
  if (__E2_RUNTIME_QUALIFICATION__) {
    if (
      runtimeMaintenance === null ||
      researchMaintenance === null ||
      watchRunCoordinator === null ||
      watchRepo === null ||
      digestService === null ||
      watchPreviewService === null ||
      watchExportService === null ||
      watchNotifications === null
    )
      throw new Error('资格所需真实 main 域未就绪');
    // Start after the assembly root lease has returned. The fixture observes the
    // actual same-dataset coordinator; it never owns a parallel service assembly.
    setImmediate(() => {
      void runtimeQualification().run({
        maintenance: runtimeMaintenance!,
        conversation: conversationService!,
        research: researchMaintenance!,
        watch: watchRunCoordinator!,
        repository: watchRepo!,
        digest: digestService!,
        preview: watchPreviewService!,
        exporter: watchExportService!,
        notifications: watchNotifications!,
        usage: usageTracker,
        runRoot: (work) => runMainRoot(work),
        shutdown: shutdownRuntime,
      });
    });
  }
}

function getTraySettings(): TraySettings {
  const loadError = trayPreferences?.getLoadError() ?? null;
  return {
    runInTray: trayController?.isEnabled() ?? false,
    available:
      process.platform === 'win32' &&
      trayController !== null &&
      trayPreferences !== null &&
      loadError === null &&
      mainRootAdmission.isOpen() &&
      runtimeShutdown === null &&
      !mainFailureShutdown.isActive(),
    error: loadError ?? trayError,
  };
}

function showMainWindow(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function installTrayController(win: BrowserWindow): void {
  if (process.platform !== 'win32') return;
  trayPreferences = new TrayPreferences(requireNodeDataRoot());
  const preferences = trayPreferences;
  trayController = new TrayController({
    createTray: (onShow, onQuit) => {
      const icon = nativeImage.createFromPath(join(app.getAppPath(), 'resources/aibrowse.ico'));
      if (icon.isEmpty()) throw new Error('应用托盘图标不可用');
      const tray = new Tray(icon);
      try {
        tray.setToolTip('AIbrowse — 托盘运行');
        tray.setContextMenu(
          Menu.buildFromTemplate([
            { label: '打开 AIbrowse', click: onShow },
            { type: 'separator' },
            { label: '退出 AIbrowse', click: onQuit },
          ]),
        );
        tray.on('click', onShow);
        tray.on('double-click', onShow);
        return tray;
      } catch {
        tray.destroy();
        throw new Error('系统托盘无法创建');
      }
    },
    saveEnabled: (enabled) => preferences.saveEnabled(enabled),
    showWindow: () => showMainWindow(win),
    hideWindow: () => win.hide(),
    isWindowVisible: () => !win.isDestroyed() && win.isVisible(),
    canHide: () =>
      !win.isDestroyed() &&
      !win.webContents.isDestroyed() &&
      dataAdmissionOpen &&
      mainRootAdmission.isOpen() &&
      runtimeShutdown === null &&
      !mainFailureShutdown.isActive(),
    requestQuit: () => app.quit(),
    reportError: () => {
      trayError = '系统托盘暂不可用，关闭窗口将退出应用。';
      logWarn('main', trayError);
    },
  });
  trayController.initialize(preferences.getEnabled());
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    title: 'AIbrowse',
    // Keep native window controls without a permanently occupied menu row.
    autoHideMenuBar: true,
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: titlebarColors('system', nativeTheme.shouldUseDarkColors),
        }
      : {}),
    // 安全默认值：本项目自身 React UI 同样不开启 Node 集成（安全红线，第一版起生效）
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: !__RELEASE__,
    },
  });

  windowAppearances.set(win, installWindowAppearance(win, nativeTheme));
  win.once('ready-to-show', () => {
    win.show();
    logInfo('main', '主窗口已显示');
  });
  installSessionSecurity(win.webContents.session, { blockFileRequests: __RELEASE__ });
  const devEntry = __RELEASE__ || app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];
  const entry = __RELEASE__
    ? APP_ENTRY_URL
    : (devEntry ?? pathToFileURL(join(__dirname, '../renderer/index.html')).href);
  const guard = installUiDocumentSecurity(win.webContents, {
    entry,
    policy: buildUiNavigationPolicy(),
    onDocumentRetiring: () => {
      if (mainWindow === win) {
        translationWorkspace?.interruptUiRequests();
        pageTranslation?.interruptUiRequests();
        subtitlePlaybackClock?.stop();
        webAudioImport?.stop();
        pdfReader?.stop();
        pdfFileJob?.controller.abort();
        translationRegionCapture?.clear();
      }
    },
    onDenied: (_kind, url) =>
      logWarn(
        'main',
        url === undefined ? '已拦截 UI 新窗口请求' : '已拦截 UI 导航：' + redactUrlForLog(url),
      ),
    onRecoveryFailed: () => logError('main', '应用页面恢复失败，业务通道保持关闭'),
  });
  uiDocuments.set(win, guard);
  const recovery = new UiRendererRecovery({
    now: () => performance.now(),
    isAlive: () =>
      mainWindow === win &&
      !win.isDestroyed() &&
      !win.webContents.isDestroyed() &&
      runtimeShutdown === null &&
      !mainFailureShutdown.isActive(),
    invalidate: () => {
      guard.invalidate();
      void diagnosticService.invalidateAndDrain();
      const pending = confirmManager?.getPending();
      if (pending) confirmManager?.cancelAll(pending.runId);
      conversationService?.interruptUiRequests();
      interruptWatchUiRequests();
      if (watchSubscriptionSender === win.webContents) {
        watchSubscriptionDestroyedCleanup?.();
        watchSubscriptionDestroyedCleanup = null;
        watchIpcAdmission.unsubscribe(win.webContents);
        watchSubscriptionSender = null;
        watchSubscriptionCurrent = () => false;
      }
    },
    load: () => win.webContents.loadURL(entry),
    choose: async (allowRetry) => {
      const result = await dialog.showMessageBox(win, {
        type: 'error',
        title: '应用界面恢复失败',
        message: '应用界面暂时无法恢复，浏览器标签和已保存数据仍保留。',
        detail: allowRetry
          ? '旧界面的生成请求和待确认操作已中断，不会自动重放。可以手动重试一次，或退出后重新启动。'
          : '手动重试未能恢复界面。请退出后重新启动；未提交的界面输入可能丢失。',
        buttons: allowRetry ? ['手动重试', '退出'] : ['退出'],
        defaultId: allowRetry ? 1 : 0,
        cancelId: allowRetry ? 1 : 0,
        noLink: true,
      });
      return allowRetry && result.response === 0 ? 'retry' : 'exit';
    },
    exit: () => mainFailureShutdown.begin('ui-unavailable'),
  });
  const onRendererGone = (): void => recovery.crashed();
  uiRecoveries.set(win, recovery);
  const recoveryContents = win.webContents;
  recoveryContents.on('render-process-gone', onRendererGone);
  win.once('closed', () => {
    void diagnosticService.invalidateAndDrain();
    recovery.dispose();
    uiRecoveries.delete(win);
    recoveryContents.removeListener('render-process-gone', onRendererGone);
  });
  win.webContents.on('did-finish-load', () => {
    logInfo('main', '渲染进程页面加载完成');
  });

  const devUrl = __RELEASE__ || app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];
  if (__RELEASE__) {
    void win
      .loadURL(APP_ENTRY_URL)
      .catch((err: unknown) => logError('main', '应用页面加载失败', err));
  } else if (devUrl) {
    win.loadURL(devUrl).catch((err: unknown) => logError('main', '开发服务器页面加载失败', err));
  } else {
    win
      .loadFile(join(__dirname, '../renderer/index.html'))
      .catch((err: unknown) => logError('main', '本地页面加载失败', err));
  }
  return win;
}

// UI 窗口导航保护的「自身来源」策略（§9）：开发模式仅放行 ELECTRON_RENDERER_URL 的
// origin（重定向目标同样过该判定）；生产仅放行 file: 入口文件 URL 精确匹配（hash/query
// 变体视为同一文档；同目录其他文件/路径穿越/大小写变体一律拒绝，失败关闭）。
function buildUiNavigationPolicy(): UiNavigationPolicy {
  if (__RELEASE__) return { selfOrigin: null, selfFileUrl: null, selfAppUrl: APP_ENTRY_URL };
  const devUrl = __RELEASE__ || app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) {
    return { selfOrigin: new URL(devUrl).origin, selfFileUrl: null };
  }
  return {
    selfOrigin: null,
    selfFileUrl: pathToFileURL(join(__dirname, '../renderer/index.html')).href,
  };
}

process.on('uncaughtException', () => mainFailureShutdown.begin());
process.on('unhandledRejection', () => mainFailureShutdown.begin());
