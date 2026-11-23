import { translationWorkspaceLimits as limits } from './types/translation-workspace';
import type { TranslationSubtitleCue } from './types/translation-subtitle';

interface SubtitleFileRow extends TranslationSubtitleCue {
  readonly label: string | undefined;
  readonly timing: string;
}

export interface PlainSubtitleFile {
  readonly extension: 'srt' | 'vtt';
  readonly header: string | undefined;
  readonly rows: readonly SubtitleFileRow[];
}

const srtTimestamp = /^\d{2,5}:[0-5]\d:[0-5]\d,\d{3}$/;
const vttTimestamp = /^(?:\d{2,5}:)?[0-5]\d:[0-5]\d\.\d{3}$/;
const hasCueControls = (value: string): boolean =>
  [...value].some((character) => {
    const code = character.charCodeAt(0);
    return (code < 32 && code !== 10) || code === 127;
  });
export const isPlainSubtitleCue = (value: string): boolean =>
  value.trim().length > 0 &&
  !/[<>\p{Cs}]/u.test(value) &&
  !hasCueControls(value) &&
  !value.includes('-->') &&
  value.split('\n').every((line) => line.trim().length > 0);

function seconds(raw: string, extension: 'srt' | 'vtt'): number | null {
  if (!(extension === 'srt' ? srtTimestamp : vttTimestamp).test(raw)) return null;
  const parts = raw.replace(',', '.').split(':').map(Number);
  return parts.reduce((total, part) => total * 60 + part, 0);
}

/** Parse plain imported or generated subtitles with their original timestamp tokens. */
export function readPlainSubtitleFile(
  input: string,
  maxCharacters: number,
): PlainSubtitleFile | null {
  if (input.length === 0 || input.length > maxCharacters) return null;
  const text = input.replace(/^\uFEFF/u, '').replace(/\r\n?/g, '\n');
  const blocks = text.split(/\n[ \t]*\n(?:[ \t]*\n)*/).filter((block) => block.trim());
  const header = /^WEBVTT(?:[ \t][^\n]*)?$/.test(blocks[0] ?? '') ? blocks.shift() : undefined;
  const extension = header === undefined ? 'srt' : 'vtt';
  if (
    !blocks.length ||
    blocks.length > limits.subtitleCues ||
    (header && (header.includes('-->') || hasCueControls(header.replaceAll('\t', ''))))
  )
    return null;
  const rows: SubtitleFileRow[] = [];
  let previousStart = -1;
  for (const [index, block] of blocks.entries()) {
    const lines = block.replace(/\n+$/u, '').split('\n');
    const label = extension === 'srt' || !lines[0].includes('-->') ? lines.shift() : undefined;
    if (extension === 'srt' && (label === undefined || !/^\d{1,8}$/.test(label))) return null;
    if (
      extension === 'vtt' &&
      label !== undefined &&
      (!label.trim() ||
        label.length > 128 ||
        /^(?:NOTE|STYLE|REGION)(?:\s|$)/u.test(label) ||
        /[<>\p{Cs}]/u.test(label) ||
        hasCueControls(label))
    )
      return null;
    const timing = lines.shift();
    const pair = timing?.match(/^(\S+)[ \t]+-->[ \t]+(\S+)(?:[ \t]+)?$/u);
    if (!pair || timing === undefined) return null;
    const start = seconds(pair[1], extension);
    const end = seconds(pair[2], extension);
    const cueText = lines.join('\n');
    if (
      start === null ||
      end === null ||
      end < start ||
      start < previousStart ||
      !isPlainSubtitleCue(cueText)
    )
      return null;
    previousStart = start;
    rows.push({ id: 'cue' + (index + 1), label, timing, start, end, text: cueText });
  }
  return { extension, header, rows };
}

/** A seek recomputes the active cue set, including source overlaps and gaps. */
export function subtitleCuesAtTime(rows: readonly TranslationSubtitleCue[], seconds: number) {
  return rows.filter((cue) => cue.start <= seconds && seconds < cue.end);
}
