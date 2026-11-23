import { describe, it, expect, vi } from 'vitest';
vi.mock('electron', () => ({
  contextBridge: { exposeInIsolatedWorld: vi.fn() },
  ipcRenderer: {},
  webFrame: {},
}));
import { createTranslationPreloadController } from './translation';
import { TRANSLATION_CONTENT_CHANNELS as channels } from '../main/translation/content-bridge';
const nonce = 'a'.repeat(32);
const packet = { type: 'grant', leaseId: 'lease-1', nonce };
const input = {
  requestId: 'r1',
  sourceLanguage: 'en',
  targetLanguage: 'zh-CN',
  paragraphs: [{ id: 'p1', text: 'Original' }],
};
const reply = { ok: true, translations: [{ id: 'p1', text: '译文' }] };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
function fixture(mainFrame = true) {
  let doc: object = {};
  const readNonce = vi.fn(async (): Promise<unknown> => nonce);
  const invoke = vi.fn(async (channel: string, payload: unknown): Promise<unknown> => {
    void payload;
    return channel === channels.translate ? reply : true;
  });
  const c = createTranslationPreloadController({
    mainFrame,
    getDocument: () => doc,
    readNonce,
    invoke,
  });
  return {
    ...c,
    invoke,
    readNonce,
    navigate: () => {
      doc = {};
    },
  };
}
describe('翻译专属preload', () => {
  it('划词commit回执验证双偏好、同op/service与文档，混合用途零IPC', async () => {
    const f = fixture();
    const commit = { operationId: 's', generation: 1, service: 'google' };
    const result = {
      ...commit,
      baseRevision: 0,
      previousRevision: 2,
      revision: 3,
      preferences: { inputTargetLanguage: 'ja', selectionService: 'google' },
    };
    expect(await f.api.commitSelectionService(commit)).toBeNull();
    await f.onAuthorization(packet);
    f.invoke.mockResolvedValue(result);
    expect(await f.api.commitSelectionService(commit)).toEqual(result);
    expect(f.invoke).toHaveBeenLastCalledWith(channels.commitSelectionService, {
      leaseId: packet.leaseId,
      nonce,
      ...commit,
    });
    for (const invalid of [
      { ...result, operationId: 'other' },
      { ...result, generation: 2 },
      { ...result, preferences: { ...result.preferences, selectionService: 'bing' } },
      { ...result, preferences: undefined },
    ]) {
      f.invoke.mockResolvedValue(invalid);
      expect(await f.api.commitSelectionService(commit)).toBeNull();
    }
    f.invoke.mockClear();
    const token = { operationId: 's', generation: 1 };
    for (const extra of [{ inputOperation: token }, { hoverOperation: token }])
      expect(await f.api.translate({ ...input, selectionOperation: token, ...extra })).toEqual({
        ok: false,
        code: 'denied',
      });
    const getter = vi.fn(() => 'google');
    expect(
      await f.api.commitSelectionService(
        Object.defineProperty({ ...commit }, 'service', { get: getter }),
      ),
    ).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    expect(f.invoke).not.toHaveBeenCalled();
    const wait = deferred<unknown>();
    f.invoke.mockReturnValue(wait.promise);
    const pending = f.api.commitSelectionService(commit);
    await vi.waitFor(() => expect(f.invoke).toHaveBeenCalledOnce());
    f.navigate();
    wait.resolve(result);
    expect(await pending).toBeNull();
    f.dispose();
  });
  it('悬停窄协议在IPC前拒绝混合用途/getter，回执复核单目标及授权世代', async () => {
    const f = fixture();
    const begin = { operationId: 'h', requestedTargetLanguage: 'zh-CN' };
    const grant = { operationId: 'h', generation: 1, service: 'bing', targetLanguages: ['zh-CN'] };
    expect(await f.api.beginHover(begin)).toBeNull();
    expect(await f.api.cancelHover({ operationId: 'h' })).toBe(false);
    await f.onAuthorization(packet);
    f.invoke.mockClear();
    const getter = vi.fn(() => 'h');
    expect(
      await f.api.beginHover(Object.defineProperty({ ...begin }, 'operationId', { get: getter })),
    ).toBeNull();
    const operation = { operationId: 'h', generation: 1 };
    expect(
      await f.api.translate({ ...input, inputOperation: operation, hoverOperation: operation }),
    ).toEqual({ ok: false, code: 'denied' });
    expect(getter).not.toHaveBeenCalled();
    expect(f.invoke).not.toHaveBeenCalled();
    f.invoke.mockResolvedValue(grant);
    expect(await f.api.beginHover(begin)).toEqual(grant);
    expect(f.invoke).toHaveBeenLastCalledWith(channels.beginHover, {
      leaseId: packet.leaseId,
      nonce,
      ...begin,
    });
    for (const value of [
      { ...grant, operationId: 'other' },
      { ...grant, targetLanguages: ['en'] },
      { ...grant, targetLanguages: ['zh-CN', 'en'] },
    ]) {
      f.invoke.mockResolvedValue(value);
      expect(await f.api.beginHover(begin)).toBeNull();
    }
    f.invoke.mockResolvedValue(reply);
    expect(await f.api.translate({ ...input, hoverOperation: operation })).toEqual(reply);
    expect(f.invoke).toHaveBeenLastCalledWith(channels.translate, {
      leaseId: packet.leaseId,
      nonce,
      ...input,
      hoverOperation: operation,
    });
    f.invoke.mockResolvedValue(true);
    expect(await f.api.cancelHover(operation)).toBe(true);
    const wait = deferred<unknown>();
    f.invoke.mockImplementation((channel) =>
      channel === channels.beginHover ? wait.promise : Promise.resolve(true),
    );
    const pending = f.api.beginHover(begin);
    await vi.waitFor(() =>
      expect(f.invoke).toHaveBeenLastCalledWith(channels.beginHover, {
        leaseId: packet.leaseId,
        nonce,
        ...begin,
      }),
    );
    await f.onAuthorization({ ...packet, leaseId: 'lease-2' });
    wait.resolve(grant);
    expect(await pending).toBeNull();
    f.dispose();
  });
  it('目标提交仅转发窄参数，回执必须同op/gen/target且导航后拒绝', async () => {
    const f = fixture();
    const input = { operationId: 'one', generation: 1, targetLanguage: 'ja' };
    expect(await f.api.commitInputTarget(input)).toBeNull();
    await f.onAuthorization(packet);
    const reply = {
      ...input,
      baseRevision: 0,
      previousRevision: 0,
      revision: 1,
      preferences: { inputTargetLanguage: 'ja', selectionService: 'bing' },
    };
    f.invoke.mockResolvedValue(reply);
    expect(await f.api.commitInputTarget(input)).toEqual(reply);
    expect(f.invoke).toHaveBeenLastCalledWith(channels.commitInputTarget, {
      leaseId: packet.leaseId,
      nonce,
      ...input,
    });
    for (const value of [
      { ...reply, operationId: 'other' },
      { ...reply, generation: 2 },
      { ...reply, targetLanguage: 'en' },
      { ...reply, revision: 3 },
      { ...reply, baseRevision: 1 },
      { ...input, previousRevision: 0, revision: 1 },
    ]) {
      f.invoke.mockResolvedValue(value);
      expect(await f.api.commitInputTarget(input)).toBeNull();
    }
    f.invoke.mockClear();
    expect(await f.api.commitInputTarget({ ...input, revision: 0 })).toBeNull();
    expect(await f.api.commitInputTarget({ ...input, baseRevision: 0 })).toBeNull();
    expect(f.invoke).not.toHaveBeenCalled();
    const wait = deferred<unknown>();
    f.invoke.mockReturnValue(wait.promise);
    const pending = f.api.commitInputTarget(input);
    await vi.waitFor(() => expect(f.invoke).toHaveBeenCalledOnce());
    f.navigate();
    wait.resolve(reply);
    expect(await pending).toBeNull();
    f.dispose();
  });
  it('引导verify等待期间导航不得派发，伪boolean回包不作持久成功', async () => {
    const f = fixture();
    const auth = { leaseId: packet.leaseId, nonce };
    await f.onAuthorization(packet);
    f.invoke.mockResolvedValue('true');
    expect(await f.api.dismissGuide(auth)).toBe(false);
    f.invoke.mockClear();
    const wait = deferred<unknown>();
    f.readNonce.mockReturnValue(wait.promise);
    const pending = f.api.dismissGuide(auth);
    f.navigate();
    wait.resolve(nonce);
    expect(await pending).toBe(false);
    expect(f.invoke).not.toHaveBeenCalled();
    f.dispose();
  });
  it('引导只有闭合授权且读写前后复验；导航晚回包和getter拒绝', async () => {
    const f = fixture();
    const auth = { leaseId: packet.leaseId, nonce };
    for (const name of ['readGuide', 'dismissGuide'] as const) {
      expect(await f.api[name](auth)).toBe(false);
    }
    await f.onAuthorization(packet);
    for (const name of ['readGuide', 'dismissGuide'] as const) {
      expect(await f.api[name](auth)).toBe(true);
      expect(f.invoke).toHaveBeenLastCalledWith(
        name === 'readGuide'
          ? 'translation-content:read-guide'
          : 'translation-content:dismiss-guide',
        auth,
      );
      f.invoke.mockClear();
      const getter = vi.fn(() => nonce);
      expect(
        await f.api[name](
          Object.defineProperty({ leaseId: packet.leaseId }, 'nonce', {
            get: getter,
            enumerable: true,
          }),
        ),
      ).toBe(false);
      expect(await f.api[name]({ ...auth, key: 'other' })).toBe(false);
      expect(getter).not.toHaveBeenCalled();
      expect(f.invoke).not.toHaveBeenCalled();
    }
    const wait = deferred<unknown>();
    f.invoke.mockReturnValue(wait.promise);
    const pending = f.api.readGuide(auth);
    await vi.waitFor(() => expect(f.invoke).toHaveBeenCalledOnce());
    f.navigate();
    wait.resolve(true);
    expect(await pending).toBe(false);
    f.invoke.mockClear();
    expect(await f.api.dismissGuide(auth)).toBe(false);
    expect(f.invoke).not.toHaveBeenCalled();
    f.dispose();
  });
  it('输入用途只发送闭合开始参数及原授权，typed batch不携带服务', async () => {
    const f = fixture();
    const begin = { operationId: 'input_1', requestedTargetLanguage: 'ja' };
    const grant = {
      operationId: 'input_1',
      generation: 1,
      service: 'google',
      targetLanguages: ['ja', 'en'],
    };
    expect(await f.api.beginInput(begin)).toBeNull();
    await f.onAuthorization(packet);
    f.invoke.mockImplementation(async (channel) =>
      channel === channels.beginInput ? grant : channel === channels.translate ? reply : true,
    );
    expect(await f.api.beginInput(begin)).toEqual(grant);
    expect(f.invoke).toHaveBeenLastCalledWith(channels.beginInput, {
      leaseId: packet.leaseId,
      nonce,
      ...begin,
    });
    const inputOperation = { operationId: 'input_1', generation: 1 };
    expect(await f.api.translate({ ...input, inputOperation })).toEqual(reply);
    expect(f.invoke).toHaveBeenLastCalledWith(channels.translate, {
      leaseId: packet.leaseId,
      nonce,
      ...input,
      inputOperation,
    });
    expect(await f.api.cancelInput({ operationId: 'input_1' })).toBe(true);
    expect(f.invoke).toHaveBeenLastCalledWith(channels.cancelInput, {
      leaseId: packet.leaseId,
      nonce,
      operationId: 'input_1',
    });
    f.dispose();
  });
  it('输入用途拒绝原HTTP、伪服务、getter及非法票据，均不进入IPC', async () => {
    const f = fixture();
    await f.onAuthorization(packet);
    f.invoke.mockClear();
    const getter = vi.fn(() => 'input_1');
    const begin = { requestedTargetLanguage: 'ja' };
    Object.defineProperty(begin, 'operationId', { get: getter, enumerable: true });
    expect(await f.api.beginInput(begin)).toBeNull();
    expect(
      await f.api.beginInput({
        operationId: 'input_1',
        requestedTargetLanguage: 'ja',
        service: 'bing',
      }),
    ).toBeNull();
    expect(
      await f.api.translate({
        ...input,
        inputOperation: { operationId: 'input_1', generation: 0 },
      }),
    ).toEqual({ ok: false, code: 'denied' });
    expect(
      await f.api.translate({
        ...input,
        inputOperation: { operationId: 'input_1', generation: 1, url: 'https://example.test' },
      }),
    ).toEqual({ ok: false, code: 'denied' });
    expect(await f.api.cancelInput({ operationId: 'input_1', tabId: 'another' })).toBe(false);
    expect(getter).not.toHaveBeenCalled();
    expect(f.invoke).not.toHaveBeenCalled();
    f.dispose();
  });
  it('输入begin晚到回包与不同操作回包不能跨文档交给调用方', async () => {
    const f = fixture();
    await f.onAuthorization(packet);
    const begin = { operationId: 'input_1', requestedTargetLanguage: 'ja' };
    const grant = {
      operationId: 'input_2',
      generation: 1,
      service: 'google',
      targetLanguages: ['ja'],
    };
    f.invoke.mockResolvedValue(grant);
    expect(await f.api.beginInput(begin)).toBeNull();
    const wait = deferred<unknown>();
    f.invoke.mockClear();
    f.invoke.mockReturnValue(wait.promise);
    const pending = f.api.beginInput(begin);
    await vi.waitFor(() => expect(f.invoke).toHaveBeenCalledOnce());
    f.navigate();
    wait.resolve({ ...grant, operationId: 'input_1' });
    expect(await pending).toBeNull();
    f.dispose();
  });
  it('侧栏入口设置只转发revision/entry；精确新版本回执且返回前撤销拒绝', async () => {
    const f = fixture();
    const auth = { leaseId: packet.leaseId, nonce };
    expect(await f.api.setPanelEntry(auth, 0, 'hover')).toBeNull();
    await f.onAuthorization(packet);
    f.invoke.mockResolvedValue({ revision: 1, entry: 'hover' });
    expect(await f.api.setPanelEntry(auth, 0, 'hover')).toEqual({ revision: 1, entry: 'hover' });
    expect(f.invoke).toHaveBeenLastCalledWith(channels.setPanelEntry, {
      ...auth,
      revision: 0,
      entry: 'hover',
    });
    for (const reply of [
      true,
      { revision: 0, entry: 'hover' },
      { revision: 2, entry: 'hover' },
      { revision: 1, entry: 'pin' },
      { revision: 1, entry: 'hover', key: 'forged' },
    ]) {
      f.invoke.mockResolvedValue(reply);
      expect(await f.api.setPanelEntry(auth, 0, 'hover')).toBeNull();
    }
    f.invoke.mockClear();
    for (const revision of [-1, 0.5, Number.MAX_SAFE_INTEGER, '0'])
      expect(await f.api.setPanelEntry(auth, revision, 'hover')).toBeNull();
    expect(await f.api.setPanelEntry(auth, 0, 'other')).toBeNull();
    expect(await f.api.setPanelEntry({ ...auth, values: {} }, 0, 'hover')).toBeNull();
    expect(f.invoke).not.toHaveBeenCalled();
    const wait = deferred<unknown>();
    f.invoke.mockReturnValue(wait.promise);
    const pending = f.api.setPanelEntry(auth, 0, 'hover');
    await vi.waitFor(() => expect(f.invoke).toHaveBeenCalledOnce());
    f.dispose();
    wait.resolve({ revision: 1, entry: 'hover' });
    expect(await pending).toBeNull();
  });
  it('侧栏只带固定授权和boolean，旧授权、额外字段及伪开关拒绝', async () => {
    const f = fixture();
    const auth = { leaseId: packet.leaseId, nonce };
    expect(await f.api.queryPanel(auth)).toBe(false);
    expect(await f.api.setPanel(auth, true)).toBe(false);
    await f.onAuthorization(packet);
    f.invoke.mockClear();
    expect(await f.api.queryPanel(auth)).toBe(true);
    expect(f.invoke).toHaveBeenLastCalledWith(channels.queryPanel, auth);
    expect(await f.api.setPanel(auth, false)).toBe(true);
    expect(f.invoke).toHaveBeenLastCalledWith(channels.setPanel, { ...auth, open: false });
    f.invoke.mockClear();
    expect(await f.api.setPanel({ ...auth, token: 'other' }, true)).toBe(false);
    expect(await f.api.queryPanel({ ...auth, tabId: 'task' })).toBe(false);
    expect(await f.api.setPanel(auth, 'true')).toBe(false);
    expect(f.invoke).not.toHaveBeenCalled();
    await f.onAuthorization({ ...packet, leaseId: 'new-lease' });
    f.invoke.mockClear();
    expect(await f.api.setPanel(auth, true)).toBe(false);
    expect(await f.api.queryPanel(auth)).toBe(false);
    expect(f.invoke).not.toHaveBeenCalled();
    f.dispose();
  });
  it('侧栏nonce核对期间退役不派发，主进程晚到成功也不回传', async () => {
    const f = fixture();
    const auth = { leaseId: packet.leaseId, nonce };
    await f.onAuthorization(packet);
    f.invoke.mockClear();
    const nonceWait = deferred<unknown>();
    f.readNonce.mockReturnValueOnce(nonceWait.promise);
    const pending = f.api.setPanel(auth, true);
    f.navigate();
    nonceWait.resolve(nonce);
    expect(await pending).toBe(false);
    expect(f.invoke).not.toHaveBeenCalled();
    const g = fixture();
    await g.onAuthorization(packet);
    const response = deferred<unknown>();
    g.invoke.mockImplementation(async (channel) =>
      channel === channels.setPanel ? response.promise : true,
    );
    const late = g.api.setPanel(auth, true);
    await vi.waitFor(() =>
      expect(g.invoke).toHaveBeenCalledWith(channels.setPanel, { ...auth, open: true }),
    );
    g.dispose();
    response.resolve(true);
    expect(await late).toBe(false);
    f.dispose();
  });
  it('术语只转发有界引用，重复或术语正文不进入IPC', async () => {
    const f = fixture();
    await f.onAuthorization(packet);
    const refs = [{ glossaryId: 'custom-fixture', entryIndex: 0 }];
    expect(await f.api.translate({ ...input, termRefs: refs })).toEqual(reply);
    expect(f.invoke).toHaveBeenLastCalledWith(channels.translate, {
      ...input,
      leaseId: packet.leaseId,
      nonce,
      termRefs: refs,
    });
    f.invoke.mockClear();
    for (const extra of [
      { termRefs: [...refs, ...refs] },
      { termRefs: [{ ...refs[0], target: 'forged' }] },
      { terms: [{ source: 'Original', target: 'forged' }] },
    ])
      expect(await f.api.translate({ ...input, ...extra })).toEqual({ ok: false, code: 'denied' });
    expect(f.invoke).not.toHaveBeenCalled();
  });
  it('设置意图等待nonce期间撤销，不向主进程派发', async () => {
    const f = fixture();
    await f.onAuthorization(packet);
    const wait = deferred<unknown>();
    f.readNonce.mockReturnValueOnce(wait.promise);
    const pending = f.api.openOptions({ leaseId: packet.leaseId, nonce });
    await f.onAuthorization({ type: 'revoke', leaseId: packet.leaseId });
    wait.resolve(nonce);
    expect(await pending).toBe(false);
    expect(f.invoke).toHaveBeenCalledTimes(1);
  });
  it('设置意图只带冻结授权，旧授权及额外URL拒绝', async () => {
    const f = fixture();
    const auth = { leaseId: packet.leaseId, nonce };
    expect(await f.api.openOptions(auth)).toBe(false);
    await f.onAuthorization(packet);
    expect(await f.api.openOptions({ ...auth, url: 'https://evil' })).toBe(false);
    expect(await f.api.openOptions(auth)).toBe(true);
    expect(f.invoke).toHaveBeenLastCalledWith('translation-content:open-options', auth);
    await f.onAuthorization({ ...packet, leaseId: 'new-lease' });
    expect(await f.api.openOptions(auth)).toBe(false);
    f.dispose();
  });
  it('闭合文本与生命周期方法，未授权不发IPC；租约字段由闭包附加', async () => {
    const f = fixture();
    expect(Object.keys(f.api)).toEqual([
      'commitInputTarget',
      'commitSelectionService',
      'readGuide',
      'dismissGuide',
      'setPanelEntry',
      'queryPanel',
      'setPanel',
      'openOptions',
      'bindLifetime',
      'beginInput',
      'cancelInput',
      'beginHover',
      'cancelHover',
      'beginSelection',
      'cancelSelection',
      'beginSubtitle',
      'cancelSubtitle',
      'translate',
      'cancel',
    ]);
    expect(await f.api.translate(input)).toEqual({ ok: false, code: 'denied' });
    expect(f.invoke).not.toHaveBeenCalled();
    await f.onAuthorization(packet);
    expect(await f.api.translate(input)).toEqual(reply);
    expect(f.invoke.mock.calls.map((c) => c[0])).toEqual([channels.ready, channels.translate]);
    expect(f.invoke.mock.calls[1]?.[1]).toEqual({ ...input, leaseId: 'lease-1', nonce });
  });
  it('生命周期只能绑定精确当前授权，旧授权不能借同文档新租约复活', async () => {
    const f = fixture();
    const old = { leaseId: packet.leaseId, nonce };
    const revoke = vi.fn();
    expect(await f.api.bindLifetime(old, revoke)).toBeNull();
    await f.onAuthorization(packet);
    const lifetime = await f.api.bindLifetime(old, revoke);
    expect(lifetime?.isCurrent()).toBe(true);
    await f.onAuthorization({ ...packet, leaseId: 'lease-2' });
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(lifetime?.isCurrent()).toBe(false);
    expect(await f.api.bindLifetime(old, vi.fn())).toBeNull();
    const next = await f.api.bindLifetime({ leaseId: 'lease-2', nonce }, vi.fn());
    expect(next?.isCurrent()).toBe(true);
    lifetime?.release();
    expect(next?.isCurrent()).toBe(true);
    f.dispose();
    expect(next?.isCurrent()).toBe(false);
  });
  it('nonce核对期间撤销拒绝晚生命周期注册，错误实例不能取消新实例', async () => {
    const f = fixture();
    await f.onAuthorization(packet);
    const wait = deferred<unknown>();
    f.readNonce.mockReturnValueOnce(wait.promise);
    const callback = vi.fn();
    const pending = f.api.bindLifetime({ leaseId: packet.leaseId, nonce }, callback);
    await f.onAuthorization({ type: 'revoke', leaseId: packet.leaseId });
    wait.resolve(nonce);
    expect(await pending).toBeNull();
    expect(callback).not.toHaveBeenCalled();
  });
  it('生命周期有界且释放幂等，异常回调不阻断其他退役', async () => {
    const f = fixture();
    await f.onAuthorization(packet);
    const auth = { leaseId: packet.leaseId, nonce };
    const first = await f.api.bindLifetime(auth, () => {
      throw Error('不可信内容');
    });
    const callbacks = Array.from({ length: 15 }, () => vi.fn());
    for (const callback of callbacks)
      expect(await f.api.bindLifetime(auth, callback)).not.toBeNull();
    expect(await f.api.bindLifetime(auth, vi.fn())).toBeNull();
    first?.release();
    first?.release();
    const last = await f.api.bindLifetime(auth, vi.fn());
    expect(last?.isCurrent()).toBe(true);
    await f.onAuthorization({ type: 'revoke', leaseId: packet.leaseId });
    for (const callback of callbacks) expect(callback).toHaveBeenCalledTimes(1);
    expect(last?.isCurrent()).toBe(false);
    f.dispose();
    for (const callback of callbacks) expect(callback).toHaveBeenCalledTimes(1);
  });
  it('换文档使生命周期失效，任意字段与非函数不得注册', async () => {
    const f = fixture();
    await f.onAuthorization(packet);
    const auth = { leaseId: packet.leaseId, nonce };
    expect(await f.api.bindLifetime({ ...auth, url: 'https://x' }, vi.fn())).toBeNull();
    expect(await f.api.bindLifetime(auth, 'code')).toBeNull();
    const lifetime = await f.api.bindLifetime(auth, vi.fn());
    f.navigate();
    expect(lifetime?.isCurrent()).toBe(false);
    f.dispose();
  });
  it('内容不能提交nonce/lease/URL/headers/未知段落字段', async () => {
    const f = fixture();
    await f.onAuthorization(packet);
    f.invoke.mockClear();
    for (const extra of [
      { nonce },
      { leaseId: 'x' },
      { url: 'https://x' },
      { headers: {} },
      { channel: 'prepare' },
    ])
      expect(await f.api.translate({ ...input, ...extra })).toEqual({ ok: false, code: 'denied' });
    expect(
      await f.api.translate({ ...input, paragraphs: [{ ...input.paragraphs[0], url: 'x' }] }),
    ).toEqual({ ok: false, code: 'denied' });
    expect(f.invoke).not.toHaveBeenCalled();
  });
  it('子帧、旧nonce、未知授权字段均拒绝', async () => {
    for (const f of [fixture(false), fixture()]) {
      if (f.readNonce) f.readNonce.mockResolvedValue('b'.repeat(32));
      await f.onAuthorization(packet);
      expect(await f.api.translate(input)).toEqual({ ok: false, code: 'denied' });
      expect(f.invoke).not.toHaveBeenCalled();
    }
    const f = fixture();
    await f.onAuthorization({ ...packet, url: 'x' });
    expect(f.invoke).not.toHaveBeenCalled();
  });
  it('实际document改变后迟到授权不能激活', async () => {
    const f = fixture();
    const d = deferred<unknown>();
    f.readNonce.mockReturnValueOnce(d.promise);
    const pending = f.onAuthorization(packet);
    f.navigate();
    d.resolve(nonce);
    await pending;
    expect(f.invoke).not.toHaveBeenCalled();
    expect(await f.api.translate(input)).toEqual({ ok: false, code: 'denied' });
  });
  it('撤销打断尚未完成的nonce核对', async () => {
    const f = fixture();
    const d = deferred<unknown>();
    f.readNonce.mockReturnValueOnce(d.promise);
    const pending = f.onAuthorization(packet);
    await f.onAuthorization({ type: 'revoke', leaseId: 'lease-1' });
    d.resolve(nonce);
    await pending;
    expect(f.invoke).not.toHaveBeenCalled();
  });
  it('旧授权异步异常不能撤销新授权', async () => {
    const f = fixture();
    const d = deferred<unknown>();
    f.readNonce.mockReturnValueOnce(d.promise);
    const old = f.onAuthorization(packet);
    await f.onAuthorization({ ...packet, leaseId: 'lease-2' });
    d.reject(new Error('不可信错误正文'));
    await old;
    expect(await f.api.translate(input)).toEqual(reply);
    expect(f.invoke.mock.calls.at(-1)?.[1]).toMatchObject({ leaseId: 'lease-2' });
  });
  it('返回前撤销或换文档不放出晚到结果', async () => {
    const f = fixture();
    await f.onAuthorization(packet);
    const d = deferred<unknown>();
    f.invoke.mockImplementation(async (channel) =>
      channel === channels.translate ? d.promise : true,
    );
    const pending = f.api.translate(input);
    await vi.waitFor(() =>
      expect(f.invoke).toHaveBeenCalledWith(channels.translate, expect.anything()),
    );
    f.dispose();
    d.resolve(reply);
    expect(await pending).toEqual({ ok: false, code: 'denied' });
  });
  it('取消仅接收requestId且未知IPC错误不回显', async () => {
    const f = fixture();
    await f.onAuthorization(packet);
    expect(await f.api.cancel({ requestId: 'r1' })).toBe(true);
    expect(await f.api.cancel({ requestId: 'r1', nonce })).toBe(false);
    f.invoke.mockRejectedValue(new Error('KEY正文'));
    expect(await f.api.translate(input)).toEqual({ ok: false, code: 'denied' });
  });
  it('响应仅闭合文本；未知字段与改ID拒绝', async () => {
    const f = fixture();
    await f.onAuthorization(packet);
    for (const value of [
      { ...reply, key: 'secret' },
      { ok: true, translations: [{ id: 'other', text: 'x' }] },
      { ok: false, code: 'secret' },
    ]) {
      f.invoke.mockResolvedValue(value);
      expect(await f.api.translate(input)).toEqual({ ok: false, code: 'denied' });
    }
  });
  it('主进程ready返回false时不能保留临时授权', async () => {
    const f = fixture();
    f.invoke.mockResolvedValue(false);
    await f.onAuthorization(packet);
    f.invoke.mockClear();
    expect(await f.api.translate(input)).toEqual({ ok: false, code: 'denied' });
    expect(f.invoke).not.toHaveBeenCalled();
  });
});

