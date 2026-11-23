import { translationWorkspaceLimits as limits } from '../../shared/types/translation-workspace';
import type { ProviderConfig } from '../../shared/types/conversation';
import { getProviderAuthorization } from '../ai/config-store';
import type { SecureCredentialStore } from '../ai/credential-store';
import { isPlainSubtitleCue, parseSubtitleFile } from './subtitle-file';
import { readJsonResponse } from './read-json-response';

interface WaveChunk {
  readonly offsetMs: number;
  readonly durationSeconds: number;
  makeBody(): Blob;
}

export interface TranscriptionCue {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

type TranscriptionResult = { cues: readonly TranscriptionCue[] } | 'no-speech' | null;
export type TranscribeAudio = (
  audio: WaveChunk,
  model: string,
  language: string,
  signal: AbortSignal,
  isCurrent: () => boolean,
) => Promise<TranscriptionResult>;

const riff = 0x52494646;
const wave = 0x57415645;
const format = 0x666d7420;
const data = 0x64617461;
const waveHeaderBytes = 44;
const overlapSeconds = 2;
// Seven early cuts can each reserve fifteen seconds and still cover thirty minutes.
const localChunkSeconds = 240;
const localCutLookbackSeconds = 15;
const quietSamplePeak = 32;

function quietLocalCut(
  view: DataView,
  start: number,
  size: number,
  rate: number,
  frameBytes: number,
): number | null {
  const frames = size / frameBytes;
  const earliest = Math.max(0, frames - localCutLookbackSeconds * rate);
  const padding = Math.ceil(rate / 4);
  // Whole or half seconds preserve exact millisecond offsets for every valid sample rate.
  const alignment = rate % 2 === 0 ? rate / 2 : rate;
  let quietEnd = frames;
  for (let frame = frames - 1; frame >= earliest; frame--) {
    const sample = start + frame * frameBytes;
    if (
      Math.abs(view.getInt16(sample, true)) > quietSamplePeak ||
      (frameBytes === 4 && Math.abs(view.getInt16(sample + 2, true)) > quietSamplePeak)
    ) {
      quietEnd = frame;
      continue;
    }
    if (quietEnd - frame < rate) continue;
    const cut = Math.floor((quietEnd - padding) / alignment) * alignment;
    if (cut >= frame + padding) return cut * frameBytes;
  }
  return null;
}

/** Plan clean WAV uploads on sample boundaries, with no original metadata. */
export function prepareWave(
  bytes: ArrayBuffer,
  preferDigitalSilence = false,
): {
  chunks: readonly WaveChunk[];
  durationSeconds: number;
} | null {
  if (bytes.byteLength < waveHeaderBytes || bytes.byteLength > limits.audioBytes) return null;
  const view = new DataView(bytes);
  if (
    view.getUint32(0) !== riff ||
    view.getUint32(4, true) !== bytes.byteLength - 8 ||
    view.getUint32(8) !== wave
  )
    return null;

  let formatOffset = 0,
    samplesOffset = 0,
    sampleBytes = 0,
    riffChunks = 0;
  for (let offset = 12; offset < bytes.byteLength;) {
    if (++riffChunks > 64 || offset + 8 > bytes.byteLength) return null;
    const type = view.getUint32(offset);
    const size = view.getUint32(offset + 4, true);
    const bodyOffset = offset + 8;
    offset = bodyOffset + size + (size % 2);
    if (offset > bytes.byteLength) return null;
    if (type === format) {
      if (formatOffset !== 0 || size < 16) return null;
      formatOffset = bodyOffset;
    } else if (type === data) {
      if (samplesOffset !== 0 || size === 0) return null;
      samplesOffset = bodyOffset;
      sampleBytes = size;
    }
  }
  if (formatOffset === 0 || samplesOffset === 0) return null;
  const channels = view.getUint16(formatOffset + 2, true);
  const rate = view.getUint32(formatOffset + 4, true);
  const bytesPerSecond = rate * channels * 2;
  if (
    view.getUint16(formatOffset, true) !== 1 ||
    (channels !== 1 && channels !== 2) ||
    rate < 8_000 ||
    rate > 48_000 ||
    view.getUint32(formatOffset + 8, true) !== bytesPerSecond ||
    view.getUint16(formatOffset + 12, true) !== channels * 2 ||
    view.getUint16(formatOffset + 14, true) !== 16 ||
    sampleBytes % (channels * 2) !== 0
  )
    return null;
  if (sampleBytes > limits.audioSeconds * bytesPerSecond) return null;

  const maxChunkSampleBytes = Math.min(
    limits.audioChunkBytes - waveHeaderBytes,
    (preferDigitalSilence ? localChunkSeconds : limits.audioChunkSeconds) * bytesPerSecond,
  );
  // Whole seconds keep every nonzero WAV offset exactly representable in SRT.
  const chunkSeconds = Math.floor(maxChunkSampleBytes / bytesPerSecond);
  const chunks: WaveChunk[] = [];
  for (let offset = 0; offset < sampleBytes;) {
    if (chunks.length === limits.audioChunks) return null;
    const remaining = sampleBytes - offset;
    let size = remaining <= maxChunkSampleBytes ? remaining : chunkSeconds * bytesPerSecond;
    let overlapBytes = overlapSeconds * bytesPerSecond;
    if (preferDigitalSilence && size < remaining) {
      const candidates = Math.min(localCutLookbackSeconds, chunkSeconds - overlapSeconds - 1);
      let digitalSilence = false;
      for (let seconds = 0; seconds <= candidates; seconds++) {
        const candidate = size - seconds * bytesPerSecond;
        const shared = new Uint8Array(
          bytes,
          samplesOffset + offset + candidate - overlapBytes,
          overlapBytes,
        );
        if (shared.every((byte) => byte === 0)) {
          size = candidate;
          digitalSilence = true;
          break;
        }
      }
      if (!digitalSilence) {
        const cut = quietLocalCut(view, samplesOffset + offset, size, rate, channels * 2);
        if (cut !== null) {
          size = cut;
          overlapBytes = 0;
        }
      }
    }
    const start = offset;
    chunks.push({
      offsetMs: (start / bytesPerSecond) * 1000,
      durationSeconds: size / bytesPerSecond,
      makeBody: () => {
        const header = new DataView(new ArrayBuffer(waveHeaderBytes));
        header.setUint32(0, riff);
        header.setUint32(4, 36 + size, true);
        header.setUint32(8, wave);
        header.setUint32(12, format);
        header.setUint32(16, 16, true);
        new Uint8Array(header.buffer, 20, 16).set(new Uint8Array(bytes, formatOffset, 16));
        header.setUint32(36, data);
        header.setUint32(40, size, true);
        return new Blob([header, new Uint8Array(bytes, samplesOffset + start, size)], {
          type: 'audio/wav',
        });
      },
    });
    if (size === remaining) break;
    offset += size - overlapBytes;
  }
  return { chunks, durationSeconds: sampleBytes / bytesPerSecond };
}

function timestamp(milliseconds: number): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    [
      pad(Math.floor(milliseconds / 3_600_000)),
      pad(Math.floor(milliseconds / 60_000) % 60),
      pad(Math.floor(milliseconds / 1000) % 60),
    ].join(':') +
    ',' +
    String(milliseconds % 1000).padStart(3, '0')
  );
}

