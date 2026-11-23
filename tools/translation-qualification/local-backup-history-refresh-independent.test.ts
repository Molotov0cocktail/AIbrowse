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
const bodies = new Map<string, string>();
const visit = (node: ts.Node) => {
  if (
    ts.isFunctionDeclaration(node) &&
    node.name &&
    ['N_', 'mBe', '__aibrowseLocalRecent'].includes(node.name.text)
  ) {
    if (bodies.has(node.name.text)) throw Error('原函数不唯一');
    bodies.set(node.name.text, node.getText(parsed));
  }
  ts.forEachChild(node, visit);
};
visit(parsed);
function deferred() {
  let resolve!: (value: unknown) => void, reject!: (error: Error) => void;
  const promise = new Promise<unknown>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function mounted(name: 'N_' | 'mBe' | '__aibrowseLocalRecent') {
  const slots: Array<{ value?: unknown; deps?: unknown[]; cleanup?: () => unknown }> = [];
  const effects: Array<() => unknown> = [];
  let cursor = 0;
  const requests: Array<ReturnType<typeof deferred> & { type: string }> = [];
  const listeners = new Set<(changes: unknown, area: string) => void>();
  const error = vi.fn();
  const ask = (type: string) => {
    const value = { ...deferred(), type };
    requests.push(value);
    return value.promise;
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
  const memo = (value: unknown, deps: unknown[]) => {
    const index = cursor++,
      slot = slots[index];
    if (slot?.deps?.length === deps.length && slot.deps.every((value, at) => value === deps[at]))
      return slot.value;
    slots[index] = { value, deps };
    return value;
  };
  const effect = (callback: () => unknown, deps: unknown[]) => {
    const index = cursor++,
      old = slots[index];
    if (old?.deps?.length === deps.length && old.deps.every((value, at) => value === deps[at]))
      return;
    const slot: (typeof slots)[number] = { deps };
    slots[index] = slot;
    effects.push(() => {
      old?.cleanup?.();
      const cleanup = callback();
      if (typeof cleanup === 'function') slot.cleanup = cleanup as () => unknown;
    });
  };
  const callback = vm.runInNewContext('(' + bodies.get(name) + ')', {
    U: state,
    Me: memo,
    me: (value: unknown) => state(() => ({ current: value }))[0],
    $: effect,
    K: () => ({ t: (value: string) => value }),
    c: (tag: unknown, props: unknown) => ({ tag, props }),
    __aibrowseLocalNotice: 'notice',
    __aibrowseLocalRecent: 'recent',
    N_: 'terms',
    pBe: 'settings-list',
    qo: 'modal',
    Tse: {},
    __aibrowseLocal: {
      history: (kind: string) => ask(kind),
      call: (input: { action: string }) => ask(input.action),
      run: () => {
        throw Error('只读刷新不得写');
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
    St: error,
    Vy: () => '合成时间',
    Et: () => {
      throw Error('不应保存');
    },
  }) as (props?: unknown) => unknown;
  const render = (props?: unknown) => {
    cursor = 0;
    const tree = callback(props);
    for (const work of effects.splice(0)) work();
    return tree;
  };
  const emit = (changes: unknown, area = 'local') => {
    for (const listener of listeners) listener(changes, area);
  };
  const dispose = () => {
    for (const slot of slots) slot.cleanup?.();
  };
  return { slots, requests, listeners, error, render, emit, dispose };
}
const changed = { fullLocalUserConfig: { newValue: {} } };
const entry = (id: string) => ({
  historyId: id,
  name: id,
  count: 1,
  createdAt: '2026-11-08T00:00:00.000Z',
  reason: 'ordinary',
});
const receipt = (id: string) => ({ operationId: id, kind: 'backup-import', generation: 2 });
const settle = async () => {
  for (let index = 0; index < 8; index++) await Promise.resolve();
};

it.each(['N_', '__aibrowseLocalRecent'] as const)(
  '%s只按local指定键刷新，移监听后事件不发读写',
  async (name) => {
    const f = mounted(name);
    f.render();
    expect(f.listeners.size).toBe(1);
    expect(f.requests).toHaveLength(1);
    f.emit(changed, 'sync');
    f.emit({ localConfig: { newValue: {} } });
    f.emit({});
    expect(f.requests).toHaveLength(1);
    f.emit(changed);
    expect(f.requests).toHaveLength(2);
    expect(
      f.requests.every(
        (request) => request.type === (name === 'N_' ? 'glossary' : 'recentOperations'),
      ),
    ).toBe(true);
    f.dispose();
    expect(f.listeners.size).toBe(0);
    f.emit(changed);
    expect(f.requests).toHaveLength(2);
    f.requests[0]!.reject(Error('旧请求错误'));
    f.requests[1]!.reject(Error('关闭后请求错误'));
    await settle();
    expect(f.error).not.toHaveBeenCalled();
  },
);

it.each(['N_', '__aibrowseLocalRecent'] as const)(
  '%s最新列表不被旧成功或卸载后成功覆盖',
  async (name) => {
    const f = mounted(name);
    const response = (id: string) =>
      name === 'N_' ? [entry(id)] : { status: 'operations', items: [receipt(id)] };
    f.render();
    f.emit(changed);
    f.requests[1]!.resolve(response('new'));
    await settle();
    const value = JSON.stringify(f.slots[0]?.value);
    expect(value).toContain('new');
    f.requests[0]!.resolve(response('old'));
    await settle();
    expect(JSON.stringify(f.slots[0]?.value)).toBe(value);
    f.emit(changed);
    f.dispose();
    f.requests[2]!.resolve(response('retired'));
    await settle();
    expect(JSON.stringify(f.slots[0]?.value)).toBe(value);
  },
);

it('mBe当前配置和列表按同一请求serial更新，旧pair迟到不覆盖且卸载拒晚写', async () => {
  const f = mounted('mBe');
  f.render({ settings: { targetLanguage: 'en' } });
  f.render({ settings: { targetLanguage: 'ja' } });
  expect(f.requests.map((request) => request.type)).toEqual([
    'settings',
    'current',
    'settings',
    'current',
  ]);
  f.requests[2]!.resolve([entry('new')]);
  f.requests[3]!.resolve({ settings: { targetLanguage: 'ja' } });
  await settle();
  expect(f.slots[0]?.value).toEqual([entry('new')]);
  expect(f.slots[2]?.value).toEqual({ targetLanguage: 'ja' });
  f.requests[0]!.resolve([entry('old')]);
  f.requests[1]!.resolve({ settings: { targetLanguage: 'en' } });
  await settle();
  expect(f.slots[0]?.value).toEqual([entry('new')]);
  expect(f.slots[2]?.value).toEqual({ targetLanguage: 'ja' });
  f.render({ settings: { targetLanguage: 'fr' } });
  f.dispose();
  f.requests[4]!.resolve([entry('closed')]);
  f.requests[5]!.reject(Error('关闭后错误'));
  await settle();
  expect(f.slots[0]?.value).toEqual([entry('new')]);
  expect(f.error).not.toHaveBeenCalled();
});

it('LB-U6：N_较新列表已成功后，旧请求失败不能再提示读取失败', async () => {
  const f = mounted('N_');
  f.render();
  f.emit(changed);
  f.requests[1]!.resolve([entry('new')]);
  await settle();
  f.requests[0]!.reject(Error('旧请求失败'));
  await settle();
  expect(f.slots[0]?.value).toMatchObject([{ historyId: 'new' }]);
  expect(f.error).not.toHaveBeenCalled();
  f.dispose();
});

it('LB-U7：recent最新重读成功后清除已经恢复的错误提示', async () => {
  const f = mounted('__aibrowseLocalRecent');
  f.render();
  f.requests[0]!.reject(Error('首次失败'));
  await settle();
  expect(f.slots[1]?.value).toBe('最近本机操作读取未完成。');
  f.emit(changed);
  f.requests[1]!.resolve({ status: 'operations', items: [receipt('new')] });
  await settle();
  expect(f.slots[0]?.value).toEqual([receipt('new')]);
  expect(f.slots[1]?.value).toBe('');
  f.dispose();
});
