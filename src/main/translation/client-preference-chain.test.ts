import { expect, it, vi } from 'vitest';
import { createTranslationClientFacade, type ClientFacadeOptions } from './client-facade';

const request = {
  url: 'https://aibrowse-translation.invalid/text',
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ source_lang: 'en', target_lang: 'pt', text_list: ['one'] }),
};
function fixture() {
  const grant = async ({ operationId }: { operationId: string }) => ({
    operationId,
    generation: 1,
    service: 'aibrowse-model',
    targetLanguages: ['pt'],
  });
  const commitInputTarget = vi.fn<NonNullable<ClientFacadeOptions['host']['commitInputTarget']>>();
  const commitSelectionService =
    vi.fn<NonNullable<ClientFacadeOptions['host']['commitSelectionService']>>();
  const onInputTargetChanged = vi.fn();
  const facade = createTranslationClientFacade({
    settings: {
      version: 2,
      revision: 1,
      values: {
        service: 'aibrowse-model',
        sourceLanguage: 'en',
        targetLanguage: 'pt',
        interfaceLanguage: 'zh-CN',
        translationMode: 'dual',
        translationPosition: 'after',
        translationTheme: 'none',
        pcFloatBall: { enable: true },
      },
    },
    manifest: {},
    documentUrl: 'https://fixture.test/',
    getControlledConfig: async (_, config) => config,
    onInputTargetChanged,
    host: {
      beginInput: grant,
      beginSelection: grant,
      cancel: async () => true,
      cancelInput: async () => true,
      cancelSelection: async () => true,
      commitInputTarget,
      commitSelectionService,
      translate: async (input) => ({
        ok: true,
        translations: input.paragraphs.map((p) => ({ id: p.id, text: '译文' })),
      }),
    },
  });
  return { facade, commitInputTarget, commitSelectionService, onInputTargetChanged };
}

it.each(['input', 'selection'] as const)(
  '%s保存回执滞后时，另一用途的新完整投影补齐全部偏好且旧回执不回滚',
  async (first) => {
    const f = fixture();
    const input = { operationId: 'input_1', generation: 1, targetLanguage: 'pt' };
    const selection = { operationId: 'selection_1', generation: 1, service: 'bing' as const };
    await f.facade.inputTransport.begin({
      operationId: input.operationId,
      purpose: 'input',
      requestedTargetLanguage: 'pt',
    });
    await f.facade.inputTransport.fetch({ operationId: input.operationId, generation: 1, request });
    await f.facade.selectionTransport.begin({
      operationId: selection.operationId,
      purpose: 'selection',
      requestedTargetLanguage: 'pt',
    });
    let resolve!: (value: unknown) => void;
    const deferred = new Promise((done) => {
      resolve = done;
    });
    const second = {
      baseRevision: 1,
      previousRevision: 2,
      revision: 3,
      preferences: { inputTargetLanguage: 'pt', selectionService: 'bing' },
    };
    if (first === 'input') {
      f.commitInputTarget.mockReturnValue(deferred);
      const late = expect(f.facade.inputTransport.commitTarget(input)).rejects.toThrow();
      await f.facade.inputTransport.cancel({ operationId: input.operationId, generation: 1 });
      f.commitSelectionService.mockResolvedValue({ ...selection, ...second });
      await f.facade.selectionTransport.commitService(selection);
      resolve({
        ...input,
        baseRevision: 1,
        previousRevision: 1,
        revision: 2,
        preferences: { inputTargetLanguage: 'pt', selectionService: 'aibrowse-model' },
      });
      await late;
    } else {
      f.commitSelectionService.mockReturnValue(deferred);
      const late = expect(f.facade.selectionTransport.commitService(selection)).rejects.toThrow();
      await f.facade.selectionTransport.cancel(selection);
      f.commitInputTarget.mockResolvedValue({ ...input, ...second });
      await f.facade.inputTransport.commitTarget(input);
      resolve({
        ...selection,
        baseRevision: 1,
        previousRevision: 1,
        revision: 2,
        preferences: { inputTargetLanguage: 'en', selectionService: 'bing' },
      });
      await late;
    }
    expect(f.facade.readInputTarget()).toBe('pt');
    expect(f.facade.readSelectionService()).toBe('bing');
    expect(f.onInputTargetChanged).toHaveBeenCalledOnce();
    f.facade.dispose();
  },
);

it('原栏将继承服务显式保存为同服务可推进revision，配置投影不暴露canonical内部ID', async () => {
  const f = fixture();
  const input = { operationId: 'selection_1', generation: 1, service: 'aibrowse-model' as const };
  await f.facade.selectionTransport.begin({
    operationId: input.operationId,
    purpose: 'selection',
    requestedTargetLanguage: 'pt',
  });
  f.commitSelectionService.mockResolvedValue({
    ...input,
    baseRevision: 1,
    previousRevision: 1,
    revision: 2,
    preferences: { inputTargetLanguage: 'en', selectionService: 'aibrowse-model' },
  });
  await f.facade.selectionTransport.commitService(input);
  expect(await f.facade.browser.storage.local.get('fullLocalUserConfig')).toMatchObject({
    fullLocalUserConfig: { generalRule: { 'selectionTranslation.add': { service: 'custom1' } } },
  });
  expect(f.onInputTargetChanged).not.toHaveBeenCalled();
  f.facade.dispose();
});