export function projectTranscription(raw: unknown, durationSeconds: number): TranscriptionResult {
  if (!raw || typeof raw !== 'object') return null;
  const { segments, text } = raw as Record<string, unknown>;
  if (
    !Array.isArray(segments) ||
    segments.length > limits.subtitleCues ||
    typeof text !== 'string' ||
    text.length > limits.subtitleCharacters
  )
    return null;
  const normalizedTranscript = normalizeSpeech(text);
  if (segments.length === 0) return normalizedTranscript ? null : 'no-speech';
  const cues: TranscriptionCue[] = [];
  let previous = 0;
  let covered = 0;
  const durationMs = audioEndMs(durationSeconds);
  for (const segment of segments) {
    if (!segment || typeof segment !== 'object') return null;
    const { start, end, text } = segment as Record<string, unknown>;
    if (
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < previous ||
      end > durationSeconds ||
      end <= start ||
      typeof text !== 'string' ||
      !isPlainSubtitleCue(text.trim())
    )
      return null;
    const normalizedSegment = normalizeSpeech(text);
    if (normalizedTranscript[covered] === ' ') covered++;
    if (!normalizedTranscript.startsWith(normalizedSegment, covered)) return null;
    covered += normalizedSegment.length;
    previous = start;
    const startMs = Math.round(start * 1000),
      endMs = Math.min(Math.round(end * 1000), durationMs);
    if (endMs <= startMs) return null;
    cues.push({ startMs, endMs, text: text.trim() });
  }
  return covered === normalizedTranscript.length ? { cues } : null;
}

