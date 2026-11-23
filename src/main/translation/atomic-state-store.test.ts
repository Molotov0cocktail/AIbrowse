import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import {
  TranslationAtomicStateStore,
  type AtomicStateCheckpoint,
  type AtomicStateCommit,
} from './atomic-state-store';
import { TranslationClientSettingsStore, type TranslationClientSettings } from './client-settings';
import { TranslationGlossaryStore, type TranslationGlossary } from './glossary-store';

const roots: string[] = [];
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
const term = (id = 'custom-one'): TranslationGlossary => ({
  id,
  author: 'self',
  name: '合成词库',
  active: true,
  matches: ['https://example.invalid/*'],
  glossaries: [{ k: 'word', v: '词', tl: 'zh-CN', domain: 'fixture' }],
});
function directory() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-state-'));
  roots.push(root);
  return root;
}
function fixture(checkpoint?: (point: AtomicStateCheckpoint) => void) {
  const root = directory();
  const store = new TranslationAtomicStateStore(root, initial, checkpoint);
  return { root, store, manifest: path.join(root, 'atomic-state-v1', 'manifest.json') };
}
function dual(store: TranslationAtomicStateStore): AtomicStateCommit {
  return {
    ...store.beginOperation(),
    settings: { ...initial, targetLanguage: 'ja' },
    glossary: [term()],
  };
}
function manifest(file: string): { settings: { name: string }; glossary: { name: string } } {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    const absolute = path.resolve(root);
    if (
      path.dirname(absolute) !== path.resolve(os.tmpdir()) ||
      !path.basename(absolute).startsWith('atomic-state-')
    )
      throw Error('测试清理路径不安全');
    fs.rmSync(absolute, { recursive: true, force: true });
  }
});

