import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  TranslationGlossaryStore,
  glossaryHash,
  parseGlossary,
  GLOSSARY_LIMITS,
} from './glossary-store';

const roots: string[] = [];
const term = () => ({
  id: 'custom-fixture',
  author: 'self',
  name: '术语库',
  description: '手工术语',
  matches: ['*'],
  active: true,
  glossaries: [{ k: 'LLM', v: '大语言模型 / 大模型', tl: 'zh-CN', domain: '计算机' }],
});
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aibrowse-glossary-'));
  roots.push(root);
  const file = path.join(root, 'glossaries.json');
  return { root, file, store: new TranslationGlossaryStore(file) };
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
it('原字段逐字保持、数字UI id剥离，hash与原递归排序JSON算法相同', () => {
  const input = {
    ...term(),
    i18ns: { en: { name: 'Computing', description: 'Context' } },
    useTermNameAsDomain: true,
    glossaries: [{ ...term().glossaries[0], id: 3 }, { k: 'empty', v: '' }, { k: 'missing' }],
  };
  const parsed = parseGlossary(input);
  expect(parsed.glossaries?.[0]).toEqual(term().glossaries[0]);
  expect(parsed.glossaries?.[1]).toEqual({ k: 'empty', v: '' });
  expect(parsed.glossaries?.[2]).toEqual({ k: 'missing' });
  const sort = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sort)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, sort((value as Record<string, unknown>)[key])]),
          )
        : value;
  expect(glossaryHash(parsed)).toBe(
    createHash('sha256')
      .update(JSON.stringify(sort(parsed)))
      .digest('hex'),
  );
  expect(glossaryHash({ ...parsed, glossaries: input.glossaries })).toBe(glossaryHash(parsed));
});
it('一次读取取得同一词库版本与词条，调用者修改快照不影响持久化', () => {
  const f = fixture();
  expect(f.store.snapshot()).toEqual({ revision: 0, terms: [] });
  const created = f.store.save({ term: term(), expectedHash: null });
  if (created.status !== 'saved') throw Error('fixture');
  const snapshot = f.store.snapshot();
  expect(snapshot).toEqual({ revision: 1, terms: [created.term] });
  snapshot.terms[0]!.glossaries![0]!.v = '调用者副本';
  expect(f.store.get(created.term.id)).toEqual(created.term);
  f.store.delete(created.term.id, created.hash);
  expect(f.store.snapshot()).toEqual({ revision: 2, terms: [] });
  expect(snapshot.revision).toBe(1);
});
it('两实例CAS竞争与删除重建不覆盖新数据，省略词条更新保留内容', () => {
  const f = fixture(),
    other = new TranslationGlossaryStore(f.file);
  const created = f.store.save({ term: term(), expectedHash: null });
  expect(created.status).toBe('saved');
  if (created.status !== 'saved') throw Error('fixture');
  const changed = other.save({
    term: { ...created.term, name: '修改' },
    expectedHash: created.hash,
  });
  expect(changed.status).toBe('saved');
  expect(
    f.store.save({ term: { ...created.term, name: '陈旧' }, expectedHash: created.hash }).status,
  ).toBe('stale');
  expect(f.store.delete(created.term.id, created.hash).status).toBe('stale');
  if (changed.status !== 'saved') throw Error('fixture');
  const { glossaries: entries, ...metadata } = changed.term;
  const updated = f.store.save({
    term: { ...metadata, active: false },
    expectedHash: changed.hash,
  });
  if (updated.status !== 'saved') throw Error('fixture');
  expect(updated.term.glossaries).toEqual(entries);
  expect(Number(updated.term.lastUserOpTime)).toBeGreaterThan(Number(changed.term.lastUserOpTime));
  expect(other.delete(updated.term.id, updated.hash).status).toBe('deleted');
  const recreated = f.store.save({ term: term(), expectedHash: null });
  if (recreated.status !== 'saved') throw Error('fixture');
  expect(Number(recreated.term.lastUserOpTime)).toBeGreaterThan(
    Number(updated.term.lastUserOpTime),
  );
  expect(other.delete(recreated.term.id, updated.hash).status).toBe('stale');
  expect(f.store.list()).toHaveLength(1);
  expect(f.store.list()[0]).not.toHaveProperty('glossaries');
});
it('getter/原型/凭据/未知字段/稀疏数组拒绝且无落盘', () => {
  const f = fixture(),
    getter = vi.fn(() => 'secret');
  const accessor = { ...term() };
  Object.defineProperty(accessor, 'name', { enumerable: true, get: getter });
  for (const value of [
    accessor,
    Object.assign(Object.create({ token: 'secret' }), term()),
    { ...term(), token: 'secret' },
    { ...term(), hash: 'forged' },
    { ...term(), settings: {} },
    { ...term(), glossaries: [{ k: 'x', apiKey: 'secret' }] },
    { ...term(), glossaries: new Array(2) },
    JSON.parse('{"__proto__":{"x":1}}'),
  ])
    expect(() => f.store.save({ term: value, expectedHash: null })).toThrow('invalid');
  expect(getter).not.toHaveBeenCalled();
  expect(fs.existsSync(f.file)).toBe(false);
});
it('超额明确拒绝、文件损坏保持原件、非法编码不被替换', () => {
  const f = fixture();
  expect(() =>
    f.store.save({
      term: {
        ...term(),
        glossaries: Array.from({ length: GLOSSARY_LIMITS.entriesPerGlossary + 1 }, () => ({
          k: 'x',
        })),
      },
      expectedHash: null,
    }),
  ).toThrow('budget');
  expect(() => parseGlossary({ ...term(), name: 'x'.repeat(257) })).toThrow('budget');
  for (const bytes of [Buffer.from('{broken'), Buffer.from([0xff])]) {
    fs.writeFileSync(f.file, bytes);
    expect(() => f.store.get('custom-fixture')).toThrow('corrupt');
    expect(() => f.store.save({ term: term(), expectedHash: null })).toThrow('corrupt');
    expect(fs.readFileSync(f.file)).toEqual(bytes);
  }
});
it.each(['fsyncSync', 'renameSync'] as const)(
  '%s失败不覆盖原文件，保留失败临时原件并可恢复',
  (method) => {
    const f = fixture();
    const initial = f.store.save({ term: term(), expectedHash: null });
    if (initial.status !== 'saved') throw Error('fixture');
    const before = fs.readFileSync(f.file);
    const mock = vi.spyOn(fs, method).mockImplementation(() => {
      throw Error('injected');
    });
    expect(() =>
      f.store.save({ term: { ...initial.term, name: '失败' }, expectedHash: initial.hash }),
    ).toThrow('io');
    mock.mockRestore();
    expect(fs.readFileSync(f.file)).toEqual(before);
    expect(fs.readdirSync(f.root).some((name) => name.includes('.tmp-'))).toBe(true);
    expect(
      f.store.save({ term: { ...initial.term, name: '恢复' }, expectedHash: initial.hash }).status,
    ).toBe('saved');
  },
);
it('拒绝相对路径、目录、hardlink与父目录junction', () => {
  const f = fixture();
  expect(() => new TranslationGlossaryStore('relative.json')).toThrow('unsafe-path');
  fs.mkdirSync(f.file);
  expect(() => f.store.list()).toThrow('unsafe-path');
  fs.rmdirSync(f.file);
  const target = path.join(f.root, 'original');
  fs.writeFileSync(target, '{}');
  fs.linkSync(target, f.file);
  expect(() => f.store.list()).toThrow('unsafe-path');
  const real = path.join(f.root, 'real');
  fs.mkdirSync(real);
  const link = path.join(f.root, 'linked');
  fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
  expect(() => new TranslationGlossaryStore(path.join(link, 'glossaries.json'))).toThrow(
    'unsafe-path',
  );
});
it('总库数/词条数/UTF8字节预算均不截断，拒绝后完整原件保持', () => {
  const libraries = fixture();
  for (let index = 0; index < GLOSSARY_LIMITS.libraries; index++)
    libraries.store.save({ term: { ...term(), id: 'custom-' + index }, expectedHash: null });
  const beforeLibraries = fs.readFileSync(libraries.file);
  expect(() => libraries.store.save({ term: term(), expectedHash: null })).toThrow('budget');
  expect(fs.readFileSync(libraries.file)).toEqual(beforeLibraries);
  const entries = fixture();
  const batch = Array.from({ length: GLOSSARY_LIMITS.entriesPerGlossary }, () => ({ k: 'x' }));
  for (const key of ['custom-one', 'custom-two'])
    entries.store.save({ term: { ...term(), id: key, glossaries: batch }, expectedHash: null });
  const beforeEntries = fs.readFileSync(entries.file);
  expect(() => entries.store.save({ term: term(), expectedHash: null })).toThrow('budget');
  expect(fs.readFileSync(entries.file)).toEqual(beforeEntries);
  const bytes = fixture();
  expect(() =>
    bytes.store.save({
      term: {
        ...term(),
        glossaries: Array.from({ length: 800 }, () => ({ k: 'x', v: '汉'.repeat(4096) })),
      },
      expectedHash: null,
    }),
  ).toThrow('budget');
  expect(fs.existsSync(bytes.file)).toBe(false);
});
it('提交末端状态复核拒绝重入写者，不覆盖已提交的新库', () => {
  const f = fixture();
  const nativeFsync = fs.fsyncSync;
  let injected = false;
  vi.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
    nativeFsync(fd);
    if (!injected) {
      injected = true;
      new TranslationGlossaryStore(f.file).save({
        term: { ...term(), id: 'custom-other' },
        expectedHash: null,
      });
    }
  });
  expect(() => f.store.save({ term: term(), expectedHash: null })).toThrow('conflict');
  expect(f.store.list().map((term) => term.id)).toEqual(['custom-other']);
});
it('损坏版本/重复ID/临时ID/未来时间不自动修复；冻结时间下删除重建仍不ABA', () => {
  const f = fixture();
  vi.spyOn(Date, 'now').mockReturnValue(10);
  const first = f.store.save({ term: term(), expectedHash: null });
  if (first.status !== 'saved') throw Error('fixture');
  f.store.delete(first.term.id, first.hash);
  const next = f.store.save({ term: term(), expectedHash: null });
  if (next.status !== 'saved') throw Error('fixture');
  expect(next.term.lastUserOpTime).toBe('12');
  expect(f.store.save({ term: first.term, expectedHash: first.hash }).status).toBe('stale');
  const valid = JSON.parse(fs.readFileSync(f.file, 'utf8')) as {
    version: number;
    clock: number;
    terms: unknown[];
  };
  for (const broken of [
    { ...valid, version: 2 },
    { ...valid, clock: 1 },
    { ...valid, terms: [...valid.terms, ...valid.terms] },
    { ...valid, terms: [{ ...next.term, glossaries: [{ k: 'x', id: 0 }] }] },
  ]) {
    fs.writeFileSync(f.file, JSON.stringify(broken));
    expect(() => f.store.list()).toThrow('corrupt');
  }
});
