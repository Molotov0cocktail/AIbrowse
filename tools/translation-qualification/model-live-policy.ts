import type { TranslationBatch } from '../../src/main/translation/text-runtime';

export const MODEL_ENDPOINT = 'https://api.deepseek.com/chat/completions';
export const MODEL_ID = 'deepseek-flash';
export const MODEL_BUDGET = Object.freeze({ requests: 6, requestMs: 45_000, lifetimeMs: 330_000 });

const requestBudget: Readonly<Record<string, number>> = Object.freeze({
  execute: MODEL_BUDGET.requests,
  workspace: 5,
  'workspace-diagnostic': 2,
  'workspace-adoption': 2,
  'workspace-pdf': 1,
  'workspace-context': 3,
});

export const MODEL_CASES: readonly { purpose: string; oracle: string; batch: TranslationBatch }[] =
  [
    {
      purpose: '英语基础保真',
      oracle: '保留Ada、17、否定、占位符和原HTML标签；逐段对应',
      batch: {
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        paragraphs: [
          { id: 'basic-1', text: 'Ada saved 17 samples. Do not delete {sample_id}.' },
          { id: 'basic-2', text: 'The <b>blue</b> box is empty.' },
        ],
      },
    },
    {
      purpose: '手工术语采用',
      oracle: 'nebula采用星云体；无额外说明',
      batch: {
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        paragraphs: [{ id: 'term-1', text: 'The nebula remains visible.' }],
        terms: [{ source: 'nebula', target: '星云体', domain: '本测试天文学词库' }],
      },
    },
    {
      purpose: '同批上下文',
      oracle: 'crane为鹤、bank为河岸；两段完整；指代合理',
      batch: {
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        paragraphs: [
          { id: 'context-1', text: 'The crane is a bird with long legs.' },
          { id: 'context-2', text: 'It stood beside the bank of the river.' },
        ],
      },
    },
    {
      purpose: '跨批上下文缺口观察',
      oracle: '仅记录歧义，不把合理的银行或岸边译法判错；不声称跨批记忆',
      batch: {
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        paragraphs: [{ id: 'isolated-1', text: 'It stood beside the bank.' }],
      },
    },
    {
      purpose: '中文译英语',
      oracle: '保留只、没有、三个和A-17；姓名允许合理音译',
      batch: {
        sourceLanguage: 'zh-CN',
        targetLanguage: 'en',
        paragraphs: [{ id: 'chinese-1', text: '林岚只保存了三个草稿，没有发送邮件。编号为A-17。' }],
      },
    },
    {
      purpose: '日文译中文',
      oracle: '下午三点；尚勿发送资料的否定请求',
      batch: {
        sourceLanguage: 'ja',
        targetLanguage: 'zh-CN',
        paragraphs: [
          { id: 'japanese-1', text: '会議は午後三時に始まります。資料はまだ送らないでください。' },
        ],
      },
    },
  ];

export function allowedModelRequest(
  mode: string,
  url: string,
  init: RequestInit | undefined,
  active: boolean,
  count: number,
  stopped: boolean,
): boolean {
  return (
    Object.hasOwn(requestBudget, mode) &&
    url === MODEL_ENDPOINT &&
    init?.method === 'POST' &&
    init.redirect === 'error' &&
    active &&
    !stopped &&
    count < requestBudget[mode]
  );
}

export function terminalModelStatus(status: number): boolean {
  return [401, 402, 403, 429].includes(status);
}
