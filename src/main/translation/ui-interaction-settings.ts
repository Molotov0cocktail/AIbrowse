import {
  CLIENT_INTERACTION_SETTING_KEYS,
  parseClientInteractionSettings,
  type ClientInteractionSettings,
} from './client-interaction-settings';
import { exactTranslationRecord as exact } from './text-protocol';

type Service = 'google' | 'bing' | 'aibrowse-model';
type IndependentService = Service | 'inherit';
const fields = [
  'translationService',
  'inputTranslationService',
  'mouseHoverTranslationService',
  'subtitleTranslateService',
] as const;
const fail = (): never => {
  throw new Error('翻译服务设置字段不匹配');
};
const canonical = (value: unknown): IndependentService | null =>
  value === 'custom1' || value === 'aibrowse-model'
    ? 'aibrowse-model'
    : value === 'google' || value === 'google-free'
      ? 'google'
      : value === 'bing' || value === 'bing-free'
        ? 'bing'
        : value === 'inherit'
          ? 'inherit'
          : null;
const legacy = (value: IndependentService) => (value === 'aibrowse-model' ? 'custom' : value);
const originalId = (value: IndependentService) =>
  value === 'aibrowse-model' ? 'custom1' : value === 'inherit' ? value : value + '-free';

/** Original xa keeps the old legacy type when switching an independent service to inherit. */
export function parseUiServiceSelections(input: Record<string, unknown>): {
  page: Service | null;
  interaction: ClientInteractionSettings;
} {
  let paired: Record<string, unknown> = {};
  if (Object.hasOwn(input, 'userTranslationServices')) {
    const property = Object.getOwnPropertyDescriptor(input, 'userTranslationServices');
    if (!property?.enumerable || !('value' in property)) return fail();
    const raw: unknown = property.value;
    if (!raw || typeof raw !== 'object') return fail();
    const keys = Reflect.ownKeys(raw);
    if (
      !keys.length ||
      keys.some(
        (key) => typeof key !== 'string' || !fields.includes(key as (typeof fields)[number]),
      ) ||
      !exact(raw, keys as string[])
    )
      return fail();
    paired = raw;
  }
  const result: { page: Service | null; interaction: ClientInteractionSettings } = {
    page: null,
    interaction: {},
  };
  for (const field of fields) {
    const property = Object.getOwnPropertyDescriptor(input, field);
    if (property && (!property.enumerable || !('value' in property))) return fail();
    const root: unknown = property?.value;
    if (!property && !Object.hasOwn(paired, field)) continue;
    const selected = canonical(Object.hasOwn(paired, field) ? paired[field] : root);
    if (!selected || (field === 'translationService' && selected === 'inherit')) return fail();
    if (Object.hasOwn(paired, field)) {
      if (paired[field] !== originalId(selected)) return fail();
      if (selected === 'inherit') {
        if (property && root !== 'custom' && !canonical(root)) return fail();
      } else if (!property || root !== legacy(selected)) return fail();
    }
    if (field === 'translationService') result.page = selected as Service;
    else result.interaction[field] = selected;
  }
  if (Object.hasOwn(input, 'translationServiceChangedbyUserAt')) {
    const property = Object.getOwnPropertyDescriptor(input, 'translationServiceChangedbyUserAt');
    const timestamp: unknown = property && 'value' in property ? property.value : undefined;
    if (
      !property?.enumerable ||
      typeof timestamp !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(timestamp) ||
      !Number.isFinite(Date.parse(timestamp)) ||
      new Date(timestamp).toISOString() !== timestamp ||
      (result.page === null && Object.keys(result.interaction).length === 0)
    )
      return fail();
  }
  return result;
}

export function pickClientInteractionSettings(input: object): ClientInteractionSettings {
  const partial: Record<string, unknown> = {};
  for (const key of CLIENT_INTERACTION_SETTING_KEYS) {
    const property = Object.getOwnPropertyDescriptor(input, key);
    if (!property) continue;
    if (!property.enumerable || !('value' in property)) return fail();
    partial[key] = property.value;
  }
  return parseClientInteractionSettings(partial);
}

/** UI receives the original grouped registry pair; persisted values stay canonical. */
export function projectUiInteractionServices(input: ClientInteractionSettings) {
  const types: Record<string, string> = {};
  const ids: Record<string, string> = {};
  for (const field of [
    'inputTranslationService',
    'mouseHoverTranslationService',
    'subtitleTranslateService',
  ] as const) {
    const value = input[field];
    if (value === undefined) continue;
    types[field] = legacy(value);
    ids[field] = originalId(value);
  }
  return { types, ids };
}
