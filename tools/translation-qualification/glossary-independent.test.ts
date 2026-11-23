import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GLOSSARY_LIMITS,
  GlossaryStoreError,
  TranslationGlossaryStore,
  glossaryHash,
  parseGlossary,
  type TranslationGlossary,
} from '../../src/main/translation/glossary-store';

const roots: string[] = [];
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glossary-independent-'));
  roots.push(root);
  const file = path.join(root, 'glossaries.json');
  return { root, file, store: new TranslationGlossaryStore(file) };
}
function term(): TranslationGlossary {
  return {
    id: 'custom-independent',
    author: 'self',
    name: '  技术/领域  ',
    description: '描述\n第二行',
    matches: ['*', 'https://fixture.invalid/*'],
    active: true,
    useTermNameAsDomain: true,
    order: 0,
    suffix: '附注',
    langs: ['en', 'zh-CN', 'ja', 'zh-Hant-TW'],
    i18ns: { en: { name: 'Computing', description: 'Description' }, ja: {} },
    glossaries: [
      { k: ' A+B ', v: '甲;乙\n丙', tl: 'zh-CN', domain: '领域/语境' },
      { k: '空译法', v: '', tl: '' },
      { k: '无译法' },
    ],
  };
}
function saved(store: TranslationGlossaryStore) {
  const result = store.save({ term: term(), expectedHash: null });
  if (result.status !== 'saved') throw Error('合成夹具创建失败');
  return result;
}
function controlled(work: () => unknown, errorCode?: GlossaryStoreError['code']) {
  let caught: unknown;
  try {
    work();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(GlossaryStoreError);
  if (!(caught instanceof GlossaryStoreError)) throw Error('未返回受控错误');
  if (errorCode) expect(caught.code).toBe(errorCode);
  expect(caught.message).toBe('术语库操作失败：' + caught.code);
  return caught;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    const resolved = path.resolve(root);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir())) throw Error('夹具清理越界');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