describe('字幕private preload闭合purpose', () => {
  const start = () => ({
    operationId: 'subtitle',
    mediaId: 'media',
    trackId: 'track',
    trackRevision: 1,
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    cues: [{ id: 'p1', start: 0, end: 2, text: 'Original' }],
  });
  const grant = {
    operationId: 'subtitle',
    generation: 1,
    service: 'bing',
    targetLanguage: 'zh-CN',
  };
  it('未授权零IPC，目录复制冻结，回执严格匹配op/目标/固定服务', async () => {
    const f = fixture(),
      source = start();
    expect(await f.api.beginSubtitle(source)).toBeNull();
    expect(await f.api.cancelSubtitle({ operationId: 'subtitle' })).toBe(false);
    expect(f.invoke).not.toHaveBeenCalled();
    await f.onAuthorization(packet);
    f.invoke.mockResolvedValue(grant);
    const pending = f.api.beginSubtitle(source);
    source.cues[0].text = 'MUTATED';
    expect(await pending).toEqual(grant);
    expect(f.invoke).toHaveBeenLastCalledWith(channels.beginSubtitle, {
      leaseId: packet.leaseId,
      nonce,
      ...start(),
    });
    for (const invalid of [
      { ...grant, generation: 0 },
      { ...grant, operationId: 'other' },
      { ...grant, targetLanguage: 'ja' },
      { ...grant, service: 'official-pro' },
      { ...grant, secret: 'KEY' },
    ]) {
      f.invoke.mockResolvedValue(invalid);
      expect(await f.api.beginSubtitle(start())).toBeNull();
    }
    f.dispose();
  });
  it('字幕开始回执晚于文档导航，旧目录不能获得新授权', async () => {
    const f = fixture(),
      held = deferred<unknown>();
    await f.onAuthorization(packet);
    f.invoke.mockImplementation(async (channel) =>
      channel === channels.beginSubtitle ? held.promise : true,
    );
    const work = f.api.beginSubtitle(start());
    await vi.waitFor(() =>
      expect(f.invoke).toHaveBeenCalledWith(channels.beginSubtitle, expect.anything()),
    );
    f.navigate();
    held.resolve(grant);
    expect(await work).toBeNull();
    expect(await f.api.cancelSubtitle({ operationId: 'subtitle', generation: 1 })).toBe(false);
    f.dispose();
  });
  it('四purpose混合/额外目录/凭据/termRefs在IPC前拒绝，正确subtitleOperation保留', async () => {
    const f = fixture();
    await f.onAuthorization(packet);
    f.invoke.mockClear();
    const token = { operationId: 'subtitle', generation: 1 };
    for (const extra of [
      { inputOperation: token },
      { hoverOperation: token },
      { selectionOperation: token },
      { subtitleOperation: { ...token, generation: 0 } },
      { termRefs: [] },
      { trackId: 'forged' },
    ])
      expect(await f.api.translate({ ...input, subtitleOperation: token, ...extra })).toEqual({
        ok: false,
        code: 'denied',
      });
    expect(f.invoke).not.toHaveBeenCalled();
    f.invoke.mockResolvedValue(reply);
    expect(await f.api.translate({ ...input, subtitleOperation: token })).toEqual(reply);
    expect(f.invoke).toHaveBeenLastCalledWith(channels.translate, {
      leaseId: packet.leaseId,
      nonce,
      ...input,
      subtitleOperation: token,
    });
    f.invoke.mockResolvedValue(true);
    expect(await f.api.cancelSubtitle({ operationId: 'subtitle', generation: 1 })).toBe(true);
    expect(f.invoke).toHaveBeenLastCalledWith(channels.cancelSubtitle, {
      leaseId: packet.leaseId,
      nonce,
      operationId: 'subtitle',
      generation: 1,
    });
    f.dispose();
  });
});
