import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TranslationGuideStateStore } from '../../src/main/translation/guide-state-store';
import { createClientGuideState } from '../../src/main/translation/client-script';
import { createClientPanelActions } from '../../src/main/translation/client-panel-patch';
import type { WebContents, WebFrameMain } from 'electron';
import {
  DocumentLeases,
  type UserDocumentBinding,
} from '../../src/main/translation/document-leases';
import { DocumentBootstrap } from '../../src/main/translation/document-bootstrap';
import {
  TranslationTextRuntime,
  type TranslationSender,
} from '../../src/main/translation/text-runtime';
import {
  TranslationContentBridge,
  TRANSLATION_CONTENT_CHANNELS as channels,
} from '../../src/main/translation/content-bridge';
import { createTranslationPreloadController } from '../../src/preload/translation';
vi.mock('electron', () => ({ contextBridge: {}, ipcRenderer: {}, webFrame: {} }));

// Keep controlled failure fixtures under the injected evidence directory; no user profile is touched.
const root = path.resolve(
  process.env.AIBROWSE_GUIDE_REVIEW_ROOT ?? path.join(os.tmpdir(), 'guide-independent'),
);
fs.mkdirSync(root, { recursive: true });
const BYTES = '{"version":1,"floatGuideDismissed":true}';
function fixture() {
  const dir = fs.mkdtempSync(path.join(root, 'case-'));
  const file = path.join(dir, 'translation', 'ui-state.json');
  return { dir, file, store: new TranslationGuideStateStore(file) };
}
const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  vi.restoreAllMocks();
});

async function bridgeFixture() {
  const disk = fixture();
  const handlers = new Map<string, (event: TranslationSender, payload: unknown) => unknown>();
  const nonce = 'a'.repeat(32),
    send = vi.fn();
  const sender = {
    executeJavaScriptInIsolatedWorld: vi.fn(async () => nonce),
  } as unknown as WebContents;
  let generation = 1;
  let frame = { send } as unknown as WebFrameMain;
  const port = {
    observeUserDocument: (tabId: string): UserDocumentBinding | null => {
      if (tabId !== 'user') return null;
      const frozen = generation,
        capturedFrame = frame;
      return {
        identity: {
          tabId,
          webContentsId: 1,
          generation: frozen,
          navigationSerial: frozen,
          loadSerial: frozen,
        },
        webContents: sender,
        mainFrame: capturedFrame,
        signal: new AbortController().signal,
        isCurrent: () => frozen === generation && capturedFrame === frame,
        release() {},
      };
    },
  };
  const leases = new DocumentLeases(port),
    bootstrap = new DocumentBootstrap(port, leases),
    runtime = new TranslationTextRuntime(leases);
  const guide = {
    read: vi.fn(() => disk.store.read()),
    dismiss: vi.fn(() => disk.store.dismiss()),
  };
  const bridge = new TranslationContentBridge(
    {
      handle: (name, fn) => handlers.set(name, fn),
      removeHandler: (name) => {
        handlers.delete(name);
      },
    },
    port,
    bootstrap,
    leases,
    runtime,
    undefined,
    undefined,
    guide,
  );
  const adapter = { translate: vi.fn(async () => [{ id: 'p1', text: 'translated' }]) };
  const event = () => ({ sender, senderFrame: frame });
  const activate = async () => {
    const before = send.mock.calls.length;
    const pending = bridge.activate('user', adapter);
    await vi.waitFor(() =>
      expect(send.mock.calls.slice(before).some((entry) => entry[1]?.type === 'grant')).toBe(true),
    );
    const packet = send.mock.calls
      .slice(before)
      .findLast((entry) => entry[1]?.type === 'grant')![1] as { leaseId: string; nonce: string };
    const auth = { leaseId: packet.leaseId, nonce: packet.nonce };
    expect(handlers.get(channels.ready)!(event(), auth)).toBe(true);
    expect(await pending).toBe(true);
    return auth;
  };
  const dispose = () => {
    bridge.dispose();
    bootstrap.dispose();
    runtime.dispose();
    leases.dispose();
  };
  disposers.push(dispose);
  const auth = await activate();
  return {
    ...disk,
    handlers,
    guide,
    bridge,
    adapter,
    event,
    auth,
    activate,
    navigate: () => {
      generation++;
      frame = { send } as unknown as WebFrameMain;
    },
    dispose,
  };
}

