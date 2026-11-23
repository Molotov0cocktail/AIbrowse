import * as fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  CLIENT_INTERACTION_SETTING_KEYS,
  parseClientInteractionSettings,
  type ClientInteractionSettings,
} from './client-interaction-settings';

// Field names and enum spelling come from fixed 1.34.4 default_config.content and vAe.
export interface TranslationClientSettings extends ClientInteractionSettings {
  service?: 'google' | 'bing' | 'aibrowse-model';
  confirmSupportMouse?: boolean;
  sourceLanguage: string;
  targetLanguage: string;
  interfaceLanguage: string;
  translationMode: 'dual' | 'translation';
  translationPosition: 'before' | 'after';
  translationTheme: string;
  pcFloatBall: { enable: boolean; sidePanelEntry?: 'hidden' | 'hover' | 'pin' };
}
export interface ClientSettingsSnapshot {
  version: 1 | 2;
  revision: number;
  values: TranslationClientSettings;
}
export class ClientSettingsError extends Error {
  constructor(readonly code: 'invalid' | 'corrupt' | 'conflict' | 'unsafe-path' | 'io') {
    super('翻译设置操作失败：' + code);
    this.name = 'ClientSettingsError';
  }
}
const themes = new Set([
  'none',
  'dashed',
  'underline',
  'dashedBorder',
  'solidBorder',
  'mask',
  'opacity',
  'dotted',
  'dividingLine',
  'highlight',
  'marker',
  'marker2',
  'blockquote',
  'weakening',
  'grey',
  'paper',
  'italic',
  'bold',
  'thinDashed',
  'wavy',
  'nativeDotted',
  'nativeDashed',
  'nativeUnderline',
  'background',
]);
function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).length === keys.length &&
    keys.every((k) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, k);
      return !!descriptor && 'value' in descriptor && descriptor.enumerable;
    })
  );
}
const sidePanelEntry = (value: unknown): value is 'hidden' | 'hover' | 'pin' =>
  value === 'hidden' || value === 'hover' || value === 'pin';