describe('固定设置/词库单manifest存储核', () => {
  it('旧Store同值保存的touch仍推进版本，重试不重复推进', () => {
    const { store } = fixture();
    const request = { ...store.beginOperation(), settings: initial, touchSettings: true as const };
    expect(store.commit(request).settingsRevision).toBe(1);
    expect(store.commit(request).settingsRevision).toBe(1);
    expect(store.readSettings().values).toEqual(initial);
    expect(() => store.commit({ ...request, touchSettings: undefined })).toThrow();
  });
  it('同值词条touch只更新时间目标，不改其它词条和设置', () => {
    const { store } = fixture();
    store.commit({ ...store.beginOperation(), glossary: [term('custom-a'), term('custom-b')] });
    const before = store.readGlossary();
    const request = {
      ...store.beginOperation(),
      glossary: before.terms,
      touchGlossaries: ['custom-a'],
    };
    const result = store.commit(request),
      after = store.readGlossary();
    expect(result).toMatchObject({ settingsRevision: 0, glossaryRevision: 2 });
    expect(Number(after.terms[0]!.lastUserOpTime)).toBeGreaterThan(
      Number(before.terms[0]!.lastUserOpTime),
    );
    expect(after.terms[1]).toEqual(before.terms[1]);
    expect(store.commit(request)).toEqual(result);
  });
  it('touch必须属于本次参与者和词条，不能指定不存在或重复身份', () => {
    const { store } = fixture();
    for (const invalid of [
      { settings: initial, touchGlossaries: ['custom-a'] },
      { glossary: [term()], touchSettings: true as const },
      { glossary: [term()], touchGlossaries: ['custom-missing'] },
      { glossary: [term()], touchGlossaries: ['custom-one', 'custom-one'] },
    ])
      expect(() => store.commit({ ...store.beginOperation(), ...invalid })).toThrow('invalid');
    expect(store.readPair().generation).toBe(1);
  });
  it('首建/双状态提交/重开是同一完整版本对，读出副本不能污染缓存', () => {
    const f = fixture();
    expect(f.store.readPair()).toMatchObject({
      generation: 1,
      settingsRevision: 0,
      glossaryRevision: 0,
      glossary: { clock: 0, terms: [] },
    });
    const request = dual(f.store);
    expect(f.store.commit(request)).toEqual({
      status: 'committed',
      generation: 2,
      settingsRevision: 1,
      glossaryRevision: 1,
    });
    const saved = f.store.readPair();
    const other = new TranslationAtomicStateStore(f.root, initial);
    expect(other.readPair()).toEqual(saved);
    saved.settings.values.targetLanguage = 'fr';
    saved.glossary.terms[0]!.glossaries![0]!.v = '外部修改';
    expect(other.readSettings().values.targetLanguage).toBe('ja');
    expect(f.store.readGlossary().terms[0]!.glossaries![0]!.v).toBe('词');
    expect(fs.readdirSync(f.root)).toEqual(['atomic-state-v1', 'atomic-state-v1.marker.json']);
  });

  it('从两个旧文件迁移保持字节、revision、clock及元数据', () => {
    const root = directory();
    const settingsFile = path.join(root, 'client.json');
    const glossaryFile = path.join(root, 'glossaries.json');
    const legacySettings = new TranslationClientSettingsStore(settingsFile, initial);
    const legacyGlossary = new TranslationGlossaryStore(glossaryFile);
    legacySettings.save(0, { ...initial, confirmSupportMouse: false });
    legacyGlossary.save({
      term: { ...term(), description: '完整元数据', i18ns: { en: { name: 'Glossary' } } },
      expectedHash: null,
    });
    const settingsBytes = fs.readFileSync(settingsFile);
    const glossaryBytes = fs.readFileSync(glossaryFile);
    const store = new TranslationAtomicStateStore(root, initial);
    expect(store.readSettings()).toEqual(legacySettings.read());
    expect(store.readGlossary()).toEqual(JSON.parse(glossaryBytes.toString('utf8')));
    store.commit(dual(store));
    expect(fs.readFileSync(settingsFile)).toEqual(settingsBytes);
    expect(fs.readFileSync(glossaryFile)).toEqual(glossaryBytes);
  });

  it('旧v1配置通过原parser迁移，缺失service仅按既定规则补值', () => {
    const root = directory();
    const { service: omitted, ...values } = initial;
    expect(omitted).toBe('google');
    const before = JSON.stringify({ version: 1, revision: 9, values });
    fs.writeFileSync(path.join(root, 'client.json'), before);
    const store = new TranslationAtomicStateStore(root, initial);
    expect(store.readSettings()).toMatchObject({
      version: 2,
      revision: 9,
      values: { service: 'aibrowse-model' },
    });
    expect(fs.readFileSync(path.join(root, 'client.json'), 'utf8')).toBe(before);
  });

  it('任何旧文件损坏不建立新权威、不修复原件', () => {
    for (const name of ['client.json', 'glossaries.json']) {
      const root = directory();
      fs.writeFileSync(path.join(root, name), '{broken');
      expect(() => new TranslationAtomicStateStore(root, initial)).toThrow('corrupt');
      expect(fs.readdirSync(root)).toEqual([name]);
      expect(fs.readFileSync(path.join(root, name), 'utf8')).toBe('{broken');
    }
  });

  it('设置/词库分别推进一次revision，未变词条时间保持，不把旧快照覆盖另一参与者', () => {
    const f = fixture();
    vi.spyOn(Date, 'now').mockReturnValue(10);
    f.store.commit(dual(f.store));
    const first = f.store.readPair();
    const stale = dual(f.store);
    f.store.commit({ ...f.store.beginOperation(), settings: { ...initial, targetLanguage: 'fr' } });
    expect(f.store.readGlossary()).toEqual(first.glossary);
    expect(() => f.store.commit(stale)).toThrow('conflict');
    f.store.commit({
      ...f.store.beginOperation(),
      glossary: [...first.glossary.terms, term('custom-two')],
    });
    const next = f.store.readPair();
    expect(next.settings.values.targetLanguage).toBe('fr');
    expect(next.settingsRevision).toBe(2);
    expect(next.glossaryRevision).toBe(2);
    expect(next.glossary.clock).toBe(11);
    expect(next.glossary.terms.map((t) => t.lastUserOpTime)).toEqual(['10', '11']);
  });

  it('相同数据只发布操作回执，不推进参与者revision/clock', () => {
    const f = fixture();
    f.store.commit(dual(f.store));
    const before = f.store.readPair();
    const refs = manifest(f.manifest);
    f.store.commit({
      ...f.store.beginOperation(),
      settings: before.settings.values,
      glossary: before.glossary.terms,
    });
    const after = f.store.readPair();
    expect(after.generation).toBe(before.generation + 1);
    expect(after.settings).toEqual(before.settings);
    expect(after.glossary).toEqual(before.glossary);
    expect(manifest(f.manifest).settings).toEqual(refs.settings);
    expect(manifest(f.manifest).glossary).toEqual(refs.glossary);
  });

  it('当前同operation幂等、变意图拒绝；后继覆盖后只报unknown且旧操作永不再写', () => {
    const f = fixture();
    const request = dual(f.store);
    const saved = f.store.commit(request);
    const bytes = fs.readFileSync(f.manifest);
    expect(f.store.commit(request)).toEqual(saved);
    expect(fs.readFileSync(f.manifest)).toEqual(bytes);
    expect(f.store.operationStatus(request.operationId).status).toBe('committed');
    expect(() => f.store.commit({ ...request, settings: initial })).toThrow('operation-mismatch');
    f.store.commit({ ...f.store.beginOperation(), settings: initial });
    expect(f.store.operationStatus(request.operationId).status).toBe('unknown');
    expect(() => f.store.commit(request)).toThrow('conflict');
    expect(() => f.store.commit({ ...request, base: f.store.beginOperation().base })).toThrow(
      'invalid',
    );
    expect(f.store.readSettings().values.targetLanguage).toBe(initial.targetLanguage);
  });

  const beforePublish: AtomicStateCheckpoint[] = [
    'block-written',
    'block-synced',
    'block-linked',
    'block-published',
    'manifest-synced',
    'before-manifest-publish',
  ];
  it.each(beforePublish)('%s 故障保持完整旧对，孤儿不阻止相同操作重试', (point) => {
    let armed = false;
    let fired = false;
    const f = fixture((at) => {
      if (armed && !fired && at === point) {
        fired = true;
        throw Error('合成故障');
      }
    });
    const before = f.store.readPair();
    const request = dual(f.store);
    armed = true;
    expect(() => f.store.commit(request)).toThrow('io');
    expect(fired).toBe(true);
    const reopened = new TranslationAtomicStateStore(f.root, initial);
    expect(reopened.readPair()).toEqual(before);
    expect(reopened.commit(request).status).toBe('committed');
    expect(reopened.readPair()).toMatchObject({ settingsRevision: 1, glossaryRevision: 1 });
  });

  it('manifest已发布后异常不冒未提交，operation重读识别且重试不重复推进', () => {
    let armed = false;
    const f = fixture((point) => {
      if (armed && point === 'manifest-published') throw Error('响应丢失');
    });
    const request = dual(f.store);
    armed = true;
    expect(() => f.store.commit(request)).toThrow('io');
    const reopened = new TranslationAtomicStateStore(f.root, initial);
    expect(reopened.operationStatus(request.operationId).status).toBe('committed');
    expect(reopened.commit(request)).toEqual({
      status: 'committed',
      generation: 2,
      settingsRevision: 1,
      glossaryRevision: 1,
    });
  });

  it.each(['fsync', 'rename-before', 'rename-after'] as const)(
    '实际文件%s抛错后重开只得到完整旧/新对',
    (fault) => {
      const f = fixture();
      const old = f.store.readPair();
      const request = dual(f.store);
      if (fault === 'fsync') {
        const native = fs.fsyncSync;
        let calls = 0;
        vi.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
          if (++calls === 3) throw Error('manifest fsync故障');
          native(fd);
        });
      } else {
        const native = fs.renameSync;
        vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
          if (String(target) === f.manifest && fault === 'rename-before') throw Error('rename故障');
          native(source, target);
          if (String(target) === f.manifest && fault === 'rename-after')
            throw Error('rename后响应丢失');
        });
      }
      expect(() => f.store.commit(request)).toThrow('io');
      vi.restoreAllMocks();
      const reopened = new TranslationAtomicStateStore(f.root, initial);
      if (fault === 'rename-after') {
        expect(reopened.operationStatus(request.operationId).status).toBe('committed');
        expect(reopened.readPair()).toMatchObject({
          generation: 2,
          settingsRevision: 1,
          glossaryRevision: 1,
        });
      } else expect(reopened.readPair()).toEqual(old);
    },
  );

  it.each(['credential', 'genesis', 'transient-entry-id', 'clock'] as const)(
    '摘要正确的%s非法持久化块仍拒绝，不把hash当schema',
    (fault) => {
      const f = fixture();
      f.store.commit(dual(f.store));
      const current = JSON.parse(fs.readFileSync(f.manifest, 'utf8'));
      const participant = fault === 'credential' || fault === 'genesis' ? 'settings' : 'glossary';
      const old = current[participant];
      const blocks = path.join(path.dirname(f.manifest), 'blocks');
      const value = JSON.parse(fs.readFileSync(path.join(blocks, old.name), 'utf8'));
      if (fault === 'credential') value.state.values.apiKey = 'SYNTHETIC-KEY';
      if (fault === 'genesis') value.state.revision = 0;
      if (fault === 'transient-entry-id') value.state.terms[0].glossaries[0].id = 3;
      if (fault === 'clock') value.state.terms[0].lastUserOpTime = String(value.state.clock + 1);
      const bytes = Buffer.from(JSON.stringify(value));
      const digest = createHash('sha256').update(bytes).digest('hex');
      const name = old.name.replace(old.sha256, digest);
      fs.writeFileSync(path.join(blocks, name), bytes, { flag: 'wx' });
      current[participant] = { name, sha256: digest };
      fs.writeFileSync(f.manifest, JSON.stringify(current));
      expect(() => f.store.readPair()).toThrow('corrupt');
    },
  );

  it.each([
    'bootstrap-prepared',
    'marker-published',
    'directory-published',
    'marker-active',
  ] as const)('首建在%s中止后重开为完整初态，旧文件不变', (point) => {
    const root = directory();
    const legacy = new TranslationClientSettingsStore(path.join(root, 'client.json'), initial);
    legacy.save(0, initial);
    const before = fs.readFileSync(path.join(root, 'client.json'));
    expect(
      () =>
        new TranslationAtomicStateStore(root, initial, (at) => {
          if (at === point) throw Error('首建故障');
        }),
    ).toThrow('io');
    const reopened = new TranslationAtomicStateStore(root, initial);
    expect(reopened.readPair()).toMatchObject({
      generation: 1,
      settingsRevision: 1,
      glossaryRevision: 0,
    });
    expect(fs.readFileSync(path.join(root, 'client.json'))).toEqual(before);
  });

  it.each(['manifest', 'marker', 'selected-block', 'root'] as const)(
    '已建立后%s丢失拒绝，不回退残留旧文件',
    (kind) => {
      const f = fixture();
      fs.writeFileSync(
        path.join(f.root, 'client.json'),
        JSON.stringify({ version: 2, revision: 99, values: initial }),
      );
      if (kind === 'manifest') fs.unlinkSync(f.manifest);
      if (kind === 'marker') fs.unlinkSync(path.join(f.root, 'atomic-state-v1.marker.json'));
      if (kind === 'selected-block')
        fs.unlinkSync(
          path.join(path.dirname(f.manifest), 'blocks', manifest(f.manifest).glossary.name),
        );
      if (kind === 'root')
        fs.renameSync(path.dirname(f.manifest), path.join(f.root, 'preserved-old-root'));
      expect(() => new TranslationAtomicStateStore(f.root, initial)).toThrow();
      expect(JSON.parse(fs.readFileSync(path.join(f.root, 'client.json'), 'utf8')).revision).toBe(
        99,
      );
    },
  );

  it('manifest引用穿越、未知参与者、版本与损坏编码不自动修复', () => {
    const f = fixture();
    const valid = JSON.parse(fs.readFileSync(f.manifest, 'utf8'));
    for (const broken of [
      { ...valid, settings: { ...valid.settings, name: '../client.json' } },
      { ...valid, account: {} },
      { ...valid, version: 3 },
      { ...valid, generation: 2 },
    ]) {
      const bytes = Buffer.from(JSON.stringify(broken));
      fs.writeFileSync(f.manifest, bytes);
      expect(() => f.store.readPair()).toThrow('corrupt');
      expect(fs.readFileSync(f.manifest)).toEqual(bytes);
    }
    fs.writeFileSync(f.manifest, Buffer.from([0xff]));
    expect(() => f.store.readSettings()).toThrow('corrupt');
  });

  it('热缓存同大小内容修改并恢复mtime仍因ctime/摘要变化拒绝', () => {
    const f = fixture();
    f.store.readSettings();
    const block = path.join(path.dirname(f.manifest), 'blocks', manifest(f.manifest).settings.name);
    const before = fs.statSync(block);
    const text = fs.readFileSync(block, 'utf8');
    fs.writeFileSync(block, text.replace('google', 'bingxx'));
    fs.utimesSync(block, before.atime, before.mtime);
    expect(() => f.store.readSettings()).toThrow('corrupt');
  });

  it('schema/accessor/未知字段/凭据/稀疏数组在写前拒绝，转换方法不执行', () => {
    const f = fixture();
    const op = f.store.beginOperation();
    const getter = vi.fn(() => 'google');
    const malformed: unknown[] = [
      { ...op, settings: { ...initial, apiKey: 'SYNTHETIC-KEY' } },
      {
        ...op,
        settings: {
          ...initial,
          get service() {
            return getter();
          },
        },
      },
      { ...op, settings: { ...initial, service: { toString: getter } } },
      { ...op, glossary: new Array(2) },
      { ...op, glossary: [{ ...term(), token: 'SYNTHETIC-TOKEN' }] },
      {
        ...op,
        glossary: [
          {
            ...term(),
            get name() {
              return getter();
            },
          },
        ],
      },
      { ...op, glossary: [{ ...term(), glossaries: [{ k: 'x', apiKey: 'SYNTHETIC-KEY' }] }] },
      { ...op, settings: initial, path: 'C:/unrelated' },
      {
        ...op,
        get settings() {
          return getter();
        },
      },
    ];
    const before = fs.readFileSync(f.manifest);
    const names = fs.readdirSync(path.join(path.dirname(f.manifest), 'blocks'));
    for (const input of malformed)
      expect(() => f.store.commit(input as AtomicStateCommit)).toThrow();
    expect(getter).not.toHaveBeenCalled();
    expect(fs.readFileSync(f.manifest)).toEqual(before);
    expect(fs.readdirSync(path.join(path.dirname(f.manifest), 'blocks'))).toEqual(names);
  });

  it('重复ID/无完整词条/总量超限不发布任何新块', () => {
    const f = fixture();
    const before = fs.readdirSync(path.join(path.dirname(f.manifest), 'blocks'));
    for (const terms of [
      [term(), term()],
      [{ id: 'custom-one', author: 'self', name: '缺词条' }],
      Array.from({ length: 129 }, (_, i) => term('custom-' + i)),
    ])
      expect(() =>
        f.store.commit({ ...f.store.beginOperation(), glossary: terms as TranslationGlossary[] }),
      ).toThrow();
    expect(fs.readdirSync(path.join(path.dirname(f.manifest), 'blocks'))).toEqual(before);
  });

  it('selected block硬链接与目录junction拒绝，持有的文件不被覆盖', () => {
    const f = fixture();
    const block = path.join(path.dirname(f.manifest), 'blocks', manifest(f.manifest).settings.name);
    fs.linkSync(block, path.join(f.root, 'extra-link'));
    expect(() => f.store.readSettings()).toThrow('unsafe-path');
    const parent = directory();
    const junction = path.join(parent, 'linked');
    fs.symlinkSync(f.root, junction, process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => new TranslationAtomicStateStore(junction, initial)).toThrow('unsafe-path');
    expect(() => new TranslationAtomicStateStore('relative', initial)).toThrow('unsafe-path');
  });

  it('no-replace发布失败不覆写已有块，manifest继续旧态', () => {
    const f = fixture();
    const before = f.store.readPair();
    const nativeLink = fs.linkSync;
    let collision: string | undefined;
    vi.spyOn(fs, 'linkSync').mockImplementation((source, target) => {
      collision = String(target);
      fs.writeFileSync(target, '未知占用字节', { flag: 'wx' });
      nativeLink(source, target);
    });
    expect(() => f.store.commit(dual(f.store))).toThrow('io');
    expect(collision).toBeDefined();
    expect(fs.readFileSync(collision!, 'utf8')).toBe('未知占用字节');
    expect(f.store.readPair()).toEqual(before);
  });

  it('同进程重入写/GC受共享门拒绝，外部manifest变更在最终CAS检出', () => {
    const action = { current: undefined as (() => void) | undefined };
    const f = fixture((point) => {
      if (point === 'before-manifest-publish') action.current?.();
    });
    const other = new TranslationAtomicStateStore(f.root, initial);
    const op = other.beginOperation();
    action.current = () => {
      expect(() => other.commit({ ...op, settings: initial })).toThrow('busy');
      expect(() => other.collectGarbage()).toThrow('busy');
      const bytes = fs.readFileSync(f.manifest);
      fs.writeFileSync(f.manifest, bytes);
    };
    expect(() => f.store.commit(dual(f.store))).toThrow('conflict');
    expect(other.readPair()).toMatchObject({
      generation: 1,
      settingsRevision: 0,
      glossaryRevision: 0,
    });
  });

  it.each(['temporary-manifest', 'new-block', 'unchanged-block'] as const)(
    '发布前%s被外部替换必须拒绝且manifest字节保持旧态',
    (target) => {
      const action = { current: undefined as (() => void) | undefined };
      const f = fixture((point) => {
        if (point === 'before-manifest-publish') action.current?.();
      });
      const before = fs.readFileSync(f.manifest);
      const oldRefs = manifest(f.manifest);
      const root = path.dirname(f.manifest);
      const blockRoot = path.join(root, 'blocks');
      action.current = () => {
        const temporary = fs.readdirSync(root).find((name) => name.startsWith('.pending-'))!;
        const nextRefs = manifest(path.join(root, temporary));
        const file =
          target === 'temporary-manifest'
            ? path.join(root, temporary)
            : path.join(
                blockRoot,
                target === 'new-block' ? nextRefs.settings.name : oldRefs.glossary.name,
              );
        fs.writeFileSync(file, '{unknown}');
      };
      expect(() =>
        f.store.commit({
          ...f.store.beginOperation(),
          settings: { ...initial, targetLanguage: 'ja' },
        }),
      ).toThrow();
      expect(fs.readFileSync(f.manifest)).toEqual(before);
    },
  );

  it('GC保留当前/跨实例pin/未知与临时原件，释放后才回收未引用合法块', () => {
    const f = fixture();
    const held = f.store.pin();
    const other = new TranslationAtomicStateStore(f.root, initial);
    other.commit(dual(other));
    const blocks = path.join(path.dirname(f.manifest), 'blocks');
    fs.writeFileSync(path.join(blocks, '.pending-preserved'), '失败原件');
    fs.writeFileSync(path.join(blocks, 'unknown.txt'), '未知文件');
    expect(other.collectGarbage()).toEqual({ removed: 0, retained: 9, failed: 0 });
    held.dispose();
    held.dispose();
    expect(other.collectGarbage()).toEqual({ removed: 2, retained: 7, failed: 0 });
    expect(other.readPair()).toMatchObject({ settingsRevision: 1, glossaryRevision: 1 });
    expect(fs.readFileSync(path.join(blocks, '.pending-preserved'), 'utf8')).toBe('失败原件');
  });

  it('GC删除失败仅保留孤儿，不撤销已提交状态', () => {
    let armed = false;
    const f = fixture((point) => {
      if (armed && point === 'before-gc-delete') throw Error('GC故障');
    });
    const request = dual(f.store);
    f.store.commit(request);
    armed = true;
    expect(f.store.collectGarbage()).toEqual({ removed: 0, retained: 5, failed: 2 });
    expect(f.store.operationStatus(request.operationId).status).toBe('committed');
    armed = false;
    expect(f.store.collectGarbage().removed).toBe(2);
  });
});
