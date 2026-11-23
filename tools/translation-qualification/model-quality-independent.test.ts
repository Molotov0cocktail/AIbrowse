import { beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createContext, runInContext } from 'node:vm';
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { MODEL_CASES, MODEL_ENDPOINT } from './model-live-policy';

// Exercise the actual campaign and product provider/adapter without Electron, disk, or network.
let compiled = '';
beforeAll(async () => {
  const output = await build({
    entryPoints: ['tools/translation-qualification/model-live-entry.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    write: false,
    external: ['electron'],
    plugins: [
      {
        name: 'independent-capability-substitutes',
        setup(builder) {
          builder.onResolve(
            { filter: /\/(config-store|credential-store|safe-storage-cipher|logger)$/ },
            (args) => ({ path: 'review:' + args.path.split('/').at(-1), external: true }),
          );
        },
      },
    ],
  });
  compiled = output.outputFiles[0].text;
});

interface Report {
  requests: number;
  complete: boolean;
  targetAuthorized: boolean;
  secretAbsent: boolean;
  sourceUnchanged: boolean;
  calls: { requestCount: number; status: number | null; outcome: string; translated?: unknown }[];
}
type Reply = 'ok' | 'transport' | 'malformed' | 'secret' | number;
async function campaign(
  options: {
    mode?: 'execute' | 'preflight';
    replies?: Reply[];
    hasKey?: boolean;
    key?: string | null;
    target?: string;
    model?: string;
    authorized?: boolean;
    generation?: string;
    mutateSource?: boolean;
  } = {},
) {
  const root = path.resolve('review-isolated');
  const source = path.resolve('review-production');
  const secret = 'synthetic-review-key-never-real';
  const writes = new Map<string, string>();
  const requests: { url: string; init: RequestInit }[] = [];
  let resolveExit: () => void = () => undefined;
  const exited = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });
  const config = {
    providerId: 'openai-compatible',
    baseUrl: options.target ?? 'https://api.deepseek.com',
    model: options.model ?? 'deepseek-flash',
  };
  const authorization = {
    target: config.baseUrl,
    generation: 'generation-1',
    isCurrent: () => options.authorized !== false,
  };
  const fakeProcess = {
    env: { AIBROWSE_MODEL_SOURCE: source, AIBROWSE_MODEL_MODE: options.mode ?? 'execute' },
    exitCode: 0,
  };
  const modules: Record<string, unknown> = {
    'node:crypto': crypto,
    'node:path': path,
    'node:http': {},
    'node:https': {},
    'node:fs': {
      mkdirSync: () => undefined,
      readFileSync: (file: string) => {
        if (file === path.join(source, 'Local State'))
          return '{"os_crypt":{"marker":"synthetic"},"other":"must-not-copy"}';
        if (
          !['provider-config.json', 'credentials.json'].some(
            (name) => file === path.join(source, name),
          )
        )
          throw Error('非预设文件读取');
        return options.mutateSource && requests.length ? 'changed-synthetic' : 'synthetic';
      },
      writeFileSync: (file: string, text: string) => {
        if (!file.startsWith(root + path.sep)) throw Error('拒绝生产目录写入');
        writes.set(file, text);
      },
    },
    electron: {
      app: {
        getAppPath: () => root,
        setPath: () => undefined,
        on: () => undefined,
        commandLine: { appendSwitch: () => undefined },
        whenReady: async () => undefined,
        quit: () => resolveExit(),
        exit: () => resolveExit(),
      },
      session: { defaultSession: { webRequest: { onBeforeRequest: () => undefined } } },
    },
    'review:config-store': {
      ConfigStore: class {
        async list() {
          return [{ providerId: 'openai-compatible', hasKey: options.hasKey !== false }];
        }
        get() {
          return config;
        }
      },
      getProviderAuthorization: () => authorization,
    },
    'review:credential-store': {
      SecureCredentialStoreImpl: class {
        isAvailable() {
          return true;
        }
        getGeneration() {
          return options.generation ?? 'generation-1';
        }
        async getBound() {
          return options.key === undefined ? secret : options.key;
        }
      },
    },
    'review:safe-storage-cipher': { SafeStorageCipher: class {} },
    'review:logger': { logWarn: () => undefined, logDebug: () => undefined },
  };
  const sandbox = createContext({
    require: (id: string) => {
      if (!Object.hasOwn(modules, id)) throw Error('非预设依赖：' + id);
      return modules[id];
    },
    console: { log() {}, warn() {}, error() {}, debug() {} },
    process: fakeProcess,
    Buffer,
    URL,
    AbortController,
    AbortSignal,
    TextDecoder,
    performance,
    setTimeout,
    clearTimeout,
    fetch: async (input: string, init: RequestInit) => {
      requests.push({ url: input, init });
      const index = requests.length - 1;
      const reply = options.replies?.[index] ?? 'ok';
      if (reply === 'transport') throw Error('synthetic transport body must not persist');
      if (typeof reply === 'number')
        return new Response('raw error body must not persist', { status: reply });
      const translated = MODEL_CASES[index].batch.paragraphs.map((p) => ({
        id: p.id,
        text: reply === 'secret' ? secret : '合成译文',
      }));
      const content = reply === 'malformed' ? 'not JSON' : JSON.stringify(translated);
      const frames = [
        { choices: [{ delta: { reasoning_content: 'synthetic reasoning must not persist' } }] },
        { choices: [{ delta: { content } }] },
      ]
        .map((frame) => 'data: ' + JSON.stringify(frame) + '\n\n')
        .join('');
      return new Response(frames + 'data: [DONE]\n\n', { status: 200 });
    },
  });
  runInContext(compiled, sandbox, { timeout: 3000 });
  await exited;
  const serialized = writes.get(path.join(root, 'result.json'));
  if (!serialized) throw Error('未产生报告');
  return {
    report: JSON.parse(serialized) as Report,
    serialized,
    requests,
    writes,
    exitCode: fakeProcess.exitCode,
    copiedState: JSON.parse(writes.get(path.join(root, 'profile', 'Local State'))!),
  };
}

