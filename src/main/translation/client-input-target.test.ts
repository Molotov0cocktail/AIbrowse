import { expect, it, vi } from 'vitest';
import { createTranslationClientFacade, type ClientFacadeOptions } from './client-facade';
import type { TranslationInputTargetResult } from '../../shared/types/translation-input';

function setup(inputTargetLanguage = 'en') {
  const commit = vi.fn<NonNullable<ClientFacadeOptions['host']['commitInputTarget']>>(
    async (input) => ({
      ...input,
      baseRevision: 4,
      previousRevision: 4,
      revision: 5,
      preferences: {
        inputTargetLanguage: input.targetLanguage,
        selectionService: 'aibrowse-model',
      },
    }),
  );
  const savePanelEntry = vi.fn<NonNullable<ClientFacadeOptions['savePanelEntry']>>(
    async (revision, entry) => ({ revision: revision + 1, entry }),
  );
  const config = vi.fn(async (_url: string, values: Record<string, unknown>) => values);
  const changed = vi.fn();
  const facade = createTranslationClientFacade({
    settings: {
      version: 2,
      revision: 4,
      values: {
        service: 'aibrowse-model',
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        interfaceLanguage: 'zh-CN',
        translationMode: 'dual',
        translationPosition: 'after',
        translationTheme: 'none',
        pcFloatBall: { enable: true },
        inputTargetLanguage,
      },
    },
    manifest: { version: '1.34.4' },
    documentUrl: 'https://example.test/',
    getControlledConfig: config,
    onInputTargetChanged: changed,
    savePanelEntry,
    host: {
      beginInput: async (input) => ({
        operationId: input.operationId,
        generation: 1,
        service: 'aibrowse-model',
        targetLanguages: ['ja', 'en'],
      }),
      translate: async (input) => ({
        ok: true,
        translations: input.paragraphs.map((p) => ({ id: p.id, text: '訳文' })),
      }),
      cancel: async () => true,
      cancelInput: async () => true,
      commitInputTarget: commit,
    },
  });
  const operation = { operationId: 'input_1', generation: 1, targetLanguage: 'ja' };
  const translated = async () => {
    await facade.inputTransport.begin({
      operationId: 'input_1',
      purpose: 'input',
      requestedTargetLanguage: 'ja',
    });
    await facade.inputTransport.fetch({
      operationId: 'input_1',
      generation: 1,
      request: {
        url: 'https://aibrowse-translation.invalid/text',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source_lang: 'en', target_lang: 'ja', text_list: ['one'] }),
      },
    });
  };
  const read = () => facade.browser.storage.local.get('fullLocalUserConfig');
  return { facade, commit, savePanelEntry, config, changed, operation, translated, read };
}

it('保存输入目标只更新原配置默认值，既有实例和其它字段保持，下一设置保存使用新revision', async () => {
  const f = setup();
  const original = await f.read();
  const browser = f.facade.browser;
  await f.translated();
  await f.facade.inputTransport.commitTarget(f.operation);
  const saved = await f.read();
  expect(saved).toEqual({
    fullLocalUserConfig: { ...(original.fullLocalUserConfig as object), inputTargetLanguage: 'ja' },
  });
  expect(f.facade.browser).toBe(browser);
  expect(f.facade.readInputTarget()).toBe('ja');
  expect(f.changed).toHaveBeenCalledOnce();
  await f.facade.browser.runtime.sendMessage({
    from: 'content:main',
    to: 'background:main',
    payload: { method: 'getConfig', data: {} },
  });
  expect(f.config.mock.calls.at(-1)?.[1].inputTargetLanguage).toBe('ja');
  await f.facade.inputTransport.commitTarget(f.operation);
  expect(f.changed).toHaveBeenCalledOnce();
  expect(await f.facade.savePanelEntry('hover')).toBe(true);
  expect(f.savePanelEntry).toHaveBeenCalledExactlyOnceWith(5, 'hover');
  f.facade.dispose();
});

