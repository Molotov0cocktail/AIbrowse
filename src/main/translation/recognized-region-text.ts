import { randomUUID } from 'node:crypto';
import type { VisualOcrBox, VisualTranslationBox } from '../../shared/types/translation-region';
import type { TranslationWorkspaceService } from './translation-workspace-service';

export async function translateRecognizedRegion(
  workspace: TranslationWorkspaceService,
  boxes: readonly VisualOcrBox[],
  target: string,
  targetLanguage: string,
  signal: AbortSignal,
  isCurrent: () => boolean,
): Promise<readonly VisualTranslationBox[] | null> {
  const current = () => isCurrent() && !signal.aborted;
  if (!current()) return null;
  const text = boxes.map(({ source }) => source.trim());
  const id = randomUUID();
  const owner = `region-text-${id}`;
  const cancel = () => workspace.cancel(id, owner);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const reply = await workspace.start(
      {
        id,
        kind: 'article',
        text: text.join('\n\n'),
        glossary: '',
        expectedTarget: target,
        sourceLanguage: 'auto',
        targetLanguage,
      },
      owner,
      current,
    );
    if (
      !current() ||
      !reply.ok ||
      reply.result.kind !== 'article' ||
      reply.result.paragraphs.length !== boxes.length
    )
      return null;
    const { paragraphs } = reply.result;
    if (paragraphs.some(({ source }, index) => source !== text[index])) return null;
    return boxes.map((box, index) => ({ ...box, target: paragraphs[index].target }));
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
