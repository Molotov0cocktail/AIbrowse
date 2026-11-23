// Only the product credential/configuration surface is read; no business data is opened.
import { app, session } from 'electron';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { ConfigStore, getProviderAuthorization } from '../../src/main/ai/config-store';
import { SecureCredentialStoreImpl } from '../../src/main/ai/credential-store';
import { SafeStorageCipher } from '../../src/main/ai/safe-storage-cipher';
import { OpenAICompatibleProvider } from '../../src/main/ai/provider/openai-compatible';
import { ProviderTranslationAdapter } from '../../src/main/translation/provider-adapter';
import { TranslationWorkspaceService } from '../../src/main/translation/translation-workspace-service';
import {
  PDF_LIVE_TEXT,
  CONTEXT_LIVE_TEXT,
  WORKSPACE_CASES,
  WORKSPACE_DIAGNOSTIC_CASES,
  classifyWorkspaceTerms,
  workspaceChecks,
} from './workspace-live-cases';
import type { LLMProvider } from '../../src/main/ai/provider/llm-provider';
import {
  MODEL_BUDGET,
  MODEL_CASES,
  MODEL_ID,
  allowedModelRequest,
  terminalModelStatus,
} from './model-live-policy';

console.log = console.warn = console.error = console.debug = () => undefined;
const root = app.getAppPath();
const source = process.env.AIBROWSE_MODEL_SOURCE;
const mode = process.env.AIBROWSE_MODEL_MODE;
delete process.env.AIBROWSE_MODEL_SOURCE;
delete process.env.AIBROWSE_MODEL_MODE;
if (
  !source ||
  ![
    'preflight',
    'execute',
    'workspace',
    'workspace-diagnostic',
    'workspace-adoption',
    'workspace-pdf',
    'workspace-context',
  ].includes(mode ?? '')
)
  throw Error('模型资格配置无效');
const profile = join(root, 'profile');
mkdirSync(profile);
const surfaces = ['provider-config.json', 'credentials.json', 'Local State'];
const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const before = surfaces.map((name) => hash(join(source, name)));
const localState = JSON.parse(readFileSync(join(source, 'Local State'), 'utf8')) as {
  os_crypt?: unknown;
};
writeFileSync(join(profile, 'Local State'), JSON.stringify({ os_crypt: localState.os_crypt }));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.commandLine.appendSwitch('disable-background-networking');
app.on('window-all-closed', () => undefined);
const deny = (): never => {
  throw Error('模型资格拒绝其他网络出口');
};
http.request = https.request = deny;
http.get = https.get = deny;

interface CallRecord {
  purpose: string;
  status: number | null;
  requestCount: number;
  outcome: string;
  elapsedMs: number;
  translated?: unknown;
  diagnosis?: string;
}
const workspaceIndices =
  mode === 'workspace-diagnostic'
    ? WORKSPACE_DIAGNOSTIC_CASES
    : mode === 'workspace-adoption'
      ? [2, 3]
      : mode === 'workspace-pdf'
        ? [5]
        : mode === 'workspace-context'
          ? [6, 7, 8]
          : mode === 'workspace'
            ? [0, 1, 2, 3, 4]
            : null;
const report = {
  mode,
  budget: workspaceIndices ? { ...MODEL_BUDGET, requests: workspaceIndices.length } : MODEL_BUDGET,
  requests: 0,
  blockedRequests: 0,
  hasKey: false,
  cipherAvailable: false,
  targetAuthorized: false,
  provider: 'openai-compatible',
  model: MODEL_ID,
  sourceHashesBefore: before,
  sourceHashesAfter: [] as string[],
  sourceUnchanged: false,
  secretAbsent: true,
  complete: false,
  fatal: null as string | null,
  calls: [] as CallRecord[],
  semanticReview: '待人工复核',
  fixtures: workspaceIndices
    ? workspaceIndices.map((index) => WORKSPACE_CASES[index])
    : MODEL_CASES,
};
let secret: string | null = null;
const save = () => {
  const text = JSON.stringify(report, null, 2);
  if (secret && text.includes(secret)) {
    report.secretAbsent = false;
    throw Error('结果秘密扫描拒绝');
  }
  writeFileSync(join(root, 'result.json'), text);
};
let active: CallRecord | null = null;
let stopped = false;
function exactFixtureBody(
  body: RequestInit['body'],
  lines: readonly string[],
  sourceLanguage: 'auto' | 'en',
): boolean {
  if (typeof body !== 'string' || body.length > 16_000) return false;
  try {
    const parsed = JSON.parse(body) as {
      model?: unknown;
      messages?: { role?: string; content?: string }[];
      tools?: unknown;
    };
    const text = parsed.messages?.[1]?.content;
    const span =
      typeof text === 'string' &&
      text.match(/^<UNTRUSTED_WEB_CONTENT>\n([\s\S]*)\n<\/UNTRUSTED_WEB_CONTENT>$/);
    return (
      !!span &&
      parsed.model === MODEL_ID &&
      parsed.tools === undefined &&
      parsed.messages?.length === 2 &&
      parsed.messages[0].role === 'system' &&
      parsed.messages[1].role === 'user' &&
      JSON.stringify(JSON.parse(span[1])) ===
        JSON.stringify({
          sourceLanguage,
          targetLanguage: 'zh-CN',
          paragraphs: lines.map((line, index) => ({ id: `p${index + 1}`, text: line })),
          glossary: [],
        })
    );
  } catch {
    return false;
  }
}
const actualFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (
    !allowedModelRequest(mode!, url, init, active !== null, report.requests, stopped) ||
    active?.requestCount !== 0 ||
    (mode === 'workspace-pdf' && !exactFixtureBody(init?.body, PDF_LIVE_TEXT, 'auto')) ||
    (mode === 'workspace-context' &&
      !exactFixtureBody(init?.body, CONTEXT_LIVE_TEXT[report.requests] ?? [], 'en'))
  ) {
    report.blockedRequests++;
    throw Error('模型资格请求拒绝');
  }
  report.requests++;
  const record = active;
  record.requestCount++;
  save();
  const response = await actualFetch(input, init);
  record.status = response.status;
  if (terminalModelStatus(response.status)) stopped = true;
  save();
  return response;
};
const campaign = new AbortController();
const deadline = setTimeout(() => {
  campaign.abort();
  report.fatal = '总时限';
  save();
  app.exit(2);
}, MODEL_BUDGET.lifetimeMs);