it('错误revision或失败回执不更新默认值，通用storage和消息仍不能保存', async () => {
  for (const result of [
    null,
    { previousRevision: 3, revision: 4 },
    { previousRevision: 4, revision: 7 },
    { previousRevision: 4, revision: 4 },
    { baseRevision: 0, previousRevision: 4, revision: 5 },
  ]) {
    const f = setup();
    const original = await f.read();
    await f.translated();
    f.commit.mockResolvedValue(
      result && {
        ...f.operation,
        baseRevision: 4,
        preferences: { inputTargetLanguage: 'ja', selectionService: 'aibrowse-model' },
        ...result,
      },
    );
    await expect(f.facade.inputTransport.commitTarget(f.operation)).rejects.toThrow();
    expect(await f.read()).toEqual(original);
    await expect(
      Reflect.apply(f.facade.browser.storage.local.set, f.facade.browser.storage.local, [
        { fullLocalUserConfig: { inputTargetLanguage: 'ja' } },
      ]),
    ).rejects.toThrow();
    await expect(
      f.facade.browser.runtime.sendMessage({
        from: 'content:main',
        to: 'background:main',
        payload: { method: 'commitInputTarget', data: f.operation },
      }),
    ).rejects.toThrow();
    expect(await f.read()).toEqual(original);
    f.facade.dispose();
  }
});

it('等待回执时退役或其它设置revision变更，晚回执不覆盖默认值', async () => {
  for (const retire of [false, true]) {
    const f = setup();
    await f.translated();
    let resolve!: (value: TranslationInputTargetResult) => void;
    f.commit.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const rejected = expect(f.facade.inputTransport.commitTarget(f.operation)).rejects.toThrow();
    if (retire) f.facade.dispose();
    else expect(await f.facade.savePanelEntry('pin')).toBe(true);
    resolve({
      ...f.operation,
      baseRevision: 4,
      previousRevision: 4,
      revision: 5,
      preferences: { inputTargetLanguage: 'ja', selectionService: 'aibrowse-model' },
    });
    await rejected;
    if (!retire)
      expect(await f.read()).toMatchObject({ fullLocalUserConfig: { inputTargetLanguage: 'en' } });
    f.facade.dispose();
  }
});

it('同值成功回执不要求增加revision', async () => {
  const f = setup('ja');
  await f.translated();
  // A valid no-op result is still bound to the exact successful operation.
  f.commit.mockResolvedValue({
    ...f.operation,
    baseRevision: 4,
    previousRevision: 4,
    revision: 4,
    preferences: { inputTargetLanguage: 'ja', selectionService: 'aibrowse-model' },
  });
  await f.facade.inputTransport.commitTarget(f.operation);
  expect(await f.facade.savePanelEntry('pin')).toBe(true);
  expect(f.savePanelEntry).toHaveBeenCalledExactlyOnceWith(4, 'pin');
  f.facade.dispose();
});

it('同安装批准链可跨过丢弃的回执采用新偏好，错误安装链仍拒绝', async () => {
  const f = setup();
  await f.translated();
  f.commit.mockResolvedValue({
    ...f.operation,
    baseRevision: 4,
    previousRevision: 5,
    revision: 6,
    preferences: { inputTargetLanguage: 'ja', selectionService: 'aibrowse-model' },
  });
  expect(await f.facade.inputTransport.commitTarget(f.operation)).toMatchObject({ revision: 6 });
  expect(f.facade.readInputTarget()).toBe('ja');
  expect(await f.facade.savePanelEntry('pin')).toBe(true);
  expect(f.savePanelEntry).toHaveBeenCalledExactlyOnceWith(6, 'pin');
  f.facade.dispose();
});

it('主进程已保存后本操作取消，晚回执仍更新当前安装的偏好事实但不授权旧写回', async () => {
  const f = setup();
  await f.translated();
  let resolve!: (value: TranslationInputTargetResult) => void;
  f.commit.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const rejected = expect(f.facade.inputTransport.commitTarget(f.operation)).rejects.toThrow();
  await f.facade.inputTransport.cancel({ operationId: 'input_1', generation: 1 });
  resolve({
    ...f.operation,
    baseRevision: 4,
    previousRevision: 4,
    revision: 5,
    preferences: { inputTargetLanguage: 'ja', selectionService: 'aibrowse-model' },
  });
  await rejected;
  expect(f.facade.readInputTarget()).toBe('ja');
  expect(f.changed).toHaveBeenCalledOnce();
  await expect(f.facade.inputTransport.commitTarget(f.operation)).rejects.toThrow();
  expect(f.commit).toHaveBeenCalledOnce();
  f.facade.dispose();
});
