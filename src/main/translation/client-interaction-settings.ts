import {
  clientSubtitleSettingsPolicy,
  type ClientSubtitleRuleDelta,
} from './client-subtitle-settings';
// Optional deltas preserve the pinned client's defaults and additive rule semantics.
export const CLIENT_INTERACTION_SETTING_KEYS = Object.freeze([
  'popupMode',
  'simpleModeDisabledFeatures',
  'enableInputTranslation',
  'enableInputTranslationWithoutTriggerKey',
  'inputTranslationMode',
  'inputTargetLanguage',
  'enableEnToZhInputTargetLang',
  'inputTranslationService',
  'mouseHoverTranslationService',
  'subtitleTranslateService',
  'generalRule',
] as const);
type Service = 'inherit' | 'google' | 'bing' | 'aibrowse-model';
type Feature = 'selection' | 'writing' | 'hover' | 'input' | 'subtitle';
type HoverKey = 'Ctrl' | 'Shift' | 'Alt' | 'MouseHoldKeyPressHold' | 'Auto' | 'Off';
interface SelectionDelta {
  service?: Exclude<Service, 'inherit'>;
  enable?: boolean;
  triggerMode?: 'direct' | 'icon' | 'mini' | 'Ctrl' | 'Alt' | 'Shift';
  triggerModeForIcon?: 'hover' | 'click';
  enableWhenSameLanguage?: boolean;
  enableAutoRead?: boolean;
}
export interface ClientInteractionSettings {
  popupMode?: 'full' | 'simple';
  simpleModeDisabledFeatures?: Feature[];
  enableInputTranslation?: boolean;
  enableInputTranslationWithoutTriggerKey?: boolean;
  inputTranslationMode?: 'dual' | 'translation';
  inputTargetLanguage?: string;
  enableEnToZhInputTargetLang?: boolean;
  inputTranslationService?: Service;
  mouseHoverTranslationService?: Service;
  subtitleTranslateService?: Service;
  generalRule?: {
    /** Temporary host capability for native feasibility; the original UI writes subtitleRule.add. */
    enableSubtitle?: boolean;
    'subtitleRule.add'?: ClientSubtitleRuleDelta;
    mouseHoverHoldKey?: HoverKey;
    mouseHoverPreferenceKey?: HoverKey;
    'selectionTranslation.add'?: SelectionDelta;
  };
}
const invalid = (): never => {
  throw new Error('翻译交互偏好无效：invalid');
};
function record(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    return invalid();
  const result: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key)) return invalid();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return invalid();
    result[key] = descriptor.value;
  }
  return result;
}
const member = <const T extends string>(value: unknown, choices: readonly T[]): T =>
  typeof value === 'string' && choices.includes(value as T) ? (value as T) : invalid();
const bool = (value: unknown): boolean => (typeof value === 'boolean' ? value : invalid());
const hover = (value: unknown): HoverKey =>
  member(value, ['Ctrl', 'Shift', 'Alt', 'MouseHoldKeyPressHold', 'Auto', 'Off']);
function features(value: unknown): Feature[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length > 5 ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return invalid();
  const result: Feature[] = [];
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return invalid();
    const item = member(descriptor.value, ['selection', 'writing', 'hover', 'input', 'subtitle']);
    if (result.includes(item)) return invalid();
    result.push(item);
  }
  return result;
}
/** Parses only the closed optional delta, not an arbitrary original client configuration. */
export function parseClientInteractionSettings(value: unknown): ClientInteractionSettings {
  const input = record(value, CLIENT_INTERACTION_SETTING_KEYS);
  const out: ClientInteractionSettings = {};
  for (const key of Object.keys(input)) {
    const field = input[key];
    switch (key) {
      case 'popupMode':
        out.popupMode = member(field, ['full', 'simple']);
        break;
      case 'simpleModeDisabledFeatures':
        out.simpleModeDisabledFeatures = features(field);
        break;
      case 'enableInputTranslation':
      case 'enableInputTranslationWithoutTriggerKey':
      case 'enableEnToZhInputTargetLang':
        out[key] = bool(field);
        break;
      case 'inputTranslationMode':
        out.inputTranslationMode = member(field, ['dual', 'translation']);
        break;
      case 'inputTargetLanguage':
        if (
          typeof field !== 'string' ||
          !/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2}$/.test(field) ||
          field === 'auto'
        )
          return invalid();
        out.inputTargetLanguage = field;
        break;
      case 'inputTranslationService':
      case 'mouseHoverTranslationService':
      case 'subtitleTranslateService':
        out[key] = member(field, ['inherit', 'google', 'bing', 'aibrowse-model']);
        break;
      case 'generalRule': {
        const rule = record(field, [
          'enableSubtitle',
          'subtitleRule.add',
          'mouseHoverHoldKey',
          'mouseHoverPreferenceKey',
          'selectionTranslation.add',
        ]);
        const parsed: NonNullable<ClientInteractionSettings['generalRule']> = {};
        for (const name of Object.keys(rule)) {
          if (name === 'enableSubtitle') parsed.enableSubtitle = bool(rule[name]);
          else if (name === 'subtitleRule.add')
            parsed['subtitleRule.add'] = clientSubtitleSettingsPolicy.parseDelta(rule[name]);
          else if (name === 'mouseHoverHoldKey' || name === 'mouseHoverPreferenceKey')
            parsed[name] = hover(rule[name]);
          else {
            const selection = record(rule[name], [
              'service',
              'enable',
              'triggerMode',
              'triggerModeForIcon',
              'enableWhenSameLanguage',
              'enableAutoRead',
            ]);
            const delta: SelectionDelta = {};
            for (const option of Object.keys(selection)) {
              if (option === 'service')
                delta.service = member(selection[option], ['google', 'bing', 'aibrowse-model']);
              else if (option === 'triggerMode')
                delta.triggerMode = member(selection[option], [
                  'direct',
                  'icon',
                  'mini',
                  'Ctrl',
                  'Alt',
                  'Shift',
                ]);
              else if (option === 'triggerModeForIcon')
                delta.triggerModeForIcon = member(selection[option], ['hover', 'click']);
              else if (
                option === 'enable' ||
                option === 'enableWhenSameLanguage' ||
                option === 'enableAutoRead'
              )
                delta[option] = bool(selection[option]);
            }
            parsed['selectionTranslation.add'] = delta;
          }
        }
        out.generalRule = parsed;
        break;
      }
    }
  }
  return out;
}
/** Both arguments are closed deltas; nested additive rules merge without filling defaults. */
export function mergeClientInteractionSettings(
  previous: unknown,
  patch: unknown,
): ClientInteractionSettings {
  const before = parseClientInteractionSettings(previous),
    next = parseClientInteractionSettings(patch);
  const out = { ...before, ...next };
  if (next.generalRule) {
    out.generalRule = { ...before.generalRule, ...next.generalRule };
    if (next.generalRule['subtitleRule.add'])
      out.generalRule['subtitleRule.add'] = {
        ...before.generalRule?.['subtitleRule.add'],
        ...next.generalRule['subtitleRule.add'],
      };
    if (next.generalRule['selectionTranslation.add'])
      out.generalRule['selectionTranslation.add'] = {
        ...before.generalRule?.['selectionTranslation.add'],
        ...next.generalRule['selectionTranslation.add'],
      };
  }
  return out;
}