const language = (v: unknown): v is string =>
  typeof v === 'string' && /^(?:auto|[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.test(v);
export function parseClientSettings(value: unknown): TranslationClientSettings {
  if (
    !exact(value, [
      'sourceLanguage',
      'targetLanguage',
      'interfaceLanguage',
      'translationMode',
      'translationPosition',
      'translationTheme',
      'pcFloatBall',
      ...(value && typeof value === 'object' && Object.hasOwn(value, 'service') ? ['service'] : []),
      ...(value && typeof value === 'object' && Object.hasOwn(value, 'confirmSupportMouse')
        ? ['confirmSupportMouse']
        : []),
      ...CLIENT_INTERACTION_SETTING_KEYS.filter(
        (key) => value && typeof value === 'object' && Object.hasOwn(value, key),
      ),
    ]) ||
    (Object.hasOwn(value, 'service') &&
      (typeof value.service !== 'string' ||
        !['google', 'bing', 'aibrowse-model'].includes(value.service))) ||
    (Object.hasOwn(value, 'confirmSupportMouse') &&
      typeof value.confirmSupportMouse !== 'boolean') ||
    !language(value.sourceLanguage) ||
    !language(value.targetLanguage) ||
    value.targetLanguage === 'auto' ||
    !language(value.interfaceLanguage) ||
    value.interfaceLanguage === 'auto' ||
    typeof value.translationMode !== 'string' ||
    !['dual', 'translation'].includes(value.translationMode) ||
    typeof value.translationPosition !== 'string' ||
    !['before', 'after'].includes(value.translationPosition) ||
    typeof value.translationTheme !== 'string' ||
    !themes.has(value.translationTheme) ||
    !exact(value.pcFloatBall, [
      'enable',
      ...(value.pcFloatBall &&
      typeof value.pcFloatBall === 'object' &&
      Object.hasOwn(value.pcFloatBall, 'sidePanelEntry')
        ? ['sidePanelEntry']
        : []),
    ]) ||
    typeof value.pcFloatBall.enable !== 'boolean' ||
    (Object.hasOwn(value.pcFloatBall, 'sidePanelEntry') &&
      !sidePanelEntry(value.pcFloatBall.sidePanelEntry))
  )
    throw new ClientSettingsError('invalid');
  const optional: Record<string, unknown> = {};
  for (const key of CLIENT_INTERACTION_SETTING_KEYS) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor) optional[key] = descriptor.value;
  }
  let interaction: ClientInteractionSettings;
  try {
    interaction = parseClientInteractionSettings(optional);
  } catch {
    throw new ClientSettingsError('invalid');
  }
  return {
    ...interaction,
    ...(typeof value.confirmSupportMouse === 'boolean'
      ? { confirmSupportMouse: value.confirmSupportMouse }
      : {}),
    service: (value.service ?? 'aibrowse-model') as NonNullable<
      TranslationClientSettings['service']
    >,
    sourceLanguage: value.sourceLanguage,
    targetLanguage: value.targetLanguage,
    interfaceLanguage: value.interfaceLanguage,
    translationMode: value.translationMode as 'dual' | 'translation',
    translationPosition: value.translationPosition as 'before' | 'after',
    translationTheme: value.translationTheme,
    pcFloatBall: {
      enable: value.pcFloatBall.enable,
      ...(Object.hasOwn(value.pcFloatBall, 'sidePanelEntry') &&
      sidePanelEntry(value.pcFloatBall.sidePanelEntry)
        ? { sidePanelEntry: value.pcFloatBall.sidePanelEntry }
        : {}),
    },
  };
}
export function createInitialClientSettings(
  defaultConfig: unknown,
  languages: { targetLanguage: string; interfaceLanguage: string },
): TranslationClientSettings {
  if (
    !defaultConfig ||
    typeof defaultConfig !== 'object' ||
    !('translationMode' in defaultConfig) ||
    !('translationPosition' in defaultConfig) ||
    !('pcFloatBall' in defaultConfig) ||
    !defaultConfig.pcFloatBall ||
    typeof defaultConfig.pcFloatBall !== 'object' ||
    !('enable' in defaultConfig.pcFloatBall)
  )
    throw new ClientSettingsError('invalid');
  // The original Gr function supplies `none`; target/interface locale is explicitly host-selected.
  return parseClientSettings({
    service: 'google',
    sourceLanguage: 'auto',
    targetLanguage: languages.targetLanguage,
    interfaceLanguage: languages.interfaceLanguage,
    translationMode: defaultConfig.translationMode,
    translationPosition: defaultConfig.translationPosition,
    translationTheme: 'none',
    pcFloatBall: { enable: defaultConfig.pcFloatBall.enable },
  });
}
/** Validate the persisted envelope without filesystem access; revision zero is never persisted. */
export function parsePersistedClientSettings(raw: unknown): ClientSettingsSnapshot {
  if (
    !exact(raw, ['version', 'revision', 'values']) ||
    typeof raw.version !== 'number' ||
    ![1, 2].includes(raw.version) ||
    !Number.isSafeInteger(raw.revision) ||
    Number(raw.revision) < 1
  )
    throw new ClientSettingsError('corrupt');
  try {
    if (
      !raw.values ||
      typeof raw.values !== 'object' ||
      (raw.version === 1
        ? Object.hasOwn(raw.values, 'service')
        : !Object.hasOwn(raw.values, 'service'))
    )
      throw new ClientSettingsError('corrupt');
    return {
      version: 2,
      revision: raw.revision as number,
      values: parseClientSettings(raw.values),
    };
  } catch {
    throw new ClientSettingsError('corrupt');
  }
}
function noLinks(file: string): void {
  let cursor = path.resolve(file);
  for (;;) {
    try {
      const stat = fs.lstatSync(cursor);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()))
        throw new ClientSettingsError('unsafe-path');
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'))
        throw error;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}
