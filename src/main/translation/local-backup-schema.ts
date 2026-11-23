import { Buffer } from 'node:buffer';
import { parseClientSettings, type TranslationClientSettings } from './client-settings';
import { CLIENT_INTERACTION_SETTING_KEYS } from './client-interaction-settings';
import { parseUiServiceSelections } from './ui-interaction-settings';
import { GLOSSARY_LIMITS, parseGlossary, type TranslationGlossary } from './glossary-store';

export class LocalBackupSchemaError extends Error {
  constructor(readonly code: 'invalid' | 'budget' | 'conflict') {
    super('本机备份数据无效：' + code);
    this.name = 'LocalBackupSchemaError';
  }
}
const fail = (code: LocalBackupSchemaError['code'] = 'invalid'): never => {
  throw new LocalBackupSchemaError(code);
};
const keys = [
  'service',
  'confirmSupportMouse',
  'sourceLanguage',
  'targetLanguage',
  'interfaceLanguage',
  'translationMode',
  'translationPosition',
  'translationTheme',
  'pcFloatBall',
  ...CLIENT_INTERACTION_SETTING_KEYS,
] as const;
export interface ParsedLocalBackup {
  settings: TranslationClientSettings;
  terms: TranslationGlossary[] | null;
  excluded: { sensitive: number; unsupported: number };
  format: 'host-v1' | 'original';
}
function object(value: unknown): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    return fail();
  for (const key of Reflect.ownKeys(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !desc?.enumerable || !('value' in desc)) return fail();
  }
  return value as Record<string, unknown>;
}
function exact(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  const result = object(value);
  if (Object.keys(result).some((key) => !allowed.includes(key))) return fail();
  return result;
}
function json(value: unknown): string {
  return JSON.stringify(value);
}
function stable(value: unknown): string {
  const sort = (item: unknown): unknown =>
    Array.isArray(item)
      ? item.map(sort)
      : item && typeof item === 'object'
        ? Object.fromEntries(
            Object.keys(item)
              .sort()
              .map((key) => [key, sort((item as Record<string, unknown>)[key])]),
          )
        : item;
  return json(sort(value));
}
function budget(value: unknown, limit: number): void {
  if (Buffer.byteLength(json(value), 'utf8') > limit) fail('budget');
}
function iso(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    return fail();
  return value;
}
/** Validate structure, depth, node count and decoded key uniqueness before allocating the object graph. */
function decode(bytes: Uint8Array): unknown {
  if (!(bytes instanceof Uint8Array)) return fail();
  if (bytes.byteLength > 12 * 1024 * 1024) return fail('budget');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return fail();
  }
  let at = 0,
    nodes = 0;
  const ws = () => {
    while (at < text.length && /[\x20\t\r\n]/.test(text[at]!)) at++;
  };
  const string = (): string => {
    const start = at++;
    while (at < text.length) {
      const char = text[at++];
      if (char === '"') {
        try {
          return JSON.parse(text.slice(start, at)) as string;
        } catch {
          return fail();
        }
      }
      if (char === '\\') at++;
    }
    return fail();
  };
  const value = (depth: number): void => {
    if (depth > 32 || ++nodes > 200000) return fail('budget');
    ws();
    const char = text[at];
    if (char === '"') {
      string();
      return;
    }
    if (char === '{' || char === '[') {
      const end = char === '{' ? '}' : ']',
        seen = new Set<string>();
      at++;
      ws();
      if (text[at] === end) {
        at++;
        return;
      }
      for (;;) {
        if (char === '{') {
          if (text[at] !== '"') return fail();
          const key = string();
          if (seen.has(key)) return fail('conflict');
          seen.add(key);
          // A JSON node is a value/container; property names are bounded by the same child count.
          ws();
          if (text[at++] !== ':') return fail();
        }
        value(depth + 1);
        ws();
        if (text[at] === end) {
          at++;
          return;
        }
        if (text[at++] !== ',') return fail();
        ws();
      }
    }
    const match = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(
      text.slice(at),
    );
    if (!match) return fail();
    at += match[0].length;
  };
  value(1);
  ws();
  if (at !== text.length) return fail();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return fail();
  }
}
function settings(value: unknown): TranslationClientSettings {
  try {
    const result = parseClientSettings(value);
    budget(result, 16384);
    return result;
  } catch (error) {
    if (error instanceof LocalBackupSchemaError) throw error;
    return fail();
  }
}
function terms(value: unknown): TranslationGlossary[] {
  if (!Array.isArray(value)) return fail();
  if (value.length > GLOSSARY_LIMITS.libraries) return fail('budget');
  const seen = new Set<string>();
  let count = 0;
  const result = value.map((raw) => {
    let term: TranslationGlossary;
    try {
      term = parseGlossary(raw);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'budget')
        return fail('budget');
      return fail();
    }
    if (seen.has(term.id)) return fail('conflict');
    seen.add(term.id);
    term.glossaries ??= [];
    count += term.glossaries.length;
    delete term.lastUserOpTime;
    // Index IDs and imported clocks are not semantic term data.
    return term;
  });
  if (count > GLOSSARY_LIMITS.entriesTotal) return fail('budget');
  budget(result, GLOSSARY_LIMITS.bytes);
  return result;
}
const sensitive =
  /(?:key|token|credential|secret|account|cookie|session|body|content|transcript|cache|translationServices)/i;
