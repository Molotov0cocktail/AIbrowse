import { parseSubtitleSourceCues, type SubtitleSourceCue } from './subtitle-cue-table';

const MAX_GROUP_CUES = 4;
const MAX_GROUP_GAP = 0.45;
const MAX_GROUP_SECONDS = 8;
const MAX_GROUP_CHARACTERS = 256;

export interface SubtitleTranslationGroup {
  readonly sourceCueIds: readonly string[];
}

export interface SubtitleGroupingPlan {
  readonly sourceCues: readonly SubtitleSourceCue[];
  readonly groups: readonly SubtitleTranslationGroup[];
}

const sentenceEnd = /[.!?。！？…]["'”’»）)\]】」』]*\s*$/u;
const annotation = /[<>()[\]（）【】:：♪♫\r\n]/u;
const dialogueStart = /^\s*[-–—]\s/u;

/** A context window for translation. Playback always continues to use the original cue times. */
export function planSubtitleTranslationGroups(input: unknown): SubtitleGroupingPlan | null {
  const sourceCues = parseSubtitleSourceCues(input);
  if (!sourceCues) return null;

  // An overlap can extend past several short cues. Track the maximum end across the prefix.
  const isolated = new Set<number>();
  let maximumEnd = -Infinity;
  for (const [index, cue] of sourceCues.entries()) {
    const next = sourceCues[index + 1];
    if (
      cue.start === cue.end ||
      cue.start < maximumEnd ||
      (next !== undefined && next.start < cue.end) ||
      annotation.test(cue.text) ||
      dialogueStart.test(cue.text)
    ) {
      isolated.add(index);
    }
    maximumEnd = Math.max(maximumEnd, cue.end);
  }

  const groups: SubtitleTranslationGroup[] = [];
  let first = 0;
  while (first < sourceCues.length) {
    const initial = sourceCues[first];
    const sourceCueIds = [initial.id];
    let characters = initial.text.length;
    let next = first + 1;
    while (next < sourceCues.length && sourceCueIds.length < MAX_GROUP_CUES) {
      const previous = sourceCues[next - 1];
      const candidate = sourceCues[next];
      if (
        isolated.has(next - 1) ||
        isolated.has(next) ||
        sentenceEnd.test(previous.text) ||
        candidate.start > previous.end + MAX_GROUP_GAP ||
        candidate.end > initial.start + MAX_GROUP_SECONDS ||
        characters + candidate.text.length > MAX_GROUP_CHARACTERS
      ) {
        break;
      }
      sourceCueIds.push(candidate.id);
      characters += candidate.text.length;
      next++;
    }
    groups.push(Object.freeze({ sourceCueIds: Object.freeze(sourceCueIds) }));
    first = next;
  }
  return Object.freeze({ sourceCues, groups: Object.freeze(groups) });
}
