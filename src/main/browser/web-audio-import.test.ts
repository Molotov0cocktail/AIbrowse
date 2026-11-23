import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import type { UserDocumentBinding } from '../translation/document-leases';
import { WebAudioImport } from './web-audio-import';

const address = 'https://fixture.example.com/lecture';
const wav = 'https://fixture.example.com/sample.wav';
const id = '10000000-0000-4000-8000-000000000000';
const wave = () => {
  const value = Buffer.alloc(16_044);
  value.write('RIFF\0\0\0\0WAVEfmt ');
  value.writeUInt32LE(16_036, 4);
  value.writeUInt32LE(16, 16);
  value.writeUInt16LE(1, 20);
  value.writeUInt16LE(1, 22);
  value.writeUInt32LE(8_000, 24);
  value.writeUInt32LE(16_000, 28);
  value.writeUInt16LE(2, 32);
  value.writeUInt16LE(16, 34);
  value.write('data', 36);
  value.writeUInt32LE(16_000, 40);
  return Uint8Array.from(value).buffer;
};

function fixture() {
  const document = new AbortController();
  const execute = vi.fn<(_world: number, items: readonly { code: string }[]) => Promise<unknown>>();
  const contents = Object.assign(new EventEmitter(), { executeJavaScriptInIsolatedWorld: execute });
  const release = vi.fn(() => document.abort());
  const binding = {
    identity: { tabId: 'tab' },
    mainFrame: { url: address },
    webContents: contents,
    signal: document.signal,
    isCurrent: () => !document.signal.aborted,
    release,
  } as unknown as UserDocumentBinding;
  const load = vi
    .fn<(_url: URL, _signal: AbortSignal, _current: () => boolean) => Promise<ArrayBuffer | null>>()
    .mockResolvedValue(wave());
  const importer = new WebAudioImport((tab) => (tab === 'tab' ? binding : null), load);
  const read = () => importer.read(id, 'tab', 'owner', () => true);
  const player = {
    readyState: 4,
    duration: 1,
    currentSrc: wav,
    mediaKeys: null,
    isConnected: true,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      right: 128,
      bottom: 50,
      width: 128,
      height: 50,
    }),
    checkVisibility: vi.fn(() => true),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const page = {
    location: new URL(address),
    WeakRef,
    setTimeout,
    clearTimeout,
    document: { querySelectorAll: () => [player] },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    innerWidth: 640,
    innerHeight: 480,
    HTMLMediaElement: { HAVE_METADATA: 1 },
  };
  execute.mockImplementation(async (world, [script]) => {
    expect(world).toBe(1005);
    return runInNewContext(script.code, page) as unknown;
  });
  return { importer, execute, contents, read, release, page, player, load, binding };
}

it('仅主进程执行一次同源读取，并在交付前用同一播放器验证地址、时长和字节', async () => {
  const { read, load, execute, player, release } = fixture();
  expect(await read()).toEqual({ ok: true, bytes: wave() });
  expect(load).toHaveBeenCalledExactlyOnceWith(
    new URL(wav),
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(execute).toHaveBeenCalledTimes(2);
  expect(player.removeEventListener).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
});

it.each([
  'https://other.example.com/sample.wav',
  wav + '?secret=1',
  wav + '?',
  'blob:https://fixture.example.com/x',
  'https://fixture.example.com/stream.m3u8',
  'https://fixture.example.com:8450/sample.wav',
])('不从不支持的播放器源发网络请求：%s', async (source) => {
  const { read, player, load } = fixture();
  player.currentSrc = source;
  expect(await read()).toEqual({ ok: false, code: 'unavailable' });
  expect(load).not.toHaveBeenCalled();
});

it('拒绝因祖先透明而隐藏的播放器，完全不读取', async () => {
  const { read, player, load } = fixture();
  player.checkVisibility.mockReturnValue(false);
  expect(await read()).toEqual({ ok: false, code: 'unavailable' });
  expect(player.checkVisibility).toHaveBeenCalledWith({
    opacityProperty: true,
    visibilityProperty: true,
    contentVisibilityAuto: true,
  });
  expect(load).not.toHaveBeenCalled();
});

it.each(['changed', 'duration', 'body'] as const)('拒绝不匹配的音轨：%s', async (mismatch) => {
  const { read, player, load } = fixture();
  load.mockImplementation(async () => {
    if (mismatch === 'duration') return wave().slice(0, 48);
    if (mismatch === 'changed') player.currentSrc = wav.replace('sample', 'other');
    return mismatch === 'body' ? new ArrayBuffer(500) : wave();
  });
  if (mismatch === 'duration') player.duration = 1.5;
  expect(await read()).toEqual({ ok: false, code: 'unavailable' });
});

it('网页请求尚未结算就导航时中止读取、保留唯一槽并拒绝迟到结果', async () => {
  const { load, contents, read, importer, release, execute } = fixture();
  let complete!: (value: ArrayBuffer) => void;
  load.mockReturnValueOnce(
    new Promise((resolve) => {
      complete = resolve;
    }),
  );
  const pending = read();
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
  expect(importer.cancel(id, 'other-owner')).toBe(false);
  contents.emit('did-navigate-in-page', {}, address + '#moved', true);
  expect(await pending).toEqual({ ok: false, code: 'expired' });
  expect(load.mock.calls[0][1].aborted).toBe(true);
  expect(await read()).toEqual({ ok: false, code: 'busy' });
  expect(execute).toHaveBeenCalledTimes(1);
  complete(wave());
  await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
  expect(contents.listenerCount('did-navigate-in-page')).toBe(0);
});
