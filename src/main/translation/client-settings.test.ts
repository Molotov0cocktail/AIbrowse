import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  TranslationClientSettingsStore,
  createInitialClientSettings,
  parseClientSettings,
  parsePersistedClientSettings,
} from './client-settings';
const roots: string[] = [];
const initial = {
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  interfaceLanguage: 'zh-CN',
  translationMode: 'dual' as const,
  translationPosition: 'after' as const,
  translationTheme: 'none',
  pcFloatBall: { enable: true },
};
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'translation-settings-'));
  roots.push(dir);
  const file = path.join(dir, 'settings.json');
  return { dir, file, store: new TranslationClientSettingsStore(file, initial) };
}
afterEach(() => {
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
describe('原客户端非敏感设置', () => {
  it('纯持久化parser拒绝对象枚举且不执行转换方法', () => {
    let conversions = 0;
    const hostile = {
      toString() {
        conversions++;
        return 'google';
      },
    };
    expect(() => parseClientSettings({ ...initial, service: hostile })).toThrow();
    expect(() =>
      parsePersistedClientSettings({ version: hostile, revision: 1, values: initial }),
    ).toThrow();
    expect(conversions).toBe(0);
  });
  it.each([true, false])(
    '原鼠标支持%s只保存可选布尔，跨实例保持并拒陈旧CAS',
    (confirmSupportMouse) => {
      const f = fixture();
      expect(f.store.read().values).not.toHaveProperty('confirmSupportMouse');
      const saved = f.store.save(0, { ...initial, confirmSupportMouse });
      expect(saved.values).toMatchObject({ confirmSupportMouse });
      const other = new TranslationClientSettingsStore(f.file, initial);
      expect(other.read()).toEqual(saved);
      const bytes = fs.readFileSync(f.file);
      expect(() =>
        other.save(0, { ...initial, confirmSupportMouse: !confirmSupportMouse }),
      ).toThrow('conflict');
      expect(fs.readFileSync(f.file)).toEqual(bytes);
      expect(fs.readdirSync(f.dir)).toEqual(['settings.json']);
    },
  );
  it('原鼠标支持拒类型/额外localConfig/访问器且不执行转换或写盘', () => {
    const f = fixture();
    let calls = 0;
    for (const confirmSupportMouse of [undefined, null, 0, 1, 'true', {}, []])
      expect(() => f.store.save(0, { ...initial, confirmSupportMouse })).toThrow('invalid');
    expect(() =>
      f.store.save(0, {
        ...initial,
        get confirmSupportMouse() {
          calls++;
          return true;
        },
      }),
    ).toThrow('invalid');
    expect(() =>
      f.store.save(0, { ...initial, confirmSupportMouse: true, localConfig: { token: 'fixture' } }),
    ).toThrow('invalid');
    expect(calls).toBe(0);
    expect(fs.existsSync(f.file)).toBe(false);
  });
  it('交互偏好跨实例保存与CAS，非法嵌套数据不落盘', () => {
    const f = fixture();
    const values = {
      ...initial,
      popupMode: 'simple',
      inputTranslationService: 'bing',
      generalRule: { 'selectionTranslation.add': { enable: false } },
      simpleModeDisabledFeatures: ['hover', 'input'],
    };
    const saved = f.store.save(0, values);
    const other = new TranslationClientSettingsStore(f.file, initial);
    expect(other.read()).toEqual(saved);
    const bytes = fs.readFileSync(f.file);
    expect(() => other.save(0, values)).toThrow('conflict');
    expect(() =>
      other.save(1, {
        ...values,
        generalRule: { 'selectionTranslation.add': { apiKey: 'synthetic' } },
      }),
    ).toThrow('invalid');
    expect(fs.readFileSync(f.file)).toEqual(bytes);
    expect(fs.readdirSync(f.dir)).toEqual(['settings.json']);
    const changed = other.save(1, { ...values, enableInputTranslation: false });
    expect(f.store.read()).toEqual(changed);
  });
  it.each([1, 2])('旧v%s读取不补交互默认，不修改文件字节', (version) => {
    const f = fixture();
    const bytes = Buffer.from(
      JSON.stringify(
        {
          version,
          revision: 3,
          values: version === 1 ? initial : { ...initial, service: 'google' },
        },
        null,
        2,
      ),
    );
    fs.writeFileSync(f.file, bytes);
    const loaded = f.store.read();
    expect(Object.keys(loaded.values).sort()).toEqual([...Object.keys(initial), 'service'].sort());
    expect(fs.readFileSync(f.file)).toEqual(bytes);
  });
  it.each(['hidden', 'hover', 'pin'] as const)(
    '侧栏入口%s保存CAS并跨实例保持，enable不变',
    (sidePanelEntry) => {
      const f = fixture();
      const saved = f.store.save(0, { ...initial, pcFloatBall: { enable: false, sidePanelEntry } });
      expect(saved.values.pcFloatBall).toEqual({ enable: false, sidePanelEntry });
      const second = new TranslationClientSettingsStore(f.file, initial);
      expect(second.read().values.pcFloatBall).toEqual({ enable: false, sidePanelEntry });
      const bytes = fs.readFileSync(f.file);
      expect(() =>
        second.save(0, { ...initial, pcFloatBall: { enable: true, sidePanelEntry: 'hidden' } }),
      ).toThrow('conflict');
      expect(fs.readFileSync(f.file)).toEqual(bytes);
    },
  );
  it.each([1, 2] as const)('旧v%s缺侧栏入口时读取不插默认且文件字节不变', (version) => {
    const f = fixture();
    const values = version === 1 ? initial : { ...initial, service: 'google' };
    const bytes = Buffer.from(JSON.stringify({ version, revision: 4, values }, null, 2) + '\n');
    fs.writeFileSync(f.file, bytes);
    const result = f.store.read();
    expect(result.values.pcFloatBall).toEqual({ enable: true });
    expect(Object.hasOwn(result.values.pcFloatBall, 'sidePanelEntry')).toBe(false);
    expect(result.values.service).toBe(version === 1 ? 'aibrowse-model' : 'google');
    expect(fs.readFileSync(f.file)).toEqual(bytes);
    expect(fs.readdirSync(f.dir)).toEqual(['settings.json']);
    expect(f.store.save(4, result.values).values.pcFloatBall).toEqual({ enable: true });
  });
  it('侧栏入口拒错误枚举/额外字段/继承和访问器，访问器不执行', () => {
    const f = fixture();
    let reads = 0;
    const nestedGetter = {
      enable: true,
      get sidePanelEntry() {
        reads++;
        return 'pin';
      },
    };
    const rootGetter = {
      ...initial,
      get pcFloatBall() {
        reads++;
        return { enable: true, sidePanelEntry: 'pin' };
      },
    };
    for (const pcFloatBall of [
      { enable: true, sidePanelEntry: undefined },
      { enable: true, sidePanelEntry: null },
      { enable: true, sidePanelEntry: 'auto' },
      { enable: true, sidePanelEntry: true },
      {
        enable: true,
        sidePanelEntry: {
          toString() {
            reads++;
            return 'pin';
          },
        },
      },
      { enable: true, sidePanelEntry: 'pin', enableSidePanel: true },
      Object.assign(Object.create({ sidePanelEntry: 'pin' }), { enable: true }),
      nestedGetter,
    ])
      expect(() => f.store.save(0, { ...initial, pcFloatBall })).toThrow('invalid');
    expect(() => f.store.save(0, rootGetter)).toThrow('invalid');
    expect(reads).toBe(0);
    expect(fs.existsSync(f.file)).toBe(false);
  });
  it('旧v1七字段无损读迁移且不写盘，新用户Google；下一CAS写v2', () => {
    const f = fixture();
    const old = JSON.stringify({ version: 1, revision: 7, values: initial });
    fs.writeFileSync(f.file, old);
    expect(f.store.read()).toEqual({
      version: 2,
      revision: 7,
      values: { ...initial, service: 'aibrowse-model' },
    });
    expect(fs.readFileSync(f.file, 'utf8')).toBe(old);
    const saved = f.store.save(7, { ...f.store.read().values, service: 'bing' });
    expect(saved.version).toBe(2);
    expect(f.store.read().values.service).toBe('bing');
    expect(() => f.store.save(7, initial)).toThrow('conflict');
    expect(
      createInitialClientSettings(
        { translationMode: 'dual', translationPosition: 'after', pcFloatBall: { enable: true } },
        { targetLanguage: 'ja', interfaceLanguage: 'en' },
      ).service,
    ).toBe('google');
    expect(() => f.store.save(8, { ...initial, service: 'arbitrary' })).toThrow();
  });
  it('原默认字段与主进程显式locale生成初值', () => {
    expect(
      createInitialClientSettings(
        { translationMode: 'dual', translationPosition: 'after', pcFloatBall: { enable: true } },
        { targetLanguage: 'ja', interfaceLanguage: 'zh-CN' },
      ),
    ).toMatchObject({ targetLanguage: 'ja', sourceLanguage: 'auto', translationTheme: 'none' });
    expect(() =>
      createInitialClientSettings({}, { targetLanguage: 'ja', interfaceLanguage: 'zh-CN' }),
    ).toThrow();
  });
  it('保存后跨实例重读；版本CAS不覆盖并发更新', () => {
    const f = fixture();
    const second = new TranslationClientSettingsStore(f.file, initial);
    expect(f.store.read().revision).toBe(0);
    expect(f.store.save(0, { ...initial, translationMode: 'translation' }).revision).toBe(1);
    expect(second.read().values.translationMode).toBe('translation');
    expect(() => second.save(0, initial)).toThrow('conflict');
    expect(second.save(1, { ...initial, pcFloatBall: { enable: false } }).revision).toBe(2);
    expect(f.store.read().values.pcFloatBall.enable).toBe(false);
    expect(fs.readdirSync(f.dir)).toEqual(['settings.json']);
  });
  it('损坏文件failclosed，不覆盖或假成功', () => {
    const f = fixture();
    fs.writeFileSync(f.file, '{"broken"');
    expect(() => f.store.read()).toThrow('corrupt');
    expect(() => f.store.save(0, initial)).toThrow('corrupt');
    expect(fs.readFileSync(f.file, 'utf8')).toBe('{"broken"');
  });
  it('应用重新取得单实例所有权后不受旧文件锁阻塞，也不删除遗留原件', () => {
    const f = fixture();
    fs.writeFileSync(f.file + '.lock', '');
    expect(f.store.save(0, initial).revision).toBe(1);
    expect(fs.readFileSync(f.file + '.lock', 'utf8')).toBe('');
  });
  it('未知Key/account/正文/服务端点和嵌套字段拒绝', () => {
    const f = fixture();
    for (const extra of [
      { apiKey: 'secret' },
      { token: 'secret' },
      { account: {} },
      { text: 'body' },
      { translationServices: {} },
      { 'pcFloatBall.add': { enable: true } },
      { 'pcFloatBall.add': { clickType: 'popup' } },
      { pcFloatBall: { enable: true, token: 'secret' } },
      { pcFloatBall: { enable: true, clickType: 'popup' } },
      { pcFloatBall: { enable: 'true' } },
    ])
      expect(() => f.store.save(0, { ...initial, ...extra })).toThrow('invalid');
    expect(fs.existsSync(f.file)).toBe(false);
    expect(() =>
      parseClientSettings({ ...initial, translationMode: { toString: () => 'dual' } }),
    ).toThrow('invalid');
  });
  it('相对路径、目录、hardlink、目录junction均拒绝', () => {
    const f = fixture();
    expect(() => new TranslationClientSettingsStore('relative.json', initial)).toThrow(
      'unsafe-path',
    );
    fs.mkdirSync(f.file);
    expect(() => f.store.read()).toThrow('unsafe-path');
    fs.rmdirSync(f.file);
    const original = path.join(f.dir, 'original');
    fs.writeFileSync(original, '{}');
    fs.linkSync(original, f.file);
    expect(() => f.store.read()).toThrow('unsafe-path');
    const parent = path.join(f.dir, 'real');
    fs.mkdirSync(parent);
    const link = path.join(f.dir, 'link');
    fs.symlinkSync(parent, link, process.platform === 'win32' ? 'junction' : 'dir');
    expect(
      () => new TranslationClientSettingsStore(path.join(link, 'settings.json'), initial),
    ).toThrow('unsafe-path');
  });
});