describe('独立引导持久化反例', () => {
  it.each([
    'null',
    '[]',
    'true',
    '{"version":"1","floatGuideDismissed":true}',
    '{"version":1,"floatGuideDismissed":1}',
    '{"version":1,"floatGuideDismissed":true,"__proto__":{}}',
  ])('闭合模式拒绝并保留原字节 %#', (bytes) => {
    const f = fixture();
    fs.mkdirSync(path.dirname(f.file));
    fs.writeFileSync(f.file, bytes);
    for (const operation of ['read', 'dismiss'] as const)
      expect(() => f.store[operation]()).toThrow('翻译引导状态不可用');
    expect(fs.readFileSync(f.file, 'utf8')).toBe(bytes);
    expect(fs.readdirSync(path.dirname(f.file))).toEqual(['ui-state.json']);
  });
  it('不存在的状态只返回false，不创建目录或其他文件', () => {
    const f = fixture();
    const mkdir = vi.spyOn(fs, 'mkdirSync'),
      write = vi.spyOn(fs, 'writeFileSync');
    expect(f.store.read()).toBe(false);
    expect(mkdir).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
  it('读取失败关闭已开句柄，错误不泄露外部正文', () => {
    const f = fixture();
    f.store.dismiss();
    const close = vi.spyOn(fs, 'closeSync');
    vi.spyOn(fs, 'readSync').mockImplementationOnce(() => {
      throw Error('private sentinel');
    });
    expect(() => f.store.read()).toThrow(/^翻译引导状态不可用$/);
    expect(close).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(f.file, 'utf8')).toBe(BYTES);
  });
  it('写入中途失败保留临时原件而不发布损坏目标', () => {
    const f = fixture();
    const original = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((fd) => {
      original(fd, '{');
      throw Error('private IO sentinel');
    });
    expect(() => f.store.dismiss()).toThrow(/^翻译引导状态不可用$/);
    expect(fs.existsSync(f.file)).toBe(false);
    const files = fs.readdirSync(path.dirname(f.file));
    expect(files).toHaveLength(1);
    expect(fs.readFileSync(path.join(path.dirname(f.file), files[0]), 'utf8')).toBe('{');
  });
  it('目标目录及祖先junction均不被当作状态文件', () => {
    const f = fixture();
    fs.mkdirSync(f.file, { recursive: true });
    expect(() => f.store.dismiss()).toThrow();
    const linked = fixture(),
      outside = path.join(linked.dir, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.dirname(linked.file), 'junction');
    expect(() => linked.store.dismiss()).toThrow();
    expect(fs.readdirSync(outside)).toEqual([]);
  });
  it('目标硬链接不是可更新的自有状态', () => {
    const f = fixture();
    fs.mkdirSync(path.dirname(f.file));
    const other = path.join(f.dir, 'other.json');
    fs.writeFileSync(other, BYTES);
    fs.linkSync(other, f.file);
    expect(() => f.store.dismiss()).toThrow();
    expect(fs.readFileSync(other, 'utf8')).toBe(BYTES);
  });
  it('已提交true重复关闭不改写文件身份或字节', () => {
    const f = fixture();
    f.store.dismiss();
    const before = fs.statSync(f.file);
    const write = vi.spyOn(fs, 'writeFileSync'),
      rename = vi.spyOn(fs, 'renameSync');
    expect(f.store.dismiss()).toBe(true);
    expect(write).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
    expect(fs.statSync(f.file).ino).toBe(before.ino);
  });
  it('GS-R1：检查后提交前出现的损坏目标不得被覆盖', () => {
    const f = fixture();
    const rename = fs.renameSync;
    const link = fs.linkSync;
    let appeared = false;
    const addConcurrentTarget = () => {
      if (appeared) return;
      appeared = true;
      fs.writeFileSync(f.file, 'concurrent-corrupt-sentinel');
    };
    vi.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
      addConcurrentTarget();
      rename(from, to);
    });
    vi.spyOn(fs, 'linkSync').mockImplementationOnce((from, to) => {
      addConcurrentTarget();
      link(from, to);
    });
    expect(() => f.store.dismiss()).toThrow(/^翻译引导状态不可用$/);
    expect(fs.readFileSync(f.file, 'utf8')).toBe('concurrent-corrupt-sentinel');
  });
  it('发布后临时名字清理失败保留两个名字并拒绝后续读写成功', () => {
    const f = fixture();
    vi.spyOn(fs, 'unlinkSync').mockImplementationOnce(() => {
      throw Error('private unlink sentinel');
    });
    expect(() => f.store.dismiss()).toThrow(/^翻译引导状态不可用$/);
    const names = fs.readdirSync(path.dirname(f.file));
    expect(names).toHaveLength(2);
    const temporary = names.find((name) => name.startsWith('ui-state.json.tmp-'))!;
    const tempFile = path.join(path.dirname(f.file), temporary);
    expect(fs.statSync(f.file).ino).toBe(fs.statSync(tempFile).ino);
    expect(fs.statSync(f.file).nlink).toBe(2);
    expect(() => f.store.read()).toThrow();
    expect(() => new TranslationGuideStateStore(f.file).dismiss()).toThrow();
    expect(fs.readFileSync(f.file, 'utf8')).toBe(BYTES);
    expect(fs.readdirSync(path.dirname(f.file))).toEqual(names);
  });
  it('真实三个Node子进程验证缺省、原子关闭与重开', () => {
    const f = fixture();
    const moduleUrl = new URL('../../src/main/translation/guide-state-store.ts', import.meta.url)
      .href;
    const pids = new Set<number>();
    const children: { operation: string; pid: number; status: number | null; result: boolean }[] =
      [];
    for (const operation of ['read', 'dismiss', 'read'] as const) {
      const child = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { TranslationGuideStateStore } from ${JSON.stringify(moduleUrl)}; const state = new TranslationGuideStateStore(process.argv[1]); process.stdout.write(JSON.stringify({pid:process.pid,result:state.${operation}()}));`,
          f.file,
        ],
        { encoding: 'utf8', timeout: 10000 },
      );
      expect(child.status, child.stderr).toBe(0);
      const reply: { pid: number; result: boolean } = JSON.parse(child.stdout);
      children.push({ operation, ...reply, status: child.status });
      expect(reply.result).toBe(pids.size > 0);
      pids.add(reply.pid);
    }
    expect(pids.size).toBe(3);
    expect(fs.readFileSync(f.file, 'utf8')).toBe(BYTES);
    fs.writeFileSync(
      path.join(f.dir, 'child-processes.json'),
      JSON.stringify(children, null, 2) + '\n',
    );
  });
});

describe('独立引导意图与生命周期', () => {
  it('真实X只消费一次；旧实例与合成事件零写入', () => {
    const state = createClientGuideState();
    let current = true;
    const event = {},
      write = vi.fn(async () => true);
    const actions = createClientPanelActions(
      { isActive: () => current },
      (value) => value === event,
      {
        query: async () => false,
        set: async () => false,
        dismissGuide: () => state.dismiss(write, () => current),
      },
    );
    expect(actions.dismissGuide({})).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(actions.dismissGuide(event)).toBe(true);
    expect(actions.dismissGuide(event)).toBe(false);
    current = false;
    expect(actions.dismissGuide({})).toBe(false);
    expect(write).toHaveBeenCalledTimes(1);
    expect(state.read()).toBe(true);
  });
  it('旧加载晚到true不能污染已退役实例，当前true不被旧false抹去', async () => {
    const state = createClientGuideState();
    let done!: (value: boolean) => void;
    let current = true;
    const pending = state.load(
      () =>
        new Promise<boolean>((resolve) => {
          done = resolve;
        }),
      () => current,
    );
    current = false;
    done(true);
    expect(await pending).toBe(false);
    expect(state.read()).toBe(false);
    current = true;
    const late = state.load(
      () =>
        new Promise<boolean>((resolve) => {
          done = resolve;
        }),
      () => current,
    );
    state.dismiss(
      async () => false,
      () => current,
    );
    done(false);
    expect(await late).toBe(true);
    expect(state.read()).toBe(true);
  });
  it('存储错误不阻断原关闭，跨文档仅从真实持久状态恢复', async () => {
    const f = fixture();
    const first = createClientGuideState();
    expect(
      await first.load(
        async () => f.store.read(),
        () => true,
      ),
    ).toBe(true);
    expect(
      first.dismiss(
        async () => f.store.dismiss(),
        () => true,
      ),
    ).toBe(true);
    const next = createClientGuideState();
    expect(
      await next.load(
        async () => new TranslationGuideStateStore(f.file).read(),
        () => true,
      ),
    ).toBe(true);
    expect(next.read()).toBe(true);
    const broken = createClientGuideState();
    expect(
      await broken.load(
        async () => {
          throw Error('private');
        },
        () => true,
      ),
    ).toBe(true);
    expect(
      broken.dismiss(
        async () => {
          throw Error('private');
        },
        () => true,
      ),
    ).toBe(true);
    await Promise.resolve();
    expect(broken.read()).toBe(true);
  });
});

describe('独立引导主通道与preload', () => {
  it.each(['readGuide', 'dismissGuide'] as const)(
    '%s 拒绝所有非闭合授权且getter零执行/磁盘零调用',
    async (operation) => {
      const f = await bridgeFixture(),
        call = f.handlers.get(channels[operation])!;
      const getter = vi.fn(() => f.auth.nonce);
      const invalid: unknown[] = [
        null,
        [],
        { ...f.auth, key: 'private' },
        { ...f.auth, nonce: 'b'.repeat(32) },
        Object.create(f.auth),
        Object.defineProperty({ nonce: f.auth.nonce }, 'leaseId', {
          value: f.auth.leaseId,
          enumerable: false,
        }),
        { ...f.auth, [Symbol('extra')]: true },
      ];
      for (const field of ['leaseId', 'nonce'] as const)
        invalid.push(
          Object.defineProperty({ ...f.auth }, field, { enumerable: true, get: getter }),
        );
      for (const payload of invalid) expect(call(f.event(), payload)).toBe(false);
      expect(call({ ...f.event(), senderFrame: {} as WebFrameMain }, f.auth)).toBe(false);
      expect(call({ ...f.event(), sender: {} as WebContents }, f.auth)).toBe(false);
      expect(getter).not.toHaveBeenCalled();
      expect(f.guide.read).not.toHaveBeenCalled();
      expect(f.guide.dismiss).not.toHaveBeenCalled();
      expect(fs.existsSync(path.dirname(f.file))).toBe(false);
    },
  );
  it('换文档后旧nonce/lease无IO，新文档从真实存储读取关闭状态', async () => {
    const f = await bridgeFixture();
    expect(f.handlers.get(channels.dismissGuide)!(f.event(), f.auth)).toBe(true);
    const oldEvent = f.event(),
      oldAuth = f.auth;
    f.navigate();
    const nextAuth = await f.activate();
    f.guide.read.mockClear();
    f.guide.dismiss.mockClear();
    for (const name of [channels.readGuide, channels.dismissGuide]) {
      expect(f.handlers.get(name)!(oldEvent, oldAuth)).toBe(false);
      expect(f.handlers.get(name)!(f.event(), oldAuth)).toBe(false);
    }
    expect(f.guide.read).not.toHaveBeenCalled();
    expect(f.guide.dismiss).not.toHaveBeenCalled();
    expect(f.handlers.get(channels.readGuide)!(f.event(), nextAuth)).toBe(true);
    expect(f.guide.read).toHaveBeenCalledTimes(1);
  });
  it('损坏引导文件不阻断真实runtime调用，不覆盖原件', async () => {
    const f = await bridgeFixture();
    fs.mkdirSync(path.dirname(f.file));
    fs.writeFileSync(f.file, 'private-corrupt-sentinel');
    expect(f.handlers.get(channels.readGuide)!(f.event(), f.auth)).toBe(false);
    expect(f.handlers.get(channels.dismissGuide)!(f.event(), f.auth)).toBe(false);
    expect(
      await f.handlers.get(channels.translate)!(f.event(), {
        ...f.auth,
        requestId: 'r1',
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        paragraphs: [{ id: 'p1', text: 'synthetic' }],
      }),
    ).toEqual({ ok: true, translations: [{ id: 'p1', text: 'translated' }] });
    expect(fs.readFileSync(f.file, 'utf8')).toBe('private-corrupt-sentinel');
  });
  it.each(['readGuide', 'dismissGuide'] as const)(
    '旧preload %s 晚回执及旧授权不能借新世代成功',
    async (operation) => {
      const nonce = 'a'.repeat(32),
        auth = { leaseId: 'old', nonce };
      const documentObject = {};
      const invoke = vi.fn(async (name: string, input: unknown): Promise<unknown> => {
        void name;
        void input;
        return true;
      });
      const controller = createTranslationPreloadController({
        mainFrame: true,
        getDocument: () => documentObject,
        readNonce: async () => nonce,
        invoke,
      });
      disposers.push(controller.dispose);
      await controller.onAuthorization({ type: 'grant', ...auth });
      invoke.mockClear();
      let resolve!: (value: boolean) => void;
      invoke.mockImplementationOnce(
        () =>
          new Promise<boolean>((done) => {
            resolve = done;
          }),
      );
      const pending = controller.api[operation](auth);
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
      expect(invoke).toHaveBeenLastCalledWith(channels[operation], auth);
      await controller.onAuthorization({ type: 'grant', leaseId: 'new', nonce });
      resolve(true);
      expect(await pending).toBe(false);
      invoke.mockClear();
      expect(await controller.api[operation](auth)).toBe(false);
      expect(invoke).not.toHaveBeenCalled();
    },
  );
  it('子frame无法通过preload获得引导读写能力', async () => {
    const nonce = 'a'.repeat(32),
      invoke = vi.fn(async () => true);
    const controller = createTranslationPreloadController({
      mainFrame: false,
      getDocument: () => ({}),
      readNonce: async () => nonce,
      invoke,
    });
    disposers.push(controller.dispose);
    const auth = { leaseId: 'child', nonce };
    await controller.onAuthorization({ type: 'grant', ...auth });
    expect(await controller.api.readGuide(auth)).toBe(false);
    expect(await controller.api.dismissGuide(auth)).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });
});