export function parseLocalBackup(
  bytes: Uint8Array,
  initial: TranslationClientSettings,
  includeTerms: boolean,
): ParsedLocalBackup {
  if (typeof includeTerms !== 'boolean') return fail();
  const raw = object(decode(bytes)),
    excluded = { sensitive: 0, unsupported: 0 };
  const host = Object.hasOwn(raw, 'aibrowseBackup');
  const project = (value: unknown, allowed: readonly string[]): Record<string, unknown> => {
    const source = object(value),
      result: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
      if (allowed.includes(key)) result[key] = source[key];
      else excluded[sensitive.test(key) ? 'sensitive' : 'unsupported']++;
    }
    return result;
  };
  if (host) {
    exact(raw, [...keys, 'terms', 'aibrowseBackup']);
    if (!Object.hasOwn(raw, 'service')) return fail();
    const marker = exact(raw.aibrowseBackup, ['version', 'scope', 'exportedAt']);
    if (marker.version !== 1 || marker.scope !== 'local-safe-settings') return fail();
    iso(marker.exportedAt);
  }
  const selected: Record<string, unknown> = {};
  for (const key of keys) if (Object.hasOwn(raw, key)) selected[key] = raw[key];
  if (!host) {
    if (Object.hasOwn(selected, 'pcFloatBall'))
      selected.pcFloatBall = project(selected.pcFloatBall, ['enable', 'sidePanelEntry']);
    if (Object.hasOwn(selected, 'generalRule')) {
      const rule = project(selected.generalRule, [
        'enableSubtitle',
        'subtitleRule.add',
        'mouseHoverHoldKey',
        'mouseHoverPreferenceKey',
        'selectionTranslation.add',
      ]);
      if (Object.hasOwn(rule, 'subtitleRule.add'))
        rule['subtitleRule.add'] = project(rule['subtitleRule.add'], [
          'autoEnableSubtitle',
          'disabled',
        ]);
      if (Object.hasOwn(rule, 'selectionTranslation.add'))
        rule['selectionTranslation.add'] = project(rule['selectionTranslation.add'], [
          'service',
          'enable',
          'triggerMode',
          'triggerModeForIcon',
          'enableWhenSameLanguage',
          'enableAutoRead',
        ]);
      selected.generalRule = rule;
    }
    const original: Record<string, unknown> = {};
    for (const key of [
      'translationService',
      'userTranslationServices',
      'inputTranslationService',
      'mouseHoverTranslationService',
      'subtitleTranslateService',
    ])
      if (Object.hasOwn(raw, key)) original[key] = raw[key];
    if (Object.hasOwn(original, 'userTranslationServices')) {
      const paired = project(original.userTranslationServices, [
        'translationService',
        'inputTranslationService',
        'mouseHoverTranslationService',
        'subtitleTranslateService',
      ]);
      if (Object.keys(paired).length) original.userTranslationServices = paired;
      else delete original.userTranslationServices;
    }
    let services: ReturnType<typeof parseUiServiceSelections>;
    try {
      services = parseUiServiceSelections(original);
    } catch {
      return fail();
    }
    if (services.page) {
      if (Object.hasOwn(selected, 'service') && selected.service !== services.page) return fail();
      selected.service = services.page;
    }
    Object.assign(selected, services.interaction);
  }
  for (const key of Object.keys(raw)) {
    if (
      (keys as readonly string[]).includes(key) ||
      ['terms', 'aibrowseBackup'].includes(key) ||
      (!host && ['translationService', 'userTranslationServices'].includes(key))
    )
      continue;
    excluded[sensitive.test(key) ? 'sensitive' : 'unsupported']++;
  }
  const parsedSettings = settings(host ? selected : { ...settings(initial), ...selected });
  let imported: TranslationGlossary[] | null = null;
  if (includeTerms && Object.hasOwn(raw, 'terms')) {
    const envelope = (host ? exact : project)(raw.terms, ['version', 'exportedAt', 'data']);
    if (envelope.version !== 1) return fail();
    if (Object.hasOwn(envelope, 'exportedAt')) iso(envelope.exportedAt);
    let data: unknown = envelope.data;
    if (!host) {
      if (!Array.isArray(data)) return fail();
      if (data.length > GLOSSARY_LIMITS.libraries) return fail('budget');
      data = data.map((value) => {
        const term = project(value, [
          'id',
          'author',
          'name',
          'description',
          'matches',
          'active',
          'useTermNameAsDomain',
          'glossaries',
          'lastUserOpTime',
          'order',
          'langs',
          'suffix',
          'i18ns',
        ]);
        if (Object.hasOwn(term, 'glossaries')) {
          if (!Array.isArray(term.glossaries)) return fail();
          if (term.glossaries.length > GLOSSARY_LIMITS.entriesPerGlossary) return fail('budget');
          term.glossaries = term.glossaries.map((entry) =>
            project(entry, ['k', 'v', 'tl', 'domain', 'id']),
          );
        }
        if (Object.hasOwn(term, 'i18ns')) {
          const locales = object(term.i18ns);
          if (Object.keys(locales).length > 64) return fail('budget');
          term.i18ns = Object.fromEntries(
            Object.entries(locales).map(([locale, value]) => [
              locale,
              project(value, ['name', 'description']),
            ]),
          );
        }
        return term;
      });
    }
    imported = terms(data);
  }
  return {
    settings: parsedSettings,
    terms: imported,
    excluded,
    format: host ? 'host-v1' : 'original',
  };
}
/** Preserve original Q4 metadata priority, but match exact language/domain tuples. */
export function mergeBackupGlossaries(
  current: TranslationGlossary[],
  imported: TranslationGlossary[],
): TranslationGlossary[] {
  const before = terms(current),
    incoming = terms(imported);
  const identity = (item: { k: string; tl?: string; domain?: string }) =>
    json([item.k, item.tl ?? '', item.domain ?? '']);
  const unique = (term: TranslationGlossary) => {
    const seen = new Map<string, string>();
    for (const item of term.glossaries ?? []) {
      const key = identity(item),
        encoded = stable(item);
      if (seen.has(key) && seen.get(key) !== encoded) return fail('conflict');
      seen.set(key, encoded);
    }
  };
  [...before, ...incoming].forEach(unique);
  const result = [...before];
  for (const next of incoming) {
    const index = result.findIndex((term) => term.id === next.id),
      old = result[index];
    if (!old) {
      result.push({
        ...next,
        active: next.active ?? true,
        useTermNameAsDomain: next.useTermNameAsDomain ?? false,
      });
      continue;
    }
    const replacements = new Map((next.glossaries ?? []).map((item) => [identity(item), item]));
    const existing = new Set((old.glossaries ?? []).map(identity));
    const merged = (old.glossaries ?? []).map((item) => replacements.get(identity(item)) ?? item);
    for (const [key, item] of replacements) if (!existing.has(key)) merged.push(item);
    result[index] = {
      ...next,
      glossaries: merged,
      ...(old.active !== undefined ? { active: old.active } : {}),
      ...(old.useTermNameAsDomain !== undefined
        ? { useTermNameAsDomain: old.useTermNameAsDomain }
        : {}),
    };
  }
  return terms(result);
}
export function prepareLocalBackup(
  parsed: ParsedLocalBackup,
  currentSettings: TranslationClientSettings,
  currentTerms: TranslationGlossary[],
) {
  const next = settings(parsed.settings),
    before = settings(currentSettings);
  const glossary = parsed.terms === null ? null : mergeBackupGlossaries(currentTerms, parsed.terms);
  const counts = { added: 0, changed: 0, unchanged: 0 };
  if (glossary) {
    const old = new Map(terms(currentTerms).map((term) => [term.id, term]));
    for (const term of glossary) {
      const previous = old.get(term.id);
      if (!previous) counts.added++;
      else if (stable(previous) === stable(term)) counts.unchanged++;
      else counts.changed++;
    }
  }
  return {
    settings: next,
    glossary,
    changedSettings: keys.filter((key) => stable(before[key]) !== stable(next[key])),
    counts,
    excluded: { ...parsed.excluded },
  };
}
export function exportLocalBackup(
  value: TranslationClientSettings,
  libraries: TranslationGlossary[] | null,
  exportedAt: string,
): Uint8Array {
  const timestamp = iso(exportedAt),
    safe = settings(value);
  const data = {
    ...safe,
    aibrowseBackup: { version: 1, scope: 'local-safe-settings', exportedAt: timestamp },
    ...(libraries === null
      ? {}
      : { terms: { version: 1, exportedAt: timestamp, data: terms(libraries) } }),
  };
  const result = Buffer.from(json(data), 'utf8');
  if (result.byteLength > 12 * 1024 * 1024) return fail('budget');
  return result;
}
