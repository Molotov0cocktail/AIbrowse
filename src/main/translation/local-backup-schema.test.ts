import { describe, expect, it } from 'vitest';
import {
  parseLocalBackup,
  exportLocalBackup,
  mergeBackupGlossaries,
  prepareLocalBackup,
} from './local-backup-schema';
import type { TranslationClientSettings } from './client-settings';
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
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const library = (entries: { k: string; v?: string; tl?: string; domain?: string }[]) => ({
  id: 'default',
  author: 'self' as const,
  name: '本机',
  glossaries: entries,
});
describe('本机安全备份纯协议', () => {
  it('原字幕自动和禁用差量独立往返，未知字幕字段仅在旧格式明示排除', () => {
    const settings = {
      ...initial,
      generalRule: {
        enableSubtitle: true,
        'subtitleRule.add': { autoEnableSubtitle: false, disabled: true },
      },
    };
    const exported = exportLocalBackup(settings, null, '2026-11-08T00:00:00.000Z');
    expect(parseLocalBackup(exported, initial, false).settings.generalRule).toEqual(
      settings.generalRule,
    );
    const legacy = parseLocalBackup(
      bytes({
        ...settings,
        generalRule: {
          ...settings.generalRule,
          'subtitleRule.add': {
            ...settings.generalRule['subtitleRule.add'],
            youtubeAutoEnableSubtitle: true,
          },
        },
      }),
      initial,
      false,
    );
    expect(legacy.settings.generalRule).toEqual(settings.generalRule);
    expect(legacy.excluded.unsupported).toBe(1);
    expect(() =>
      parseLocalBackup(
        bytes({ ...settings, generalRule: { 'subtitleRule.add': { disabled: 'false' } } }),
        initial,
        false,
      ),
    ).toThrow();
  });
  it('128库及满额metadata不挤占原词条预算', () => {
    const localized = Object.fromEntries(
      Array.from({ length: 64 }, (_, i) => [
        'en-' + String(i).padStart(3, '0'),
        { name: 'n', description: 'd' },
      ]),
    );
    const libraries = Array.from({ length: 128 }, (_, n) => ({
      ...library(
        Array.from({ length: n === 0 ? 188 : 156 }, (_, i) => ({
          k: String(i),
          v: 'v',
          tl: 'en',
          domain: 'a',
        })),
      ),
      id: 'custom-' + n,
      matches: Array.from({ length: 128 }, () => '*'),
      langs: Array.from({ length: 64 }, () => 'en'),
      i18ns: localized,
    }));
    expect(
      parseLocalBackup(
        exportLocalBackup(initial, libraries, '2026-11-08T00:00:00.000Z'),
        initial,
        true,
      ).terms,
    ).toHaveLength(128);
  });
  it('文件和节点预算在解析对象前拒绝，字符串中的括号不计深度', () => {
    expect(() => parseLocalBackup(new Uint8Array(12 * 1024 * 1024 + 1), initial, false)).toThrow();
    expect(() =>
      parseLocalBackup(Buffer.from('{"unknown":[' + '0,'.repeat(200000) + '0]}'), initial, false),
    ).toThrow();
    expect(
      parseLocalBackup(bytes({ unknown: '['.repeat(100) }), initial, false).excluded.unsupported,
    ).toBe(1);
    for (const text of [
      '{"x":1,"x":2}',
      '{"x":{"a":1,"\\u0061":2}}',
      '{"x":01}',
      '{"x":1}x',
      '{"x":NaN}',
    ])
      expect(() => parseLocalBackup(Buffer.from(text), initial, false)).toThrow();
  });
  it('隐藏字段不回显名字，非法批准嵌套字段不忽略', () => {
    const parsed = parseLocalBackup(
      bytes({ APIKEY: 'secret', arbitrarySecretName: 'body', arbitrary: 'private' }),
      initial,
      false,
    );
    expect(parsed.excluded).toEqual({ sensitive: 2, unsupported: 1 });
    expect(JSON.stringify(parsed)).not.toMatch(/APIKEY|arbitrary|secret|private/);
    expect(() =>
      parseLocalBackup(bytes({ generalRule: { mouseHoverHoldKey: 'evil' } }), initial, false),
    ).toThrow();
    expect(() =>
      exportLocalBackup(
        { ...initial, pcFloatBall: { enable: true, APIKEY: 'evil' } } as TranslationClientSettings,
        null,
        '2026-11-08T00:00:00.000Z',
      ),
    ).toThrow();
  });
  it('原嵌套未支持字段明示排除，host闭合格式拒绝扩展', () => {
    const original = {
      ...initial,
      pcFloatBall: { enable: false, unknown: 'PRIVATE' },
      generalRule: {
        mouseHoverHoldKey: 'Ctrl',
        unsupported: 'PRIVATE',
        'selectionTranslation.add': { enable: true, APIKEY: 'SECRET' },
      },
      userTranslationServices: { unknownService: 'PRIVATE' },
    };
    const parsed = parseLocalBackup(bytes(original), initial, false);
    expect(parsed.excluded).toEqual({ sensitive: 1, unsupported: 3 });
    expect(parsed.settings).toMatchObject({
      pcFloatBall: { enable: false },
      generalRule: { mouseHoverHoldKey: 'Ctrl', 'selectionTranslation.add': { enable: true } },
    });
    expect(JSON.stringify(parsed)).not.toMatch(/PRIVATE|SECRET|APIKEY|unknownService/);
    const marker = {
      version: 1,
      scope: 'local-safe-settings',
      exportedAt: '2026-11-08T00:00:00.000Z',
    };
    expect(() =>
      parseLocalBackup(bytes({ ...original, aibrowseBackup: marker }), initial, false),
    ).toThrow();
    expect(() =>
      parseLocalBackup(
        bytes({ ...initial, aibrowseBackup: marker, unexpected: 'x' }),
        initial,
        false,
      ),
    ).toThrow();
  });
  it('原独立服务inherit旧type与配对ID往返为canonical', () => {
    const parsed = parseLocalBackup(
      bytes({
        ...initial,
        inputTranslationService: 'custom',
        mouseHoverTranslationService: 'bing',
        userTranslationServices: {
          inputTranslationService: 'inherit',
          mouseHoverTranslationService: 'bing-free',
        },
      }),
      initial,
      false,
    );
    expect(parsed.settings).toMatchObject({
      inputTranslationService: 'inherit',
      mouseHoverTranslationService: 'bing',
    });
    expect(() =>
      parseLocalBackup(
        bytes({
          ...initial,
          inputTranslationService: 'google',
          userTranslationServices: { inputTranslationService: 'bing-free' },
        }),
        initial,
        false,
      ),
    ).toThrow();
  });
  it('词条临时ID不进入导出，现有时钟不进入差异', () => {
    const term = {
      ...library([{ k: 'a' }]),
      lastUserOpTime: '123',
      glossaries: [{ k: 'a', id: 42 }],
    };
    const encoded = exportLocalBackup(initial, [term], '2026-11-08T00:00:00.000Z');
    expect(Buffer.from(encoded).toString()).not.toMatch(/lastUserOpTime|42/);
    const parsed = parseLocalBackup(encoded, initial, true);
    expect(prepareLocalBackup(parsed, initial, [term]).counts).toEqual({
      added: 0,
      changed: 0,
      unchanged: 1,
    });
  });
  it('8MiB规范词库预算和库数量生效', () => {
    const huge = library(
      Array.from({ length: 2100 }, (_, i) => ({ k: String(i), v: 'x'.repeat(4096) })),
    );
    expect(() => exportLocalBackup(initial, [huge], '2026-11-08T00:00:00.000Z')).toThrow();
    expect(() =>
      mergeBackupGlossaries(
        [],
        Array.from({ length: 129 }, (_, i) => ({ ...library([]), id: 'custom-' + i })),
      ),
    ).toThrow();
  });
  it('全部已支持设置精确往返，保留canonical服务', () => {
    const settings: TranslationClientSettings = {
      ...initial,
      service: 'aibrowse-model',
      confirmSupportMouse: true,
      popupMode: 'simple',
      simpleModeDisabledFeatures: ['hover', 'input'],
      enableInputTranslation: true,
      enableInputTranslationWithoutTriggerKey: false,
      inputTranslationMode: 'translation',
      inputTargetLanguage: 'ja',
      enableEnToZhInputTargetLang: true,
      inputTranslationService: 'inherit',
      mouseHoverTranslationService: 'bing',
      generalRule: {
        mouseHoverHoldKey: 'Ctrl',
        mouseHoverPreferenceKey: 'Off',
        'selectionTranslation.add': {
          service: 'google',
          enable: true,
          triggerMode: 'icon',
          triggerModeForIcon: 'hover',
          enableWhenSameLanguage: false,
          enableAutoRead: false,
        },
      },
      pcFloatBall: { enable: false, sidePanelEntry: 'pin' },
    };
    expect(
      parseLocalBackup(exportLocalBackup(settings, [], '2026-11-08T00:00:00.000Z'), initial, true)
        .settings,
    ).toEqual(settings);
  });
  it('修复原k-only跨语言和域丢失', () => {
    const old = library([
      { k: 'x', v: 'en', tl: 'en' },
      { k: 'x', v: 'ja', tl: 'ja' },
      { k: 'x', v: 'domain', tl: 'en', domain: 'a' },
    ]);
    expect(
      mergeBackupGlossaries([old], [library([{ k: 'x', v: 'new', tl: 'fr' }])])[0]?.glossaries,
    ).toHaveLength(4);
  });
  it('原service三字段一致并排除秘密正文', () => {
    const parsed = parseLocalBackup(
      bytes({
        ...initial,
        service: 'aibrowse-model',
        translationService: 'custom',
        userTranslationServices: { translationService: 'custom1' },
        translationServices: { custom1: { APIKEY: 'SECRET' } },
        body: 'BODY',
      }),
      initial,
      true,
    );
    expect(parsed.settings.service).toBe('aibrowse-model');
    expect(JSON.stringify(parsed)).not.toMatch(/SECRET|BODY|APIKEY/);
    expect(parsed.excluded.sensitive).toBe(2);
  });
  it('未知和相冲突的服务不偷偷恢复默认', () => {
    for (const extra of [
      { translationService: 'unknown' },
      { service: 'bing', translationService: 'google' },
      { translationService: 'custom', userTranslationServices: { translationService: 'custom2' } },
    ])
      expect(() => parseLocalBackup(bytes({ ...initial, ...extra }), initial, true)).toThrow();
  });
  it('拒绝等价重复键、超深、非法UTF8及日期', () => {
    expect(() =>
      parseLocalBackup(Buffer.from('{"terms":null,"\\u0074erms":{}}'), initial, false),
    ).toThrow();
    expect(() =>
      parseLocalBackup(Buffer.from('['.repeat(33) + '0' + ']'.repeat(33)), initial, true),
    ).toThrow();
    expect(() => parseLocalBackup(new Uint8Array([0xc0, 0xaf]), initial, true)).toThrow();
    expect(() => exportLocalBackup(initial, null, '2026-02-30T00:00:00.000Z')).toThrow();
  });
  it('不包含术语不参与计划，空列表不删现库', () => {
    const parsed = parseLocalBackup(bytes({ ...initial, terms: 'invalid' }), initial, false);
    expect(prepareLocalBackup(parsed, initial, [library([])]).glossary).toBeNull();
    const empty = parseLocalBackup(
      bytes({ ...initial, terms: { version: 1, data: [] } }),
      initial,
      true,
    );
    expect(prepareLocalBackup(empty, initial, [library([])]).glossary).toEqual([library([])]);
  });
  it('原Q4保留当前开关、导入metadata，新库默认值', () => {
    const old = {
      ...library([{ k: 'a', v: 'old' }]),
      active: false,
      useTermNameAsDomain: true,
      description: 'old',
    };
    const incoming = {
      ...library([{ k: 'a', v: 'new' }, { k: 'b' }]),
      name: '新名',
      active: true,
      useTermNameAsDomain: false,
    };
    const result = mergeBackupGlossaries([old], [incoming])[0];
    expect(result).toMatchObject({
      name: '新名',
      active: false,
      useTermNameAsDomain: true,
      glossaries: [{ k: 'a', v: 'new' }, { k: 'b' }],
    });
    expect(result).not.toHaveProperty('description');
    expect(mergeBackupGlossaries([], [incoming])[0]).toMatchObject({
      active: true,
      useTermNameAsDomain: false,
    });
  });
  it('冲突重复身份与重复库拒绝，导出不含时钟及条目ID', () => {
    expect(() =>
      mergeBackupGlossaries(
        [
          library([
            { k: 'x', v: 'a' },
            { k: 'x', v: 'b' },
          ]),
        ],
        [],
      ),
    ).toThrow();
    expect(() => mergeBackupGlossaries([], [library([]), library([])])).toThrow();
    const output = exportLocalBackup(
      initial,
      [{ ...library([{ k: 'a' }]), lastUserOpTime: '123' }],
      '2026-11-08T00:00:00.000Z',
    );
    expect(Buffer.from(output).toString()).not.toContain('lastUserOpTime');
  });
  it('非法支持字段整次失败、原未包含字段用初始值', () => {
    expect(() =>
      parseLocalBackup(bytes({ targetLanguage: 'auto', unknown: 'secret' }), initial, false),
    ).toThrow();
    expect(
      parseLocalBackup(bytes({ translationMode: 'translation' }), initial, false).settings,
    ).toEqual({ ...initial, translationMode: 'translation' });
  });
  it('完整20000条四字段最大数量通过，超过数量拒绝', () => {
    const terms = Array.from({ length: 2 }, (_, n) => ({
      ...library(
        Array.from({ length: 10000 }, (_, i) => ({ k: String(i), v: 'v', tl: 'en', domain: 'a' })),
      ),
      id: 'custom-' + n,
    }));
    expect(
      parseLocalBackup(exportLocalBackup(initial, terms, '2026-11-08T00:00:00.000Z'), initial, true)
        .terms,
    ).toHaveLength(2);
    expect(() =>
      mergeBackupGlossaries(terms, [{ ...library([{ k: 'extra' }]), id: 'custom-extra' }]),
    ).toThrow();
  });
});
