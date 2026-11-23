import { expect, it, vi } from 'vitest';
vi.mock('electron', () => ({}));
import { TranslationUiAuthority, type UiWindowRecord } from '../../src/main/translation/ui-host';
import { translationUiResourceName } from '../../src/main/translation/ui-assets';
import { TRANSLATION_UI_LOCAL_IMAGES } from '../../src/main/translation/ui-local-image-catalog';

const names = Object.keys(TRANSLATION_UI_LOCAL_IMAGES);
it('两个图片只准精确资源URL，所有别名/编码/凭据/附加值拒绝', () => {
  for (const name of names) {
    const uri = 'aibrowse-translation-ui://client/' + name;
    expect(translationUiResourceName(uri)).toBe(name);
    for (const other of [
      uri + '#subtitle',
      uri + '?x=1',
      uri + '/',
      uri + '\0',
      uri.replace('client/', 'client:80/'),
      uri.replace('client/', 'user@client/'),
      uri.replace('/local-images/', '/x/../local-images/'),
      uri.replace('/local-images/', '/%6cocal-images/'),
      uri.replace('client', 'CLIENT'),
      uri.replace('aibrowse-', 'AIBROWSE-'),
      uri.replace('://', ' ://'),
      uri.replace('/local-images/', '\\local-images\\'),
    ])
      expect(translationUiResourceName(other)).toBeNull();
  }
  expect(
    translationUiResourceName('aibrowse-translation-ui://client/local-images/anything.png'),
  ).toBeNull();
  expect(translationUiResourceName('aibrowse-translation-ui://client/options.html#subtitle')).toBe(
    'options.html',
  );
});

it('实际UI authority不把新增图片资源升级为主frame，设置HTML仍保留原读/保存门', async () => {
  const frame = { url: 'aibrowse-translation-ui://client/options.html#subtitle' },
    wc = { id: 51, mainFrame: frame };
  const abort = new AbortController(),
    store = { read: vi.fn(() => ({ revision: 0 })), save: vi.fn(() => ({ revision: 1 })) },
    command = vi.fn(async () => true);
  const binding = {
    signal: abort.signal,
    isCurrent: () => true,
    identity: { tabId: 'fixed' },
    webContents: { id: 2, getURL: () => 'https://fixture.invalid/', getTitle: () => 'fixture' },
  };
  const authority = new TranslationUiAuthority(
    store as unknown as ConstructorParameters<typeof TranslationUiAuthority>[0],
  );
  authority.add({
    webContents: wc,
    binding,
    command,
    kind: 'options',
    gestureUntil: -1,
  } as unknown as UiWindowRecord);
  const event = { sender: wc, senderFrame: frame } as Parameters<typeof authority.handle>[0];
  const call = (method: string, data: unknown = {}) => authority.handle(event, { method, data });
  await expect(call('read')).resolves.toMatchObject({ target: { id: 2 } });
  await expect(call('save', { revision: 0, values: {} })).rejects.toThrow();
  await call('gesture');
  await expect(call('save', { revision: 0, values: {} })).resolves.toEqual({ revision: 1 });
  for (const name of names) {
    frame.url = 'aibrowse-translation-ui://client/' + name;
    for (const method of ['read', 'gesture', 'save', 'command', 'byokState', 'byokOpen'])
      await expect(call(method)).rejects.toThrow();
  }
  expect(store.read).toHaveBeenCalledTimes(1);
  expect(store.save).toHaveBeenCalledTimes(1);
  expect(command).not.toHaveBeenCalled();
});