function sameFile(a: fs.Stats, b: fs.Stats): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.nlink === b.nlink
  );
}
function errorCode(error: unknown): unknown {
  return error && typeof error === 'object' && 'code' in error ? error.code : null;
}
/**
 * Main-process store, constructed only after the application owns its native single-instance lock.
 * Synchronous CAS serializes all store instances in that owner; this is not a cross-process API.
 * The native lock is released on process death, so a stale file cannot prevent recovery.
 */
export class TranslationClientSettingsStore {
  private readonly initial: TranslationClientSettings;
  constructor(
    private readonly filePath: string,
    initial: TranslationClientSettings,
  ) {
    if (!path.isAbsolute(filePath)) throw new ClientSettingsError('unsafe-path');
    this.initial = parseClientSettings(initial);
    noLinks(filePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    noLinks(filePath);
  }
  read(): ClientSettingsSnapshot {
    try {
      noLinks(this.filePath);
      let before: fs.Stats;
      try {
        before = fs.lstatSync(this.filePath);
      } catch (error) {
        if (errorCode(error) === 'ENOENT')
          return { version: 2, revision: 0, values: parseClientSettings(this.initial) };
        throw error;
      }
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 16384)
        throw new ClientSettingsError('unsafe-path');
      const fd = fs.openSync(this.filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      let bytes: Buffer;
      try {
        const opened = fs.fstatSync(fd);
        noLinks(this.filePath);
        const after = fs.lstatSync(this.filePath);
        if (!sameFile(before, opened) || !sameFile(opened, after) || opened.nlink !== 1)
          throw new ClientSettingsError('unsafe-path');
        const buffer = Buffer.alloc(16385);
        const count = fs.readSync(fd, buffer, 0, buffer.length, 0);
        if (count > 16384 || count !== opened.size) throw new ClientSettingsError('conflict');
        bytes = buffer.subarray(0, count);
        if (!sameFile(opened, fs.fstatSync(fd))) throw new ClientSettingsError('conflict');
      } finally {
        fs.closeSync(fd);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(bytes.toString('utf8'));
      } catch {
        throw new ClientSettingsError('corrupt');
      }
      return parsePersistedClientSettings(raw);
    } catch (error) {
      if (error instanceof ClientSettingsError) throw error;
      throw new ClientSettingsError('io');
    }
  }
  save(expectedRevision: number, values: unknown): ClientSettingsSnapshot {
    const parsed = parseClientSettings(values);
    if (
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 0 ||
      expectedRevision >= Number.MAX_SAFE_INTEGER
    )
      throw new ClientSettingsError('invalid');
    const temporary = this.filePath + '.tmp-' + randomUUID();
    let tempFd: number | undefined;
    try {
      noLinks(this.filePath);
      const current = this.read();
      if (current.revision !== expectedRevision) throw new ClientSettingsError('conflict');
      const next: ClientSettingsSnapshot = {
        version: 2,
        revision: expectedRevision + 1,
        values: parsed,
      };
      const bytes = JSON.stringify(next);
      tempFd = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(tempFd, bytes);
      fs.fsyncSync(tempFd);
      const identity = fs.fstatSync(tempFd);
      fs.closeSync(tempFd);
      tempFd = undefined;
      noLinks(this.filePath);
      noLinks(temporary);
      if (!sameFile(identity, fs.lstatSync(temporary)) || this.read().revision !== expectedRevision)
        throw new ClientSettingsError('conflict');
      fs.renameSync(temporary, this.filePath);
      return next;
    } catch (error) {
      if (error instanceof ClientSettingsError) throw error;
      throw new ClientSettingsError('io');
    } finally {
      if (tempFd !== undefined) fs.closeSync(tempFd);
    }
  }
}
