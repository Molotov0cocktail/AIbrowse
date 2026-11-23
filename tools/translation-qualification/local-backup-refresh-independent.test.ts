import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { TranslationAtomicStateStore } from '../../src/main/translation/atomic-state-store';
import { createAtomicClientStores } from '../../src/main/translation/atomic-client-stores';
import { LocalBackupService } from '../../src/main/translation/local-backup-service';
import { createTranslationUiFacade } from '../../src/main/translation/ui-facade';
import { createLocalBackupUi } from '../../src/main/translation/ui-local-backup';
import { patchGlossaryFileUi } from '../../src/main/translation/ui-glossary-file-patch';
import { patchLocalBackupUi } from '../../src/main/translation/ui-local-backup-patch';
import type { TranslationClientSettings } from '../../src/main/translation/client-settings';

const initial: TranslationClientSettings = {
  service: 'google',
  sourceLanguage: 'auto',
  targetLanguage: 'zh-CN',
  interfaceLanguage: 'zh-CN',
  translationMode: 'dual',
  translationPosition: 'after',
  translationTheme: 'none',
  pcFloatBall: { enable: true },
};
const roots: string[] = [];
const services: LocalBackupService[] = [];
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const original = fs.readFileSync(
  path.join(
    process.env.LOCALAPPDATA!,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/options.js',
  ),
  'utf8',
);
const patched = patchLocalBackupUi(patchGlossaryFileUi(original), original);
const parsed = ts.createSourceFile('options.js', patched, 99, true, ts.ScriptKind.JS);
const names = ['ow', 'aw', 'Roe', 'ui', 'QRe', '$oe', 'LRe', 'Fm', 'gBe', 'mBe'];
const bodies = new Map<string, string>();
const visit = (node: ts.Node) => {
  if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) {
    if (bodies.has(node.name.text)) throw Error('原函数不唯一');
    bodies.set(node.name.text, node.getText(parsed));
  }
  ts.forEachChild(node, visit);
};
visit(parsed);
if (bodies.size !== names.length) throw Error('缺少固定原函数');

