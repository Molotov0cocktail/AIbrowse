import {
  pdfWorkspaceLimits,
  type PdfExportFormat,
  type PdfLineTranslation,
} from '../translation-pdf-layout';

export const translationWorkspaceLimits = Object.freeze({
  articleCharacters: 16_000,
  articleParagraphs: 24,
  glossaryCharacters: 4_096,
  glossaryEntries: 32,
  subtitleCharacters: 160_000,
  subtitleCues: 512,
  exportCharacters: 512_000,
  audioBytes: 64 * 1024 * 1024,
  audioSeconds: 30 * 60,
  audioChunkBytes: 20 * 1024 * 1024,
  audioChunkSeconds: 300,
  audioChunks: 8,
});

type TextTranslationRequest = {
  id: string;
  expectedTarget: string;
  sourceLanguage: string;
  targetLanguage: string;
  text: string;
} & (
  | { kind: 'article' | 'terms'; glossary: string }
  | { kind: 'subtitle'; format: 'bilingual' | 'translated' }
);

export interface AudioTranscriptionRequest {
  id: string;
  kind: 'audio';
  sourceLanguage: string;
  model: string;
  expectedTarget: string;
  bytes: ArrayBuffer;
}

export type LocalAudioTranscriptionRequest = Omit<
  AudioTranscriptionRequest,
  'kind' | 'model' | 'expectedTarget'
> & { kind: 'local-audio' };

export type TranslationWorkspaceRequest =
  TextTranslationRequest | AudioTranscriptionRequest | LocalAudioTranscriptionRequest;

export interface WorkspaceTerm {
  source: string;
  target: string;
  paragraphId: string;
  start: number;
  end: number;
}

export type TranslationWorkspaceResult =
  | { kind: 'article'; paragraphs: { id: string; source: string; target: string }[] }
  | { kind: 'terms'; terms: readonly WorkspaceTerm[] }
  | { kind: 'subtitle'; text: string; cueCount: number; extension: 'srt' | 'vtt' };

export type TranslationWorkspaceFailure =
  | 'invalid'
  | 'invalid-audio'
  | 'audio-boundary'
  | 'no-speech'
  | 'target-changed'
  | 'busy'
  | 'unconfigured'
  | 'cancelled'
  | 'timeout'
  | 'service'
  | 'too-large';

export type TranslationWorkspaceReply =
  | { ok: true; result: TranslationWorkspaceResult }
  | { ok: false; code: TranslationWorkspaceFailure };

export type TranslationWorkspaceSaveReply = 'saved' | 'cancelled' | 'expired' | 'unavailable';

export interface WorkspaceTabRequest {
  id: string;
  tabId: string;
}

export type SubtitleClockReply =
  { ok: true; seconds: number } | { ok: false; code: 'busy' | 'expired' | 'unavailable' };

export type WebAudioImportReply =
  { ok: true; bytes: ArrayBuffer } | { ok: false; code: 'busy' | 'expired' | 'unavailable' };

function exact(value: object, keys: readonly string[]): boolean {
  return (
    Reflect.ownKeys(value).length === keys.length &&
    keys.every((key) => {
      const field = Object.getOwnPropertyDescriptor(value, key);
      return field?.enumerable && 'value' in field;
    })
  );
}

export function isWorkspaceId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
  );
}

export function isWorkspaceJobReference(value: unknown): value is { id: string } {
  return (
    value !== null &&
    typeof value === 'object' &&
    exact(value, ['id']) &&
    isWorkspaceId((value as { id: unknown }).id)
  );
}

export function isWorkspaceTabRequest(value: unknown): value is WorkspaceTabRequest {
  return (
    value !== null &&
    typeof value === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    exact(value, ['id', 'tabId']) &&
    isWorkspaceId((value as WorkspaceTabRequest).id) &&
    isWorkspaceId((value as WorkspaceTabRequest).tabId)
  );
}

export interface PdfWorkspaceRequest {
  id: string;
  bytes: ArrayBuffer;
}

export interface PdfWorkspaceRecognizeRequest {
  id: string;
  documentId: string;
  page: number;
  region: number;
}

export interface PdfWorkspaceExportRequest {
  id: string;
  documentId: string;
  format: PdfExportFormat;
  rows: readonly PdfLineTranslation[];
}

