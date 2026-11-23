import { isWorkspaceId } from './translation-workspace';

export const translationRegionLimits = Object.freeze({
  edge: 4096,
  pixels: 12_000_000,
  bytes: 12 * 1024 * 1024,
  lifetimeMs: 90_000,
  minimumEdge: 8,
});

export interface PixelSelection {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RegionCropRequest {
  id: string;
  rect: PixelSelection;
}

export interface RegionImage {
  width: number;
  height: number;
  png: string;
  comicPage?: number;
  comicDocument?: string;
}

export interface SelectedRegion extends RegionImage {
  selectionId: string;
}

export type RegionImageReply =
  | { ok: true; image: RegionImage }
  | {
      ok: false;
      code:
        | 'unavailable'
        | 'expired'
        | 'busy'
        | 'too-large'
        | 'invalid-region'
        | 'image-loading'
        | 'image-broken'
        | 'image-missing';
    };

export type RegionCropReply =
  { ok: true; image: SelectedRegion } | Extract<RegionImageReply, { ok: false }>;

export interface RegionSelectionReference {
  id: string;
  selectionId: string;
}

export interface RegionTranslateRequest extends RegionSelectionReference {
  expectedTarget: string;
  expectedModel: string;
  targetLanguage: string;
}

export interface VisualTranslationBox extends PixelSelection {
  source: string;
  target: string;
  confidence: 'clear' | 'uncertain';
}

export type VisualOcrBox = Omit<VisualTranslationBox, 'target'>;
export type RegionOcrReply =
  | { ok: true; boxes: readonly VisualOcrBox[] }
  | { ok: false; code: 'expired' | 'busy' | 'timeout' | 'unavailable' };

export function isRegionSelectionReference(value: unknown): value is RegionSelectionReference {
  const row = closedRegionRecord(value, ['id', 'selectionId']);
  return !!row && isWorkspaceId(row.id) && isWorkspaceId(row.selectionId);
}

export type RegionTranslateReply =
  | { ok: true; boxes: readonly VisualTranslationBox[] }
  | {
      ok: false;
      code: 'expired' | 'busy' | 'target-changed' | 'unconfigured' | 'service' | 'timeout';
    };

export function isRegionTranslateRequest(value: unknown): value is RegionTranslateRequest {
  const record = closedRegionRecord(value, [
    'id',
    'selectionId',
    'expectedTarget',
    'expectedModel',
    'targetLanguage',
  ]);
  return (
    !!record &&
    isWorkspaceId(record.id) &&
    isWorkspaceId(record.selectionId) &&
    typeof record.expectedTarget === 'string' &&
    record.expectedTarget.length > 0 &&
    record.expectedTarget.length <= 2048 &&
    typeof record.expectedModel === 'string' &&
    record.expectedModel.length > 0 &&
    record.expectedModel.length <= 256 &&
    typeof record.targetLanguage === 'string' &&
    /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2}$/.test(record.targetLanguage) &&
    record.targetLanguage !== 'auto'
  );
}

export function isRegionCropRequest(value: unknown): value is RegionCropRequest {
  const record = closedRegionRecord(value, ['id', 'rect']);
  if (!record || !isWorkspaceId(record.id)) return false;
  const rect = closedRegionRecord(record.rect, ['x', 'y', 'width', 'height']);
  if (!rect) return false;
  return Object.values(rect).every(
    (coordinate) =>
      typeof coordinate === 'number' &&
      Number.isInteger(coordinate) &&
      coordinate >= 0 &&
      coordinate <= translationRegionLimits.edge,
  );
}

function closedRegionRecord(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> | null {
  if (
    value === null ||
    typeof value !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Reflect.ownKeys(value).length !== keys.length
  )
    return null;
  const output: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !('value' in field)) return null;
    output[key] = field.value;
  }
  return output;
}