type HookSlot = { value?: unknown; deps?: unknown[]; cleanup?: () => unknown };
class Hooks {
  slots: HookSlot[] = [];
  cursor = 0;
  pending: Array<() => unknown> = [];
  state(initialValue: unknown) {
    const index = this.cursor++;
    const slot = (this.slots[index] ??= {
      value: typeof initialValue === 'function' ? initialValue() : initialValue,
    });
    return [
      slot.value,
      (next: unknown) => {
        slot.value = typeof next === 'function' ? next(slot.value) : next;
      },
    ];
  }
  memo(value: unknown, deps: unknown[]) {
    const index = this.cursor++;
    const slot = this.slots[index];
    if (slot?.deps?.length === deps.length && slot.deps.every((item, at) => item === deps[at]))
      return slot.value;
    this.slots[index] = { value, deps };
    return value;
  }
  effect(callback: () => unknown, deps: unknown[]) {
    const index = this.cursor++;
    const previous = this.slots[index];
    if (
      previous?.deps?.length === deps.length &&
      previous.deps.every((item, at) => item === deps[at])
    )
      return;
    const slot: HookSlot = { deps };
    this.slots[index] = slot;
    this.pending.push(() => {
      previous?.cleanup?.();
      const cleanup = callback();
      if (typeof cleanup === 'function') slot.cleanup = cleanup as () => unknown;
    });
  }
  dispose() {
    this.slots.forEach((slot) => slot.cleanup?.());
  }
}
type Node = { tag: unknown; props: Record<string, unknown> };
type Runtime = {
  ui(): unknown[];
  gBe(props: unknown): Node;
  mBe(props: unknown): Node;
  oe(previous: unknown, next: unknown, options: unknown, setter: unknown): Promise<unknown>;
  ow(key: string, initial: unknown, area: string): unknown[];
};
function runtime(
  facade: ReturnType<typeof createTranslationUiFacade>,
  overrides: Record<string, unknown> = {},
) {
  let active = new Hooks();
  const language = vi.fn(async () => {});
  const helper = createLocalBackupUi(
    (message) => facade.browser.runtime.sendMessage(message),
    async () => 'remoteOverrideLocal',
  );
  const read = async () => {
    const reply = await facade.browser.runtime.sendMessage({
      payload: { method: 'getUserConfig' },
    });
    return (reply as { data: unknown }).data;
  };
  const globals = {
    U: (value: unknown) => active.state(value),
    Me: (value: unknown, deps: unknown[]) => active.memo(value, deps),
    $: (callback: () => unknown, deps: unknown[]) => active.effect(callback, deps),
    me: (value: unknown) => active.state(() => ({ current: value }))[0],
    browser: facade.browser,
    zP: {
      get: (key: string) => facade.browser.storage.local.get(key),
      set: (key: string, value: unknown) =>
        facade.browser.storage.local.set({ [key]: clone(value) }),
    },
    Qoe: () => {},
    $j: () => {},
    KRe: () => {},
    sa: () => {},
    H4: (before: object, after: object) => ({ ...before, ...after }),
    K: () => ({ t: (text: string) => text, setLang: language }),
    Et: read,
    Tt: read,
    c: (tag: unknown, props: Record<string, unknown>) => ({ tag, props }),
    Te: 'fragment',
    ZC: 'import',
    JC: 'export',
    pBe: 'settings-history',
    N_: 'terms-history',
    __aibrowseLocalNotice: 'notice',
    __aibrowseLocalRecent: 'recent',
    __aibrowseLocal: helper,
    Lt: () => {},
    St: () => {},
    confirm: () => true,
    Vy: () => '合成时间',
    ...overrides,
  };
  const functions = vm.runInNewContext(
    [...bodies.values()].join('\n') +
      '\nconst WRe=Roe("fullLocalUserConfig",null);({ui,gBe,mBe,oe:$oe,ow})',
    globals,
  ) as Runtime;
  return {
    functions,
    language,
    render<T>(hooks: Hooks, work: () => T): T {
      active = hooks;
      hooks.cursor = 0;
      const tree = work();
      for (const effect of hooks.pending.splice(0)) effect();
      return tree;
    },
  };
}
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aibrowse-backup-refresh-independent-'));
  roots.push(root);
  const atomic = new TranslationAtomicStateStore(root, initial);
  const stores = createAtomicClientStores(atomic, () => {});
  const input = path.join(root, 'input.json');
  fs.writeFileSync(input, JSON.stringify({ ...initial, targetLanguage: 'ja' }));
  const context = { key: {}, isCurrent: () => true };
  const service = new LocalBackupService({
    atomic,
    initialSettings: initial,
    chooseImport: async () => input,
    chooseExport: async () => null,
  });
  services.push(service);
  const save = vi.fn(async (revision: number, values: TranslationClientSettings) =>
    stores.settings.save(revision, values),
  );
  const facade = createTranslationUiFacade({
    kind: 'options',
    read: async () => ({
      settings: stores.settings.read(),
      target: { id: 1, url: 'https://example.test', title: '合成' },
    }),
    save,
    command: async () => true,
    hasGesture: () => true,
    report: () => {},
    localBackup: (request) => service.handle(clone(request), context),
  });
  return { root, atomic, stores, service, context, facade, save };
}
async function initialized(f: ReturnType<typeof fixture>) {
  const r = runtime(f.facade),
    hooks = new Hooks();
  r.render(hooks, () => r.functions.ui());
  await vi.waitFor(() =>
    expect(hooks.slots[2]?.value).toMatchObject({
      targetLanguage: f.stores.settings.read().values.targetLanguage,
    }),
  );
  const tuple = r.render(hooks, () => r.functions.ui());
  return { r, hooks, tuple };
}
function find(tree: unknown, tag: string): Node | undefined {
  if (!tree || typeof tree !== 'object') return;
  if ('tag' in tree && tree.tag === tag) return tree as Node;
  for (const value of Object.values(tree)) {
    const result = find(value, tag);
    if (result) return result;
  }
  return;
}
afterEach(() => {
  services.splice(0).forEach((service) => service.dispose());
  for (const root of roots.splice(0)) {
    const resolved = fs.realpathSync(root);
    if (
      path.dirname(resolved) !== fs.realpathSync(os.tmpdir()) ||
      !path.basename(resolved).startsWith('aibrowse-backup-refresh-independent-')
    )
      throw Error('独审清理路径越界');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

it('原gBe→真实service提交→原WRe/ow只读同步，刷新零再次持久化', async () => {
  const f = fixture(),
    { r, hooks, tuple } = await initialized(f);
  const before = f.atomic.readPair();
  const persistentSetter = vi.fn((next: unknown) =>
    r.functions.oe(tuple[0], next, { replace: true }, tuple[1]),
  );
  const component = new Hooks();
  const tree = r.render(component, () =>
    r.functions.gBe({ settings: tuple[0], setSettings: persistentSetter, showTermsCheckbox: true }),
  );
  const buttons = (tree.props.children as Node[]).at(-1)!.props.children as Node[];
  await (buttons[0]!.props.onClick as (event: unknown) => Promise<unknown>)({
    preventDefault() {},
    isTrusted: true,
  });
  expect(persistentSetter).not.toHaveBeenCalled();
  expect(f.save).not.toHaveBeenCalled();
  expect(f.atomic.readPair().generation).toBe(before.generation + 1);
  expect(f.atomic.readPair().settingsRevision).toBe(before.settingsRevision + 1);
  expect(r.render(hooks, () => r.functions.ui())[0]).toMatchObject({ targetLanguage: 'ja' });
  expect(r.language).not.toHaveBeenCalled();
  hooks.dispose();
  component.dispose();
});

it('原$oe/QRe/WRe/ow持久化setter正控确实写一次，不能用空setter证明修复', async () => {
  const f = fixture(),
    { r, hooks, tuple } = await initialized(f);
  const before = f.atomic.readPair();
  const current = tuple[0] as Record<string, unknown>;
  const result = await r.functions.oe(
    current,
    { ...current, targetLanguage: 'fr' },
    { replace: true },
    tuple[1],
  );
  expect(result).toMatchObject({ targetLanguage: 'fr' });
  expect(f.save).toHaveBeenCalledTimes(1);
  expect(f.atomic.readPair().generation).toBe(before.generation + 1);
  expect(f.atomic.readPair().settings.values.targetLanguage).toBe('fr');
  hooks.dispose();
});

it('原mBe历史恢复只推进一次，原WRe读回更新不走QRe保存', async () => {
  const f = fixture();
  f.atomic.commit({ ...f.atomic.beginOperation(), settings: { ...initial, targetLanguage: 'ja' } });
  const { r, hooks, tuple } = await initialized(f),
    component = new Hooks();
  const persistentSetter = vi.fn((next: unknown) =>
    r.functions.oe(tuple[0], next, { replace: true }, tuple[1]),
  );
  const props = { settings: tuple[0], setSettings: persistentSetter };
  r.render(component, () => r.functions.mBe(props));
  await vi.waitFor(() => expect(component.slots[0]?.value).toHaveLength(1));
  const tree = r.render(component, () => r.functions.mBe(props));
  const list = find(tree, 'settings-history')!;
  const before = f.atomic.readPair();
  await (list.props.onImport as (item: unknown) => Promise<unknown>)(
    (list.props.history as unknown[])[0],
  );
  expect(persistentSetter).not.toHaveBeenCalled();
  expect(f.save).not.toHaveBeenCalled();
  expect(f.atomic.readPair().generation).toBe(before.generation + 1);
  expect(r.render(hooks, () => r.functions.ui())[0]).toMatchObject({ targetLanguage: 'zh-CN' });
  hooks.dispose();
  component.dispose();
});

it('确认既有operation仅发只读原WRe更新，不新增generation或save', async () => {
  const f = fixture(),
    { r, hooks } = await initialized(f);
  const plan = await f.service.handle({ action: 'prepareImport', includeTerms: false }, f.context);
  if (plan.status !== 'prepared') throw Error('缺少计划');
  const committed = await f.service.handle(
    { action: 'commit', planId: plan.planId, choice: 'remoteOverrideLocal' },
    f.context,
  );
  if (committed.status !== 'committed') throw Error('未提交');
  const before = f.atomic.readPair();
  expect(r.render(hooks, () => r.functions.ui())[0]).toMatchObject({ targetLanguage: 'zh-CN' });
  const reply = await f.facade.browser.runtime.sendMessage({
    payload: {
      method: 'localBackup',
      data: { action: 'operationStatus', operationId: committed.operationId },
    },
  });
  expect(reply).toMatchObject({ ok: true, data: { outcome: 'committed' } });
  expect(r.render(hooks, () => r.functions.ui())[0]).toMatchObject({ targetLanguage: 'ja' });
  expect(f.atomic.readPair()).toEqual(before);
  expect(f.save).not.toHaveBeenCalled();
  hooks.dispose();
});

it('原ow订阅只消费指定local键并卸载移除，不触发持久化', async () => {
  const f = fixture();
  const listeners = new Set<(changes: unknown, area: string) => void>();
  const writes = vi.fn();
  const r = runtime(f.facade, {
    zP: { get: async () => ({ fullLocalUserConfig: initial }), set: writes },
    browser: {
      storage: {
        onChanged: {
          addListener: (fn: (changes: unknown, area: string) => void) => listeners.add(fn),
          removeListener: (fn: (changes: unknown, area: string) => void) => listeners.delete(fn),
        },
      },
    },
  });
  const hooks = new Hooks();
  r.render(hooks, () => r.functions.ui());
  await Promise.resolve();
  await Promise.resolve();
  const callback = [...listeners][0]!;
  for (const [changes, area] of [
    [{ fullLocalUserConfig: { newValue: { ...initial, targetLanguage: 'ja' } } }, 'sync'],
    [{ localConfig: { newValue: { ...initial, targetLanguage: 'ja' } } }, 'local'],
    [{ fullLocalUserConfig: { newValue: [] } }, 'local'],
    [{ fullLocalUserConfig: { newValue: 'PRIVATE_SENTINEL' } }, 'local'],
  ] as const)
    callback(changes, area);
  expect(hooks.slots[2]?.value).toEqual(initial);
  callback({ fullLocalUserConfig: { newValue: { ...initial, targetLanguage: 'ja' } } }, 'local');
  expect(hooks.slots[2]?.value).toMatchObject({ targetLanguage: 'ja' });
  hooks.dispose();
  expect(listeners.size).toBe(0);
  callback({ fullLocalUserConfig: { newValue: initial } }, 'local');
  expect(hooks.slots[2]?.value).toMatchObject({ targetLanguage: 'ja' });
  expect(writes).not.toHaveBeenCalled();
});

it('LB-U5：原ow初始读取迟到不能覆盖已经接收的提交配置', async () => {
  const f = fixture();
  let resolve!: (value: unknown) => void;
  const pending = new Promise<unknown>((done) => {
    resolve = done;
  });
  const listeners = new Set<(changes: unknown, area: string) => void>();
  const r = runtime(f.facade, {
    zP: {
      get: () => pending,
      set: () => {
        throw Error('不应写');
      },
    },
    browser: {
      storage: {
        onChanged: {
          addListener: (fn: (changes: unknown, area: string) => void) => listeners.add(fn),
          removeListener: (fn: (changes: unknown, area: string) => void) => listeners.delete(fn),
        },
      },
    },
  });
  const hooks = new Hooks();
  r.render(hooks, () => r.functions.ui());
  expect(listeners.size).toBe(1);
  for (const listener of listeners)
    listener({ fullLocalUserConfig: { newValue: { ...initial, targetLanguage: 'ja' } } }, 'local');
  expect(hooks.slots[2]?.value).toMatchObject({ targetLanguage: 'ja' });
  resolve({ fullLocalUserConfig: initial });
  await Promise.resolve();
  await Promise.resolve();
  expect(r.render(hooks, () => r.functions.ui())[0]).toMatchObject({ targetLanguage: 'ja' });
  hooks.dispose();
  expect(listeners.size).toBe(0);
});

it('原ow卸载后的初读成功或失败均不得再改state', async () => {
  for (const reject of [false, true]) {
    const f = fixture();
    let finish!: () => void;
    const pending = new Promise<unknown>((resolve, fail) => {
      finish = () =>
        reject ? fail(Error('合成读取失败')) : resolve({ fullLocalUserConfig: initial });
    });
    const r = runtime(f.facade, { zP: { get: () => pending, set: vi.fn() } });
    const hooks = new Hooks();
    r.render(hooks, () => r.functions.ui());
    hooks.dispose();
    const before = hooks.slots.map((slot) => slot.value);
    finish();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(hooks.slots.map((slot) => slot.value)).toEqual(before);
  }
});
