import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  TranslationAtomicStateStore,
  type AtomicStateCheckpoint,
} from '../../src/main/translation/atomic-state-store';
import {
  TranslationClientSettingsStore,
  type TranslationClientSettings,
} from '../../src/main/translation/client-settings';

const evidence = path.resolve('log/translation-integration-20261107');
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
function fixture(point?: (point: AtomicStateCheckpoint) => void) {
  const root = path.join(evidence, 'atomic-state-independent-' + randomUUID());
  fs.mkdirSync(root);
  const store = new TranslationAtomicStateStore(root, initial, point);
  const manifestFile = path.join(root, 'atomic-state-v1', 'manifest.json');
  const blocks = path.join(root, 'atomic-state-v1', 'blocks');
  type Ref = { name: string };
  type History = { state: { entries?: { reference: Ref }[]; batches?: { reference: Ref }[] } };
  const selectedFiles = () => {
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as {
      settings: Ref;
      glossary: Ref;
      settingsHistory: Ref;
      termHistory: Ref;
    };
    const read = (ref: Ref): History =>
      JSON.parse(fs.readFileSync(path.join(blocks, ref.name), 'utf8')) as History;
    const references = [
      manifest.settings,
      manifest.glossary,
      manifest.settingsHistory,
      manifest.termHistory,
    ];
    for (const value of read(manifest.settingsHistory).state.entries ?? [])
      references.push(value.reference);
    for (const value of read(manifest.termHistory).state.batches ?? [])
      references.push(value.reference);
    return [...new Set(references.map(({ name }) => path.join(blocks, name)))];
  };
  return { root, store, manifestFile, selectedFiles };
}
afterEach(() => vi.restoreAllMocks());

describe('独立原子存储审核反例', () => {
  it('已释放pin重复dispose不能撤销下一代pin的GC保护', () => {
    const f = fixture();
    const oldPin = f.store.pin();
    oldPin.dispose();
    const activePin = f.store.pin();
    const files = f.selectedFiles();
    oldPin.dispose();
    f.store.commit({
      ...f.store.beginOperation(),
      settings: initial,
      touchSettings: true,
      glossary: [{ id: 'custom-review', author: 'self', name: '独立合成', glossaries: [] }],
    });
    try {
      expect(f.selectedFiles()).not.toContain(files[0]);
      expect(f.store.collectGarbage().failed).toBe(0);
      expect(files.every((file) => fs.existsSync(file))).toBe(true);
    } finally {
      activePin.dispose();
    }
    expect(f.store.collectGarbage().removed).toBeGreaterThan(0);
    expect(fs.existsSync(files[0])).toBe(false);
  });

  it('ABA设置提交后旧operation仍为unknown并且不重新发布', () => {
    const f = fixture();
    const first = { ...f.store.beginOperation(), settings: { ...initial, targetLanguage: 'ja' } };
    f.store.commit(first);
    f.store.commit({ ...f.store.beginOperation(), settings: initial });
    const before = fs.readFileSync(f.manifestFile);
    expect(f.store.operationStatus(first.operationId).status).toBe('unknown');
    expect(() => f.store.commit(first)).toThrow('conflict');
    expect(fs.readFileSync(f.manifestFile)).toEqual(before);
  });

  it('旧配置在准备迁移后被替换拒绝，外部新字节不被覆盖', () => {
    const root = path.join(evidence, 'atomic-state-independent-' + randomUUID());
    fs.mkdirSync(root);
    const file = path.join(root, 'client.json');
    new TranslationClientSettingsStore(file, initial).save(0, initial);
    const external = JSON.stringify({ version: 2, revision: 2, values: initial });
    expect(
      () =>
        new TranslationAtomicStateStore(root, initial, (at) => {
          if (at === 'bootstrap-prepared') fs.writeFileSync(file, external);
        }),
    ).toThrow('conflict');
    expect(fs.readFileSync(file, 'utf8')).toBe(external);
    expect(fs.existsSync(path.join(root, 'atomic-state-v1.marker.json'))).toBe(false);
    expect(new TranslationAtomicStateStore(root, initial).readSettings().revision).toBe(2);
  });

  it('GC末端被替换的候选原件不得删除', () => {
    const action: { current?: () => void } = {};
    const f = fixture((at) => {
      if (at === 'before-gc-delete') action.current?.();
    });
    const file = f.selectedFiles()[0]!;
    f.store.commit({ ...f.store.beginOperation(), settings: initial, touchSettings: true });
    expect(f.selectedFiles()).not.toContain(file);
    action.current = () => fs.writeFileSync(file, '外部合成字节');
    const report = f.store.collectGarbage();
    expect(report.failed).toBeGreaterThan(0);
    expect(report.removed).toBe(0);
    expect(fs.readFileSync(file, 'utf8')).toBe('外部合成字节');
    expect(f.store.readSettings()).toMatchObject({ revision: 1, values: initial });
  });

  it('manifest发布后marker改变不能虚报提交成功或回退旧文件', () => {
    let armed = false;
    const f = fixture((at) => {
      if (armed && at === 'manifest-published')
        fs.writeFileSync(path.join(f.root, 'atomic-state-v1.marker.json'), '{}');
    });
    const request = { ...f.store.beginOperation(), settings: { ...initial, targetLanguage: 'ja' } };
    armed = true;
    expect(() => f.store.commit(request)).toThrow('corrupt');
    expect(() => f.store.operationStatus(request.operationId)).toThrow('corrupt');
    expect(() => new TranslationAtomicStateStore(f.root, initial)).toThrow('corrupt');
  });

  it('Windows扩展路径入口明确拒绝并保持原有pin保护', () => {
    if (process.platform !== 'win32') return;
    const f = fixture();
    const pin = f.store.pin();
    const original = f.selectedFiles();
    const alias = path.toNamespacedPath(f.root);
    expect(fs.statSync(alias, { bigint: true }).ino).toBe(
      fs.statSync(f.root, { bigint: true }).ino,
    );
    expect(() => new TranslationAtomicStateStore(alias, initial)).toThrow('io');
    f.store.commit({ ...f.store.beginOperation(), settings: initial, touchSettings: true });
    try {
      expect(f.selectedFiles()).not.toContain(original[0]);
      expect(f.store.collectGarbage().failed).toBe(0);
      expect(original.every((file) => fs.existsSync(file))).toBe(true);
    } finally {
      pin.dispose();
    }
    expect(f.store.collectGarbage().removed).toBeGreaterThan(0);
    expect(fs.existsSync(original[0])).toBe(false);
  });
});
