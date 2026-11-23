import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebContents, WebFrameMain } from 'electron';
import { TranslationClientCoordinator } from './client-coordinator';
import type { UserDocumentBinding, UserDocumentIdentity } from './document-leases';
import type { ClientSettingsSnapshot } from './client-settings';
import type { ClientAssets } from './client-assets';
import { TranslationTextRuntime, type TextTranslationAdapter } from './text-runtime';
import { RequestCapacity } from './request-capacity';
import type { GlossarySnapshot } from './glossary-context';
import type { InputTranslationSession } from './input-session';
import type { HoverTranslationSession } from './hover-session';
import type { SelectionTranslationSession } from './selection-session';
import type { SubtitleTranslationSession } from './subtitle-session';
import { ownsNativeSubtitleCapability } from './client-subtitle-capability';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture(inputLanguages?: readonly string[]) {
  let live = true,
    open = true;
  const identity: UserDocumentIdentity = {
    tabId: 'user',
    webContentsId: 1,
    generation: 1,
    navigationSerial: 1,
    loadSerial: 1,
  };
  const aborts = new Set<AbortController>();
  const events: string[] = [];
  const execute = vi.fn(async (_world: number, scripts: { code: string }[]): Promise<unknown> => {
    events.push('execute');
    if (scripts[0].code.startsWith('INSTALL')) return true;
    return {
      ok: true,
      data: /getPageStatus|prepareRefresh/.test(scripts[0].code) ? 'Original' : undefined,
    };
  });
  const contents = {
    executeJavaScriptInIsolatedWorld: execute,
    getURL: () => 'https://example.test/',
  } as unknown as WebContents;
  const frame = {} as WebFrameMain;
  const observe = (tabId: string): UserDocumentBinding | null => {
    if (!live || tabId !== 'user') return null;
    const abort = new AbortController();
    aborts.add(abort);
    return {
      identity,
      webContents: contents,
      mainFrame: frame,
      signal: abort.signal,
      isCurrent: () => live && !abort.signal.aborted,
      release: () => {
        aborts.delete(abort);
        abort.abort();
      },
    };
  };
  const cleanup = vi.fn();
  const register = vi.fn(() => {
    events.push('protect');
    return cleanup;
  });
  let authorization: { leaseId: string; nonce: string } | null = null;
  let next = 0;
  const bridge = {
    activate: vi.fn(async () => {
      authorization = { leaseId: `lease-${++next}`, nonce: 'a'.repeat(32) };
      return true;
    }),
    deactivate: vi.fn(() => {
      authorization = null;
    }),
    getAuthorization: () => authorization,
  };
  const settings: ClientSettingsSnapshot = {
    version: 1,
    revision: 0,
    values: {
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      interfaceLanguage: 'zh-CN',
      translationMode: 'dual',
      translationPosition: 'after',
      translationTheme: 'none',
      pcFloatBall: { enable: true },
    },
  };
  const adapter: TextTranslationAdapter = { translate: async () => [] };
  const resolveAdapter = vi.fn(
    async (
      service: 'google' | 'bing' | 'aibrowse-model',
    ): Promise<TextTranslationAdapter | null> =>
      ['google', 'bing', 'aibrowse-model'].includes(service) ? adapter : null,
  );
  const buildScript = vi.fn(() => ({ script: 'INSTALL', sha256: 'unit-fixture', patches: [] }));
  const localeBytes = Buffer.from('由固定资产读取器提供的只读字节');
  let glossary: GlossarySnapshot = { revision: 0, terms: [] };
  const saveInputTarget = vi.fn(
    (revision: number, targetLanguage: string): ClientSettingsSnapshot => {
      if (settings.revision !== revision) throw Error('conflict');
      settings.version = 2;
      settings.revision++;
      settings.values = {
        ...settings.values,
        service: settings.values.service ?? 'aibrowse-model',
        inputTargetLanguage: targetLanguage,
      };
      return structuredClone(settings);
    },
  );
  const saveSelectionService = vi.fn(
    (revision: number, service: 'google' | 'bing' | 'aibrowse-model') => {
      if (revision !== settings.revision) throw Error('conflict');
      settings.version = 2;
      settings.revision++;
      settings.values = {
        ...settings.values,
        service: settings.values.service ?? 'aibrowse-model',
        generalRule: {
          ...settings.values.generalRule,
          'selectionTranslation.add': {
            ...settings.values.generalRule?.['selectionTranslation.add'],
            service,
          },
        },
      };
      return structuredClone(settings);
    },
  );
  const coordinator = new TranslationClientCoordinator({
    controller: { observeUserDocument: observe, registerTranslationProjection: register },
    bridge,
    assets: {} as ClientAssets,
    localeBytes,
    inputLanguages,
    readSettings: () => settings,
    saveInputTarget,
    saveSelectionService,
    readGlossary: () => glossary,
    resolveAdapter,
    isOpen: () => open,
    buildScript,
  });
  return {
    coordinator,
    identity,
    execute,
    bridge,
    resolveAdapter,
    buildScript,
    localeBytes,
    setGlossary: (value: GlossarySnapshot) => {
      glossary = value;
    },
    events,
    register,
    cleanup,
    settings,
    saveInputTarget,
    saveSelectionService,
    adapter,
    closeAdmission: () => {
      open = false;
    },
    navigate: () => {
      live = false;
      for (const abort of aborts) abort.abort();
    },
  };
}
afterEach(() => vi.useRealTimers());
describe('原客户端主进程编排', () => {
  it('原自动关闭刷新同步撤销旧字幕操作，重新开启重建且能力不落设置', async () => {
    const f = fixture(['en', 'zh-CN']);
    await f.coordinator.prepare(f.identity);
    const subtitle = (
      f.bridge.activate.mock.calls[0] as unknown[]
    )[5] as SubtitleTranslationSession;
    const grant = await subtitle.begin({
      operationId: 'auto',
      mediaId: 'media',
      trackId: 'track',
      trackRevision: 1,
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      cues: [{ id: 'cue', start: 0, end: 1, text: 'Hello' }],
    });
    expect(grant).not.toBeNull();
    const token = { operationId: grant!.operationId, generation: grant!.generation };
    const route = subtitle.resolve(token, 'zh-CN')!;
    f.settings.revision++;
    f.settings.values.generalRule = { 'subtitleRule.add': { autoEnableSubtitle: false } };
    const refresh = f.coordinator.refreshSettings();
    expect(route.signal.aborted).toBe(true);
    expect(subtitle.resolve(token, 'zh-CN')).toBeNull();
    await refresh;
    expect((f.bridge.activate.mock.calls[1] as unknown[])[5]).toBeUndefined();
    expect(ownsNativeSubtitleCapability((f.buildScript.mock.calls[1] as unknown[])[6])).toBe(true);
    f.settings.revision++;
    f.settings.values.generalRule = { 'subtitleRule.add': { autoEnableSubtitle: true } };
    await f.coordinator.refreshSettings();
    expect((f.bridge.activate.mock.calls[2] as unknown[])[5]).toBeDefined();
    expect(f.settings.values.generalRule.enableSubtitle).toBeUndefined();
    await f.coordinator.dispose();
  });
  it('每个ActiveClient能力独立传递，设置与自动关闭不充当能力身份', async () => {
    const first = fixture(['en', 'zh-CN']),
      second = fixture(['en', 'zh-CN']);
    first.settings.values.generalRule = { 'subtitleRule.add': { autoEnableSubtitle: false } };
    const before = structuredClone(first.settings);
    await first.coordinator.prepare(first.identity);
    await second.coordinator.prepare(second.identity);
    const cap = (first.buildScript.mock.calls[0] as unknown[])[6];
    const other = (second.buildScript.mock.calls[0] as unknown[])[6];
    expect(ownsNativeSubtitleCapability(cap)).toBe(true);
    expect(ownsNativeSubtitleCapability(other)).toBe(true);
    expect(cap).not.toBe(other);
    expect((first.bridge.activate.mock.calls[0] as unknown[])[5]).toBeUndefined();
    expect(first.settings).toEqual(before);
    await first.coordinator.dispose();
    await second.coordinator.dispose();
  });
  it('字幕默认自动不依赖持久工程字段，原自动关闭或禁用仍不授予会话', async () => {
    for (const disabled of [undefined, false] as const) {
      const f = fixture(['en', 'zh-CN']);
      if (disabled !== undefined) f.settings.values.generalRule = { enableSubtitle: disabled };
      await f.coordinator.prepare(f.identity);
      expect((f.bridge.activate.mock.calls[0] as unknown[])[5]).toBeDefined();
      f.coordinator.dispose();
    }
    for (const delta of [{ autoEnableSubtitle: false }, { disabled: true }]) {
      const f = fixture(['en', 'zh-CN']);
      f.settings.values.generalRule = { enableSubtitle: true, 'subtitleRule.add': delta };
      await f.coordinator.prepare(f.identity);
      expect((f.bridge.activate.mock.calls[0] as unknown[])[5]).toBeUndefined();
      expect(f.resolveAdapter).not.toHaveBeenCalled();
      await f.coordinator.dispose();
    }
    const simple = fixture(['en', 'zh-CN']);
    simple.settings.values.generalRule = { enableSubtitle: true };
    simple.settings.values.popupMode = 'simple';
    simple.settings.values.simpleModeDisabledFeatures = ['subtitle'];
    await simple.coordinator.prepare(simple.identity);
    expect((simple.bridge.activate.mock.calls[0] as unknown[])[5]).toBeUndefined();
    simple.coordinator.dispose();
    const simpleDefault = fixture(['en', 'zh-CN']);
    simpleDefault.settings.values.generalRule = { enableSubtitle: true };
    simpleDefault.settings.values.popupMode = 'simple';
    await simpleDefault.coordinator.prepare(simpleDefault.identity);
    expect((simpleDefault.bridge.activate.mock.calls[0] as unknown[])[5]).toBeDefined();
    expect(simpleDefault.settings.values.simpleModeDisabledFeatures).toBeUndefined();
    await simpleDefault.coordinator.dispose();
    const enabled = fixture(['en', 'zh-CN']);
    enabled.settings.values.generalRule = { enableSubtitle: true };
    await enabled.coordinator.prepare(enabled.identity);
    const subtitle = (
      enabled.bridge.activate.mock.calls[0] as unknown[]
    )[5] as SubtitleTranslationSession;
    expect(subtitle).toBeDefined();
    expect(enabled.resolveAdapter).not.toHaveBeenCalled();
    const grant = await subtitle.begin({
      operationId: 'subtitle_a',
      mediaId: 'media_a',
      trackId: 'track_a',
      trackRevision: 1,
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      cues: [{ id: 'cue_a', start: 0, end: 2, text: 'Ada counted 17 stars.' }],
    });
    expect(grant).toMatchObject({ service: 'aibrowse-model', targetLanguage: 'zh-CN' });
    enabled.navigate();
    expect(
      subtitle.resolve({ operationId: grant!.operationId, generation: grant!.generation }, 'zh-CN'),
    ).toBeNull();
    enabled.coordinator.dispose();
  });
  it.each(['settings', 'glossary'] as const)(
    '字幕独立服务冻结及语言映射，%s变化立即拒绝',
    async (change) => {
      const f = fixture(['en', 'zh-CN']);
      f.settings.values.generalRule = { enableSubtitle: true };
      f.settings.values.subtitleTranslateService = 'bing';
      const translate = vi
        .spyOn(f.adapter, 'translate')
        .mockImplementation(async (batch) => batch.paragraphs);
      await f.coordinator.prepare(f.identity);
      const subtitle = (
        f.bridge.activate.mock.calls[0] as unknown[]
      )[5] as SubtitleTranslationSession;
      expect(subtitle).toBeDefined();
      const grant = await subtitle.begin({
        operationId: 'subtitle_a',
        mediaId: 'media_a',
        trackId: 'track_a',
        trackRevision: 1,
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        cues: [{ id: 'cue_a', start: 0, end: 2, text: 'Ada counted 17 stars.' }],
      });
      expect(grant?.service).toBe('bing');
      const token = { operationId: grant!.operationId, generation: grant!.generation };
      const route = subtitle.resolve(token, 'zh-CN')!;
      const batch = {
        sourceLanguage: 'en',
        targetLanguage: 'zh-CN',
        paragraphs: [{ id: 'cue_a', text: 'Ada counted 17 stars.' }],
      };
      await route.adapter.translate(batch, route.signal);
      expect(translate).toHaveBeenCalledWith({ ...batch, targetLanguage: 'zh-Hans' }, route.signal);
      if (change === 'settings') f.settings.revision++;
      else f.setGlossary({ revision: 1, terms: [] });
      await expect(route.adapter.translate(batch, route.signal)).rejects.toThrow();
      expect(translate).toHaveBeenCalledTimes(1);
      f.coordinator.dispose();
    },
  );
  it('无Key开划词栏，显式继承同服务仍CAS；双purpose窄回执跨丢包带完整投影', async () => {
    const f = fixture(['en', 'ja', 'zh-CN']);
    f.settings.values.generalRule = { 'selectionTranslation.add': { enable: true } };
    f.settings.version = 2;
    f.settings.values.service = 'aibrowse-model';
    f.resolveAdapter.mockResolvedValue(null);
    await f.coordinator.prepare(f.identity);
    const args = f.bridge.activate.mock.calls[0] as unknown[];
    const input = args[2] as InputTranslationSession,
      selection = args[4] as SelectionTranslationSession;
    expect(selection.begin({ operationId: 's0', requestedTargetLanguage: 'zh-CN' })?.service).toBe(
      'aibrowse-model',
    );
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    expect(
      selection.commitService({ operationId: 's0', generation: 1, service: 'aibrowse-model' }),
    ).toMatchObject({
      revision: 1,
      preferences: { inputTargetLanguage: 'en', selectionService: 'aibrowse-model' },
    });
    f.resolveAdapter.mockResolvedValue(f.adapter);
    const ig = (await input.begin({ operationId: 'i', requestedTargetLanguage: 'ja' }))!;
    const itoken = { operationId: 'i', generation: ig.generation };
    input.markTranslated(itoken, 'ja');
    const delayedInput = input.commitTarget({ ...itoken, targetLanguage: 'ja' });
    expect(delayedInput?.revision).toBe(2);
    selection.begin({ operationId: 's1', requestedTargetLanguage: 'zh-CN' });
    const delayedSelection = selection.commitService({
      operationId: 's1',
      generation: 2,
      service: 'google',
    });
    expect(delayedSelection).toMatchObject({
      baseRevision: 0,
      previousRevision: 2,
      revision: 3,
      preferences: { inputTargetLanguage: 'ja', selectionService: 'google' },
    });
    const next = (await input.begin({ operationId: 'i2', requestedTargetLanguage: 'en' }))!;
    input.markTranslated({ operationId: 'i2', generation: next.generation }, 'en');
    expect(
      input.commitTarget({ operationId: 'i2', generation: next.generation, targetLanguage: 'en' }),
    ).toMatchObject({
      baseRevision: 0,
      previousRevision: 3,
      revision: 4,
      preferences: { inputTargetLanguage: 'en', selectionService: 'google' },
    });
    expect(
      selection.commitService({ operationId: 's1', generation: 2, service: 'google' }),
    ).toBeNull();
    expect(f.bridge.activate).toHaveBeenCalledOnce();
    expect(f.bridge.deactivate).not.toHaveBeenCalled();
    await f.coordinator.dispose();
  });
  it('划词默认禁用/simple禁用不授session；CAS额外字段或冲突拒绝且不伪回执', async () => {
    for (const kind of ['disabled', 'simple', 'extra', 'conflict']) {
      const f = fixture(['en', 'zh-CN']);
      f.settings.version = 2;
      f.settings.values.service = 'bing';
      if (kind !== 'disabled')
        f.settings.values.generalRule = { 'selectionTranslation.add': { enable: true } };
      if (kind === 'simple') f.settings.values.popupMode = 'simple';
      await f.coordinator.prepare(f.identity);
      const session = (f.bridge.activate.mock.calls[0] as unknown[])[4] as
        SelectionTranslationSession | undefined;
      if (kind === 'disabled' || kind === 'simple') expect(session).toBeUndefined();
      else {
        session!.begin({ operationId: 's', requestedTargetLanguage: 'zh-CN' });
        f.saveSelectionService.mockImplementationOnce(() => {
          if (kind === 'conflict') throw Error('conflict');
          f.settings.revision++;
          f.settings.values.targetLanguage = 'en';
          return structuredClone(f.settings);
        });
        expect(
          session!.commitService({ operationId: 's', generation: 1, service: 'google' }),
        ).toBeNull();
      }
      await f.coordinator.dispose();
    }
  });
  it('inputTarget窄提交只推进批准revision，既有悬停route保持且目标不随fallback改变', async () => {
    const f = fixture(['en', 'ja', 'zh-CN']);
    f.settings.version = 2;
    f.settings.values.service = 'bing';
    await f.coordinator.prepare(f.identity);
    const args = f.bridge.activate.mock.calls[0] as unknown[];
    const input = args[2] as InputTranslationSession,
      hover = args[3] as HoverTranslationSession;
    const hoverGrant = (await hover.begin({ operationId: 'h', requestedTargetLanguage: 'zh-CN' }))!;
    const hoverToken = { operationId: 'h', generation: hoverGrant.generation };
    const route = hover.resolve(hoverToken, 'zh-CN');
    const inputGrant = (await input.begin({ operationId: 'i', requestedTargetLanguage: 'ja' }))!;
    const inputToken = { operationId: 'i', generation: inputGrant.generation };
    input.markTranslated(inputToken, 'ja');
    expect(input.commitTarget({ ...inputToken, targetLanguage: 'ja' })?.revision).toBe(1);
    expect(hover.resolve(hoverToken, 'zh-CN')).toBe(route);
    expect(hover.resolve(hoverToken, 'ja')).toBeNull();
    expect(
      await hover.begin({ operationId: 'next', requestedTargetLanguage: 'zh-CN' }),
    ).toMatchObject({ targetLanguages: ['zh-CN'] });
    expect(f.bridge.activate).toHaveBeenCalledOnce();
    await f.coordinator.dispose();
  });
  it('悬停按主批准独立服务及单目标冻结，映射一次，不采用输入fallback', async () => {
    const f = fixture(['en', 'pt', 'zh-CN']);
    f.settings.values.targetLanguage = 'pt';
    f.settings.values.service = 'bing';
    f.settings.values.mouseHoverTranslationService = 'google';
    f.settings.values.inputTargetLanguage = 'en';
    const translate = vi
      .spyOn(f.adapter, 'translate')
      .mockResolvedValue([{ id: 'p', text: '译文' }]);
    await f.coordinator.prepare(f.identity);
    const hover = (f.bridge.activate.mock.calls[0] as unknown[])[3] as HoverTranslationSession;
    expect(await hover.begin({ operationId: 'wrong', requestedTargetLanguage: 'en' })).toBeNull();
    const grant = (await hover.begin({ operationId: 'h', requestedTargetLanguage: 'pt' }))!;
    expect(grant).toMatchObject({ service: 'google', targetLanguages: ['pt'] });
    const token = { operationId: 'h', generation: grant.generation };
    const route = hover.resolve(token, 'pt')!;
    await route.adapter.translate(
      { sourceLanguage: 'en', targetLanguage: 'pt', paragraphs: [{ id: 'p', text: 'source' }] },
      route.signal,
    );
    expect(translate).toHaveBeenCalledWith(
      { sourceLanguage: 'en', targetLanguage: 'pt-PT', paragraphs: [{ id: 'p', text: 'source' }] },
      route.signal,
    );
    const refresh = f.coordinator.refreshSettings();
    expect(hover.resolve(token, 'pt')).toBeNull();
    expect(route.signal.aborted).toBe(true);
    await refresh;
    await f.coordinator.dispose();
  });
  it('Off或simple默认禁hover，preference键不覆盖hold；允许时inherit页面服务', async () => {
    for (const values of [
      {
        generalRule: { mouseHoverHoldKey: 'Off' as const, mouseHoverPreferenceKey: 'Alt' as const },
      },
      { popupMode: 'simple' as const },
      { popupMode: 'simple' as const, simpleModeDisabledFeatures: ['hover' as const] },
    ]) {
      const f = fixture(['en', 'zh-CN']);
      Object.assign(f.settings.values, values);
      await f.coordinator.prepare(f.identity);
      expect((f.bridge.activate.mock.calls[0] as unknown[])[3]).toBeUndefined();
      await f.coordinator.dispose();
    }
    const f = fixture(['en', 'zh-CN']);
    Object.assign(f.settings.values, {
      service: 'bing',
      mouseHoverTranslationService: 'inherit',
      generalRule: { mouseHoverHoldKey: 'Alt', mouseHoverPreferenceKey: 'Off' },
    });
    await f.coordinator.prepare(f.identity);
    const hover = (f.bridge.activate.mock.calls[0] as unknown[])[3] as HoverTranslationSession;
    expect(await hover.begin({ operationId: 'h', requestedTargetLanguage: 'zh-CN' })).toMatchObject(
      { service: 'bing' },
    );
    await f.coordinator.dispose();
  });
  it('悬停resolver晚到时设置或词库变化不得获得route且零底层翻译', async () => {
    for (const change of ['settings', 'glossary']) {
      const f = fixture(['en', 'zh-CN']);
      await f.coordinator.prepare(f.identity);
      const hover = (f.bridge.activate.mock.calls[0] as unknown[])[3] as HoverTranslationSession;
      const wait = deferred<TextTranslationAdapter | null>();
      f.resolveAdapter.mockReturnValue(wait.promise);
      const pending = hover.begin({ operationId: 'h', requestedTargetLanguage: 'zh-CN' });
      await Promise.resolve();
      if (change === 'settings') f.settings.revision++;
      else f.setGlossary({ revision: 1, terms: [] });
      const translate = vi.fn(async () => []);
      wait.resolve({ translate });
      expect(await pending).toBeNull();
      expect(translate).not.toHaveBeenCalled();
      await f.coordinator.dispose();
    }
  });
  it('安装base只跨窄目标提交保留，取消A后B承接批准revision；manual刷新生成新base', async () => {
    const f = fixture(['en', 'ja', 'zh-CN']);
    f.settings.version = 2;
    f.settings.revision = 7;
    f.settings.values.service = 'bing';
    await f.coordinator.prepare(f.identity);
    const session = (f.bridge.activate.mock.calls[0] as unknown[])[2] as InputTranslationSession;
    const commit = async (
      authority: InputTranslationSession,
      operationId: string,
      targetLanguage: string,
    ) => {
      const grant = (await authority.begin({
        operationId,
        requestedTargetLanguage: targetLanguage,
      }))!;
      const operation = { operationId, generation: grant.generation };
      authority.markTranslated(operation, targetLanguage);
      return { operation, result: authority.commitTarget({ ...operation, targetLanguage }) };
    };
    const a = await commit(session, 'A', 'ja');
    expect(a.result).toMatchObject({ baseRevision: 7, previousRevision: 7, revision: 8 });
    session.cancel(a.operation);
    const b = await commit(session, 'B', 'zh-CN');
    expect(b.result).toMatchObject({ baseRevision: 7, previousRevision: 8, revision: 9 });
    expect(f.bridge.activate).toHaveBeenCalledOnce();
    f.settings.revision = 10;
    f.settings.values.inputTargetLanguage = 'en';
    await f.coordinator.refreshSettings();
    expect(session.commitTarget({ ...b.operation, targetLanguage: 'zh-CN' })).toBeNull();
    const replacement = (
      f.bridge.activate.mock.calls[1] as unknown[]
    )[2] as InputTranslationSession;
    expect((await commit(replacement, 'C', 'ja')).result).toMatchObject({
      baseRevision: 10,
      previousRevision: 10,
      revision: 11,
    });
    await f.coordinator.dispose();
  });
  it('同默认目标不写盘；存储额外改字段或CAS冲突不获revision豁免', async () => {
    for (const kind of ['same', 'extra', 'conflict'] as const) {
      const f = fixture(['en', 'ja']);
      f.settings.version = 2;
      f.settings.values.service = 'bing';
      await f.coordinator.prepare(f.identity);
      const session = (f.bridge.activate.mock.calls[0] as unknown[])[2] as InputTranslationSession;
      const targetLanguage = kind === 'same' ? 'en' : 'ja';
      const grant = await session.begin({
        operationId: 'one',
        requestedTargetLanguage: targetLanguage,
      });
      const operation = { operationId: 'one', generation: grant!.generation };
      session.markTranslated(operation, targetLanguage);
      if (kind === 'extra')
        f.saveInputTarget.mockImplementationOnce((revision, target) => {
          f.settings.revision = revision + 1;
          f.settings.values = {
            ...f.settings.values,
            inputTargetLanguage: target,
            service: 'google',
          };
          return structuredClone(f.settings);
        });
      if (kind === 'conflict')
        f.saveInputTarget.mockImplementationOnce(() => {
          throw Error('conflict');
        });
      const result = session.commitTarget({ ...operation, targetLanguage });
      if (kind === 'same') {
        expect(result?.revision).toBe(0);
        expect(f.saveInputTarget).not.toHaveBeenCalled();
      } else {
        expect(result).toBeNull();
        expect(f.saveInputTarget).toHaveBeenCalledOnce();
      }
      if (kind === 'extra') expect(session.resolve(operation, targetLanguage)).toBeNull();
      expect(f.bridge.activate).toHaveBeenCalledOnce();
      await f.coordinator.dispose();
    }
  });
  it('批准提交只免origin重装，其它文档串行刷新；origin原页面请求仍有效', async () => {
    const seed = fixture(['en', 'ja']);
    seed.settings.version = 2;
    seed.settings.values.service = 'bing';
    seed.settings.values.generalRule = { 'selectionTranslation.add': { enable: true } };
    const sessions = new Map<string, InputTranslationSession>();
    const selections = new Map<string, SelectionTranslationSession>();
    const calls: { id: string; code: string }[] = [];
    const identities = ['origin', 'other'].map((tabId, index) => ({
      ...seed.identity,
      tabId,
      webContentsId: index + 1,
    }));
    const authorizations = new Map<string, { leaseId: string; nonce: string }>();
    const coordinator = new TranslationClientCoordinator({
      controller: {
        observeUserDocument: (id) => {
          const identity = identities.find((value) => value.tabId === id);
          if (!identity) return null;
          const abort = new AbortController();
          return {
            identity,
            signal: abort.signal,
            isCurrent: () => !abort.signal.aborted,
            release: () => abort.abort(),
            mainFrame: {} as WebFrameMain,
            webContents: {
              getURL: () => 'https://example.test/',
              executeJavaScriptInIsolatedWorld: async (
                _world: number,
                scripts: { code: string }[],
              ) => {
                const code = scripts[0].code;
                calls.push({ id, code });
                return code === 'INSTALL'
                  ? true
                  : { ok: true, data: code.includes('prepareRefresh') ? 'Original' : undefined };
              },
            } as unknown as WebContents,
          };
        },
        registerTranslationProjection: () => () => {},
      },
      bridge: {
        activate: async (id, _adapter, input, _hover, selection) => {
          if (input) sessions.set(id, input);
          if (selection) selections.set(id, selection);
          authorizations.set(id, { leaseId: id, nonce: 'a'.repeat(32) });
          return true;
        },
        deactivate: (id) => {
          authorizations.delete(id);
        },
        getAuthorization: (id) => authorizations.get(id) ?? null,
      },
      assets: {} as ClientAssets,
      inputLanguages: ['en', 'ja', 'zh-CN'],
      readSettings: () => seed.settings,
      saveInputTarget: seed.saveInputTarget,
      saveSelectionService: seed.saveSelectionService,
      resolveAdapter: async () => seed.adapter,
      isOpen: () => true,
      buildScript: () => ({ script: 'INSTALL', sha256: 'unit', patches: [] }),
    });
    for (const identity of identities) await coordinator.prepare(identity);
    const origin = sessions.get('origin')!,
      oldOther = sessions.get('other')!;
    const grant = await origin.begin({ operationId: 'one', requestedTargetLanguage: 'ja' });
    const operation = { operationId: 'one', generation: grant!.generation };
    origin.markTranslated(operation, 'ja');
    expect(origin.commitTarget({ ...operation, targetLanguage: 'ja' })).not.toBeNull();
    expect(
      await oldOther.begin({ operationId: 'stale', requestedTargetLanguage: 'ja' }),
    ).toBeNull();
    await coordinator.prepare(identities[1]);
    expect(calls.filter((call) => call.id === 'origin' && call.code === 'INSTALL')).toHaveLength(1);
    expect(calls.filter((call) => call.id === 'other' && call.code === 'INSTALL')).toHaveLength(2);
    expect(
      calls.filter((call) => call.id === 'origin' && call.code.includes('prepareRefresh')),
    ).toHaveLength(0);
    expect(
      (await sessions.get('other')!.begin({ operationId: 'fresh', requestedTargetLanguage: 'en' }))!
        .targetLanguages,
    ).toEqual(['en', 'ja']);
    const selection = selections.get('origin')!,
      oldSelection = selections.get('other')!;
    const selected = selection.begin({ operationId: 'service', requestedTargetLanguage: 'zh-CN' })!;
    expect(
      selection.commitService({
        operationId: 'service',
        generation: selected.generation,
        service: 'google',
      }),
    ).toMatchObject({ preferences: { inputTargetLanguage: 'ja', selectionService: 'google' } });
    expect(
      oldSelection.begin({ operationId: 'stale', requestedTargetLanguage: 'zh-CN' }),
    ).toBeNull();
    await coordinator.prepare(identities[1]);
    expect(calls.filter((call) => call.id === 'origin' && call.code === 'INSTALL')).toHaveLength(1);
    expect(calls.filter((call) => call.id === 'other' && call.code === 'INSTALL')).toHaveLength(3);
    expect(
      selections.get('other')!.begin({ operationId: 'new', requestedTargetLanguage: 'zh-CN' })
        ?.service,
    ).toBe('google');
    await coordinator.dispose();
    await seed.coordinator.dispose();
  });
  it('窄输入目标提交推进origin批准revision但不重装；下一begin新fallback旧grant不扩权', async () => {
    const f = fixture(['en', 'zh-CN', 'ja']);
    f.settings.version = 2;
    f.settings.values.service = 'bing';
    await f.coordinator.prepare(f.identity);
    const session = (f.bridge.activate.mock.calls[0] as unknown[])[2] as InputTranslationSession;
    const grant = await session.begin({ operationId: 'retarget', requestedTargetLanguage: 'ja' });
    const operation = { operationId: 'retarget', generation: grant!.generation };
    expect(session.markTranslated(operation, 'ja')).toBe(true);
    expect(session.commitTarget({ ...operation, targetLanguage: 'ja' })).toEqual({
      ...operation,
      targetLanguage: 'ja',
      baseRevision: 0,
      preferences: { inputTargetLanguage: 'ja', selectionService: 'bing' },
      previousRevision: 0,
      revision: 1,
    });
    await f.coordinator.prepare(f.identity);
    expect(f.bridge.activate).toHaveBeenCalledOnce();
    expect(f.bridge.deactivate).not.toHaveBeenCalled();
    expect(session.resolve(operation, 'en')).not.toBeNull();
    expect(
      (await session.begin({ operationId: 'next', requestedTargetLanguage: 'zh-CN' }))!
        .targetLanguages,
    ).toEqual(['zh-CN', 'ja']);
    f.settings.revision++;
    f.settings.values.inputTargetLanguage = 'en';
    await f.coordinator.refreshSettings();
    expect(session.resolve(operation, 'ja')).toBeNull();
    expect(f.bridge.activate).toHaveBeenCalledTimes(2);
    await f.coordinator.dispose();
  });
  it('main准备入口不翻译页面也不依赖模型Key，原输入与浮球可先装载', async () => {
    const f = fixture(['en', 'zh-CN']);
    f.resolveAdapter.mockResolvedValue(null);
    await f.coordinator.prepare(f.identity);
    expect(f.bridge.activate).toHaveBeenCalledOnce();
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    expect(f.execute.mock.calls.map((call) => call[1][0].code)).toEqual(['INSTALL']);
    expect(await f.coordinator.command(f.identity, 'getPageStatus')).toBe('Original');
    await f.coordinator.dispose();
  });
  it('模型无Key真实请求失败且无fallback，保存Google后重装原文客户端可请求', async () => {
    const f = fixture();
    f.resolveAdapter.mockImplementation(async (service) =>
      service === 'google' ? f.adapter : null,
    );
    const translate = vi
      .spyOn(f.adapter, 'translate')
      .mockResolvedValue([{ id: 'p1', text: '译文' }]);
    await f.coordinator.prepare(f.identity);
    const batch = {
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      paragraphs: [{ id: 'p1', text: 'one' }],
    };
    const oldAdapter = (f.bridge.activate.mock.calls[0] as unknown[])[1] as TextTranslationAdapter;
    await expect(oldAdapter.translate(batch, new AbortController().signal)).rejects.toThrow(
      '服务未配置',
    );
    expect(f.resolveAdapter.mock.calls).toEqual([['aibrowse-model']]);
    expect(translate).not.toHaveBeenCalled();
    f.settings.revision++;
    f.settings.values.service = 'google';
    await f.coordinator.refreshSettings();
    const newAdapter = (f.bridge.activate.mock.calls[1] as unknown[])[1] as TextTranslationAdapter;
    await expect(newAdapter.translate(batch, new AbortController().signal)).resolves.toEqual([
      { id: 'p1', text: '译文' },
    ]);
    expect(f.resolveAdapter.mock.calls).toEqual([['aibrowse-model'], ['google']]);
    expect(f.execute.mock.calls.some((call) => call[1][0].code.includes('"translatePage"'))).toBe(
      false,
    );
    await f.coordinator.dispose();
  });
  it('每个实际页面请求重新解析冻结服务，不缓存adapter或凭据失败', async () => {
    const f = fixture();
    const first = { translate: vi.fn(async () => ['first']) };
    const second = { translate: vi.fn(async () => ['second']) };
    f.resolveAdapter
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(second);
    await f.coordinator.prepare(f.identity);
    const adapter = (f.bridge.activate.mock.calls[0] as unknown[])[1] as TextTranslationAdapter;
    const batch = {
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      paragraphs: [{ id: 'p1', text: 'one' }],
    };
    await expect(adapter.translate(batch, new AbortController().signal)).resolves.toEqual([
      'first',
    ]);
    await expect(adapter.translate(batch, new AbortController().signal)).rejects.toThrow();
    await expect(adapter.translate(batch, new AbortController().signal)).resolves.toEqual([
      'second',
    ]);
    expect(first.translate).toHaveBeenCalledOnce();
    expect(second.translate).toHaveBeenCalledOnce();
    expect(f.resolveAdapter.mock.calls).toEqual(
      Array.from({ length: 3 }, () => ['aibrowse-model']),
    );
    await f.coordinator.dispose();
  });
  it('并发main准备只装载一次，任务/旧UI身份不能准备新文档', async () => {
    const f = fixture();
    await Promise.all([f.coordinator.prepare(f.identity), f.coordinator.prepare(f.identity)]);
    expect(f.bridge.activate).toHaveBeenCalledOnce();
    await expect(f.coordinator.prepare({ ...f.identity, generation: 2 })).rejects.toThrow();
    await expect(f.coordinator.prepare({ ...f.identity, tabId: 'task' })).rejects.toThrow();
    f.navigate();
    await expect(f.coordinator.prepare(f.identity)).rejects.toThrow();
    expect(f.bridge.activate).toHaveBeenCalledOnce();
    await f.coordinator.dispose();
  });
  it('实际请求resolver忽略abort时仍占物理槽，settle后不调用旧服务', async () => {
    const f = fixture();
    await f.coordinator.prepare(f.identity);
    const adapter = (f.bridge.activate.mock.calls[0] as unknown[])[1] as TextTranslationAdapter;
    const wait = deferred<TextTranslationAdapter | null>();
    f.resolveAdapter.mockReturnValueOnce(wait.promise);
    const translate = vi
      .spyOn(f.adapter, 'translate')
      .mockResolvedValue([{ id: 'p1', text: '译文' }]);
    const lease = {
      id: 'lease-runtime',
      identity: f.identity,
      signal: new AbortController().signal,
    };
    const runtime = new TranslationTextRuntime({ validate: () => lease }, new RequestCapacity(1));
    runtime.grant(lease, adapter);
    const event = { sender: {} as WebContents, senderFrame: {} as WebFrameMain };
    const payload = {
      leaseId: lease.id,
      nonce: 'a'.repeat(32),
      requestId: 'one',
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      paragraphs: [{ id: 'p1', text: 'one' }],
    };
    const pending = runtime.translate(event, payload);
    await vi.waitFor(() => expect(f.resolveAdapter).toHaveBeenCalledOnce());
    expect(
      runtime.cancel(event, { leaseId: lease.id, nonce: payload.nonce, requestId: 'one' }),
    ).toBe(true);
    expect(await pending).toEqual({ ok: false, code: 'cancelled' });
    expect(await runtime.translate(event, { ...payload, requestId: 'two' })).toEqual({
      ok: false,
      code: 'budget',
    });
    wait.resolve(f.adapter);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(translate).not.toHaveBeenCalled();
    expect((await runtime.translate(event, { ...payload, requestId: 'three' })).ok).toBe(true);
    expect(translate).toHaveBeenCalledOnce();
    runtime.dispose();
    await f.coordinator.dispose();
  });
  it('保存后主动刷新原模块并恢复已翻译页面，只应用最新revision', async () => {
    const f = fixture(['en', 'zh-CN']);
    await f.coordinator.command(f.identity, 'translatePage');
    const input = (f.bridge.activate.mock.calls[0] as unknown[])[2] as InputTranslationSession;
    const grant = await input.begin({ operationId: 'one', requestedTargetLanguage: 'en' });
    const route = input.resolve({ operationId: 'one', generation: grant!.generation }, 'en')!;
    f.execute.mockImplementation(async (_world, scripts) => {
      if (scripts[0].code.startsWith('INSTALL')) return true;
      return {
        ok: true,
        data: scripts[0].code.includes('prepareRefresh') ? 'Translated' : undefined,
      };
    });
    f.settings.revision = 1;
    const refresh = f.coordinator.refreshSettings();
    expect(route.signal.aborted).toBe(true);
    f.settings.revision = 2;
    const second = f.coordinator.refreshSettings();
    await Promise.all([refresh, second]);
    expect(f.bridge.activate).toHaveBeenCalledTimes(2);
    expect((f.buildScript.mock.calls[1] as unknown[])[1]).toMatchObject({ revision: 2 });
    const calls = f.execute.mock.calls.map((call) => call[1][0].code);
    expect(calls.filter((code) => code.includes('"translatePage"'))).toHaveLength(2);
    expect(calls.findIndex((code) => code.includes('prepareRefresh'))).toBeLessThan(
      calls.findIndex((code) => code.includes("'dispose'")),
    );
    await f.coordinator.dispose();
  });
  it.each(['Original', 'Error', 'Translating'])(
    '刷新保留%s的页面意图，不为原文状态主动翻译',
    async (status) => {
      const f = fixture();
      await f.coordinator.command(f.identity, 'translatePage');
      f.execute.mockImplementation(async (_world, scripts) =>
        scripts[0].code.startsWith('INSTALL')
          ? true
          : { ok: true, data: scripts[0].code.includes('prepareRefresh') ? status : undefined },
      );
      f.settings.revision++;
      await f.coordinator.refreshSettings();
      expect(f.bridge.activate).toHaveBeenCalledTimes(2);
      expect(
        f.execute.mock.calls.filter((call) => call[1][0].code.includes('"translatePage"')),
      ).toHaveLength(status === 'Translating' ? 2 : 1);
      await f.coordinator.dispose();
    },
  );
  it('prepareRefresh等待期间的多保存合并为最新一次装载，普通命令等待', async () => {
    const f = fixture();
    await f.coordinator.command(f.identity, 'translatePage');
    const prepare = deferred<unknown>();
    f.execute.mockImplementation(async (_world, scripts) => {
      if (scripts[0].code.includes('prepareRefresh')) return prepare.promise;
      return scripts[0].code.startsWith('INSTALL')
        ? true
        : { ok: true, data: scripts[0].code.includes('getPageStatus') ? 'Original' : undefined };
    });
    f.settings.revision = 1;
    const refresh = f.coordinator.refreshSettings();
    await vi.waitFor(() =>
      expect(f.execute.mock.calls.some((call) => call[1][0].code.includes('prepareRefresh'))).toBe(
        true,
      ),
    );
    f.settings.revision = 2;
    const second = f.coordinator.refreshSettings();
    f.settings.revision = 3;
    const third = f.coordinator.refreshSettings();
    let replied = false;
    const status = f.coordinator.command(f.identity, 'getPageStatus').then((reply) => {
      replied = true;
      return reply;
    });
    await Promise.resolve();
    expect(replied).toBe(false);
    expect(f.bridge.activate).toHaveBeenCalledTimes(1);
    prepare.resolve({ ok: true, data: 'Original' });
    await Promise.all([refresh, second, third]);
    expect(await status).toBe('Original');
    expect(f.bridge.activate).toHaveBeenCalledTimes(2);
    expect((f.buildScript.mock.calls[1] as unknown[])[1]).toMatchObject({ revision: 3 });
    await f.coordinator.dispose();
  });
  it('新模块装载中再保存会继续串行刷新，旧revision不得恢复翻译', async () => {
    const f = fixture();
    await f.coordinator.command(f.identity, 'translatePage');
    const install = deferred<unknown>();
    let installations = 1;
    const translatedRevisions: number[] = [];
    f.execute.mockImplementation(async (_world, scripts) => {
      const code = scripts[0].code;
      if (code.startsWith('INSTALL')) return ++installations === 2 ? install.promise : true;
      if (code.includes('"translatePage"')) translatedRevisions.push(f.settings.revision);
      return { ok: true, data: code.includes('prepareRefresh') ? 'Translated' : undefined };
    });
    f.settings.revision = 1;
    const refresh = f.coordinator.refreshSettings();
    await vi.waitFor(() => expect(f.buildScript).toHaveBeenCalledTimes(2));
    f.settings.revision = 2;
    const second = f.coordinator.refreshSettings();
    install.resolve(true);
    await Promise.all([refresh, second]);
    expect(f.bridge.activate).toHaveBeenCalledTimes(3);
    expect((f.buildScript.mock.calls[2] as unknown[])[1]).toMatchObject({ revision: 2 });
    expect(translatedRevisions).toEqual([2]);
    await f.coordinator.dispose();
  });
  it('refresh设置改变立即使旧普通命令回执无效，不等待新装载', async () => {
    const f = fixture();
    await f.coordinator.command(f.identity, 'translatePage');
    const status = deferred<unknown>();
    const prepare = deferred<unknown>();
    f.execute.mockImplementation(async (_world, scripts) => {
      const code = scripts[0].code;
      if (code.includes('getPageStatus')) return status.promise;
      if (code.includes('prepareRefresh')) return prepare.promise;
      return code.startsWith('INSTALL') ? true : { ok: true, data: undefined };
    });
    const command = f.coordinator.command(f.identity, 'getPageStatus');
    const rejected = expect(command).rejects.toThrow();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
    f.settings.revision++;
    const refresh = f.coordinator.refreshSettings();
    status.resolve({ ok: true, data: 'Translated' });
    await rejected;
    prepare.resolve({ ok: true, data: 'Original' });
    await refresh;
    await f.coordinator.dispose();
  });
  it.each(['aibrowse-model', 'google'] as const)(
    '%s页面adapter等待后的旧revision结果被拒绝',
    async (service) => {
      const f = fixture();
      f.settings.values.service = service;
      await f.coordinator.command(f.identity, 'translatePage');
      const work = deferred<unknown>();
      const translate = vi.spyOn(f.adapter, 'translate').mockReturnValue(work.promise);
      const oldAdapter = (
        f.bridge.activate.mock.calls[0] as unknown[]
      )[1] as TextTranslationAdapter;
      const pending = oldAdapter.translate(
        { sourceLanguage: 'en', targetLanguage: 'zh-CN', paragraphs: [{ id: 'p1', text: 'one' }] },
        new AbortController().signal,
      );
      const rejected = expect(pending).rejects.toThrow();
      await vi.waitFor(() => expect(translate).toHaveBeenCalledOnce());
      f.settings.revision++;
      work.resolve([{ id: 'p1', text: '晚译文' }]);
      await rejected;
      await f.coordinator.dispose();
    },
  );
  it.each([
    { ok: false },
    { ok: true, data: 'Unknown' },
    { ok: true, data: 'Original', extra: true },
  ])('prepareRefresh失败封闭退役且保存保持，不允许同文档重试叠译 %#', async (reply) => {
    const f = fixture();
    await f.coordinator.command(f.identity, 'translatePage');
    f.settings.revision = 1;
    f.execute.mockResolvedValue(reply);
    await expect(f.coordinator.refreshSettings()).rejects.toThrow();
    expect(f.bridge.activate).toHaveBeenCalledTimes(1);
    expect(f.bridge.deactivate).toHaveBeenCalledTimes(1);
    expect(f.settings.revision).toBe(1);
    f.execute.mockResolvedValue(true);
    await expect(f.coordinator.command(f.identity, 'translatePage')).rejects.toThrow();
    expect(f.bridge.activate).toHaveBeenCalledTimes(1);
    await f.coordinator.dispose();
  });
  it('导航中止prepareRefresh且晚回执不在新页面创建实例', async () => {
    const f = fixture();
    await f.coordinator.command(f.identity, 'translatePage');
    const prepare = deferred<unknown>();
    f.execute.mockReturnValue(prepare.promise);
    f.settings.revision++;
    const refresh = f.coordinator.refreshSettings();
    const ended = refresh.catch(() => undefined);
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
    f.navigate();
    await ended;
    prepare.resolve({ ok: true, data: 'Translated' });
    await Promise.resolve();
    expect(f.bridge.activate).toHaveBeenCalledTimes(1);
    await f.coordinator.dispose();
  });
  it('初次bootstrap未结束时导航也能结束等待ready的刷新', async () => {
    const f = fixture();
    const resolve = deferred<boolean>();
    f.bridge.activate.mockReturnValue(resolve.promise);
    const command = f.coordinator.command(f.identity, 'translatePage').catch(() => undefined);
    f.settings.revision++;
    const refresh = f.coordinator.refreshSettings().catch(() => undefined);
    await Promise.resolve();
    f.navigate();
    await Promise.all([command, refresh]);
    expect(f.bridge.activate).toHaveBeenCalledOnce();
    expect(f.execute).not.toHaveBeenCalled();
    resolve.resolve(true);
    await Promise.resolve();
    expect(f.execute).not.toHaveBeenCalled();
    await f.coordinator.dispose();
  });
  it('十个活跃文档刷新按全局串行执行，不抢占超过八个原生槽', async () => {
    const seed = fixture();
    const settings = seed.settings;
    let physical = 0,
      peak = 0,
      installs = 0;
    const identities = Array.from({ length: 10 }, (_, index): UserDocumentIdentity => ({
      tabId: `user-${index}`,
      webContentsId: index + 1,
      generation: 1,
      navigationSerial: 1,
      loadSerial: 1,
    }));
    const contents = new Map(
      identities.map((identity) => [
        identity.tabId,
        {
          getURL: () => 'https://example.test/',
          executeJavaScriptInIsolatedWorld: async (_world: number, scripts: { code: string }[]) => {
            physical++;
            peak = Math.max(peak, physical);
            await Promise.resolve();
            physical--;
            if (scripts[0].code.startsWith('INSTALL')) {
              installs++;
              return true;
            }
            return {
              ok: true,
              data: scripts[0].code.includes('prepareRefresh') ? 'Original' : undefined,
            };
          },
        } as unknown as WebContents,
      ]),
    );
    const authorizations = new Map<string, { leaseId: string; nonce: string }>();
    const coordinator = new TranslationClientCoordinator({
      controller: {
        observeUserDocument: (id) => {
          const identity = identities.find((value) => value.tabId === id);
          if (!identity) return null;
          const abort = new AbortController();
          return {
            identity,
            webContents: contents.get(id)!,
            mainFrame: {} as WebFrameMain,
            signal: abort.signal,
            isCurrent: () => !abort.signal.aborted,
            release: () => abort.abort(),
          };
        },
        registerTranslationProjection: () => () => {},
      },
      bridge: {
        activate: async (id) => {
          authorizations.set(id, { leaseId: id, nonce: 'a'.repeat(32) });
          return true;
        },
        deactivate: (id) => {
          authorizations.delete(id);
        },
        getAuthorization: (id) => authorizations.get(id) ?? null,
      },
      assets: {} as ClientAssets,
      readSettings: () => settings,
      resolveAdapter: async () => ({ translate: async () => [] }),
      isOpen: () => true,
      buildScript: () => ({ script: 'INSTALL', sha256: 'unit', patches: [] }),
    });
    for (const identity of identities) await coordinator.command(identity, 'translatePage');
    peak = 0;
    settings.revision++;
    await coordinator.refreshSettings();
    expect(installs).toBe(20);
    expect(peak).toBe(1);
    await coordinator.dispose();
    await seed.coordinator.dispose();
  });
  it('ready等待在30秒结束，未完成bootstrap不能晚装载且dispose可收尾', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const resolve = deferred<boolean>();
    f.bridge.activate.mockReturnValue(resolve.promise);
    const command = f.coordinator.command(f.identity, 'translatePage').catch(() => undefined);
    f.settings.revision++;
    const refresh = f.coordinator.refreshSettings().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(30000);
    await Promise.all([command, refresh]);
    expect(f.bridge.activate).toHaveBeenCalledOnce();
    expect(f.execute).not.toHaveBeenCalled();
    resolve.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.execute).not.toHaveBeenCalled();
    await f.coordinator.dispose();
  });
  it('输入独立服务按设置冻结，canonical语种只映射一次，修订后旧操作拒绝', async () => {
    const f = fixture(['en', 'pt', 'ja']);
    f.settings.values.service = 'bing';
    f.settings.values.inputTranslationService = 'google';
    const translate = vi
      .spyOn(f.adapter, 'translate')
      .mockResolvedValue([{ id: 'p1', text: '译文' }]);
    await f.coordinator.command(f.identity, 'translatePage');
    const session = (f.bridge.activate.mock.calls[0] as unknown[])[2] as InputTranslationSession;
    const grant = await session.begin({ operationId: 'input_1', requestedTargetLanguage: 'pt' });
    expect(grant).toMatchObject({ service: 'google', targetLanguages: ['pt', 'en'] });
    const operation = { operationId: 'input_1', generation: grant!.generation };
    const route = session.resolve(operation, 'pt');
    await route!.adapter.translate(
      { sourceLanguage: 'en', targetLanguage: 'pt', paragraphs: [{ id: 'p1', text: 'one' }] },
      route!.signal,
    );
    expect(translate).toHaveBeenCalledWith(
      { sourceLanguage: 'en', targetLanguage: 'pt-PT', paragraphs: [{ id: 'p1', text: 'one' }] },
      route!.signal,
    );
    f.settings.revision++;
    expect(session.resolve(operation, 'pt')).toBeNull();
    expect(() =>
      route!.adapter.translate(
        { sourceLanguage: 'en', targetLanguage: 'pt', paragraphs: [{ id: 'p1', text: 'one' }] },
        route!.signal,
      ),
    ).toThrow();
    session.dispose();
    await f.coordinator.dispose();
  });
  it('simple缺省和显式关输入均不授输入session，页面翻译仍可装载', async () => {
    for (const values of [{ popupMode: 'simple' as const }, { enableInputTranslation: false }]) {
      const f = fixture(['en', 'ja']);
      Object.assign(f.settings.values, values);
      await f.coordinator.command(f.identity, 'translatePage');
      expect(f.bridge.activate.mock.calls[0]).toHaveLength(2);
      await f.coordinator.dispose();
    }
  });
  it('词库变化先还原旧实例，新装载只携新快照，旧adapter不可继续使用词条', async () => {
    const f = fixture();
    await f.coordinator.command(f.identity, 'translatePage');
    const oldAdapter = (f.bridge.activate.mock.calls[0] as unknown[])[1] as TextTranslationAdapter;
    f.setGlossary({
      revision: 1,
      terms: [
        {
          id: 'custom-fixture',
          name: '术语',
          author: 'self',
          active: true,
          glossaries: [{ k: 'cat', v: '猫' }],
        },
      ],
    });
    expect(() =>
      oldAdapter.translate(
        { sourceLanguage: 'en', targetLanguage: 'zh-CN', paragraphs: [{ id: 'p1', text: 'cat' }] },
        new AbortController().signal,
      ),
    ).toThrow();
    await f.coordinator.command(f.identity, 'translatePage');
    expect(f.bridge.activate).toHaveBeenCalledTimes(2);
    const scripts = f.execute.mock.calls.map((call) => call[1][0].code);
    expect(scripts.findIndex((code) => code.includes('"prepareRefresh"'))).toBeLessThan(
      scripts.findIndex((code) => code.includes("'dispose'")),
    );
    const passed = (f.buildScript.mock.calls[1] as unknown[])[5];
    expect(passed).toMatchObject({ revision: 1, terms: [{ id: 'custom-fixture' }] });
    expect(Object.isFrozen(passed)).toBe(true);
    const newAdapter = (f.bridge.activate.mock.calls[1] as unknown[])[1] as TextTranslationAdapter;
    expect(() =>
      newAdapter.translate(
        {
          sourceLanguage: 'fr',
          targetLanguage: 'zh-CN',
          paragraphs: [{ id: 'p1', text: 'cat' }],
          termRefs: [{ glossaryId: 'custom-fixture', entryIndex: 0 }],
        },
        new AbortController().signal,
      ),
    ).toThrow();
    await f.coordinator.dispose();
  });
  it('服务只取已冻结设置且切换后创建新授权，不沿用旧模型adapter', async () => {
    const f = fixture();
    f.settings.values.service = 'bing';
    await f.coordinator.command(f.identity, 'translatePage');
    const request = {
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      paragraphs: [{ id: 'p1', text: 'one' }],
    };
    await ((f.bridge.activate.mock.calls[0] as unknown[])[1] as TextTranslationAdapter).translate(
      request,
      new AbortController().signal,
    );
    expect(f.resolveAdapter).toHaveBeenNthCalledWith(1, 'bing');
    f.settings.revision++;
    f.settings.values.service = 'google';
    await f.coordinator.command(f.identity, 'translatePage');
    await ((f.bridge.activate.mock.calls[1] as unknown[])[1] as TextTranslationAdapter).translate(
      request,
      new AbortController().signal,
    );
    expect(f.resolveAdapter).toHaveBeenNthCalledWith(2, 'google');
    expect(f.bridge.activate).toHaveBeenCalledTimes(2);
    expect(f.bridge.deactivate).toHaveBeenCalledTimes(1);
    const scripts = f.execute.mock.calls.map((call) => call[1][0].code);
    const restore = scripts.findIndex((code) => code.includes('"prepareRefresh"'));
    const dispose = scripts.findIndex((code) => code.includes("'dispose'"));
    expect(restore).toBeGreaterThan(0);
    expect(restore).toBeLessThan(dispose);
    await f.coordinator.dispose();
  });
  it('只读未装载状态不初始化服务；任务页和失效身份不授权', async () => {
    const f = fixture();
    expect(await f.coordinator.command(f.identity, 'getPageStatus')).toBe('Original');
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    await expect(
      f.coordinator.command({ ...f.identity, tabId: 'task' }, 'translatePage'),
    ).rejects.toThrow();
    await expect(
      f.coordinator.command({ ...f.identity, generation: 2 }, 'translatePage'),
    ).rejects.toThrow();
    expect(f.bridge.activate).not.toHaveBeenCalled();
    await f.coordinator.dispose();
  });
  it('设置变化时旧实例还原失败不启动新服务或叠加译文', async () => {
    const f = fixture();
    await f.coordinator.command(f.identity, 'translatePage');
    f.settings.revision++;
    f.execute.mockResolvedValue({ ok: false });
    await expect(f.coordinator.command(f.identity, 'translatePage')).rejects.toThrow();
    expect(f.bridge.activate).toHaveBeenCalledTimes(1);
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    await f.coordinator.dispose();
  });
  it('同一文档并发首次命令只装载一次，投影先于任何原DOM写入', async () => {
    const f = fixture();
    await Promise.all([
      f.coordinator.command(f.identity, 'translatePage'),
      f.coordinator.command(f.identity, 'translatePage'),
    ]);
    expect(f.bridge.activate).toHaveBeenCalledTimes(1);
    expect(f.buildScript).toHaveBeenCalledTimes(1);
    expect(f.events.indexOf('protect')).toBeLessThan(f.events.indexOf('execute'));
    expect(f.buildScript.mock.calls[0]).toHaveLength(7);
    expect((f.buildScript.mock.calls[0] as unknown[])[4]).toBe(f.localeBytes);
    await f.coordinator.dispose();
  });
  it('服务解析晚到不能在停止后获得授权', async () => {
    const f = fixture();
    await f.coordinator.prepare(f.identity);
    const wait = deferred<TextTranslationAdapter | null>();
    f.resolveAdapter.mockReturnValue(wait.promise);
    const translate = vi.spyOn(f.adapter, 'translate');
    const adapter = (f.bridge.activate.mock.calls[0] as unknown[])[1] as TextTranslationAdapter;
    const pending = adapter.translate(
      { sourceLanguage: 'en', targetLanguage: 'zh-CN', paragraphs: [{ id: 'p1', text: 'one' }] },
      new AbortController().signal,
    );
    const rejected = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(f.resolveAdapter).toHaveBeenCalledOnce());
    await f.coordinator.deactivate('user');
    wait.resolve(f.adapter);
    await rejected;
    expect(translate).not.toHaveBeenCalled();
    expect(f.bridge.activate).toHaveBeenCalledOnce();
    await f.coordinator.dispose();
  });
  it('停用保留本世代来源保护，重新启用使用新lease并保留当前设置', async () => {
    const f = fixture();
    await f.coordinator.command(f.identity, 'translatePage');
    await f.coordinator.deactivate('user');
    expect(f.cleanup).not.toHaveBeenCalled();
    f.settings.revision = 1;
    await f.coordinator.command(f.identity, 'translatePage');
    expect(f.register).toHaveBeenCalledTimes(1);
    expect(f.buildScript.mock.calls.map((args) => (args as unknown[])[3])).toEqual([
      { leaseId: 'lease-1', nonce: 'a'.repeat(32) },
      { leaseId: 'lease-2', nonce: 'a'.repeat(32) },
    ]);
    await f.coordinator.dispose();
    expect(f.cleanup).toHaveBeenCalledTimes(1);
  });
  it('已装载的异步命令在导航后丢弃结果且先撤销主授权', async () => {
    const f = fixture();
    await f.coordinator.command(f.identity, 'translatePage');
    const wait = deferred<unknown>();
    f.execute.mockReturnValue(wait.promise);
    const pending = f.coordinator.command(f.identity, 'getPageStatus');
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
    f.navigate();
    wait.resolve('Translated');
    await expect(pending).rejects.toThrow();
    expect(f.bridge.deactivate).toHaveBeenCalled();
    await f.coordinator.dispose();
  });
  it('设置更新清理期间另一命令等待，完成后只创建一次新实例且不覆盖', async () => {
    const f = fixture();
    await f.coordinator.command(f.identity, 'translatePage');
    f.settings.revision = 1;
    const retiring = deferred<unknown>();
    f.execute.mockImplementation(async (_world, scripts) => {
      if (scripts[0].code.includes("'dispose'")) return retiring.promise;
      return scripts[0].code.startsWith('INSTALL')
        ? true
        : { ok: true, data: scripts[0].code.includes('prepareRefresh') ? 'Original' : undefined };
    });
    const first = f.coordinator.command(f.identity, 'translatePage');
    await vi.waitFor(() => expect(f.bridge.deactivate).toHaveBeenCalledTimes(1));
    let secondDone = false;
    const second = f.coordinator.command(f.identity, 'translatePage').then(() => {
      secondDone = true;
    });
    await Promise.resolve();
    expect(secondDone).toBe(false);
    expect(f.bridge.activate).toHaveBeenCalledTimes(1);
    retiring.resolve(true);
    await Promise.all([first, second]);
    expect(f.bridge.activate).toHaveBeenCalledTimes(2);
    expect(f.buildScript).toHaveBeenCalledTimes(2);
    await f.coordinator.dispose();
  });
  it('未结束原生执行限8，超时不释放物理容量', async () => {
    const f = fixture();
    await f.coordinator.command(f.identity, 'translatePage');
    vi.useFakeTimers();
    const wait = deferred<unknown>();
    f.execute.mockReturnValue(wait.promise);
    const requests = Array.from({ length: 8 }, () =>
      f.coordinator.command(f.identity, 'getPageStatus').catch(() => 'denied'),
    );
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(30000);
    expect(await Promise.all(requests)).toEqual(Array(8).fill('denied'));
    const calls = f.execute.mock.calls.length;
    await expect(f.coordinator.command(f.identity, 'getPageStatus')).rejects.toThrow();
    expect(f.execute).toHaveBeenCalledTimes(calls);
    wait.resolve('Original');
    await Promise.resolve();
    await Promise.resolve();
    f.execute.mockResolvedValue(undefined);
    await f.coordinator.dispose();
  });
  it('准入关闭后既不装载也不选择Provider', async () => {
    const f = fixture();
    f.closeAdmission();
    await expect(f.coordinator.command(f.identity, 'translatePage')).rejects.toThrow();
    expect(f.resolveAdapter).not.toHaveBeenCalled();
    await f.coordinator.dispose();
  });
  it('消费原命令ok/data封装，拒绝错误与未知字段且不回显正文', async () => {
    const f = fixture();
    await f.coordinator.command(f.identity, 'translatePage');
    expect(await f.coordinator.command(f.identity, 'getPageStatus')).toBe('Original');
    for (const reply of [
      'Original',
      { ok: false, error: 'PRIVATE_BODY' },
      { ok: true, data: 'Original', extra: 'PRIVATE_BODY' },
      { ok: true, data: { text: 'PRIVATE_BODY' } },
    ]) {
      f.execute.mockResolvedValue(reply);
      await expect(f.coordinator.command(f.identity, 'getPageStatus')).rejects.toThrow(
        '翻译目标页面已变化、服务未配置或操作未完成',
      );
    }
    await f.coordinator.dispose();
  });
});
