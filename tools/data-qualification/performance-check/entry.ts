import { app, BrowserWindow, ipcMain, webContents as electronWebContents } from 'electron';
import type { WebContents } from 'electron';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { BaselineFixtureReceipt } from './baseline-fixture';
import { ConfigStore } from '../../../src/main/ai/config-store';
import { SecureCredentialStoreImpl } from '../../../src/main/ai/credential-store';
import { SafeStorageCipher } from '../../../src/main/ai/safe-storage-cipher';
import {
  matchesRendererCreation,
  mayCreateAfterRetirement,
  parseTurnoverIdentity,
  parseTurnoverRetirement,
  type TurnoverIdentity,
  type TurnoverRetirement,
} from './turnover-permit';

interface Control {
  version: 1;
  mode: 'baseline' | 'candidate' | 'feasibility' | 'long' | 'fixed-long' | 'turnover';
  activationDiagnostic?: true;
  snapshotPhasesDiagnostic?: true;
  snapshotLatencyDiagnostic?: true;
  turnoverSnapshotDiagnostic?: true;
  turnoverCauseDiagnostic?: true;
  turnoverLoadDiagnostic?: true;
  recordSnapshotTiming?: true;
  durationMs: number;
  deadlineEpochMs: number;
  externalProviderStatus:
    'not-run-credential-file-missing' | 'not-run-credential-file-present-has-key-not-checked';
}
const scope = dirname(__dirname);
if (!/^performance-check-[a-f0-9]{32}$/u.test(scope.split(/[\\/]/u).at(-1)!))
  throw new Error('scope无效');
const control = JSON.parse(readFileSync(join(scope, 'control.json'), 'utf8')) as Control;
if (
  control.version !== 1 ||
  !['baseline', 'candidate', 'feasibility', 'long', 'fixed-long', 'turnover'].includes(
    control.mode,
  ) ||
  !Number.isSafeInteger(control.durationMs) ||
  (['baseline', 'candidate'].includes(control.mode) && control.durationMs !== 0) ||
  control.durationMs < (['baseline', 'candidate'].includes(control.mode) ? 0 : 60_000) ||
  control.durationMs > 7_200_000 ||
  (control.mode === 'fixed-long' && control.durationMs !== 7_200_000) ||
  (control.mode === 'turnover' && control.durationMs !== 1_080_000) ||
  (control.activationDiagnostic !== undefined &&
    (control.activationDiagnostic !== true || control.mode !== 'feasibility')) ||
  (control.snapshotPhasesDiagnostic !== undefined &&
    (control.snapshotPhasesDiagnostic !== true ||
      control.mode !== 'feasibility' ||
      control.activationDiagnostic !== undefined)) ||
  (control.snapshotLatencyDiagnostic !== undefined &&
    (control.snapshotLatencyDiagnostic !== true ||
      control.mode !== 'feasibility' ||
      control.durationMs !== 900_000 ||
      control.activationDiagnostic !== undefined ||
      control.snapshotPhasesDiagnostic !== undefined)) ||
  (control.turnoverSnapshotDiagnostic !== undefined &&
    (control.turnoverSnapshotDiagnostic !== true ||
      control.mode !== 'feasibility' ||
      control.durationMs !== 300_000 ||
      control.activationDiagnostic !== undefined ||
      control.snapshotPhasesDiagnostic !== undefined ||
      control.snapshotLatencyDiagnostic !== undefined)) ||
  (control.turnoverCauseDiagnostic !== undefined &&
    (control.turnoverCauseDiagnostic !== true ||
      control.mode !== 'feasibility' ||
      control.durationMs !== 1_080_000 ||
      control.activationDiagnostic !== undefined ||
      control.snapshotPhasesDiagnostic !== undefined ||
      control.snapshotLatencyDiagnostic !== undefined ||
      control.turnoverSnapshotDiagnostic !== undefined)) ||
  (control.turnoverLoadDiagnostic !== undefined &&
    (control.turnoverLoadDiagnostic !== true ||
      control.mode !== 'feasibility' ||
      control.durationMs !== 300_000 ||
      control.activationDiagnostic !== undefined ||
      control.snapshotPhasesDiagnostic !== undefined ||
      control.snapshotLatencyDiagnostic !== undefined ||
      control.turnoverSnapshotDiagnostic !== undefined ||
      control.turnoverCauseDiagnostic !== undefined)) ||
  (control.recordSnapshotTiming !== undefined &&
    (control.recordSnapshotTiming !== true || control.mode !== 'fixed-long')) ||
  ![
    'not-run-credential-file-missing',
    'not-run-credential-file-present-has-key-not-checked',
  ].includes(control.externalProviderStatus)
)
  throw new Error('control无效');
const setupMode = process.argv.at(-1) === 'setup';
const snapshotPhasesDiagnostic = control.snapshotPhasesDiagnostic === true;
const snapshotLatencyDiagnostic = control.snapshotLatencyDiagnostic === true;
const turnoverSnapshotDiagnostic = control.turnoverSnapshotDiagnostic === true;
const turnoverCauseDiagnostic = control.turnoverCauseDiagnostic === true;
const turnoverLoadDiagnostic = control.turnoverLoadDiagnostic === true;
const requireNativeRetirement = control.mode === 'turnover';
const traceTurnoverNavigation = turnoverLoadDiagnostic || requireNativeRetirement;
const traceActionCauses = turnoverCauseDiagnostic || traceTurnoverNavigation;
const traceTurnover = turnoverSnapshotDiagnostic || traceActionCauses;
const exerciseTurnover = control.mode === 'turnover' || traceTurnover;
const turnoverBudget = turnoverLoadDiagnostic ? 6 : 20;
const recordFormalSnapshots = control.recordSnapshotTiming === true;
const recordSnapshotLatency = snapshotLatencyDiagnostic || recordFormalSnapshots || traceTurnover;
const capturedCollectors = new Map<number, { source: string; token: string }>();
interface SnapshotTiming {
  slot: number;
  generation: number;
  begin: number;
  ipcEntry?: number;
  collectorSubmit?: number;
  collectorFinish?: number;
  ipcReply?: number;
  collectorState?: 'fulfilled' | 'rejected';
  ipcState?: 'fulfilled' | 'rejected';
}
interface SnapshotLatencyTrace extends SnapshotTiming {
  tabId: string;
  expectedUrl: string;
}
let activeSnapshotTrace: SnapshotLatencyTrace | null = null;
let interruptedSnapshot: SnapshotTiming | undefined;
function snapshotTiming(trace: SnapshotLatencyTrace): SnapshotTiming {
  return {
    slot: trace.slot,
    generation: trace.generation,
    begin: trace.begin,
    ipcEntry: trace.ipcEntry,
    collectorSubmit: trace.collectorSubmit,
    collectorFinish: trace.collectorFinish,
    ipcReply: trace.ipcReply,
    collectorState: trace.collectorState,
    ipcState: trace.ipcState,
  };
}
let lastMainHeartbeat: number | undefined;
let maxMainHeartbeatGap = 0;
if (traceTurnover && !setupMode) {
  lastMainHeartbeat = performance.now();
  setInterval(() => {
    const now = performance.now();
    if (lastMainHeartbeat !== undefined)
      maxMainHeartbeatGap = Math.max(maxMainHeartbeatGap, now - lastMainHeartbeat);
    lastMainHeartbeat = now;
  }, 250).unref();
}
type TurnoverAction =
  | 'initial-tabs'
  | 'final-tabs'
  | 'activate'
  | 'snapshot'
  | 'bind-native-renderer'
  | 'close'
  | 'closed-tab-list'
  | 'renderer-retirement'
  | 'create'
  | 'new-tab-ready';
