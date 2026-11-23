import { expect, it, vi } from 'vitest';
import { uiRejectionLabel, uiStorageRejectionLabel } from './ui-rejection-label';

it('RPC类别只匹配固定字符串，未知输入不转换、不回显', () => {
  const stringify = vi.fn(() => 'popupEventReport');
  for (const value of [
    undefined,
    null,
    1,
    Symbol('private'),
    { toString: stringify },
    'https://private.invalid/?token=secret',
    'popupEventReport:secret',
  ]) {
    expect(uiRejectionLabel('content', value)).toBe('content:unknown');
    expect(uiRejectionLabel('send', value)).toBe('send:unknown');
  }
  expect(stringify).not.toHaveBeenCalled();
  expect(uiRejectionLabel('content', 'popupEventReport')).toBe('content:popupEventReport');
  expect(uiRejectionLabel('send', 'reportOptionsPageView')).toBe('send:reportOptionsPageView');
  expect(uiRejectionLabel('send', 'setBadge')).toBe('send:setBadge');
});

it('存储诊断只检查单一固定own-key，不读值、访问器或继承字段', () => {
  const get = vi.fn(() => 'private');
  const key = 'immersiveTranslateCacheKey_popup_trial_pro_show_count';
  const input = Object.defineProperty({}, key, { enumerable: true, get });
  expect(uiStorageRejectionLabel('set', input)).toBe('storage.set:popup-trial-count');
  expect(get).not.toHaveBeenCalled();
  for (const value of [
    Object.create({ [key]: true }),
    { [key]: 1, other: 2 },
    ['private'],
    null,
    { toString: get },
    { __proto__: null, constructor: 'private' },
  ])
    expect(uiStorageRejectionLabel('set', value)).toBe('storage.set:unknown');
  expect(uiStorageRejectionLabel('remove', key)).toBe('storage.remove:popup-trial-count');
  expect(uiStorageRejectionLabel('remove', [key])).toBe('storage.remove:unknown');
  expect(uiStorageRejectionLabel('clear', key)).toBe('storage.clear:unknown');
});

it('敌手自定义检查异常也不泄露字符串或改变拒绝类别', () => {
  const input = new Proxy(
    {},
    {
      ownKeys() {
        throw Error('private-sentinel');
      },
    },
  );
  expect(uiStorageRejectionLabel('set', input)).toBe('storage.set:unknown');
});