describe('独立术语持久化内核审核', () => {
  it('全部合法字段原样往返、返回值脱离存储、元数据读取不带词条', () => {
    const f = fixture();
    const input = term();
    expect(parseGlossary(input)).toEqual(input);
    const result = saved(f.store);
    const reopened = new TranslationGlossaryStore(f.file);
    expect(reopened.get(input.id)).toEqual({
      ...input,
      lastUserOpTime: result.term.lastUserOpTime,
    });
    result.term.glossaries?.push({ k: '只修改返回对象' });
    if (result.term.i18ns?.en) result.term.i18ns.en.name = '只修改返回对象';
    expect(reopened.get(input.id)?.glossaries).toEqual(input.glossaries);
    expect(reopened.get(input.id)?.i18ns).toEqual(input.i18ns);
    const metadata = reopened.list()[0];
    expect(metadata).not.toHaveProperty('glossaries');
    expect(metadata.i18ns).toEqual(input.i18ns);
  });

  it('原Yw省略glossaries更新会同时保留未提交的既有元数据', () => {
    const f = fixture();
    const first = saved(f.store);
    const result = f.store.save({
      term: { id: first.term.id, author: 'self', name: '只改名' },
      expectedHash: first.hash,
    });
    if (result.status !== 'saved') throw Error('合成更新失败');
    expect(result.term).toEqual({
      ...term(),
      name: '只改名',
      lastUserOpTime: result.term.lastUserOpTime,
    });
    expect(new TranslationGlossaryStore(f.file).get(first.term.id)).toEqual(result.term);
  });

  it('显式词条提交维持原Yw替换语义，不把有意删除的元数据合并回来', () => {
    const f = fixture();
    const first = saved(f.store);
    const result = f.store.save({
      term: { id: first.term.id, author: 'self', name: '完全替换', glossaries: [] },
      expectedHash: first.hash,
    });
    if (result.status !== 'saved') throw Error('合成更新失败');
    expect(result.term).toEqual({
      id: first.term.id,
      author: 'self',
      name: '完全替换',
      glossaries: [],
      lastUserOpTime: result.term.lastUserOpTime,
    });
  });

  it('省略词条时显式false和空数组仍覆盖既有值', () => {
    const f = fixture();
    const first = saved(f.store);
    const result = f.store.save({
      term: {
        id: first.term.id,
        author: 'self',
        name: '显式覆盖',
        active: false,
        matches: [],
        i18ns: {},
        langs: [],
        description: '',
      },
      expectedHash: first.hash,
    });
    if (result.status !== 'saved') throw Error('合成更新失败');
    expect(result.term).toEqual({
      ...term(),
      name: '显式覆盖',
      active: false,
      matches: [],
      i18ns: {},
      langs: [],
      description: '',
      lastUserOpTime: result.term.lastUserOpTime,
    });
  });

  it.each(['request', 'term', 'entry', 'array', 'locale'] as const)(
    '%s访问器拒绝且不执行',
    (location) => {
      const f = fixture();
      const value = term();
      const request = { term: value, expectedHash: null };
      const getter = vi.fn(() => '合成敏感内容');
      const [target, key] =
        location === 'request'
          ? [request, 'expectedHash']
          : location === 'term'
            ? [value, 'name']
            : location === 'entry'
              ? [value.glossaries![0], 'k']
              : location === 'array'
                ? [value.glossaries!, '0']
                : [value.i18ns!.en, 'name'];
      Object.defineProperty(target, key, { enumerable: true, get: getter });
      controlled(() => f.store.save(request), 'invalid');
      expect(getter).not.toHaveBeenCalled();
      expect(fs.readdirSync(f.root)).toEqual([]);
    },
  );

  it.each([
    ['未知词条字段', () => ({ ...term(), glossaries: [{ k: 'a', alternatives: ['b'] }] })],
    ['未知库字段', () => ({ ...term(), apiKey: '合成敏感内容' })],
    ['隐藏字段', () => Object.defineProperty(term(), 'token', { value: '合成敏感内容' })],
    ['符号字段', () => Object.assign(term(), { [Symbol('token')]: '合成敏感内容' })],
    ['原型字段', () => Object.assign(Object.create({ inherited: true }), term())],
    ['语言原型键', () => ({ ...term(), i18ns: JSON.parse('{"__proto__":{"name":"x"}}') })],
    ['语言未知字段', () => ({ ...term(), i18ns: { en: { name: 'x', token: 'x' } } })],
    ['词条负ID', () => ({ ...term(), glossaries: [{ k: 'x', id: -1 }] })],
    ['词条字符串ID', () => ({ ...term(), glossaries: [{ k: 'x', id: '1' }] })],
    ['稀疏匹配列表', () => ({ ...term(), matches: new Array(2) })],
    ['数组附加字段', () => ({ ...term(), langs: Object.assign(['en'], { token: 'x' }) })],
    ['数组自有map', () => ({ ...term(), glossaries: Object.assign([], { map: () => [] }) })],
    ['非手工作者', () => ({ ...term(), author: 'official' })],
    ['路径形式ID', () => ({ ...term(), id: 'custom-../../other' })],
    ['非法语言', () => ({ ...term(), glossaries: [{ k: 'x', tl: 'en/../../' }] })],
    ['非整次序', () => ({ ...term(), order: 0.5 })],
    ['空原文', () => ({ ...term(), glossaries: [{ k: ' \n\t' }] })],
  ] as const)('%s闭合拒绝', (_name, make) => {
    const f = fixture();
    const initial = saved(f.store);
    const before = fs.readFileSync(f.file);
    controlled(() => f.store.save({ term: make(), expectedHash: initial.hash }), 'invalid');
    expect(fs.readFileSync(f.file)).toEqual(before);
  });

  it('空原型对象可规范化，数字UI id剥离且不影响规范hash', () => {
    const nullPrototype = Object.assign(Object.create(null), term()) as unknown;
    expect(parseGlossary(nullPrototype)).toEqual(term());
    expect(glossaryHash({ ...term(), glossaries: [{ k: 'x', id: 123 }] })).toBe(
      glossaryHash({ ...term(), glossaries: [{ k: 'x' }] }),
    );
  });

  it.each([undefined, '', '0'.repeat(63), 'A'.repeat(64), {}, 0])(
    '错误expectedHash %j不进行读写',
    (expectedHash) => {
      const f = fixture();
      controlled(() => f.store.save({ term: term(), expectedHash }), 'invalid');
      controlled(() => f.store.delete(term().id, expectedHash), 'invalid');
      expect(fs.readdirSync(f.root)).toEqual([]);
    },
  );

  it('跨Store与重建后CAS保持；时钟倒退时无操作更新及删除重建也不ABA', () => {
    const f = fixture();
    vi.spyOn(Date, 'now').mockReturnValue(2000);
    const first = saved(f.store);
    vi.spyOn(Date, 'now').mockReturnValue(1);
    const other = new TranslationGlossaryStore(f.file);
    const next = other.save({ term: first.term, expectedHash: first.hash });
    expect(next.status).toBe('saved');
    if (next.status !== 'saved') throw Error('合成更新失败');
    expect(next.term.lastUserOpTime).toBe('2001');
    expect(next.hash).not.toBe(first.hash);
    expect(f.store.save({ term: first.term, expectedHash: first.hash })).toEqual({
      status: 'stale',
      term: next.term,
      hash: next.hash,
    });
    expect(f.store.delete(first.term.id, first.hash).status).toBe('stale');
    expect(f.store.delete(next.term.id, next.hash).status).toBe('deleted');
    const reopened = new TranslationGlossaryStore(f.file);
    const recreated = saved(reopened);
    expect(recreated.term.lastUserOpTime).toBe('2003');
    expect(reopened.save({ term: first.term, expectedHash: next.hash }).status).toBe('stale');
    expect(reopened.delete(first.term.id, next.hash).status).toBe('stale');
  });

  it.each(['k', 'v', 'domain', 'name', 'description', 'matches', 'i18ns', 'langs'] as const)(
    '%s超限拒绝且不截断已存内容',
    (field) => {
      const f = fixture();
      const first = saved(f.store);
      const before = fs.readFileSync(f.file);
      const oversized = {
        k: { ...term(), glossaries: [{ k: 'x'.repeat(1025) }] },
        v: { ...term(), glossaries: [{ k: 'x', v: 'x'.repeat(4097) }] },
        domain: { ...term(), glossaries: [{ k: 'x', domain: 'x'.repeat(257) }] },
        name: { ...term(), name: 'x'.repeat(257) },
        description: { ...term(), description: 'x'.repeat(4097) },
        matches: { ...term(), matches: Array.from({ length: 129 }, () => '*') },
        i18ns: {
          ...term(),
          i18ns: Object.fromEntries(
            Array.from({ length: 65 }, (_, n) => ['en-' + String(n).padStart(2, '0'), {}]),
          ),
        },
        langs: { ...term(), langs: Array.from({ length: 65 }, () => 'en') },
      }[field];
      controlled(() => f.store.save({ term: oversized, expectedHash: first.hash }), 'budget');
      expect(fs.readFileSync(f.file)).toEqual(before);
    },
  );

  it('超大持久文件在分配/解析前拒绝', () => {
    const f = fixture();
    const fd = fs.openSync(f.file, 'w');
    fs.ftruncateSync(fd, GLOSSARY_LIMITS.bytes + 1);
    fs.closeSync(fd);
    const open = vi.spyOn(fs, 'openSync');
    controlled(() => f.store.list(), 'budget');
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['unknown', 'duplicate', 'future', 'missingClock', 'unsafeRevision'] as const)(
    '落盘%s结构损坏不自动修复',
    (variant) => {
      const f = fixture();
      const first = saved(f.store);
      const state = JSON.parse(fs.readFileSync(f.file, 'utf8')) as Record<string, unknown>;
      if (variant === 'unknown') state.account = '合成敏感内容';
      if (variant === 'duplicate') state.terms = [first.term, first.term];
      if (variant === 'future') state.clock = 1;
      if (variant === 'missingClock') delete state.clock;
      if (variant === 'unsafeRevision') state.revision = Number.MAX_SAFE_INTEGER + 1;
      const bytes = JSON.stringify(state);
      fs.writeFileSync(f.file, bytes);
      controlled(() => f.store.save({ term: term(), expectedHash: null }), 'corrupt');
      controlled(() => f.store.delete(term().id, first.hash), 'corrupt');
      expect(fs.readFileSync(f.file, 'utf8')).toBe(bytes);
    },
  );

  it.each(['writeFileSync', 'fsyncSync', 'renameSync'] as const)(
    '%s异常保留旧文件、关闭句柄且不回显IO错误内容',
    (method) => {
      const f = fixture();
      const first = saved(f.store);
      const before = fs.readFileSync(f.file);
      const close = vi.spyOn(fs, 'closeSync');
      const mock = vi.spyOn(fs, method).mockImplementation(() => {
        throw Object.assign(Error('合成敏感正文 C:/private-fixture/token'), { code: 'EIO' });
      });
      controlled(
        () => f.store.save({ term: { ...term(), name: '更新' }, expectedHash: first.hash }),
        'io',
      );
      expect(close).toHaveBeenCalled();
      mock.mockRestore();
      expect(fs.readFileSync(f.file)).toEqual(before);
      expect(fs.readdirSync(f.root).filter((name) => name.includes('.tmp-'))).toHaveLength(1);
      expect(f.store.get(term().id)).toEqual(first.term);
    },
  );

  it('写入期间重入保存新数据，外层提交复核发现冲突', () => {
    const f = fixture();
    const first = saved(f.store);
    const write = fs.writeFileSync;
    let injected = false;
    vi.spyOn(fs, 'writeFileSync').mockImplementation((...args) => {
      write(...args);
      if (!injected) {
        injected = true;
        expect(
          new TranslationGlossaryStore(f.file).save({
            term: { ...term(), name: '内层胜者' },
            expectedHash: first.hash,
          }).status,
        ).toBe('saved');
      }
    });
    controlled(
      () => f.store.save({ term: { ...term(), name: '外层陈旧' }, expectedHash: first.hash }),
      'conflict',
    );
    expect(f.store.get(term().id)?.name).toBe('内层胜者');
  });

  it('构造后文件变hardlink仍拒绝，不写入另一链接', () => {
    const f = fixture();
    const first = saved(f.store);
    const alternate = path.join(f.root, 'other.json');
    fs.linkSync(f.file, alternate);
    const before = fs.readFileSync(alternate);
    controlled(() => f.store.save({ term: term(), expectedHash: first.hash }), 'unsafe-path');
    controlled(() => f.store.list(), 'unsafe-path');
    expect(fs.readFileSync(alternate)).toEqual(before);
  });

  it('构造后父目录替换为junction仍拒绝，保留合成目标', () => {
    const f = fixture();
    const nested = path.join(f.root, 'nested');
    const destination = path.join(f.root, 'destination');
    const store = new TranslationGlossaryStore(path.join(nested, 'glossaries.json'));
    fs.mkdirSync(destination);
    fs.rmdirSync(nested);
    fs.symlinkSync(destination, nested, process.platform === 'win32' ? 'junction' : 'dir');
    controlled(() => store.save({ term: term(), expectedHash: null }), 'unsafe-path');
    expect(fs.readdirSync(destination)).toEqual([]);
  });

  it('打开前身份替换会拒绝，不采纳替换后的文件', () => {
    const f = fixture();
    saved(f.store);
    const nativeOpen = fs.openSync;
    let injected = false;
    vi.spyOn(fs, 'openSync').mockImplementation((...args) => {
      if (!injected && args[0] === f.file) {
        injected = true;
        fs.renameSync(f.file, path.join(f.root, 'original.json'));
        fs.writeFileSync(f.file, '{}');
      }
      return nativeOpen(...args);
    });
    controlled(() => f.store.list(), 'unsafe-path');
  });
});