interface ActionCheckpoint {
  id: number;
  action: TurnoverAction;
  slot?: number;
  generation?: number;
  startedAt: number;
  deadline?: number;
  timerFiredAt?: number;
  finishedAt?: number;
}
interface ClockBoundary {
  beforeNs: string;
  unixMs: number;
  afterNs: string;
}
function clockBoundary(before = process.hrtime.bigint()): ClockBoundary {
  const beforeNs = before.toString();
  const unixMs = Date.now();
  const afterNs = process.hrtime.bigint().toString();
  return { beforeNs, unixMs, afterNs };
}
let nextActionId = 0;
let activeAction: ActionCheckpoint | undefined;
let lastCompletedAction: ActionCheckpoint | undefined;
function traceAction<T>(
  action: TurnoverAction,
  target: { pageIndex: number; generation: number } | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  if (!traceActionCauses) return operation();
  const checkpoint: ActionCheckpoint = {
    id: ++nextActionId,
    action,
    slot: target?.pageIndex,
    generation: target?.generation,
    startedAt: performance.now(),
  };
  activeAction = checkpoint;
  return operation().then((result) => {
    checkpoint.finishedAt = performance.now();
    lastCompletedAction = checkpoint;
    activeAction = undefined;
    return result;
  });
}
const snapshotLatencyTrace: {
  slot: number;
  kind: number;
  activationMs: number | null;
  beforeIpcMs: number;
  beforeCollectorMs: number;
  collectorMs: number;
  afterCollectorMs: number;
  afterIpcMs: number;
  endToEndMs: number;
}[] = [];
const baselineMatch = process.argv.at(-1)?.match(/^baseline-([0-6])$/u) ?? null;
const baselineIteration = baselineMatch === null ? null : Number(baselineMatch[1]);
if (!setupMode && ['baseline', 'candidate'].includes(control.mode) !== (baselineIteration !== null))
  throw new Error('短基线轮次错绑');
const profile = join(scope, 'profile');
if (
  !existsSync(profile) ||
  !lstatSync(profile).isDirectory() ||
  lstatSync(profile).isSymbolicLink()
)
  throw new Error('profile类型无效');
let fixture: BaselineFixtureReceipt | null = null;
if (baselineIteration === 6) {
  fixture = JSON.parse(
    readFileSync(join(scope, 'baseline-fixture.json'), 'utf8'),
  ) as BaselineFixtureReceipt;
}
app.setPath('userData', profile);
app.setPath('sessionData', profile);
for (const key of Object.keys(process.env))
  if (
    key.startsWith('AIBROWSE_') ||
    ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'NODE_OPTIONS'].includes(key)
  )
    delete process.env[key];

// Electron's performance clock starts with the process, before this bootstrap module loads.
const started = 0;
const latencies: number[] = [];
const createLatencies: number[] = [];
const appMetrics: unknown[] = [];
const snapshots: Array<{
  tabId: string;
  documentId: number;
  urlHash: string;
  kind: number;
  generation: number;
  latencyMs: number;
}> = [];
interface TabExpectation {
  readonly pageIndex: number;
  readonly generation: number;
  documentId: number | null;
}
const tabExpectations = new Map<string, TabExpectation>();
const ownershipEvents: Array<{
  elapsedMs: number;
  closedTabIdHash: string;
  createdTabIdHash: string;
}> = [];
const interactionEvents: Array<{ elapsedMs: number; tabIdHash: string }> = [];
const navigationEvents: Array<{
  elapsedMs: number;
  tabIdHash: string;
  priorDocumentId: number;
  currentDocumentId: number;
}> = [];
interface RendererBinding {
  readonly tabIdHash: string;
  readonly webContentsId: number;
  readonly rendererPid: number;
  readonly documentId: number;
  readonly urlHash: string;
}
const turnoverEvents: Array<{
  slot: number;
  generation: number;
  closeStartedMs: number;
  createStartedMs: number;
  createCompletedMs: number;
  oldTabIdHash: string;
  newTabIdHash: string;
  oldWebContentsId: number;
  newWebContentsId: number;
  oldRendererPid: number;
  newRendererPid: number;
  oldDocumentId: number;
  newDocumentId: number;
  oldUrlHash: string;
  newUrlHash: string;
  applicationRetirementClock?: ClockBoundary;
  createClock?: ClockBoundary;
  nativeRetirement?: TurnoverRetirement;
  readyMs?: number;
}> = [];
type NavigationStage =
  | 'http-request'
  | 'http-finish'
  | 'main-start'
  | 'main-commit'
  | 'dom-ready'
  | 'load-finish'
  | 'load-stop'
  | 'load-fail'
  | 'renderer-gone';
const navigationTrace: Array<{
  stage: NavigationStage;
  slot: number;
  generation: number;
  elapsedMs: number;
  webContentsId?: number;
  rendererPid?: number;
  errorCode?: number;
}> = [];
function recordNavigationStage(
  stage: NavigationStage,
  url: string,
  contents?: WebContents,
  errorCode?: number,
): void {
  if (!traceTurnoverNavigation || contents?.isDestroyed()) return;
  const fixturePath = base && url.startsWith(base + '/') ? url.slice(base.length) : url;
  const match = /^\/page\/([0-9])\?g=([012])$/u.exec(fixturePath);
  if (!match) return;
  need(navigationTrace.length < 256, '导航诊断事件超出256项预算');
  navigationTrace.push({
    stage,
    slot: Number(match[1]),
    generation: Number(match[2]),
    elapsedMs: performance.now() - started,
    webContentsId: contents?.id,
    rendererPid: contents?.getOSProcessId(),
    errorCode,
  });
}
let pendingTurnover:
  | {
      slot: number;
      generation: number;
      oldRendererPid: number;
      closeStartedMs: number;
      applicationRetirementClock?: ClockBoundary;
      nativeIdentity?: TurnoverIdentity;
      nativeRetirement?: TurnoverRetirement;
      createClock?: ClockBoundary;
    }
  | undefined;