const normalizeSpeech = (text: string) => text.trim().replace(/\s+/gu, ' ');

export function audioEndMs(durationSeconds: number): number {
  const flooredMs = Math.floor(durationSeconds * 1000);
  // Verify the adjacent millisecond in seconds to retain an exact sample boundary such as 1.001.
  return (flooredMs + 1) / 1000 <= durationSeconds ? flooredMs + 1 : flooredMs;
}

/** Following a chunk boundary, deduplicate only one-to-one matches in the shared audio. */
export function mergeTranscriptionChunk(
  previous: readonly TranscriptionCue[],
  incoming: readonly TranscriptionCue[],
  offsetMs: number,
  previousEndMs: number,
): TranscriptionCue[] | null {
  const edge = previous.filter(({ endMs }) => endMs > offsetMs);
  const matched = new Map<TranscriptionCue, TranscriptionCue>();
  const added: TranscriptionCue[] = [];
  for (const local of incoming) {
    const cue = { ...local, startMs: local.startMs + offsetMs, endMs: local.endMs + offsetMs };
    const overlapWith = (prior: TranscriptionCue) =>
      Math.min(cue.endMs, prior.endMs, previousEndMs) - Math.max(cue.startMs, prior.startMs);
    const overlaps = edge.filter((prior) => overlapWith(prior) > 0);
    if (!overlaps.length) {
      added.push(cue);
      continue;
    }
    const [prior] = overlaps;
    const sameWords = normalizeSpeech(prior.text) === normalizeSpeech(cue.text);
    const sameTiming =
      overlapWith(prior) * 2 >= Math.min(prior.endMs - prior.startMs, cue.endMs - cue.startMs);
    const priorContains = prior.startMs <= cue.startMs && prior.endMs >= cue.endMs;
    const incomingContains = cue.startMs <= prior.startMs && cue.endMs >= prior.endMs;
    if (
      overlaps.length !== 1 ||
      matched.has(prior) ||
      !sameWords ||
      !sameTiming ||
      (!priorContains && !incomingContains)
    )
      return null;
    matched.set(prior, priorContains ? prior : cue);
  }
  return [...previous.map((prior) => matched.get(prior) ?? prior), ...added].sort(
    (a, b) => a.startMs - b.startMs,
  );
}

export function writeTranscribedSubtitle(
  cues: readonly TranscriptionCue[],
): { text: string; cueCount: number } | null {
  if (cues.length === 0 || cues.length > limits.subtitleCues) return null;
  const blocks: string[] = [];
  let characters = 0;
  for (const [index, { startMs, endMs, text }] of cues.entries()) {
    const block = index + 1 + '\n' + timestamp(startMs) + ' --> ' + timestamp(endMs) + '\n' + text;
    characters += block.length + 2;
    if (characters > limits.subtitleCharacters) return null;
    blocks.push(block);
  }
  const result = blocks.join('\n\n') + '\n';
  return parseSubtitleFile(result) ? { text: result, cueCount: blocks.length } : null;
}

/** Endpoint and credential come exclusively from the current trusted provider configuration. */
export async function transcribeWave(
  config: ProviderConfig,
  credentials: SecureCredentialStore,
  audio: WaveChunk,
  model: string,
  language: string,
  signal: AbortSignal,
  isCurrent: () => boolean,
): Promise<TranscriptionResult> {
  const authorization = getProviderAuthorization(config);
  if (!authorization || !authorization.isCurrent() || !isCurrent() || signal.aborted) return null;
  const key = await credentials.getBound?.(config.providerId, authorization.generation);
  if (
    !key ||
    !authorization.isCurrent() ||
    !isCurrent() ||
    signal.aborted ||
    credentials.getGeneration?.(config.providerId) !== authorization.generation
  )
    return null;
  const body = new FormData();
  body.set('file', audio.makeBody(), 'audio.wav');
  body.set('model', model);
  body.set('response_format', 'verbose_json');
  body.append('timestamp_granularities[]', 'segment');
  if (language !== 'auto') body.set('language', language);
  const response = await fetch(authorization.target + '/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key },
    redirect: 'error',
    body,
    signal,
  });
  const raw = await readJsonResponse(response);
  return projectTranscription(raw, audio.durationSeconds);
}