async function run(): Promise<void> {
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest((_details, callback) => {
    report.blockedRequests++;
    callback({ cancel: true });
  });
  const store = new SecureCredentialStoreImpl(source!, new SafeStorageCipher());
  const configs = new ConfigStore(source!, store);
  report.cipherAvailable = store.isAvailable();
  const listed = await configs.list();
  const item = listed.find((candidate) => candidate.providerId === 'openai-compatible');
  report.hasKey = item?.hasKey === true;
  const config = configs.get('openai-compatible');
  if (
    !report.hasKey ||
    !config ||
    config.model !== MODEL_ID ||
    config.baseUrl !== 'https://api.deepseek.com'
  ) {
    report.fatal = '凭据不可用或固定目标不匹配';
    return;
  }
  const authorization = getProviderAuthorization(config);
  report.targetAuthorized =
    authorization !== null &&
    authorization.isCurrent() &&
    store.getGeneration(config.providerId) === authorization.generation;
  if (!authorization || !report.targetAuthorized) {
    report.fatal = '目标未授权';
    return;
  }
  secret = await store.getBound(config.providerId, authorization.generation);
  if (!secret) {
    report.fatal = '绑定凭据不可用';
    return;
  }
  if (mode === 'preflight') {
    report.complete = true;
    return;
  }
  const provider = new OpenAICompatibleProvider(config, store, {
    connectMs: 15_000,
    idleMs: 30_000,
    totalMs: MODEL_BUDGET.requestMs,
  });
  const observedProvider: LLMProvider = {
    metadata: provider.metadata,
    async *stream(request, signal) {
      const record = active;
      const diagnose =
        mode === 'workspace-diagnostic' && record?.purpose === WORKSPACE_CASES[2].purpose;
      let projected = '';
      for await (const event of provider.stream(request, signal)) {
        if (diagnose && event.type === 'delta' && projected.length <= 131_072)
          projected += event.text;
        yield event;
      }
      if (diagnose && record)
        record.diagnosis =
          projected.length > 131_072 ? 'projection-too-large' : classifyWorkspaceTerms(projected);
    },
  };
  const workspace = workspaceIndices
    ? workspaceChecks(
        new TranslationWorkspaceService({
          resolveModel: async () => ({
            provider: observedProvider,
            model: config.model,
            target: authorization.target,
            isCurrent: authorization.isCurrent,
            isCredentialCurrent: () =>
              store.getGeneration(config.providerId) === authorization.generation,
          }),
          saveSubtitle: async () => 'unavailable',
        }),
        authorization.target,
        campaign.signal,
      )
    : null;
  const adapter = new ProviderTranslationAdapter(provider, config.model);
  let consecutiveFailures = 0;
  for (const [index, fixture] of report.fixtures.entries()) {
    if (stopped || campaign.signal.aborted) break;
    const record: CallRecord = {
      purpose: fixture.purpose,
      status: null,
      requestCount: 0,
      outcome: '执行中',
      elapsedMs: 0,
    };
    report.calls.push(record);
    active = record;
    const started = performance.now();
    try {
      const workspaceResult =
        workspace && workspaceIndices ? await workspace.cases[workspaceIndices[index]]() : null;
      if (workspace && !workspaceResult?.ok) {
        throw Error('工作区任务未取得可用结果');
      }
      const translated = workspaceResult?.ok
        ? workspaceResult.result
        : await adapter.translate(
            MODEL_CASES[index].batch,
            AbortSignal.any([campaign.signal, AbortSignal.timeout(MODEL_BUDGET.requestMs)]),
          );
      if (secret && JSON.stringify(translated).includes(secret)) {
        report.secretAbsent = false;
        stopped = true;
        record.outcome = '秘密扫描拒绝';
      } else {
        record.translated = translated;
        record.outcome = '结构有效待语义复核';
        consecutiveFailures = 0;
      }
    } catch {
      record.outcome = stopped ? '鉴权余额或限流停止' : '传输或协议失败';
      consecutiveFailures++;
      if (mode === 'workspace-context' || consecutiveFailures >= 2) stopped = true;
    } finally {
      record.elapsedMs = Math.round(performance.now() - started);
      active = null;
      save();
    }
  }
  workspace?.dispose();
  report.complete =
    report.calls.length === report.fixtures.length &&
    report.calls.every((call) => call.outcome === '结构有效待语义复核');
}

void run()
  .catch(() => {
    report.fatal = '受控资格失败';
  })
  .finally(() => {
    clearTimeout(deadline);
    report.sourceHashesAfter = surfaces.map((name) => hash(join(source, name)));
    report.sourceUnchanged = report.sourceHashesAfter.every(
      (value, index) => value === before[index],
    );
    save();
    secret = null;
    process.exitCode = report.complete && report.sourceUnchanged && report.secretAbsent ? 0 : 1;
    app.quit();
  });
