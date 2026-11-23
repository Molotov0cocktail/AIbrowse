import { expect, it, vi } from 'vitest';
import { createTranslationClientFacade, type ClientFacadeOptions } from './client-facade';
import type { TranslationReply } from './text-runtime';

it('输入、悬停、划词和整页共用四请求预算，取消中的悬停仍占槽直到实际结束', async () => {
  const resolves: Array<() => void> = [];
  const translate = vi.fn<ClientFacadeOptions['host']['translate']>(
    (input) =>
      new Promise<TranslationReply>((resolve) => {
        resolves.push(() =>
          resolve({
            ok: true,
            translations: input.paragraphs.map((p) => ({ id: p.id, text: '译文' })),
          }),
        );
      }),
  );
  const grant = async (input: { operationId: string }) => ({
    operationId: input.operationId,
    generation: 1,
    service: 'aibrowse-model',
    targetLanguages: ['zh-CN'],
  });
  const cancelInput = vi.fn(async () => true);
  const cancelHover = vi.fn(async () => true);
  const facade = createTranslationClientFacade({
    settings: {
      version: 2,
      revision: 1,
      values: {
        service: 'aibrowse-model',
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'zh-CN',
        translationMode: 'dual',
        translationPosition: 'after',
        translationTheme: 'none',
        pcFloatBall: { enable: true },
      },
    },
    manifest: {},
    documentUrl: 'https://example.test/',
    getControlledConfig: async (_url, config) => config,
    host: {
      translate,
      cancel: async () => true,
      beginInput: grant,
      beginHover: grant,
      beginSelection: grant,
      cancelSelection: async () => true,
      cancelInput,
      cancelHover,
    },
  });
  const request = {
    url: 'https://aibrowse-translation.invalid/text',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source_lang: 'en', target_lang: 'zh-CN', text_list: ['One'] }),
  };
  const inputs: Array<Promise<unknown>> = [];
  for (let i = 0; i < 2; i++) {
    const operationId = 'input_' + i;
    await facade.inputTransport.begin({
      operationId,
      purpose: 'input',
      requestedTargetLanguage: 'zh-CN',
    });
    inputs.push(facade.inputTransport.fetch({ operationId, generation: 1, request }));
  }
  await facade.selectionTransport.begin({
    operationId: 'selection_1',
    purpose: 'selection',
    requestedTargetLanguage: 'zh-CN',
  });
  inputs.push(
    facade.selectionTransport.fetch({ operationId: 'selection_1', generation: 1, request }),
  );
  await facade.hoverTransport.begin({
    operationId: 'hover_1',
    purpose: 'hover',
    requestedTargetLanguage: 'zh-CN',
  });
  const hover = expect(
    facade.hoverTransport.fetch({ operationId: 'hover_1', generation: 1, request }),
  ).rejects.toThrow();
  const page = () =>
    facade.browser.runtime.sendMessage({
      from: 'content:main',
      to: 'background:main',
      payload: { method: 'fetch', data: request },
    });
  await expect(page()).rejects.toThrow();
  expect(translate).toHaveBeenCalledTimes(4);
  await facade.hoverTransport.cancel({ operationId: 'hover_1', generation: 1 });
  expect(cancelInput).not.toHaveBeenCalled();
  await expect(page()).rejects.toThrow();
  resolves[3]!();
  await hover;
  const accepted = page();
  expect(translate).toHaveBeenCalledTimes(5);
  expect(new Set(translate.mock.calls.map(([input]) => input.requestId)).size).toBe(5);
  resolves[4]!();
  await accepted;
  for (const resolve of resolves.slice(0, 3)) resolve();
  await Promise.all(inputs);
  facade.dispose();
});
