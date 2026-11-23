import { randomUUID } from 'node:crypto';
import type { TranslationWorkspaceService } from '../../src/main/translation/translation-workspace-service';
import type { WorkspaceTerm } from '../../src/shared/types/translation-workspace';
import { acceptPdfText, preparePdfText } from '../../src/shared/translation-pdf-text';
import type { PdfPageLayout } from '../../src/shared/translation-pdf-layout';

const ambiguous = 'It waited by the bank. Nora counted 17 fish and did not feed it.';
const contextual = 'A harbor seal followed Nora’s kayak on the river.\n\n' + ambiguous;
const termSource = 'Silver Cormorant';
const termArticle =
  'The Silver Cormorant is the name of the observatory’s research vessel.\n\n' +
  'The Silver Cormorant returned without collecting any samples.';
const subtitle =
  '1\n00:00:01,000 --> 00:00:02,000\nNora counted\n\n' +
  '2\n00:00:02,150 --> 00:00:04,000\n17 fish but did not feed the seal.\n';
const crane = 'The crane remained by the water.';
export const CONTEXT_LIVE_TEXT = [
  [crane],
  [
    'Before dawn, the zoologists counted 17 migrating birds and marked the shallow pools. None of the birds were disturbed.',
    crane,
  ],
  [
    'Before dawn, the construction crew checked 17 steel beams and secured the lifting cables. None of the loads were moved.',
    crane,
  ],
] as const;

export const PDF_LIVE_TEXT = [
  'Native section',
  'Left column starts here.',
  'Record 17 stays unchanged.',
  'Left column ends here.',
  'Right column follows the left.',
  'No samples were discarded.',
  'Right column ends here.',
  'Item',
  'Count',
  'Note',
  'Quartz',
  'Keep',
  'Mica',
  'Do not discard',
] as const;

export const WORKSPACE_CASES = [
  { purpose: 'T17孤立段对照', oracle: '只观察代词和bank歧义；保留17、Nora、否定和鱼。' },
  {
    purpose: 'T17文章上下文',
    oracle: '同段对照；明确河岸及海豹指代，不遗漏17条鱼和否定；两段身份原样。',
  },
  {
    purpose: 'T20有来源的术语建议',
    oracle: 'Silver Cormorant精确绑定词段、偏移与原词，译法符合船名。',
  },
  {
    purpose: 'T20用户采用后再翻译',
    oracle: '仅采用实际返回的专名建议，两个段落译文使用同一已采用词。',
  },
  {
    purpose: 'T45同组字幕真实翻译',
    oracle: '跨cue句意完整、17和否定保留；两个序号、原文和毫秒时间轴原样。',
  },
  {
    purpose: 'T56原生PDF同一合成页',
    oracle: '按14段保持左右栏、17、无样本被丢弃、表格文字和请勿丢弃。公式及纯数字不外发。',
  },
  { purpose: 'T17 crane孤立句', oracle: '只记录默认译义，不判歧义孤句为错。' },
  { purpose: 'T17 crane动物语境', oracle: '同一句明确鹤或鹤类，前文17与未惊扰保留。' },
  { purpose: 'T17 crane施工语境', oracle: '同一句明确起重机或吊车，前文17及未移动保留。' },
] as const;

export const WORKSPACE_DIAGNOSTIC_CASES = [2, 4] as const;

/** Records only the protocol classification for the fixed synthetic terms fixture. */
export function classifyWorkspaceTerms(raw: string): string {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return 'invalid-json';
  }
  if (!Array.isArray(decoded) || decoded.length > 32) return 'invalid-array';
  const identities = new Set<string>();
  const paragraphs = termArticle.split('\n\n');
  for (const entry of decoded as unknown[]) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Object.keys(entry).sort().join(',') !== 'paragraphId,source,target'
    )
      return 'invalid-fields';
    const { paragraphId, source, target } = entry as Record<string, unknown>;
    if (
      typeof source !== 'string' ||
      typeof target !== 'string' ||
      !source ||
      !target ||
      source.length > 128 ||
      target.length > 256 ||
      source.trim() !== source ||
      target.trim() !== target ||
      /[<>\p{Cc}\p{Cf}\p{Cs}]/u.test(source + target)
    )
      return 'invalid-term-text';
    const paragraph =
      paragraphId === 'p1' ? paragraphs[0] : paragraphId === 'p2' ? paragraphs[1] : null;
    const offset = paragraph?.indexOf(source) ?? -1;
    if (offset < 0 || paragraph?.indexOf(source, offset + 1) !== -1)
      return 'source-evidence-mismatch';
    const sourceId = source.normalize('NFC').toLowerCase();
    if (identities.has(sourceId)) return 'duplicate-term';
    identities.add(sourceId);
  }
  return identities.has(termSource.toLowerCase()) ? 'valid-expected-term' : 'expected-term-missing';
}

export function workspaceChecks(
  service: TranslationWorkspaceService,
  target: string,
  signal: AbortSignal,
) {
  let selected: WorkspaceTerm | undefined;
  const common = { expectedTarget: target, sourceLanguage: 'en', targetLanguage: 'zh-CN' };
  const owner = 'workspace-live-fixture';
  const abort = () => service.interruptUiRequests();
  signal.addEventListener('abort', abort, { once: true });
  const article = async (text: string, glossary = '') =>
    service.start(
      { ...common, id: randomUUID(), kind: 'article', text, glossary },
      owner,
      () => !signal.aborted,
    );
  return {
    dispose: () => signal.removeEventListener('abort', abort),
    cases: [
      () => article(ambiguous),
      () => article(contextual),
      async () => {
        const reply = await service.start(
          { ...common, id: randomUUID(), kind: 'terms', text: termArticle, glossary: '' },
          owner,
          () => !signal.aborted,
        );
        if (reply.ok && reply.result.kind === 'terms') {
          selected = reply.result.terms.find(({ source }) => source === termSource);
        }
        return reply;
      },
      () => (selected ? article(termArticle, `${selected.source}\t${selected.target}`) : null),
      () =>
        service.start(
          { ...common, id: randomUUID(), kind: 'subtitle', text: subtitle, format: 'bilingual' },
          owner,
          () => !signal.aborted,
        ),
      async () => {
        const box = { left: 0, top: 0, right: 100, bottom: 16 };
        const page: PdfPageLayout = {
          width: 612,
          height: 792,
          incomplete: false,
          uncertain: false,
          regions: [...PDF_LIVE_TEXT, '2', '3', 'E = mc²'].map((text, index) => ({
            kind: 'line',
            line: { id: `1-${index}`, text, box },
            box,
          })),
        };
        const prepared = preparePdfText(page);
        if (!prepared || prepared.text !== PDF_LIVE_TEXT.join('\n\n')) return null;
        const reply = await service.start(
          {
            ...common,
            sourceLanguage: 'auto',
            id: randomUUID(),
            kind: 'article',
            text: prepared.text,
            glossary: '',
          },
          owner,
          () => !signal.aborted,
        );
        return reply.ok && acceptPdfText(prepared.lines, reply.result) ? reply : null;
      },
      ...CONTEXT_LIVE_TEXT.map((paragraphs) => () => article(paragraphs.join('\n\n'))),
    ],
  };
}
