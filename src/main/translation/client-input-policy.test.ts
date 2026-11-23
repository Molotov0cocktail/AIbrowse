import { describe, expect, it } from 'vitest';
import { CLIENT_INPUT_LANGUAGES, resolveClientInputPolicy } from './client-input-policy';
import type { ClientSettingsSnapshot } from './client-settings';
const snapshot: ClientSettingsSnapshot = {
  version: 2,
  revision: 0,
  values: {
    service: 'bing',
    sourceLanguage: 'auto',
    targetLanguage: 'zh-CN',
    interfaceLanguage: 'zh-CN',
    translationMode: 'dual',
    translationPosition: 'after',
    translationTheme: 'none',
    pcFloatBall: { enable: true },
  },
};
describe('输入用途的主进程冻结策略', () => {
  it('保留原缺省目标en及继承服务，独立服务仅由设置选定', () => {
    expect(resolveClientInputPolicy(snapshot)).toEqual({
      service: 'bing',
      inputTargetLanguage: 'en',
    });
    expect(
      resolveClientInputPolicy({
        ...snapshot,
        values: {
          ...snapshot.values,
          inputTranslationService: 'aibrowse-model',
          inputTargetLanguage: 'ja',
        },
      }),
    ).toEqual({ service: 'aibrowse-model', inputTargetLanguage: 'ja' });
  });
  it('简单模式缺省停用输入；明确移除input后生效，关闭输入始终拒绝', () => {
    const simple = { ...snapshot, values: { ...snapshot.values, popupMode: 'simple' as const } };
    expect(resolveClientInputPolicy(simple)).toBeNull();
    expect(
      resolveClientInputPolicy({
        ...simple,
        values: { ...simple.values, simpleModeDisabledFeatures: ['selection'] },
      }),
    ).not.toBeNull();
    expect(
      resolveClientInputPolicy({
        ...simple,
        values: { ...simple.values, simpleModeDisabledFeatures: [], enableInputTranslation: false },
      }),
    ).toBeNull();
  });
  it('固定原目录只有127个唯一目标，auto和任意自造代码拒绝', () => {
    expect(CLIENT_INPUT_LANGUAGES).toHaveLength(127);
    expect(new Set(CLIENT_INPUT_LANGUAGES).size).toBe(127);
    expect(CLIENT_INPUT_LANGUAGES).not.toContain('auto');
    expect(CLIENT_INPUT_LANGUAGES).toContain('ur-roman');
    expect(
      resolveClientInputPolicy({
        ...snapshot,
        values: { ...snapshot.values, inputTargetLanguage: 'xx-Unknown' },
      }),
    ).toBeNull();
  });
});
