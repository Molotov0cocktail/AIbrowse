import { it, expect, vi } from 'vitest';
import { UiGlossarySession } from './ui-glossary';
import { allowsTermsTextInput } from './ui-glossary-policy';
import { glossaryHash, type GlossarySaveResult } from './glossary-store';
const base = 'aibrowse-translation-ui://client/';
function fixture() {
  let term = {
    id: 'custom-a',
    name: '原',
    author: 'self' as const,
    glossaries: [{ k: 'x' }],
    lastUserOpTime: '1',
  };
  const store = {
    list: vi.fn(() => []),
    get: vi.fn(() => term),
    save: vi.fn((): GlossarySaveResult => ({ status: 'stale', term, hash: glossaryHash(term) })),
    delete: vi.fn((_id: unknown, hash: unknown) =>
      hash === glossaryHash(term)
        ? { status: 'deleted' as const }
        : { status: 'stale' as const, term, hash: glossaryHash(term) },
    ),
  };
  return {
    session: new UiGlossarySession(store),
    store,
    change: () => {
      term = { ...term, name: '新' };
    },
  };
}
it('错误路由/gesture/未知RPC不进入store；delete仅详情且有该窗口观察', () => {
  const f = fixture();
  for (const [url, gesture] of [
    [base + 'popup.html', true],
    [base + 'options.html#terms', false],
    [base + 'options.html#services', true],
  ] as const)
    expect(() => f.session.handle(url, gesture, 'saveTermsIfCurrent', {})).toThrow();
  expect(() =>
    f.session.handle(base + 'options.html#terms/custom-a', true, 'deleteTerms', 'custom-a'),
  ).toThrow();
  expect(() => f.session.handle(base + 'options.html#terms', true, 'fetch', {})).toThrow();
  expect(f.store.save).not.toHaveBeenCalled();
  expect(f.store.delete).not.toHaveBeenCalled();
});
it('删除冻结query时hash，stale save不更新授权；显式重读后方可删除', () => {
  const f = fixture(),
    url = base + 'options.html#terms/custom-a';
  f.session.handle(url, false, 'queryTerms', 'custom-a');
  f.change();
  f.session.handle(url, true, 'saveTermsIfCurrent', {});
  expect(() => f.session.handle(url, true, 'deleteTerms', 'custom-a')).toThrow();
  expect(f.store.get).toHaveBeenCalledOnce();
  f.session.handle(url, false, 'queryTerms', 'custom-a');
  expect(f.session.handle(url, true, 'deleteTerms', 'custom-a')).toBe(true);
  expect(f.session.handle(url, true, 'notifyTermsChanged', '3')).toMatch(/^\d+$/);
  expect(() => f.session.handle(url, true, 'notifyTermsChanged', '3')).toThrow();
});
it('本机回滚null不读云，文本放行仅原术语路由且可信非密码输入', () => {
  const f = fixture();
  expect(
    f.session.handle(base + 'options.html#terms', false, 'getGlossaryRollbackState', 'custom-a'),
  ).toBeNull();
  expect(f.store.get).not.toHaveBeenCalled();
  expect(allowsTermsTextInput(base + 'options.html#terms/custom-a', 'TEXTAREA', '', true)).toBe(
    true,
  );
  for (const [route, tag, type, trusted] of [
    ['#services', 'INPUT', 'text', true],
    ['#terms', 'INPUT', 'password', true],
    ['#terms', 'INPUT', 'file', true],
    ['#terms', 'DIV', '', true],
    ['#terms', 'INPUT', 'text', false],
  ] as const)
    expect(allowsTermsTextInput(base + 'options.html' + route, tag, type, trusted)).toBe(false);
});
it('刷新通知只能消费本窗口成功写，返回宿主提交时间而非客户端时间', () => {
  const f = fixture(),
    url = base + 'options.html#terms';
  expect(() => f.session.handle(url, true, 'notifyTermsChanged', '999')).toThrow();
  const term = f.store.get();
  f.store.save.mockReturnValue({ status: 'saved', term, hash: glossaryHash(term) });
  expect(f.session.handle(url, true, 'saveTermsIfCurrent', {})).toMatchObject({ status: 'saved' });
  expect(f.session.handle(url, true, 'notifyTermsChanged', '999')).toBe('1');
  expect(f.session.handle(url, false, 'readTermsTimestamp', {})).toBe('1');
  expect(() => f.session.handle(url, true, 'notifyTermsChanged', '999')).toThrow();
  expect(() =>
    new UiGlossarySession(f.store).handle(url, true, 'notifyTermsChanged', '999'),
  ).toThrow();
});
