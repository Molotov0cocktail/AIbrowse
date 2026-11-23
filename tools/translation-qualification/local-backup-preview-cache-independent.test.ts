import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { patchGlossaryFileUi } from '../../src/main/translation/ui-glossary-file-patch';
import { patchLocalBackupUi } from '../../src/main/translation/ui-local-backup-patch';

const original = fs.readFileSync(
  path.join(
    process.env.LOCALAPPDATA!,
    'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/options.js',
  ),
  'utf8',
);
const source = patchLocalBackupUi(patchGlossaryFileUi(original), original);
const parsed = ts.createSourceFile('options.js', source, 99, true, ts.ScriptKind.JS);
let body = '';
const visit = (node: ts.Node) => {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'mBe') {
    if (body) throw Error('原函数不唯一');
    body = node.getText(parsed);
  }
  ts.forEachChild(node, visit);
};
visit(parsed);

type Row = { historyId: string; createdAt: string; preview?: { targetLanguage: string } };
type Slot = { value?: unknown; deps?: unknown[]; cleanup?: () => unknown };
function deferred(action: string, historyId?: string) {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { action, historyId, promise, resolve };
}
const settle = async () => {
  for (let index = 0; index < 8; index++) await Promise.resolve();
};
const entry = (id: string): Row => ({ historyId: id, createdAt: '2026-11-08T00:00:00.000Z' });

function mounted() {
  const slots: Slot[] = [],
    effects: Array<() => unknown> = [];
  const requests: Array<ReturnType<typeof deferred>> = [];
  const error = vi.fn();
  const persistentSetter = vi.fn(() => {
    throw Error('不得持久化');
  });
  let cursor = 0,
    config = {};
  const ask = (action: string, historyId?: string) => {
    const request = deferred(action, historyId);
    requests.push(request);
    return request.promise;
  };
  const state = (initial: unknown) => {
    const index = cursor++;
    const slot = (slots[index] ??= { value: typeof initial === 'function' ? initial() : initial });
    return [
      slot.value,
      (next: unknown) => {
        slot.value = typeof next === 'function' ? next(slot.value) : next;
      },
    ];
  };
  const same = (old: Slot | undefined, deps: unknown[]) =>
    old?.deps?.length === deps.length && old.deps.every((value, at) => value === deps[at]);
  const memo = (value: unknown, deps: unknown[]) => {
    const index = cursor++;
    if (same(slots[index], deps)) return slots[index]!.value;
    slots[index] = { value, deps };
    return value;
  };
  const effect = (callback: () => unknown, deps: unknown[]) => {
    const index = cursor++,
      old = slots[index];
    if (same(old, deps)) return;
    const slot: Slot = { deps };
    slots[index] = slot;
    effects.push(() => {
      old?.cleanup?.();
      const cleanup = callback();
      if (typeof cleanup === 'function') slot.cleanup = cleanup as () => unknown;
    });
  };
  const callback = vm.runInNewContext('(' + body + ')', {
    U: state,
    Me: memo,
    me: (value: unknown) => state(() => ({ current: value }))[0],
    $: effect,
    K: () => ({ t: (value: string) => value }),
    c: (tag: unknown, props: unknown) => ({ tag, props }),
    __aibrowseLocalNotice: 'notice',
    __aibrowseLocalRecent: 'recent',
    N_: 'terms',
    pBe: 'history-list',
    __aibrowseLocal: {
      history: () => ask('history'),
      call: (input: { action: string; historyId?: string }) => ask(input.action, input.historyId),
      run: persistentSetter,
    },
    St: error,
    Et: persistentSetter,
    Vy: () => '合成时间',
  }) as (props: unknown) => unknown;
  const render = (replaceConfig = false) => {
    if (replaceConfig) config = {};
    cursor = 0;
    const tree = callback({ settings: config, setSettings: persistentSetter });
    for (const work of effects.splice(0)) work();
    return tree;
  };
  const findToggle = (tree: unknown): ((id: string) => Promise<void>) | undefined => {
    if (!tree || typeof tree !== 'object') return;
    const value = tree as {
      tag?: unknown;
      props?: { onToggleDetail?: (id: string) => Promise<void> };
    };
    if (value.tag === 'history-list') return value.props?.onToggleDetail;
    for (const child of Object.values(tree)) {
      const result = findToggle(child);
      if (result) return result;
    }
    return;
  };
  const load = (ids: string[]) => {
    const offset = requests.length;
    render(true);
    expect(requests.slice(offset).map((item) => item.action)).toEqual(['history', 'current']);
    return () => {
      requests[offset]!.resolve(ids.map(entry));
      requests[offset + 1]!.resolve({ settings: { targetLanguage: 'en' } });
    };
  };
  const toggle = (id: string) => {
    const fn = findToggle(render());
    if (!fn) throw Error('未找到原历史详情回调');
    return fn(id);
  };
  const preview = async (id: string) => {
    const offset = requests.length;
    const pending = toggle(id);
    expect(requests[offset]?.action).toBe('previewHistory');
    requests[offset]!.resolve({ settings: { targetLanguage: id } });
    await pending;
  };
  const cache = () => {
    const values = slots.map((slot) => (slot.value as { current?: unknown } | undefined)?.current);
    const value = values.find((item) => Object.prototype.toString.call(item) === '[object Map]');
    if (!value) throw Error('私有详情缓存不存在');
    return value as Map<string, unknown>;
  };
  return {
    requests,
    error,
    persistentSetter,
    load,
    toggle,
    preview,
    cache,
    rows: () => slots[0]!.value as Row[],
    open: () => slots[1]!.value as Record<string, boolean>,
    dispose: () => {
      for (const slot of slots) slot.cleanup?.();
    },
  };
}