export function isPdfWorkspaceExportRequest(value: unknown): value is PdfWorkspaceExportRequest {
  if (
    value === null ||
    typeof value !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    !exact(value, ['id', 'documentId', 'format', 'rows'])
  )
    return false;
  const { id, documentId, format, rows } = value as PdfWorkspaceExportRequest;
  if (
    !isWorkspaceId(id) ||
    !isWorkspaceId(documentId) ||
    (format !== 'translated' && format !== 'bilingual') ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > pdfWorkspaceLimits.regions
  )
    return false;
  const identifiers = new Set<string>();
  let characters = 0;
  for (const entry of rows) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !exact(entry, ['id', 'target']) ||
      typeof entry.id !== 'string' ||
      !/^\d{1,2}-(?:\d{1,4}|ocr-\d{1,4}-\d{1,3})$/.test(entry.id) ||
      identifiers.has(entry.id) ||
      typeof entry.target !== 'string' ||
      !entry.target.trim() ||
      entry.target.length > 4096 ||
      (characters += entry.target.length) > pdfWorkspaceLimits.characters
    )
      return false;
    identifiers.add(entry.id);
  }
  return true;
}

export function isPdfWorkspaceRecognizeRequest(
  value: unknown,
): value is PdfWorkspaceRecognizeRequest {
  if (
    value === null ||
    typeof value !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    !exact(value, ['id', 'documentId', 'page', 'region'])
  )
    return false;
  const { id, documentId, page, region } = value as PdfWorkspaceRecognizeRequest;
  return (
    isWorkspaceId(id) &&
    isWorkspaceId(documentId) &&
    Number.isInteger(page) &&
    page >= 1 &&
    page <= pdfWorkspaceLimits.pages &&
    Number.isInteger(region) &&
    region >= 0 &&
    region < pdfWorkspaceLimits.regions
  );
}

export function isPdfWorkspaceRequest(value: unknown): value is PdfWorkspaceRequest {
  return (
    value !== null &&
    typeof value === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    exact(value, ['id', 'bytes']) &&
    isWorkspaceId((value as PdfWorkspaceRequest).id) &&
    (value as PdfWorkspaceRequest).bytes instanceof ArrayBuffer &&
    (value as PdfWorkspaceRequest).bytes.byteLength > 0 &&
    (value as PdfWorkspaceRequest).bytes.byteLength <= pdfWorkspaceLimits.bytes
  );
}

const language = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:auto|[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.test(value);

const workspaceTarget = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 2048;

export function isTranslationWorkspaceRequest(
  value: unknown,
): value is TranslationWorkspaceRequest {
  if (
    value === null ||
    typeof value !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    return false;
  const kind = Object.getOwnPropertyDescriptor(value, 'kind')?.value;
  if (kind === 'local-audio') {
    if (!exact(value, ['id', 'kind', 'sourceLanguage', 'bytes'])) return false;
    const { id, sourceLanguage, bytes } = value as LocalAudioTranscriptionRequest;
    return (
      isWorkspaceId(id) &&
      typeof sourceLanguage === 'string' &&
      /^(?:auto|en|zh|ja|ko|fr|de|es)$/.test(sourceLanguage) &&
      bytes instanceof ArrayBuffer &&
      bytes.byteLength > 0 &&
      bytes.byteLength <= translationWorkspaceLimits.audioBytes
    );
  }
  if (kind === 'audio') {
    if (!exact(value, ['id', 'kind', 'sourceLanguage', 'expectedTarget', 'model', 'bytes']))
      return false;
    const input = value as Record<string, unknown>;
    return (
      isWorkspaceId(input.id) &&
      typeof input.sourceLanguage === 'string' &&
      /^(?:auto|[a-z]{2})$/.test(input.sourceLanguage) &&
      workspaceTarget(input.expectedTarget) &&
      typeof input.model === 'string' &&
      /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,255}$/.test(input.model) &&
      input.bytes instanceof ArrayBuffer &&
      input.bytes.byteLength > 0 &&
      input.bytes.byteLength <= translationWorkspaceLimits.audioBytes
    );
  }
  if (kind !== 'article' && kind !== 'terms' && kind !== 'subtitle') return false;
  const keys = [
    'id',
    'expectedTarget',
    'kind',
    'sourceLanguage',
    'targetLanguage',
    'text',
    kind === 'subtitle' ? 'format' : 'glossary',
  ];
  if (!exact(value, keys)) return false;
  const input = value as Record<string, unknown>;
  return (
    isWorkspaceId(input.id) &&
    workspaceTarget(input.expectedTarget) &&
    language(input.sourceLanguage) &&
    language(input.targetLanguage) &&
    input.targetLanguage !== 'auto' &&
    typeof input.text === 'string' &&
    input.text.length > 0 &&
    (kind === 'subtitle'
      ? input.text.length <= translationWorkspaceLimits.subtitleCharacters &&
        (input.format === 'bilingual' || input.format === 'translated')
      : input.text.length <= translationWorkspaceLimits.articleCharacters &&
        typeof input.glossary === 'string' &&
        input.glossary.length <= translationWorkspaceLimits.glossaryCharacters)
  );
}