describe('独立真实模型采集器离线反例', () => {
  it('实际Provider/Adapter串行完成六次固定出口，无reasoning或原始响应落盘', async () => {
    const result = await campaign();
    expect(result.requests).toHaveLength(6);
    expect(
      result.report.calls.every((call) => call.requestCount === 1 && call.status === 200),
    ).toBe(true);
    expect(result.report.complete).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.report.sourceUnchanged).toBe(true);
    expect(result.copiedState).toEqual({ os_crypt: { marker: 'synthetic' } });
    for (const { url, init } of result.requests) {
      expect(url).toBe(MODEL_ENDPOINT);
      expect(init.method).toBe('POST');
      expect(init.redirect).toBe('error');
      expect(init.signal).toBeDefined();
      const body = JSON.parse(String(init.body));
      expect(body.model).toBe('deepseek-flash');
      expect(body.messages).toHaveLength(2);
      expect(body.messages[1].content).toContain('UNTRUSTED_WEB_CONTENT');
      expect(body.tools).toBeUndefined();
    }
    for (const value of result.writes.values()) {
      expect(value).not.toContain('synthetic-review-key');
      expect(value).not.toContain('synthetic reasoning');
      expect(value).not.toContain('raw error body');
    }
  });
  it('预检只读取，不调用网络', async () => {
    const result = await campaign({ mode: 'preflight' });
    expect(result.requests).toHaveLength(0);
    expect(result.report.complete).toBe(true);
  });
  it.each([401, 402, 403, 429])('首个HTTP %i 后立即停止且不重试', async (status) => {
    const result = await campaign({ replies: [status] });
    expect(result.requests).toHaveLength(1);
    expect(result.report.complete).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.serialized).not.toContain('raw error body');
  });
  it.each<Reply>(['transport', 'malformed', 302, 500])(
    '连续两次 %s 后停止，失败不改成通过',
    async (reply) => {
      const result = await campaign({ replies: [reply, reply] });
      expect(result.requests).toHaveLength(2);
      expect(result.report.calls).toHaveLength(2);
      expect(result.report.complete).toBe(false);
      expect(result.exitCode).toBe(1);
    },
  );
  it('中间成功清除连续失败计数，但不会将已有失败抹去', async () => {
    const result = await campaign({ replies: ['malformed', 'ok', 'transport', 'malformed'] });
    expect(result.requests).toHaveLength(4);
    expect(result.report.complete).toBe(false);
  });
  it.each([
    { hasKey: false },
    { key: null },
    { target: 'https://unapproved.invalid' },
    { model: 'wrong-model' },
    { authorized: false },
    { generation: 'wrong-generation' },
  ])('凭据或目标不匹配时零网络：%j', async (options) => {
    const result = await campaign(options);
    expect(result.requests).toHaveLength(0);
    expect(result.report.complete).toBe(false);
    expect(result.exitCode).toBe(1);
  });
  it('译文命中合成凭据哨兵时拒绝落盘并停止', async () => {
    const result = await campaign({ replies: ['secret'] });
    expect(result.requests).toHaveLength(1);
    expect(result.report.secretAbsent).toBe(false);
    expect(result.report.calls[0].translated).toBeUndefined();
    expect(result.serialized).not.toContain('synthetic-review-key');
    expect(result.exitCode).toBe(1);
  });
  it('生产文件前后不一致不能退出成功', async () => {
    const result = await campaign({ mutateSource: true });
    expect(result.report.sourceUnchanged).toBe(false);
    expect(result.exitCode).toBe(1);
  });
});