it('最新列表刷新保留不变ID安全详情，淘汰缺失ID且不发生保存', async () => {
  const f = mounted();
  f.load(['a', 'b'])();
  await settle();
  await f.preview('a');
  await f.preview('b');
  f.load(['a'])();
  await settle();
  expect(f.rows()).toEqual([{ ...entry('a'), preview: { targetLanguage: 'a' } }]);
  expect([...f.cache().keys()]).toEqual(['a']);
  expect(f.open().a).toBe(true);
  expect(f.persistentSetter).not.toHaveBeenCalled();
});

it('旧列表迟到不能淘汰最新列表中的详情', async () => {
  const f = mounted();
  f.load(['a'])();
  await settle();
  await f.preview('a');
  const old = f.load(['b']);
  const latest = f.load(['a']);
  latest();
  await settle();
  old();
  await settle();
  expect(f.rows()[0]?.preview).toEqual({ targetLanguage: 'a' });
  expect([...f.cache().keys()]).toEqual(['a']);
});

it('卸载后晚详情不能回填私有缓存或视图', async () => {
  const f = mounted();
  f.load(['a'])();
  await settle();
  const pending = f.toggle('a');
  const request = f.requests.at(-1)!;
  f.dispose();
  request.resolve({ settings: { targetLanguage: 'a' } });
  await pending;
  expect(f.rows()[0]?.preview).toBeUndefined();
  expect(f.cache().size).toBe(0);
  expect(f.open().a).toBeUndefined();
  expect(f.error).not.toHaveBeenCalled();
});

it('LB-U8：被最新列表淘汰的晚详情不能重入缓存并逐出仍展开项', async () => {
  const f = mounted();
  const stable = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];
  f.load([...stable, 'j'])();
  await settle();
  for (const id of stable) await f.preview(id);
  const retired = f.toggle('j');
  const retiredRequest = f.requests.at(-1)!;
  f.load(['k', ...stable])();
  await settle();
  await f.preview('k');
  expect(f.cache().size).toBe(10);
  retiredRequest.resolve({ settings: { targetLanguage: 'j' } });
  await retired;
  f.load(['k', ...stable])();
  await settle();
  expect(f.open().a).toBe(true);
  expect(f.rows().find((item) => item.historyId === 'a')?.preview).toEqual({ targetLanguage: 'a' });
  expect(f.cache().has('j')).toBe(false);
  expect(f.cache().size).toBe(10);
  expect(f.persistentSetter).not.toHaveBeenCalled();
});
