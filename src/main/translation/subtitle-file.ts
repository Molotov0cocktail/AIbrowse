import { translationWorkspaceLimits as limits } from '../../shared/types/translation-workspace';
import { isPlainSubtitleCue, readPlainSubtitleFile } from '../../shared/translation-subtitle-file';
import { planSubtitleTranslationGroups } from './subtitle-grouping';
import type { TranslationParagraph } from './text-runtime';

export { isPlainSubtitleCue } from '../../shared/translation-subtitle-file';

interface SubtitleFileRow {
  readonly id: string;
  readonly label: string | undefined;
  readonly timing: string;
  readonly source: string;
}

export interface ParsedSubtitleFile {
  readonly extension: 'srt' | 'vtt';
  readonly header: string | undefined;
  readonly rows: readonly SubtitleFileRow[];
  readonly groups: readonly (readonly string[])[];
}

/** Parse only structures that the writer can preserve, including optional WebVTT cue labels. */
export function parseSubtitleFile(input: string): ParsedSubtitleFile | null {
  const file = readPlainSubtitleFile(input, limits.subtitleCharacters);
  if (!file) return null;
  const plan = planSubtitleTranslationGroups(
    file.rows.map(({ id, start, end, text }) => ({ id, start, end, text })),
  );
  if (!plan) return null;
  return {
    extension: file.extension,
    header: file.header,
    rows: file.rows.map(({ id, label, timing, text }) => ({ id, label, timing, source: text })),
    groups: plan.groups.map((group) => group.sourceCueIds),
  };
}

export function writeSubtitleTranslations(
  file: ParsedSubtitleFile,
  translated: readonly TranslationParagraph[],
  format: 'bilingual' | 'translated',
): string | null {
  if (translated.length !== file.rows.length) return null;
  const blocks = file.header ? [file.header] : [];
  let characters = file.header?.length ?? 0;
  for (const [index, row] of file.rows.entries()) {
    const item = translated[index];
    if (item.id !== row.id || !isPlainSubtitleCue(item.text)) return null;
    const lines = [
      ...(row.label === undefined ? [] : [row.label]),
      row.timing,
      ...(format === 'bilingual' ? [row.source] : []),
      item.text,
    ].join('\n');
    characters += lines.length + 2;
    if (characters + 1 > limits.exportCharacters) return null;
    blocks.push(lines);
  }
  return blocks.join('\n\n') + '\n';
}
