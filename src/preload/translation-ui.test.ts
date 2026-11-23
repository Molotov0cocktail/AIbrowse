import { it, expect, vi } from 'vitest';
vi.mock('electron', () => ({}));
import {
  createTranslationUiPreloadPort,
  translationUiKind,
  allowsSideTextInput,
} from './translation-ui';
it('只有trusted输入授予短gesture，dispose拒绝晚结果', async () => {
  let now = 0;
  const invoke = vi.fn(async () => ({ ok: true, data: true }));
  const port = createTranslationUiPreloadPort(invoke, () => now);
  port.gesture(false);
  expect(port.hasGesture()).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
  port.gesture(true);
  expect(port.hasGesture()).toBe(true);
  now = 2000;
  expect(port.hasGesture()).toBe(false);
  const p = port.command('getPageStatus', {});
  port.dispose();
  await expect(p).rejects.toThrow();
});
it('侧栏固定pathname及translate-main textarea才允许真实文字/粘贴/IME/键盘', () => {
  const url = 'aibrowse-translation-ui://client/side-panel.html';
  for (const type of [
    'beforeinput',
    'paste',
    'compositionstart',
    'compositionupdate',
    'compositionend',
    'keydown',
  ])
    expect(allowsSideTextInput(url, 'TEXTAREA', true, true, type)).toBe(true);
  for (const args of [
    [url, 'INPUT', true, true, 'paste'],
    [url, 'TEXTAREA', false, true, 'paste'],
    [url, 'TEXTAREA', true, false, 'beforeinput'],
    [url, 'TEXTAREA', true, true, 'drop'],
    ['aibrowse-translation-ui://client/options.html', 'TEXTAREA', true, true, 'paste'],
    ['https://client/side-panel.html', 'TEXTAREA', true, true, 'paste'],
  ] as const)
    expect(allowsSideTextInput(args[0], args[1], args[2], args[3], args[4])).toBe(false);
  for (const href of [
    url + '?unsafe',
    'aibrowse-translation-ui://evil/side-panel.html',
    'aibrowse-translation-ui://client/side-panel.html/extra',
  ])
    expect(translationUiKind(href)).toBeNull();
  expect(translationUiKind(url)).toBe('side-panel');
});
it('side typed方法固定封装；关闭后拒绝晚结果及后继IPC', async () => {
  const invoke = vi.fn(async () => ({ ok: true, data: true }));
  const port = createTranslationUiPreloadPort(invoke, () => 0, 'side-panel');
  const selection = {
    sourceLanguage: 'auto',
    services: ['google' as const],
    targetLanguages: ['zh-CN'],
  };
  await port.sideTextBegin(selection);
  expect(invoke).toHaveBeenLastCalledWith({ method: 'sideTextBegin', data: selection });
  await port.sideLifecycle();
  expect(invoke).toHaveBeenLastCalledWith({ method: 'sideLifecycle', data: {} });
  const pending = port.sideTextTranslate({
    generation: 1,
    requestId: 'side-1',
    service: 'google',
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    paragraphs: [{ id: 'p0', text: 'hello' }],
  });
  port.dispose();
  await expect(pending).rejects.toThrow();
  await expect(port.sideTextCancel({ generation: 1 })).rejects.toThrow();
  expect(invoke).toHaveBeenCalledTimes(3);
});
it('术语只走固定IPC封装，dispose后不继续调用宿主', async () => {
  const invoke = vi.fn(async () => ({ ok: true, data: null }));
  const port = createTranslationUiPreloadPort(invoke);
  expect(await port.glossary('queryTerms', 'custom-a')).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith({
    method: 'glossary',
    data: { name: 'queryTerms', data: 'custom-a' },
  });
  port.dispose();
  await expect(port.glossary('queryTerms', 'custom-a')).rejects.toThrow();
  expect(invoke).toHaveBeenCalledOnce();
});