let window: BrowserWindow | null = null;
let failed = false;
let providerRequests = 0;
let authorizedProviderRequests = 0;
const sha = (value: string): string => createHash('sha256').update(value).digest('hex');
function writeNew(name: string, value: unknown): void {
  writeFileSync(join(scope, name), JSON.stringify(value, null, 2), { flag: 'wx' });
}
function need(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
function remaining(): number {
  return control.deadlineEpochMs - Date.now();
}
function check(): void {
  need(!failed && remaining() > 0, '固定期限已过');
}
async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

const server = createServer(async (request, response) => {
  if (request.method === 'POST' && request.url === '/v1/chat/completions') {
    providerRequests += 1;
    if (request.headers.authorization === 'Bearer sk-performance-local-only')
      authorizedProviderRequests += 1;
    let bytes = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      need(bytes <= 1_048_576, 'Provider请求超限');
      chunks.push(buffer);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages?: Array<{ role?: unknown; content?: unknown }>;
    };
    const system = body.messages?.find((message) => message.role === 'system')?.content;
    need(typeof system === 'string', 'Provider system缺失');
    const content = system.includes('候选查询计划')
      ? '{"sourceMode":"search","sourceQuery":"PERF_NO_MATCH","groupId":null,"webQueries":[],"selectedCandidateIds":[]}'
      : system.includes('交叉核验者')
        ? '{"vendorCandidateIds":[],"claims":[],"conflicts":[]}'
        : system.includes('综合者')
          ? '{"result":{"title":"受控性能研究","summary":"没有候选证据。","blocks":[{"kind":"uncertain","text":"没有候选证据。","reason":"受控性能夹具返回空候选。"}]}}'
          : 'PERF_TOKEN';
    await sleep(5);
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(
      `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    );
    return;
  }
  const match = request.url?.match(/^\/page\/(\d+)(?:\?g=(\d+))?$/u);
  if (match === null || match === undefined) {
    response.writeHead(404).end();
    return;
  }
  const index = Number(match[1]);
  const generation = Number(match[2] ?? 0);
  if (traceTurnoverNavigation) {
    const path = `/page/${index}?g=${generation}`;
    recordNavigationStage('http-request', path);
    response.once('finish', () => recordNavigationStage('http-finish', path));
  }
  const kind = index % 3;
  const body =
    kind === 0
      ? `<h1>⟦PERF_TAB:${index}:${generation}⟧</h1><p>${'alpha '.repeat(200)}</p>`
      : kind === 1
        ? `<h1>⟦PERF_TAB:${index}:${generation}⟧</h1><table><tr><th>A</th><th>B</th></tr>${Array.from({ length: 80 }, (_, row) => `<tr><td>${row}</td><td>value-${row}</td></tr>`).join('')}</table>`
        : `<h1>⟦PERF_TAB:${index}:${generation}⟧</h1>${Array.from({ length: 120 }, (_, row) => `<section><h2>Section ${row}</h2><a href="#${row}">item</a></section>`).join('')}`;
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(
    `<!doctype html><html><head><title>PERF ${index}</title></head><body>${body}</body></html>`,
  );
});
let base = '';

function fail(error: unknown): void {
  if (failed) return;
  failed = true;
  try {
    const snapshot =
      interruptedSnapshot ?? (activeSnapshotTrace && snapshotTiming(activeSnapshotTrace));
    writeNew(
      baselineIteration === null
        ? 'runtime-failure.json'
        : `baseline-failure-${baselineIteration}.json`,
      {
        error: error instanceof Error ? error.message.slice(0, 500) : '运行失败',
        elapsedMs: performance.now() - started,
        ...(traceTurnover
          ? {
              ...(snapshot ? { interruptedSnapshot: snapshot } : {}),
              completedTurnovers: turnoverEvents.length,
              completedInteractions: interactionEvents.length,
              turnoverEvents,
              pendingTurnover,
              ...(traceTurnoverNavigation ? { navigationTrace } : {}),
              maxMainHeartbeatGap,
              lastMainHeartbeat,
              failedAt: performance.now(),
              mainHeartbeatLag:
                lastMainHeartbeat === undefined ? null : performance.now() - lastMainHeartbeat,
              activeAction,
              lastCompletedAction,
            }
          : {}),
      },
    );
  } finally {
    server.close();
    app.exit(1);
  }
}
async function evaluate(source: string, timeoutMs = 60_000): Promise<unknown> {
  check();
  need(window !== null && !window.isDestroyed(), '主窗口缺失');
  const allowed = Math.min(timeoutMs, remaining());
  need(Number.isFinite(allowed) && allowed > 0, '动作期限已过');
  const checkpoint = activeAction;
  if (checkpoint) checkpoint.deadline = performance.now() + allowed;
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      window.webContents.executeJavaScript(source),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          if (checkpoint) checkpoint.timerFiredAt = performance.now();
          reject(new Error('动作绝对期限耗尽'));
        }, allowed);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
async function waitFor(source: string, label: string, timeoutMs = 30_000): Promise<unknown> {
  const stop = Math.min(performance.now() + timeoutMs, performance.now() + remaining());
  while (performance.now() < stop) {
    const value = await evaluate(source, stop - performance.now());
    if (performance.now() >= stop) throw new Error(`等待失败:${label}`);
    if (value !== null && value !== false) return value;
    await sleep(50);
  }
  throw new Error(`等待失败:${label}`);
}
async function measureSnapshot(
  tabId: string,
  expected?: TabExpectation,
  activationMs: number | null = null,
): Promise<void> {
  need(expected !== undefined, 'snapshot期待绑定缺失');
  const expectedUrl = `${base}/page/${expected.pageIndex}?g=${expected.generation}`;
  const begin = performance.now();
  const trace: SnapshotLatencyTrace | null = recordSnapshotLatency
    ? { tabId, expectedUrl, slot: expected.pageIndex, generation: expected.generation, begin }
    : null;
  if (trace) {
    need(activeSnapshotTrace === null, '同时存在多个采集计时目标');
    activeSnapshotTrace = trace;
  }
  let value: unknown;
  try {
    value = await traceAction('snapshot', expected, () =>
      evaluate(`window.aibrowse.page.snapshot(${JSON.stringify(tabId)})`, 5_000),
    );
  } finally {
    if (trace) {
      if (traceTurnover) interruptedSnapshot = snapshotTiming(trace);
      activeSnapshotTrace = null;
    }
  }
  const end = performance.now();
  const elapsed = end - begin;
  if (trace) {
    const { ipcEntry, collectorSubmit, collectorFinish, ipcReply } = trace;
    need(
      ipcEntry !== undefined &&
        collectorSubmit !== undefined &&
        collectorFinish !== undefined &&
        ipcReply !== undefined &&
        begin <= ipcEntry &&
        ipcEntry <= collectorSubmit &&
        collectorSubmit <= collectorFinish &&
        collectorFinish <= ipcReply &&
        ipcReply <= end,
      '普通采集的时间边界不完整或乱序',
    );
    snapshotLatencyTrace.push({
      slot: expected.pageIndex,
      kind: expected.pageIndex % 3,
      activationMs,
      beforeIpcMs: ipcEntry - begin,
      beforeCollectorMs: collectorSubmit - ipcEntry,
      collectorMs: collectorFinish - collectorSubmit,
      afterCollectorMs: ipcReply - collectorFinish,
      afterIpcMs: end - ipcReply,
      endToEndMs: elapsed,
    });
  }
  need(elapsed <= 5_000, 'snapshot超过绝对上限');
  need(value !== null && typeof value === 'object', 'snapshot缺失');
  const snapshot = value as {
    url?: unknown;
    visibleText?: unknown;
    meta?: { documentId?: unknown; readyState?: unknown };
  };
  need(snapshot.url === expectedUrl, 'snapshot URL错绑');
  need(
    typeof snapshot.visibleText === 'string' &&
      snapshot.visibleText.includes(`⟦PERF_TAB:${expected.pageIndex}:${expected.generation}⟧`),
    'snapshot正文错绑',
  );
  need(
    typeof snapshot.meta?.documentId === 'number' && snapshot.meta.readyState === 'complete',
    'snapshot世代或ready错误',
  );
  if (expected.documentId === null) expected.documentId = snapshot.meta.documentId;
  else need(snapshot.meta.documentId === expected.documentId, 'snapshot文档世代错绑');
  latencies.push(elapsed);
  snapshots.push({
    tabId,
    documentId: snapshot.meta.documentId,
    urlHash: sha(snapshot.url),
    kind: expected.pageIndex % 3,
    generation: expected.generation,
    latencyMs: elapsed,
  });
  interruptedSnapshot = undefined;
}
function bindExclusiveRenderer(tabId: string, expected: TabExpectation): RendererBinding {
  need(expected.documentId !== null, 'renderer绑定前缺少document');
  const expectedUrl = `${base}/page/${expected.pageIndex}?g=${expected.generation}`;
  const all = electronWebContents.getAllWebContents().filter((contents) => !contents.isDestroyed());
  const matches = all.filter(
    (contents) => contents !== window?.webContents && contents.getURL() === expectedUrl,
  );
  need(matches.length === 1, 'renderer URL无法唯一绑定');
  const contents = matches[0]!;
  const rendererPid = contents.getOSProcessId();
  need(Number.isSafeInteger(rendererPid) && rendererPid > 0, 'renderer PID无效');
  const owners = all.filter((candidate) => candidate.getOSProcessId() === rendererPid);
  need(owners.length === 1 && owners[0]!.id === contents.id, 'renderer进程并非Tab独占');
  return {
    tabIdHash: sha(tabId),
    webContentsId: contents.id,
    rendererPid,
    documentId: expected.documentId,
    urlHash: sha(expectedUrl),
  };
}

function rendererWorkingSet(pid: number): number {
  const memory = app.getAppMetrics().find((member) => member.pid === pid)?.memory.workingSetSize;
  need(
    typeof memory === 'number' && Number.isSafeInteger(memory) && memory >= 0,
    '激活诊断缺少确切renderer驻留量',
  );
  return memory;
}

async function measureCollectorOnly(
  binding: RendererBinding,
  expected: TabExpectation,
): Promise<number> {
  const contents = electronWebContents.fromId(binding.webContentsId);
  const expectedUrl = `${base}/page/${expected.pageIndex}?g=${expected.generation}`;
  const captured = capturedCollectors.get(binding.webContentsId);
  need(
    contents &&
      !contents.isDestroyed() &&
      contents.getURL() === expectedUrl &&
      contents.getOSProcessId() === binding.rendererPid &&
      captured !== undefined,
    '采集诊断失去原合成文档或源码',
  );
  const canary = JSON.stringify(`⟦PERF_TAB:${expected.pageIndex}:${expected.generation}⟧`);
  const token = JSON.stringify(captured.token);
  // Exercise exactly the collector observed in the ordinary product, with a scalar return.
  const probe = `(() => {
    const binding = globalThis.__aibrowseDocumentBinding;
    if (binding?.document !== document || binding.token !== ${token}) return false;
    const result = ${captured.source};
    return result.token === ${token} &&
      result.snapshot?.ok === true && result.snapshot.visibleText?.includes(${canary}) === true;
  })()`;
  const begin = performance.now();
  const recognized: unknown = await contents.executeJavaScriptInIsolatedWorld(
    1001,
    [{ code: probe }],
    false,
  );
  const duration = performance.now() - begin;
  need(recognized === true && duration <= 5_000, '采集诊断夹具哨兵或时间无效');
  return duration;
}

async function measureActivationPhases(
  tabId: string,
  expected: TabExpectation,
  binding: RendererBinding,
  sequence: number,
) {
  const slot = sequence % 10;
  const order = slot + Math.floor(sequence / 10);
  const phase = snapshotPhasesDiagnostic
    ? (['idle', 'snapshot', 'collect-only'] as const)[order % 3]!
    : order % 2 === 0
      ? 'snapshot'
      : 'idle';
  const takeSnapshot = phase === 'snapshot';
  const beforeKiB = rendererWorkingSet(binding.rendererPid);
  const started = performance.now();
  need(
    (await evaluate(`window.aibrowse.tabs.activate(${JSON.stringify(tabId)})`)) === true,
    '激活诊断标签绑定失效',
  );
  const activationMs = performance.now() - started;
  await sleep(500);
  const activatedKiB = rendererWorkingSet(binding.rendererPid);
  if (takeSnapshot) await measureSnapshot(tabId, expected);
  const collectOnlyMs =
    phase === 'collect-only' ? await measureCollectorOnly(binding, expected) : null;
  await sleep(500);
  const settledKiB = rendererWorkingSet(binding.rendererPid);
  const observed = bindExclusiveRenderer(tabId, expected);
  need(JSON.stringify(observed) === JSON.stringify(binding), '激活诊断文档或renderer身份漂移');
  return {
    slot,
    takeSnapshot,
    rendererPid: binding.rendererPid,
    beforeKiB,
    activatedKiB,
    settledKiB,
    activationMs,
    snapshotMs: takeSnapshot ? snapshots.at(-1)!.latencyMs : null,
    ...(snapshotPhasesDiagnostic ? { phase, collectOnlyMs } : {}),
  };
}
function readTurnoverMarker(path: string): string | undefined {
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  need(metadata.isFile() && metadata.nlink === 1 && metadata.size <= 64, '周转回执文件无效');
  return readFileSync(path, 'utf8');
}

function rendererCreationMs(pid: number): number {
  const metrics = app.getAppMetrics().filter((member) => member.pid === pid);
  const creationTime = metrics[0]?.creationTime;
  need(
    metrics.length === 1 && typeof creationTime === 'number' && creationTime > 0,
    '旧renderer指标身份无效',
  );
  return creationTime;
}

async function bindNativeRenderer(
  sequence: number,
  binding: RendererBinding,
  tabId: string,
  expected: TabExpectation,
): Promise<TurnoverIdentity> {
  const deadline = performance.now() + 5_000;
  if (activeAction) activeAction.deadline = deadline;
  const creationTime = rendererCreationMs(binding.rendererPid);
  const prefix = join(scope, 'turnover-permits', String(sequence));
  const request = prefix + '.request';
  need(
    !existsSync(request) && !existsSync(prefix + '.bound') && !existsSync(prefix + '.retired'),
    '旧周转回执仍存在',
  );
  writeFileSync(request + '.tmp', String(binding.rendererPid), { flag: 'wx' });
  renameSync(request + '.tmp', request);
  while (performance.now() < deadline) {
    check();
    const value = readTurnoverMarker(prefix + '.bound');
    if (value !== undefined) {
      const identity = parseTurnoverIdentity(value, binding.rendererPid);
      need(
        matchesRendererCreation(identity.createdFileTime, creationTime) &&
          rendererCreationMs(binding.rendererPid) === creationTime &&
          JSON.stringify(bindExclusiveRenderer(tabId, expected)) === JSON.stringify(binding),
        '关闭前原应用和原生进程身份不一致',
      );
      check();
      need(performance.now() < deadline, '周转原生身份回执超过期限');
      return identity;
    }
    await sleep(50);
  }
  throw new Error('周转原生身份绑定超过期限');
}

async function waitForRendererRetirement(
  binding: RendererBinding,
  sequence: number,
  identity?: TurnoverIdentity,
): Promise<{
  applicationRetirementClock?: ClockBoundary;
  nativeRetirement?: TurnoverRetirement;
  deadline: number;
}> {
  const deadline = performance.now() + 20_000;
  if (activeAction) activeAction.deadline = deadline;
  let applicationRetirementClock: ClockBoundary | undefined;
  let nativeRetirement: TurnoverRetirement | undefined;
  while (performance.now() < deadline) {
    check();
    const all = electronWebContents
      .getAllWebContents()
      .filter((contents) => !contents.isDestroyed());
    const oldContentsAlive = all.some((contents) => contents.id === binding.webContentsId);
    const pidStillOwned = all.some((contents) => contents.getOSProcessId() === binding.rendererPid);
    const pidStillMeasured = app
      .getAppMetrics()
      .some((member) => member.pid === binding.rendererPid);
    const applicationRetired = !oldContentsAlive && !pidStillOwned && !pidStillMeasured;
    if (applicationRetired && traceActionCauses && !applicationRetirementClock) {
      applicationRetirementClock = clockBoundary();
      if (pendingTurnover) pendingTurnover.applicationRetirementClock = applicationRetirementClock;
    }
    if (identity && !nativeRetirement) {
      const value = readTurnoverMarker(join(scope, 'turnover-permits', sequence + '.retired'));
      if (value !== undefined) {
        nativeRetirement = parseTurnoverRetirement(value, identity);
        if (pendingTurnover) pendingTurnover.nativeRetirement = nativeRetirement;
      }
    }
    check();
    if (
      mayCreateAfterRetirement(
        applicationRetired,
        !identity || nativeRetirement !== undefined,
        performance.now(),
        deadline,
      )
    )
      return { applicationRetirementClock, nativeRetirement, deadline };
    await sleep(50);
  }
  throw new Error('旧renderer未在有界窗口退休');
}
async function finishWindow(): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  window!.close();
}

async function runBaseline(iteration: number): Promise<void> {
  const initial = (await waitFor(
    `window.aibrowse.tabs.list().then(v=>v.length===1&&v[0].state==='ready'?v:null)`,
    '基线初始Tab',
  )) as Array<{ id: string }>;
  const startupMs = performance.now() - started;
  need(startupMs <= 30_000, '启动超过绝对上限');
  if (iteration < 6) {
    writeNew(`baseline-runtime-${iteration}.json`, { version: 1, iteration, startupMs });
    await finishWindow();
    return;
  }
  need(fixture !== null, 'Sources夹具缺失');
  const initialTab = initial[0]!.id;
  const newTabMs: number[] = [];
  for (let index = 0; index < 30; index += 1) {
    const begin = performance.now();
    const created = await evaluate(
      `window.aibrowse.tabs.create(${JSON.stringify(`${base}/page/${index % 3}?g=${index}`)})`,
    );
    need(
      created !== null &&
        typeof created === 'object' &&
        typeof (created as { id?: unknown }).id === 'string',
      '基线新建Tab失败',
    );
    const id = (created as { id: string }).id;
    await waitFor(
      `window.aibrowse.tabs.list().then(v=>v.some(t=>t.id===${JSON.stringify(id)}&&t.state==='ready')?true:null)`,
      '基线新Tab ready',
      5_000,
    );
    const elapsed = performance.now() - begin;
    need(elapsed <= 5_000, '新Tab超过绝对上限');
    newTabMs.push(elapsed);
    need(
      (await evaluate(`window.aibrowse.tabs.close(${JSON.stringify(id)})`)) === true,
      '基线关闭Tab失败',
    );
    await waitFor(
      `window.aibrowse.tabs.list().then(v=>v.length===1&&!v.some(t=>t.id===${JSON.stringify(id)})?true:null)`,
      '基线关闭确认',
    );
  }
  const snapshotMs: number[][] = [[], [], []];
  for (let kind = 0; kind < 3; kind += 1) {
    need(
      (await evaluate(
        `window.aibrowse.nav.navigate(${JSON.stringify(initialTab)},${JSON.stringify(`${base}/page/${kind}?g=${kind}`)})`,
      )) === true,
      '基线导航失败',
    );
    const expected = { pageIndex: kind, generation: kind, documentId: null };
    tabExpectations.set(initialTab, expected);
    await waitFor(
      `window.aibrowse.tabs.list().then(v=>v.find(t=>t.id===${JSON.stringify(initialTab)})?.state==='ready'?true:null)`,
      '基线DOM ready',
    );
    for (let sample = 0; sample < 30; sample += 1) {
      await measureSnapshot(initialTab, expected);
      snapshotMs[kind]!.push(snapshots.at(-1)!.latencyMs);
    }
  }
  const searchMs: number[][] = [];
  const searchIdentitySha256: string[][] = [];
  for (const query of fixture.queryTokens) {
    const querySamples: number[] = [];
    const queryIdentities: string[] = [];
    for (let repeat = 0; repeat < 3; repeat += 1) {
      const begin = performance.now();
      const result = await evaluate(
        `window.aibrowse.sources.search(${JSON.stringify({ query, limit: 10 })})`,
        5_000,
      );
      const elapsed = performance.now() - begin;
      need(elapsed <= 5_000, 'Sources搜索超过绝对上限');
      need(
        result !== null &&
          typeof result === 'object' &&
          (result as { ok?: unknown }).ok === true &&
          Array.isArray((result as { results?: unknown }).results) &&
          (result as { results: unknown[] }).results.length === 10,
        'Sources搜索结果无效',
      );
      const rows = (result as { results: Array<Record<string, unknown>> }).results;
      need(
        new Set(rows.map((row) => row.id)).size === 10 &&
          rows.every(
            (row) =>
              typeof row.id === 'string' &&
              /^10000000-0000-4000-8000-[a-f0-9]{12}$/u.test(row.id) &&
              Number.parseInt(row.id.slice(-12), 16) % 10 ===
                Number.parseInt(query.slice('PERF_QUERY_'.length), 10) &&
              typeof row.name === 'string' &&
              row.name.includes(query) &&
              typeof row.url === 'string' &&
              row.url.startsWith('https://performance.invalid/source/'),
          ),
        'Sources搜索身份错绑',
      );
      querySamples.push(elapsed);
      queryIdentities.push(sha(JSON.stringify(rows.map((row) => row.id))));
    }
    searchMs.push(querySamples);
    searchIdentitySha256.push(queryIdentities);
  }
  const sourceList = await evaluate(`window.aibrowse.sources.list({page:0,pageSize:20})`);
  need(
    sourceList !== null &&
      typeof sourceList === 'object' &&
      (sourceList as { ok?: unknown }).ok === true &&
      (sourceList as { total?: unknown }).total === 5_000,
    'Sources夹具总数无效',
  );
  need(
    (await evaluate(`window.aibrowse.config.providers.hasKey('openai-compatible')`)) === true,
    '本地Provider准备失败',
  );
  const firstTokenMs: number[] = [];
  for (let index = 0; index < 10; index += 1) {
    const result = await evaluate(`new Promise(async (resolve,reject)=>{
      const session=await window.aibrowse.conversation.create({ephemeral:true});
      if(!session)return reject(new Error('session'));
      let first=null; const begin=performance.now();
      const offChunk=window.aibrowse.conversation.onStreamChunk(e=>{if(e.sessionId===session.id&&first===null)first=performance.now()-begin});
      const timer=setTimeout(()=>{offChunk();offDone();reject(new Error('first-token-timeout'))},10000);
      const offDone=window.aibrowse.conversation.onTurnDone(async e=>{if(e.sessionId!==session.id)return;clearTimeout(timer);offChunk();offDone();await window.aibrowse.conversation.remove(session.id);if(e.status!=='complete'||first===null)reject(new Error('turn'));else resolve({firstTokenMs:first})});
      const asked=await window.aibrowse.conversation.ask(session.id,'PERF_FIRST_TOKEN_${index}');
      if(!asked.ok){clearTimeout(timer);offChunk();offDone();reject(new Error('ask'));}
    })`);
    need(
      result !== null &&
        typeof result === 'object' &&
        typeof (result as { firstTokenMs?: unknown }).firstTokenMs === 'number',
      '首token结果无效',
    );
    const elapsed = (result as { firstTokenMs: number }).firstTokenMs;
    need(elapsed <= 10_000, '首token超过绝对上限');
    firstTokenMs.push(elapsed);
  }
  const researchMs: number[] = [];
  const researchExpected: Array<{ taskId: string; goal: string }> = [];
  for (let index = 0; index < 5; index += 1) {
    const goal = `PERF_NO_MATCH_${index}`;
    const begin = performance.now();
    const created = await evaluate(`window.aibrowse.research.create(${JSON.stringify(goal)})`);
    need(
      created !== null &&
        typeof created === 'object' &&
        (created as { ok?: unknown }).ok === true &&
        typeof (created as { value?: { task?: { id?: unknown } } }).value?.task?.id === 'string',
      'Research创建失败',
    );
    const taskId = (created as { value: { task: { id: string } } }).value.task.id;
    researchExpected.push({ taskId, goal });
    const startedResult = await evaluate(
      `window.aibrowse.research.start(${JSON.stringify(taskId)})`,
    );
    need(
      startedResult !== null &&
        typeof startedResult === 'object' &&
        (startedResult as { ok?: unknown }).ok === true,
      'Research启动失败',
    );
    await waitFor(
      `window.aibrowse.research.get(${JSON.stringify(taskId)}).then(r=>r.ok&&r.value.task.status==='completed'?true:r.ok&&['failed','cancelled'].includes(r.value.task.status)?Promise.reject(new Error('research-terminal')):null)`,
      'Research完成',
      60_000,
    );
    const elapsed = performance.now() - begin;
    need(elapsed <= 60_000, 'Research超过绝对上限');
    researchMs.push(elapsed);
  }
  need(
    providerRequests >= 25 && authorizedProviderRequests === providerRequests,
    '本地Provider请求或凭据绑定无效',
  );
  const overheadStarted = performance.now();
  for (let index = 0; index < 100; index += 1) app.getAppMetrics();
  writeNew(`baseline-runtime-${iteration}.json`, {
    version: 1,
    iteration,
    startupMs,
    fixture,
    sourcesTotal: 5_000,
    samples: {
      newTabMs,
      snapshotMs,
      searchMs,
      searchIdentitySha256,
      firstTokenMs,
      researchMs,
    },
    metricsObservation100Ms: performance.now() - overheadStarted,
    provider: { requests: providerRequests, authorizedRequests: authorizedProviderRequests },
    externalProvider: control.externalProviderStatus,
    researchExpected,
  });
  await finishWindow();
}

async function runSteady(): Promise<void> {
  const overheadStarted = performance.now();
  for (let index = 0; index < 100; index += 1) app.getAppMetrics();
  const metricsObservation100Ms = performance.now() - overheadStarted;
  const initial = (await waitFor(
    `window.aibrowse.tabs.list().then(v=>v.length? v:null)`,
    '初始Tab',
  )) as Array<{ id: string }>;
  const startupMs = performance.now() - started;
  need(startupMs <= 30_000, '启动超过绝对上限');
  need(initial.length === 1, '合成profile应仅有一个初始Tab');
  const tabIds = [initial[0]!.id];
  for (let index = 1; index < 10; index += 1) {
    const begin = performance.now();
    const created = await evaluate(
      `window.aibrowse.tabs.create(${JSON.stringify(`${base}/page/${index}?g=0`)})`,
    );
    need(
      created !== null &&
        typeof created === 'object' &&
        typeof (created as { id?: unknown }).id === 'string',
      '新建Tab失败',
    );
    const createdId = (created as { id: string }).id;
    tabIds.push(createdId);
    tabExpectations.set(createdId, { pageIndex: index, generation: 0, documentId: null });
    await waitFor(
      `window.aibrowse.tabs.list().then(v=>v.some(t=>t.id===${JSON.stringify(createdId)}&&t.state==='ready')?true:null)`,
      '新Tab ready',
      5_000,
    );
    const createdMs = performance.now() - begin;
    need(createdMs <= 5_000, '新Tab超过绝对上限');
    latencies.push(createdMs);
    createLatencies.push(createdMs);
  }
  need(
    (await evaluate(
      `window.aibrowse.nav.navigate(${JSON.stringify(tabIds[0])},${JSON.stringify(`${base}/page/0?g=0`)})`,
    )) === true,
    '初始Tab导航失败',
  );
  tabExpectations.set(tabIds[0]!, { pageIndex: 0, generation: 0, documentId: null });
  await traceAction('initial-tabs', undefined, () =>
    waitFor(
      `window.aibrowse.tabs.list().then(v=>v.length===10&&v.every(t=>t.state==='ready')?v:null)`,
      '10 Tab ready',
    ),
  );
  for (const tabId of tabIds) await measureSnapshot(tabId, tabExpectations.get(tabId));
  const activationDiagnostic = control.activationDiagnostic === true || snapshotPhasesDiagnostic;
  const diagnosticInteractions = snapshotPhasesDiagnostic ? 30 : 20;
  if (snapshotPhasesDiagnostic)
    need(
      capturedCollectors.size === 10 &&
        new Set([...capturedCollectors.values()].map(({ source }) => source)).size === 1,
      '普通产品的十个隔离采集源码不一致',
    );
  const activationPhases: Array<Awaited<ReturnType<typeof measureActivationPhases>>> = [];
  const initialRendererBindings =
    control.mode === 'fixed-long' ||
    exerciseTurnover ||
    activationDiagnostic ||
    snapshotLatencyDiagnostic
      ? tabIds.map((tabId) => bindExclusiveRenderer(tabId, tabExpectations.get(tabId)!))
      : [];
  const workloadStartBefore = requireNativeRetirement ? process.hrtime.bigint() : undefined;
  const workloadStart = performance.now();
  const workloadStartClock =
    workloadStartBefore === undefined ? undefined : clockBoundary(workloadStartBefore);
  let nextResource = workloadStart;
  let nextInteraction =
    workloadStart +
    (turnoverSnapshotDiagnostic
      ? 5_000
      : snapshotPhasesDiagnostic
        ? 20_000
        : activationDiagnostic
          ? 30_000
          : 60_000);
  let nextNavigate = workloadStart + 600_000;
  let nextRecreate = workloadStart + 900_000;
  let nextTurnover = workloadStart + (turnoverSnapshotDiagnostic ? 5_000 : 60_000);
  let generation = 0;
  let interactionIndex = 0;
  while (performance.now() - workloadStart < control.durationMs) {
    check();
    const now = performance.now();
    if (now >= nextResource) {
      need(appMetrics.length < 721, 'appMetrics时点超限');
      appMetrics.push({
        elapsedMs: now - workloadStart,
        members: app.getAppMetrics().map((member) => ({
          pid: member.pid,
          type: member.type,
          cpu: member.cpu,
          memory: member.memory,
        })),
      });
      nextResource += 10_000;
    }
    if (
      now >= nextInteraction &&
      (!activationDiagnostic || interactionIndex < diagnosticInteractions) &&
      (!snapshotLatencyDiagnostic || interactionIndex < 14) &&
      (!turnoverSnapshotDiagnostic || interactionIndex < 16)
    ) {
      const slot = interactionIndex % tabIds.length;
      const tabId = tabIds[slot]!;
      const expected = tabExpectations.get(tabId)!;
      if (turnoverSnapshotDiagnostic && interactionIndex === 15)
        need(
          slot === 5 && expected.generation === 2 && turnoverEvents.length === 20,
          '周转诊断目标世代错绑',
        );
      if (activationDiagnostic) {
        activationPhases.push(
          await measureActivationPhases(
            tabId,
            expected,
            initialRendererBindings[slot]!,
            interactionIndex,
          ),
        );
      } else {
        const activateStart = recordSnapshotLatency ? performance.now() : 0;
        const activated = await traceAction('activate', expected, () =>
          evaluate(`window.aibrowse.tabs.activate(${JSON.stringify(tabId)})`),
        );
        if (recordSnapshotLatency) need(activated === true, '采集时延诊断未激活目标标签');
        const activationMs = recordSnapshotLatency ? performance.now() - activateStart : null;
        await measureSnapshot(tabId, expected, activationMs);
      }
      interactionIndex++;
      interactionEvents.push({
        elapsedMs: performance.now() - workloadStart,
        tabIdHash: sha(tabId),
      });
      if (turnoverSnapshotDiagnostic && interactionIndex < 13)
        nextInteraction += interactionIndex === 12 ? 50_000 : 5_000;
      else
        nextInteraction += snapshotPhasesDiagnostic
          ? 8_000
          : activationDiagnostic
            ? 10_000
            : 60_000;
    }
    if (control.mode === 'long' && now >= nextNavigate) {
      generation += 1;
      const index = generation % tabIds.length;
      const tabId = tabIds[index]!;
      const prior = tabExpectations.get(tabId)?.documentId ?? 0;
      const expected = { pageIndex: index, generation, documentId: null };
      tabExpectations.set(tabId, expected);
      await evaluate(
        `window.aibrowse.nav.navigate(${JSON.stringify(tabId)},${JSON.stringify(`${base}/page/${index}?g=${generation}`)})`,
      );
      await waitFor(
        `window.aibrowse.tabs.list().then(v=>v.find(t=>t.id===${JSON.stringify(tabId)})?.state==='ready')`,
        '导航ready',
      );
      await measureSnapshot(tabId, expected);
      const currentDocumentId = snapshots.at(-1)!.documentId;
      need(currentDocumentId > prior, '导航未推进文档世代');
      navigationEvents.push({
        elapsedMs: performance.now() - workloadStart,
        tabIdHash: sha(tabId),
        priorDocumentId: prior,
        currentDocumentId,
      });
      nextNavigate += 600_000;
    }
    if (control.mode === 'long' && now >= nextRecreate) {
      const index = Math.floor((now - workloadStart) / 900_000) % tabIds.length;
      const oldId = tabIds[index]!;
      await evaluate(`window.aibrowse.tabs.close(${JSON.stringify(oldId)})`);
      await waitFor(
        `window.aibrowse.tabs.list().then(v=>v.length===9&&!v.some(t=>t.id===${JSON.stringify(oldId)})?v:null)`,
        '关闭精确Tab',
      );
      const createStarted = performance.now();
      const created = await evaluate(
        `window.aibrowse.tabs.create(${JSON.stringify(`${base}/page/${index}?g=${generation}`)})`,
      );
      need(
        created !== null &&
          typeof created === 'object' &&
          typeof (created as { id?: unknown }).id === 'string',
        '重建Tab失败',
      );
      const newId = (created as { id: string }).id;
      tabIds[index] = newId;
      tabExpectations.delete(oldId);
      const expected = { pageIndex: index, generation, documentId: null };
      tabExpectations.set(newId, expected);
      await waitFor(
        `window.aibrowse.tabs.list().then(v=>v.length===10&&v.some(t=>t.id===${JSON.stringify(newId)}&&t.state==='ready')?v:null)`,
        '重建Tab ready',
        5_000,
      );
      const createdMs = performance.now() - createStarted;
      need(createdMs <= 5_000, '重建Tab超过绝对上限');
      createLatencies.push(createdMs);
      await measureSnapshot(newId, expected);
      ownershipEvents.push({
        elapsedMs: performance.now() - workloadStart,
        closedTabIdHash: sha(oldId),
        createdTabIdHash: sha(newId),
      });
      nextRecreate += 900_000;
    }
    if (exerciseTurnover && turnoverEvents.length < turnoverBudget && now >= nextTurnover) {
      const sequence = turnoverEvents.length;
      const index = sequence % 10;
      const turnoverGeneration = Math.floor(sequence / 10) + 1;
      const oldId = tabIds[index]!;
      const oldExpected = tabExpectations.get(oldId);
      need(oldExpected !== undefined, '旧Tab期待缺失');
      const oldBinding = bindExclusiveRenderer(oldId, oldExpected);
      const nativeIdentity = requireNativeRetirement
        ? await traceAction('bind-native-renderer', oldExpected, () =>
            bindNativeRenderer(sequence, oldBinding, oldId, oldExpected),
          )
        : undefined;
      const closeStartedMs = performance.now() - workloadStart;
      if (traceActionCauses)
        pendingTurnover = {
          slot: index,
          generation: turnoverGeneration,
          oldRendererPid: oldBinding.rendererPid,
          closeStartedMs,
          nativeIdentity,
        };
      need(
        (await traceAction('close', oldExpected, () =>
          evaluate(`window.aibrowse.tabs.close(${JSON.stringify(oldId)})`),
        )) === true,
        '关闭周转Tab失败',
      );
      await traceAction('closed-tab-list', oldExpected, () =>
        waitFor(
          `window.aibrowse.tabs.list().then(v=>v.length===9&&!v.some(t=>t.id===${JSON.stringify(oldId)})?v:null)`,
          '周转关闭精确Tab',
        ),
      );
      const { applicationRetirementClock, nativeRetirement, deadline } = await traceAction(
        'renderer-retirement',
        oldExpected,
        () => waitForRendererRetirement(oldBinding, sequence, nativeIdentity),
      );
      check();
      need(performance.now() < deadline, '周转创建时原退休期限已过');
      const createBefore = traceActionCauses ? process.hrtime.bigint() : undefined;
      const createStartedMs = performance.now() - workloadStart;
      const createClock = createBefore === undefined ? undefined : clockBoundary(createBefore);
      if (pendingTurnover) {
        need(applicationRetirementClock && createClock, '周转诊断夹验时钟缺失');
        pendingTurnover.applicationRetirementClock = applicationRetirementClock;
        pendingTurnover.createClock = createClock;
      }
      const expected = { pageIndex: index, generation: turnoverGeneration, documentId: null };
      const created = await traceAction('create', expected, () =>
        evaluate(
          `window.aibrowse.tabs.create(${JSON.stringify(`${base}/page/${index}?g=${turnoverGeneration}`)})`,
        ),
      );
      need(
        created !== null &&
          typeof created === 'object' &&
          typeof (created as { id?: unknown }).id === 'string',
        '周转新建Tab失败',
      );
      const newId = (created as { id: string }).id;
      tabIds[index] = newId;
      tabExpectations.delete(oldId);
      tabExpectations.set(newId, expected);
      await traceAction('new-tab-ready', expected, () =>
        waitFor(
          `window.aibrowse.tabs.list().then(v=>v.length===10&&v.some(t=>t.id===${JSON.stringify(newId)}&&t.state==='ready')?v:null)`,
          '周转重建Tab ready',
          5_000,
        ),
      );
      const readyMs = performance.now() - workloadStart;
      const createdMs = readyMs - createStartedMs;
      need(createdMs <= 5_000, '周转重建Tab超过绝对上限');
      createLatencies.push(createdMs);
      await measureSnapshot(newId, expected);
      const newBinding = bindExclusiveRenderer(newId, expected);
      turnoverEvents.push({
        slot: index,
        generation: turnoverGeneration,
        closeStartedMs,
        createStartedMs,
        createCompletedMs: performance.now() - workloadStart,
        oldTabIdHash: sha(oldId),
        newTabIdHash: sha(newId),
        oldWebContentsId: oldBinding.webContentsId,
        newWebContentsId: newBinding.webContentsId,
        oldRendererPid: oldBinding.rendererPid,
        newRendererPid: newBinding.rendererPid,
        oldDocumentId: oldBinding.documentId,
        newDocumentId: newBinding.documentId,
        oldUrlHash: oldBinding.urlHash,
        newUrlHash: newBinding.urlHash,
        applicationRetirementClock,
        createClock,
        nativeRetirement,
        readyMs,
      });
      pendingTurnover = undefined;
      nextTurnover += turnoverSnapshotDiagnostic && turnoverEvents.length < 16 ? 4_000 : 45_000;
    }
    await sleep(25);
  }
  const workloadEnd = performance.now();
  need(appMetrics.length < 721, 'appMetrics时点超限');
  appMetrics.push({
    elapsedMs: workloadEnd - workloadStart,
    members: app.getAppMetrics().map((member) => ({
      pid: member.pid,
      type: member.type,
      cpu: member.cpu,
      memory: member.memory,
    })),
  });
  const finalTabs = (await traceAction('final-tabs', undefined, () =>
    evaluate('window.aibrowse.tabs.list()'),
  )) as Array<{
    id: string;
    state: string;
  }>;
  need(
    finalTabs.length === 10 && tabIds.every((id) => finalTabs.some((tab) => tab.id === id)),
    '最终Tab所有权不符',
  );
  if (exerciseTurnover) need(turnoverEvents.length === turnoverBudget, '周转事件覆盖不足');
  if (activationDiagnostic)
    need(activationPhases.length === diagnosticInteractions, '激活诊断覆盖不足');
  if (recordSnapshotLatency) {
    const expectedActions = turnoverLoadDiagnostic
      ? 4
      : turnoverCauseDiagnostic || requireNativeRetirement
        ? 17
        : turnoverSnapshotDiagnostic
          ? 16
          : recordFormalSnapshots
            ? 119
            : 14;
    const expectedUnactivated = traceTurnover ? 10 + turnoverBudget : 10;
    need(
      interactionEvents.length === expectedActions &&
        snapshotLatencyTrace.length === expectedActions + expectedUnactivated &&
        snapshotLatencyTrace.filter(({ activationMs }) => activationMs === null).length ===
          expectedUnactivated,
      '采集时延覆盖不足',
    );
  }
  const finalRendererBindings =
    control.mode === 'fixed-long' ||
    exerciseTurnover ||
    activationDiagnostic ||
    snapshotLatencyDiagnostic
      ? tabIds.map((tabId) => bindExclusiveRenderer(tabId, tabExpectations.get(tabId)!))
      : [];
  if (control.mode === 'fixed-long' || activationDiagnostic || snapshotLatencyDiagnostic)
    need(
      JSON.stringify(initialRendererBindings) === JSON.stringify(finalRendererBindings),
      '固定场renderer所有权漂移',
    );
  writeNew('runtime-result.json', {
    version: 1,
    mode: control.mode,
    ...(traceTurnover
      ? {
          turnoverSnapshotDiagnostic,
          turnoverCauseDiagnostic,
          turnoverLoadDiagnostic,
          maxMainHeartbeatGap,
        }
      : {}),
    ...(traceTurnoverNavigation ? { navigationTrace } : {}),
    startupMs,
    durationMs: workloadEnd - workloadStart,
    workloadStartProcessMs: workloadStart,
    workloadStartClock,
    workloadEndProcessMs: workloadEnd,
    metricsObservation100Ms,
    tabIds,
    finalTabs,
    latencies,
    createLatencies,
    snapshots,
    ownershipEvents,
    interactionEvents,
    ...(activationDiagnostic ? { activationPhases } : {}),
    ...(snapshotPhasesDiagnostic
      ? { standardCollectorSourceSha256: sha([...capturedCollectors.values()][0]!.source) }
      : {}),
    ...(recordSnapshotLatency ? { snapshotLatencyTrace } : {}),
    navigationEvents,
    initialRendererBindings,
    finalRendererBindings,
    turnoverEvents,
    appMetrics,
    localFixture: { pages: 10, kinds: 3 },
    provider: control.externalProviderStatus,
    research: 'not-run',
    sourcesSearch: 'not-run',
  });
  await finishWindow();
}

if (recordSnapshotLatency) {
  const register = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) => {
    if (channel !== 'page:snapshot') return register(channel, listener);
    return register(channel, async (event, ...args: unknown[]) => {
      const trace = activeSnapshotTrace;
      const request = args[0];
      if (
        !trace ||
        event.sender !== window?.webContents ||
        !request ||
        typeof request !== 'object' ||
        !('tabId' in request) ||
        request.tabId !== trace.tabId
      )
        return (await listener(event, ...args)) as unknown;
      need(trace.ipcEntry === undefined, '同一采集诊断收到重复IPC');
      trace.ipcEntry = performance.now();
      try {
        const value = (await listener(event, ...args)) as unknown;
        trace.ipcState = 'fulfilled';
        return value;
      } catch (error) {
        trace.ipcState = 'rejected';
        throw error;
      } finally {
        trace.ipcReply = performance.now();
      }
    });
  };
}

app.on('web-contents-created', (_event, contents) => {
  contents.once('render-process-gone', () => {
    if (traceTurnoverNavigation && !contents.isDestroyed())
      recordNavigationStage('renderer-gone', contents.getURL(), contents);
    fail(new Error('受控WebContents异常退出'));
  });
  if (traceTurnoverNavigation) {
    contents.on('did-start-navigation', (event) => {
      if (event.isMainFrame && !event.isSameDocument)
        recordNavigationStage('main-start', event.url, contents);
    });
    contents.on('did-navigate', (_event, url) =>
      recordNavigationStage('main-commit', url, contents),
    );
    contents.on('dom-ready', () => recordNavigationStage('dom-ready', contents.getURL(), contents));
    contents.on('did-finish-load', () =>
      recordNavigationStage('load-finish', contents.getURL(), contents),
    );
    contents.on('did-stop-loading', () =>
      recordNavigationStage('load-stop', contents.getURL(), contents),
    );
    contents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
      if (isMainFrame) recordNavigationStage('load-fail', url, contents, code);
    });
  }
  if (!snapshotPhasesDiagnostic && !recordSnapshotLatency) return;
  const execute = contents.executeJavaScriptInIsolatedWorld.bind(contents);
  contents.executeJavaScriptInIsolatedWorld = (world, scripts, userGesture) => {
    const source = scripts[0]?.code;
    const url = contents.getURL();
    if (
      world === 1001 &&
      scripts.length === 1 &&
      userGesture === false &&
      url.startsWith(base + '/page/') &&
      (traceTurnover ? /^\/page\/[0-9]\?g=[012]$/u : /^\/page\/[0-9]\?g=0$/u).test(
        url.slice(base.length),
      ) &&
      source?.startsWith('(function collectInDocument(collect)') &&
      source.includes('snapshot: collect()') &&
      source.includes('function collectSnapshot(')
    ) {
      if (recordSnapshotLatency) {
        const trace = activeSnapshotTrace;
        if (!trace) return execute(world, scripts, userGesture);
        need(
          trace.expectedUrl === url &&
            trace.ipcEntry !== undefined &&
            trace.collectorSubmit === undefined,
          '隔离采集未绑定原普通IPC或页面',
        );
        trace.collectorSubmit = performance.now();
        let execution: Promise<unknown>;
        try {
          execution = execute(world, scripts, userGesture);
        } catch (error) {
          trace.collectorFinish = performance.now();
          trace.collectorState = 'rejected';
          throw error;
        }
        return execution.then(
          (value: unknown) => {
            trace.collectorFinish = performance.now();
            trace.collectorState = 'fulfilled';
            return value;
          },
          (error: unknown) => {
            trace.collectorFinish = performance.now();
            trace.collectorState = 'rejected';
            throw error;
          },
        );
      }
      return execute(world, scripts, userGesture).then((result: unknown) => {
        const token =
          result && typeof result === 'object' && 'token' in result ? result.token : null;
        need(typeof token === 'string' && /^[0-9a-f]{32}$/u.test(token), '普通采集文档绑定无效');
        const previous = capturedCollectors.get(contents.id);
        need(
          previous === undefined || (previous.source === source && previous.token === token),
          '普通采集源码或实际文档发生变化',
        );
        need(previous !== undefined || capturedCollectors.size < 10, '超出合成采集文档预算');
        capturedCollectors.set(contents.id, { source, token });
        return result;
      });
    }
    return execute(world, scripts, userGesture);
  };
});
app.on('browser-window-created', (_event, candidate) => {
  if (window !== null) {
    fail(new Error('只允许一个主窗口'));
    return;
  }
  window = candidate;
  candidate.webContents.once('did-finish-load', () => {
    void (baselineIteration === null ? runSteady() : runBaseline(baselineIteration)).catch(fail);
  });
});
setTimeout(() => fail(new Error('固定总期限耗尽')), Math.max(1, remaining())).unref();
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
async function bootstrap(): Promise<void> {
  let requestedPort = 0;
  if (!setupMode) {
    const portData = JSON.parse(readFileSync(join(scope, 'fixture-port.json'), 'utf8')) as {
      version?: unknown;
      port?: unknown;
    };
    need(
      portData.version === 1 &&
        Number.isSafeInteger(portData.port) &&
        Number(portData.port) >= 1024 &&
        Number(portData.port) <= 65_535,
      'fixture端口证明无效',
    );
    requestedPort = Number(portData.port);
  }
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, '127.0.0.1', resolve);
  });
  const address = server.address();
  need(address !== null && typeof address === 'object', 'fixture监听失败');
  base = `http://127.0.0.1:${address.port}`;
  if (setupMode) {
    await app.whenReady();
    const credentials = new SecureCredentialStoreImpl(profile, new SafeStorageCipher());
    need(
      await credentials.set('openai-compatible', 'sk-performance-local-only'),
      'DPAPI夹具写入失败',
    );
    const generation = credentials.getGeneration?.('openai-compatible') ?? null;
    need(generation !== null, 'DPAPI夹具世代缺失');
    const config = new ConfigStore(profile, credentials);
    need(
      config.commitAuthorized(
        {
          providerId: 'openai-compatible',
          baseUrl: `${base}/v1`,
          model: 'performance-local',
        },
        config.getVersion(),
        generation,
      ),
      '本地Provider绑定失败',
    );
    writeNew('fixture-port.json', { version: 1, port: address.port });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    // safeStorage can depend on Electron profile state that is finalized during
    // normal shutdown. app.exit() skips that lifecycle and made the next process
    // unable to decrypt the just-written controlled credential.
    app.quit();
    return;
  }
  createRequire(__filename)('./out/main/index.js');
}
void bootstrap().catch(fail);
