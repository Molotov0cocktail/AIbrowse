import { describe, it, expect, vi } from 'vitest';
import {
  mergeClientInteractionSettings,
  parseClientInteractionSettings,
} from './client-interaction-settings';

describe('闭合交互偏好差量', () => {
  it('划词服务只保存canonical枚举并保持其它原偏好', () => {
    for (const service of ['google', 'bing', 'aibrowse-model']) {
      expect(
        mergeClientInteractionSettings(
          { generalRule: { 'selectionTranslation.add': { triggerMode: 'icon' } } },
          { generalRule: { 'selectionTranslation.add': { service } } },
        ),
      ).toEqual({ generalRule: { 'selectionTranslation.add': { triggerMode: 'icon', service } } });
    }
    for (const service of ['inherit', 'custom1', 'bing-free', undefined, null])
      expect(() =>
        parseClientInteractionSettings({
          generalRule: { 'selectionTranslation.add': { service } },
        }),
      ).toThrow('invalid');
    const getter = vi.fn(() => 'google');
    expect(() =>
      parseClientInteractionSettings({
        generalRule: {
          'selectionTranslation.add': Object.defineProperty({}, 'service', {
            get: getter,
            enumerable: true,
          }),
        },
      }),
    ).toThrow('invalid');
    expect(getter).not.toHaveBeenCalled();
  });
  it('合并原.add仅修改给定字段且返回独立值', () => {
    const before = {
      simpleModeDisabledFeatures: ['input'],
      generalRule: {
        mouseHoverHoldKey: 'Ctrl',
        'selectionTranslation.add': { enable: true, triggerMode: 'mini' },
      },
    };
    const result = mergeClientInteractionSettings(before, {
      generalRule: { 'selectionTranslation.add': { enable: false } },
    });
    expect(result.generalRule).toEqual({
      mouseHoverHoldKey: 'Ctrl',
      'selectionTranslation.add': { enable: false, triggerMode: 'mini' },
    });
    result.simpleModeDisabledFeatures?.push('hover');
    expect(before.simpleModeDisabledFeatures).toEqual(['input']);
    expect(before.generalRule['selectionTranslation.add'].enable).toBe(true);
    expect(
      mergeClientInteractionSettings({}, { generalRule: { 'selectionTranslation.add': {} } }),
    ).toEqual({ generalRule: { 'selectionTranslation.add': {} } });
    expect(parseClientInteractionSettings(Object.create(null))).toEqual({});
  });
  it('数组索引与嵌套偏好getter/继承均不执行', () => {
    const getter = vi.fn(() => 'input');
    const accessor = Object.defineProperty([], '0', { get: getter, enumerable: true });
    const hostile = [
      accessor,
      new Array(1),
      Object.assign([], { extra: true }),
      Object.setPrototypeOf([], null),
      ['input', 'input'],
    ];
    for (const value of hostile)
      expect(() => parseClientInteractionSettings({ simpleModeDisabledFeatures: value })).toThrow(
        'invalid',
      );
    for (const value of [
      Object.create({ popupMode: 'simple' }),
      Object.defineProperty({}, 'popupMode', { get: getter, enumerable: true }),
      { generalRule: Object.create({ mouseHoverHoldKey: 'Ctrl' }) },
    ])
      expect(() => parseClientInteractionSettings(value)).toThrow('invalid');
    expect(getter).not.toHaveBeenCalled();
  });
  it.each([
    { popupMode: undefined },
    { enableInputTranslation: 'false' },
    { inputTargetLanguage: 'auto' },
    { inputTargetLanguage: 'en?key=x' },
    { inputTranslationService: 'custom1' },
    { generalRule: { mouseHoverHoldKey: 'OtherCustom' } },
    { generalRule: { mouseHoverPreferenceKey: 'Ctrl+Q' } },
    { generalRule: { 'selectionTranslation.add': { enableAutoRead: 1 } } },
    { shortcuts: { translateInputBox: 'Ctrl+I' } },
  ])('拒绝未接通或非法参数 %#', (value) =>
    expect(() => parseClientInteractionSettings(value)).toThrow('invalid'),
  );
  it('固定资格枚举和false/空数组原样保留', () => {
    for (const key of ['Ctrl', 'Shift', 'Alt', 'MouseHoldKeyPressHold', 'Auto', 'Off'])
      expect(parseClientInteractionSettings({ generalRule: { mouseHoverHoldKey: key } })).toEqual({
        generalRule: { mouseHoverHoldKey: key },
      });
    for (const triggerMode of ['direct', 'icon', 'mini', 'Ctrl', 'Alt', 'Shift'])
      expect(
        parseClientInteractionSettings({
          generalRule: { 'selectionTranslation.add': { triggerMode } },
        }),
      ).toEqual({ generalRule: { 'selectionTranslation.add': { triggerMode } } });
    expect(
      parseClientInteractionSettings({
        enableInputTranslation: false,
        simpleModeDisabledFeatures: [],
      }),
    ).toEqual({ enableInputTranslation: false, simpleModeDisabledFeatures: [] });
  });
});
