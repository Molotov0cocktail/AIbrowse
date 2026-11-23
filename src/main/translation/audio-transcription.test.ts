import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ConfigStore } from '../ai/config-store';
import { CredentialTargetGuard } from '../ai/credential-target-guard';
import { SecureCredentialStoreImpl } from '../ai/credential-store';
import {
  prepareWave,
  projectTranscription as projectCues,
  transcribeWave,
  writeTranscribedSubtitle,
  type TranscribeAudio,
} from './audio-transcription';
import type { AudioTranscriptionRequest } from '../../shared/types/translation-workspace';
import { TranslationWorkspaceService } from './translation-workspace-service';
import { projectWhisperOutput, trimLocalWhisperWave } from './local-whisper';

const output = '1\n00:00:00,250 --> 00:00:01,250\nBlue library.\n';
const segment = { start: 0.25, end: 1.25, text: ' Blue library. ', id: 2 };
const roots: string[] = [];

function projectTranscription(raw: unknown, durationSeconds: number) {
  const projected = projectCues(raw, durationSeconds);
  return projected && projected !== 'no-speech'
    ? writeTranscribedSubtitle(projected.cues)
    : projected;
}

function wave(seconds = 2, rate = 8_000, channels = 1) {
  // PCM with one private metadata chunk.
  const sampleBytes = seconds * rate * channels * 2;
  const bytes = new ArrayBuffer(56 + sampleBytes);
  const view = new DataView(bytes);
  for (const [offset, code] of [
    [0, 0x52494646],
    [8, 0x57415645],
    [12, 0x666d7420],
    [36, 0x4c495354],
    [48, 0x64617461],
  ])
    view.setUint32(offset, code);
  for (const [offset, value] of [
    [4, bytes.byteLength - 8],
    [16, 16],
    [24, rate],
    [28, rate * channels * 2],
    [40, 4],
    [52, sampleBytes],
  ])
    view.setUint32(offset, value, true);
  for (const [offset, value] of [
    [20, 1],
    [22, channels],
    [32, channels * 2],
    [34, 16],
  ])
    view.setUint16(offset, value, true);
  new Uint8Array(bytes, 44, 4).set(new TextEncoder().encode('PVT!'));
  view.setInt16(56, -1234, true);
  return bytes;
}

it('本机标准输出只接收闭合时轴，拒绝启动日志、异常时间和无效正文', () => {
  expect(projectWhisperOutput('\n[00:00:00.250 --> 00:00:01.250]  Blue library.\r\n', 2)).toEqual({
    cues: [{ startMs: 250, endMs: 1250, text: 'Blue library.' }],
  });
  expect(projectWhisperOutput('', 1)).toBe('no-speech');
  for (const line of [
    'boot noise',
    '[00:00:00.250 --> 00:00:03.250] Hello',
    '[00:00:00.250 --> 00:00:01.250] <b>bad</b>',
    '[00:00:00.250 --> 00:01:61.250] Time',
  ])
    expect(projectWhisperOutput(line, 2)).toBeNull();
});

it('本机最终字幕的轻微结束越界收紧到真实PCM末端', () => {
  expect(projectWhisperOutput('[00:00:00.000 --> 00:00:08.000] Last line.', 7.92)).toEqual({
    cues: [{ startMs: 0, endMs: 7920, text: 'Last line.' }],
  });
  expect(projectWhisperOutput('[00:00:00.000 --> 00:00:08.020] Last line.', 7.92)).toEqual({
    cues: [{ startMs: 0, endMs: 7920, text: 'Last line.' }],
  });
});

it('拒绝本机跨界过大的字幕、完全在末端外的字幕和非最后一项越界', () => {
  expect(projectWhisperOutput('[00:00:00.000 --> 00:00:08.030] Late.', 7.92)).toBeNull();
  expect(
    projectWhisperOutput('[00:00:00.000 --> 00:00:08.001] Non-native ticks.', 7.92),
  ).toBeNull();
  expect(projectWhisperOutput('[00:00:07.930 --> 00:00:08.000] Outside.', 7.92)).toBeNull();
  expect(projectWhisperOutput('[00:00:07.920 --> 00:00:08.000] Empty.', 7.92)).toBeNull();
  expect(
    projectWhisperOutput(
      '[00:00:00.000 --> 00:00:08.000] First.\n[00:00:07.300 --> 00:00:07.800] Second.',
      7.92,
    ),
  ).toBeNull();
  expect(
    projectTranscription(
      { segments: [{ start: 0, end: 8, text: 'Online result.' }], text: 'Online result.' },
      7.92,
    ),
  ).toBeNull();
});

it('连续本机音频每块最多240秒，线上保持原分块，30分钟仍可完整处理', () => {
  const bytes = wave(465.25);
  new Uint8Array(bytes, 56).fill(1);
  const local = prepareWave(bytes, true);
  expect(local?.chunks.map(({ offsetMs, durationSeconds }) => [offsetMs, durationSeconds])).toEqual(
    [
      [0, 240],
      [238_000, 227.25],
    ],
  );
  expect(prepareWave(bytes)?.chunks.map(({ durationSeconds }) => durationSeconds)).toEqual([
    300, 167.25,
  ]);
  const maximum = wave(1_800);
  const samples = new Uint8Array(maximum, 56);
  samples.fill(1);
  for (let cut = 225; cut <= 1_563; cut += 223) samples.fill(0, (cut - 2) * 16_000, cut * 16_000);
  const longest = prepareWave(maximum, true);
  expect(longest?.chunks).toHaveLength(8);
  expect(longest?.chunks.slice(0, 7).map(({ durationSeconds }) => durationSeconds)).toEqual(
    Array.from({ length: 7 }, () => 225),
  );
  const last = longest!.chunks.at(-1)!;
  expect(last.offsetMs / 1000 + last.durationSeconds).toBe(1_800);
});

it('只在本机切块时向前找到完整数字静音，保留两秒逐字节重叠', async () => {
  const bytes = wave(310);
  const original = new DataView(bytes);
  original.setInt16(56 + 237 * 16_000, -1, true);
  original.setInt16(56 + 239 * 16_000, 1, true);
  const remote = prepareWave(bytes)!.chunks;
  const local = prepareWave(bytes, true)!.chunks;
  expect(remote.map(({ offsetMs }) => offsetMs)).toEqual([0, 298_000]);
  expect(local.map(({ offsetMs, durationSeconds }) => [offsetMs, durationSeconds])).toEqual([
    [0, 237],
    [235_000, 75],
  ]);
  const [first, second] = await Promise.all(
    local.map(async (chunk) => Buffer.from(await chunk.makeBody().arrayBuffer())),
  );
  expect(first.subarray(-32_000)).toEqual(second.subarray(44, 44 + 32_000));
  expect(second.readInt16LE(44 + 2 * 16_000)).toBe(-1);
  expect(second.readInt16LE(44 + 4 * 16_000)).toBe(1);
});

it('本机裁去静音外沿后保留同一声道的最小非零采样与原时间', async () => {
  const file = wave(6, 8_000, 2);
  const samples = new DataView(file);
  samples.setInt16(56, 0, true);
  const stride = 4;
  const signalFrame = 19_000;
  const canonical = async () =>
    Buffer.from(await prepareWave(file)!.chunks[0].makeBody().arrayBuffer());
  expect(trimLocalWhisperWave(await canonical())).toBeNull();
  samples.setInt16(56 + signalFrame * stride + 2, -1, true);
  const trimmed = trimLocalWhisperWave(await canonical())!;
  expect(trimmed.offsetMs).toBe(2000);
  expect(trimmed.durationSeconds).toBe(0.625125);
  expect(trimmed.bytes.readInt16LE(44 + (signalFrame - 16_000) * stride + 2)).toBe(-1);
  expect(trimmed.bytes.readUInt32LE(40)).toBe(trimmed.bytes.length - 44);
});

it.each([1, 2])(
  '本机%d声道在足够长的低电平停顿分块，原始采样连续且只交给一块',
  async (channels) => {
    const rate = 8_000;
    const frameBytes = channels * 2;
    const source = wave(310, rate, channels);
    const samples = new Uint8Array(source, 56);
    const pcm = new DataView(source, 56);
    samples.fill(1);
    for (let frame = 237 * rate; frame < 238.125 * rate; frame++) {
      for (let channel = 0; channel < channels; channel++)
        pcm.setInt16(frame * frameBytes + channel * 2, channel === 0 ? -32 : 32, true);
    }
    const local = prepareWave(source, true)!.chunks;
    expect(local.map(({ offsetMs, durationSeconds }) => [offsetMs, durationSeconds])).toEqual([
      [0, 237.5],
      [237_500, 72.5],
    ]);
    const bodies = await Promise.all(
      local.map(async (part) => Buffer.from(await part.makeBody().arrayBuffer()).subarray(44)),
    );
    expect(Buffer.concat(bodies).equals(Buffer.from(samples))).toBe(true);
    expect(prepareWave(source)?.chunks[1].offsetMs).toBe(298_000);
    pcm.setInt16(237.625 * rate * frameBytes + (channels - 1) * 2, 33, true);
    expect(prepareWave(source, true)?.chunks[1].offsetMs).toBe(238_000);
  },
);

it('本机音频不加载在线模型或凭据，清洁字节和成功字幕复用同一路线', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const resolveModel = vi.fn(async () => null);
  const close = vi.fn(async () => undefined);
  const resolveLocalAudio = vi.fn(async () => ({
    close,
    isCurrent: () => true,
    isCredentialCurrent: () => true,
    transcribe: vi.fn<TranscribeAudio>(async (audio) => {
      const clean = Buffer.from(await audio.makeBody().arrayBuffer());
      expect(clean.includes('PVT!')).toBe(false);
      return { cues: [{ startMs: 250, endMs: 1_250, text: 'Blue library.' }] };
    }),
  }));
  const workspace = new TranslationWorkspaceService({
    resolveModel,
    resolveLocalAudio,
    saveSubtitle: async () => 'saved',
  });
  expect(
    await workspace.start(
      { id, kind: 'local-audio', sourceLanguage: 'en', bytes: wave(), path: 'forged.exe' },
      'owner',
      () => true,
    ),
  ).toEqual({ ok: false, code: 'invalid' });
  expect(resolveLocalAudio).not.toHaveBeenCalled();
  expect(
    await workspace.start(
      { id, kind: 'local-audio', sourceLanguage: 'en', bytes: wave() },
      'owner',
      () => true,
    ),
  ).toMatchObject({ ok: true, result: { text: output } });
  expect(resolveModel).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

it('确认实际PCM和时长，上传时移除元数据并保留全部采样字节', async () => {
  const source = wave();
  const [audio] = prepareWave(source)!.chunks;
  expect(audio.durationSeconds).toBe(2);
  const clean = await audio.makeBody().arrayBuffer();
  expect(clean.byteLength).toBe(32_044);
  expect(new Uint8Array(clean, 44)).toEqual(new Uint8Array(source, 56));
  expect(new TextDecoder().decode(clean)).not.toContain('PVT!');
  expect(prepareWave(clean)?.chunks[0].durationSeconds).toBe(2);

  const nonPcm = wave();
  new DataView(nonPcm).setUint16(20, 3, true);
  expect(prepareWave(nonPcm)).toBeNull();
  const misdeclared = wave();
  new DataView(misdeclared).setUint32(52, 50_000, true);
  expect(prepareWave(misdeclared)).toBeNull();
  expect(prepareWave(wave().slice(0, 58))).toBeNull();
});

it('投影片段时间和文字，拒绝无效时间或正文夹带字幕结构', () => {
  expect(projectTranscription({ text: 'Blue library.', segments: [segment] }, 2)).toEqual({
    text: output,
    cueCount: 1,
  });
  expect(projectTranscription({ text: '', segments: [] }, 2)).toBe('no-speech');
  expect(projectTranscription({ text: 'lost', segments: [] }, 2)).toBeNull();
  for (const invalid of [
    { ...segment, end: 2.01 },
    { ...segment, start: -1 },
    { ...segment, end: 0.2501 },
    { ...segment, text: 'Hello\n\n9\n00:42:00,000 --> 00:43:00,000\nExtra' },
    { ...segment, text: '<i>Hidden</i>' },
  ])
    expect(projectTranscription({ text: invalid.text, segments: [invalid] }, 2)).toBeNull();
  expect(
    projectTranscription(
      { text: 'Blue library. Blue library.', segments: [segment, { ...segment, start: 0.1 }] },
      2,
    ),
  ).toBeNull();
});

it('转写只向已授权配置发送固定的文件请求，凭据变更与重定向不会重试', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aibrowse-transcription-'));
  roots.push(root);
  const credentials = new SecureCredentialStoreImpl(root, {
    isAvailable: () => true,
    encrypt: (text) => Buffer.from(text).toString('base64'),
    decrypt: (text) => Buffer.from(text, 'base64').toString('utf8'),
  });
  const store = new ConfigStore(root, credentials);
  const config = {
    providerId: 'openai-compatible',
    baseUrl: 'https://test.invalid/v1',
    model: 'chat',
  };
  const guard = new CredentialTargetGuard({
    configStore: store,
    credentials,
    confirm: async () => true,
  });
  expect(await credentials.set(config.providerId, 'fixture-key')).toBe(true);
  expect(await guard.updateConfig(config, { isCurrent: () => true })).toBe(true);
  const snapshot = store.get(config.providerId)!;
  const [audio] = prepareWave(wave())!.chunks;
  const request = vi.fn<typeof fetch>(async (url, options) => {
    expect(url).toBe('https://test.invalid/v1/audio/transcriptions');
    expect(options?.redirect).toBe('error');
    expect(options?.method).toBe('POST');
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer fixture-key');
    expect(options?.body).toBeInstanceOf(FormData);
    const form = options?.body as FormData;
    expect([...form.keys()]).toEqual([
      'file',
      'model',
      'response_format',
      'timestamp_granularities[]',
      'language',
    ]);
    expect(form.get('model')).toBe('whisper-fixture');
    expect(form.get('language')).toBe('en');
    expect(form.get('response_format')).toBe('verbose_json');
    expect(form.get('timestamp_granularities[]')).toBe('segment');
    const file = form.get('file') as File;
    expect(file.name).toBe('audio.wav');
    expect(file.size).toBe(32_044);
    return Response.json({ text: 'Blue library.', segments: [segment] });
  });
  vi.stubGlobal('fetch', request);
  const turn = (boundConfig = snapshot, current = () => true) =>
    transcribeWave(
      boundConfig,
      credentials,
      audio,
      'whisper-fixture',
      'en',
      new AbortController().signal,
      current,
    );
  expect(await turn({ ...snapshot })).toBeNull();
  expect(await turn(snapshot, () => false)).toBeNull();
  expect(request).not.toHaveBeenCalled();
  expect(await turn()).toEqual({
    cues: [{ startMs: 250, endMs: 1_250, text: 'Blue library.' }],
  });
  request.mockResolvedValueOnce(new Response('redirect', { status: 302 }));
  expect(await turn()).toBeNull();
  request.mockResolvedValueOnce(
    new Response('x'.repeat(1024 * 1024 + 1), {
      headers: { 'content-type': 'application/json' },
    }),
  );
  expect(await turn()).toBeNull();
  expect(await credentials.set(config.providerId, 'new-fixture-key')).toBe(true);
  expect(await turn()).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
});

it('整文有遗漏即拒绝，同时允许段与段之间的空白差异', () => {
  const tail = { start: 1.4, end: 1.8, text: ' Last. ' };
  expect(
    projectTranscription({ text: 'Blue library.  Last.', segments: [segment, tail] }, 2),
  ).toMatchObject({ cueCount: 2 });
  expect(projectTranscription({ text: 'Blue library.  Last.', segments: [segment] }, 2)).toBeNull();
});

it('孤立的代理项无法无损保存为UTF-8，拒绝整次导出', () => {
  const text = 'A\uD800B';
  expect(projectTranscription({ text, segments: [{ ...segment, text }] }, 2)).toBeNull();
});

it('毫秒取整后越过实际音频末端的区间会收回，可表示区间消失则拒绝', () => {
  const text = 'End.';
  expect(
    projectTranscription({ text, segments: [{ start: 0, end: 0.000625, text }] }, 0.000625),
  ).toBeNull();
  expect(
    projectTranscription({ text, segments: [{ start: 0, end: 1.500625, text }] }, 1.500625),
  ).toMatchObject({ text: '1\n00:00:00,000 --> 00:00:01,500\nEnd.\n' });
});

it('保留 PCM 的整数毫秒末端，不受二进制浮点乘法影响', () => {
  const text = 'End.';
  const duration = 8_008 / 8_000;
  expect(
    projectTranscription({ text, segments: [{ start: 1, end: duration, text }] }, duration),
  ).toMatchObject({ text: '1\n00:00:01,000 --> 00:00:01,001\nEnd.\n' });
});

it('音频工作区拒绝目标变化和无效文件，取消后丢弃迟到结果', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const target = 'https://test.invalid/v1';
  const input: AudioTranscriptionRequest = {
    id,
    kind: 'audio',
    sourceLanguage: 'auto',
    model: 'whisper-fixture',
    expectedTarget: target,
    bytes: wave(),
  };
  let release!: () => void;
  let markStarted!: (signal: AbortSignal) => void;
  const physical = new Promise<void>((resolve) => {
    release = resolve;
  });
  const began = new Promise<AbortSignal>((resolve) => {
    markStarted = resolve;
  });
  const transcribe = vi.fn<TranscribeAudio>(async (_wave, _model, _language, signal) => {
    markStarted(signal);
    await physical;
    return { cues: [{ startMs: 250, endMs: 1_250, text: 'Blue library.' }] };
  });
  const alive = () => true;
  const resolveModel = vi.fn(async () => ({
    provider: {
      metadata: {
        id: 'fixture',
        label: '合成模型',
        streaming: true as const,
        supportsToolCalling: false,
        defaultContextLimitTokens: 8192,
      },
      stream: vi.fn(async function* () {
        yield { type: 'done' as const };
      }),
    },
    model: 'fixture',
    isCurrent: alive,
    isCredentialCurrent: alive,
    target,
    transcribe,
  }));
  const service = new TranslationWorkspaceService({
    resolveModel,
    saveSubtitle: async () => 'saved',
  });
  expect(await service.start({ ...input, bytes: new ArrayBuffer(1) }, 'owner', alive)).toEqual({
    ok: false,
    code: 'invalid-audio',
  });
  expect(resolveModel).not.toHaveBeenCalled();
  expect(
    await service.start({ ...input, expectedTarget: target + '/changed' }, 'owner', alive),
  ).toEqual({ ok: false, code: 'target-changed' });
  expect(transcribe).not.toHaveBeenCalled();
  const pending = service.start(input, 'owner', alive);
  const signal = await began;
  expect(service.cancel(id, 'owner')).toBe(true);
  expect(signal.aborted).toBe(true);
  expect(await service.start(input, 'new', alive)).toEqual({ ok: false, code: 'busy' });
  release();
  expect(await pending).toEqual({ ok: false, code: 'cancelled' });
  expect(await service.save(id, 'owner', alive)).toBe('expired');
});

const longTarget = 'https://test.invalid/v1';
const longInput: AudioTranscriptionRequest = {
  id: '00000000-0000-4000-8000-000000000002',
  kind: 'audio',
  sourceLanguage: 'auto',
  model: 'whisper-fixture',
  expectedTarget: longTarget,
  bytes: wave(301),
};

function longAudioService(transcribe: TranscribeAudio, isCredentialCurrent = () => true) {
  return new TranslationWorkspaceService({
    resolveModel: async () => ({
      provider: {
        metadata: {
          id: 'fixture',
          label: '合成模型',
          streaming: true,
          supportsToolCalling: false,
          defaultContextLimitTokens: 8192,
        },
        async *stream() {
          yield { type: 'done' };
        },
      },
      model: 'fixture',
      isCurrent: () => true,
      isCredentialCurrent,
      target: longTarget,
      transcribe,
    }),
    saveSubtitle: async () => 'saved',
  });
}

it('长音频按实际采样分两次发送且在同一绝对时轴只保留一条重复转写', async () => {
  const transcribe = vi.fn<TranscribeAudio>();
  transcribe
    .mockResolvedValueOnce({ cues: [{ startMs: 299_000, endMs: 299_800, text: 'Near cut.' }] })
    .mockResolvedValueOnce({
      cues: [
        { startMs: 1_000, endMs: 1_800, text: 'Near cut.' },
        { startMs: 2_000, endMs: 2_700, text: 'Near cut.' },
        { startMs: 2_700, endMs: 3_000, text: 'End.' },
      ],
    });
  const result = await longAudioService(transcribe).start(longInput, 'owner', () => true);
  expect(transcribe.mock.calls.map(([chunk]) => chunk.durationSeconds)).toEqual([300, 3]);
  expect(result).toEqual({
    ok: true,
    result: {
      kind: 'subtitle',
      extension: 'srt',
      cueCount: 3,
      text:
        '1\n00:04:59,000 --> 00:04:59,800\nNear cut.\n\n' +
        '2\n00:05:00,000 --> 00:05:00,700\nNear cut.\n\n' +
        '3\n00:05:00,700 --> 00:05:01,000\nEnd.\n',
    },
  });
});

it('前块返回后凭据有变更时即停止，且无可导出的部分字幕', async () => {
  let current = true;
  const transcribe = vi.fn<TranscribeAudio>(async () => {
    current = false;
    return 'no-speech';
  });
  const service = longAudioService(transcribe, () => current);
  expect(await service.start(longInput, 'owner', () => true)).toEqual({
    ok: false,
    code: 'cancelled',
  });
  expect(transcribe).toHaveBeenCalledTimes(1);
  expect(await service.save(longInput.id, 'owner', () => true)).toBe('expired');
});

it('按上传字节上限分割高采样文件，重叠及末尾逐字节复核', async () => {
  const rate = 48_000;
  const channels = 2;
  const bytes = wave(110.5, rate, channels);
  const sourceSamples = new Uint8Array(bytes, 56);
  for (let i = 0; i < sourceSamples.length; i++) sourceSamples[i] = (i ^ (i >>> 12)) & 255;
  const plan = prepareWave(bytes);
  expect(plan?.chunks.map(({ offsetMs, durationSeconds }) => [offsetMs, durationSeconds])).toEqual([
    [0, 109],
    [107_000, 3.5],
  ]);
  for (const part of plan!.chunks) {
    const payload = await part.makeBody().arrayBuffer();
    const start = (part.offsetMs / 1000) * rate * channels * 2;
    const end = start + part.durationSeconds * rate * channels * 2;
    expect(payload.byteLength).toBeLessThanOrEqual(20 * 1024 * 1024);
    expect(Buffer.from(payload, 44).equals(Buffer.from(sourceSamples.subarray(start, end)))).toBe(
      true,
    );
  }
  expect(prepareWave(wave(1_800))?.chunks).toHaveLength(7);
  expect(prepareWave(wave(1_800.001))).toBeNull();
});

it('冲突的两片转写明确失败，不保存部分字幕', async () => {
  const transcribe = vi.fn<TranscribeAudio>();
  transcribe
    .mockResolvedValueOnce({ cues: [{ startMs: 299_000, endMs: 299_800, text: 'First.' }] })
    .mockResolvedValueOnce({ cues: [{ startMs: 1_000, endMs: 1_800, text: 'Different.' }] });
  const service = longAudioService(transcribe);
  expect(await service.start(longInput, 'owner', () => true)).toEqual({
    ok: false,
    code: 'audio-boundary',
  });
  expect(await service.save(longInput.id, 'owner', () => true)).toBe('expired');
});

it('同文重叠只采用完整包含原区间的片段，错开的部分区间不截短', async () => {
  const transcribe = vi.fn<TranscribeAudio>();
  const service = longAudioService(transcribe);
  transcribe
    .mockResolvedValueOnce({ cues: [{ startMs: 299_000, endMs: 299_800, text: 'Sentence.' }] })
    .mockResolvedValueOnce({ cues: [{ startMs: 700, endMs: 1_900, text: 'Sentence.' }] });
  expect(await service.start(longInput, 'owner', () => true)).toMatchObject({
    ok: true,
    result: { text: '1\n00:04:58,700 --> 00:04:59,900\nSentence.\n' },
  });
  transcribe
    .mockResolvedValueOnce({ cues: [{ startMs: 298_000, endMs: 300_000, text: 'Sentence.' }] })
    .mockResolvedValueOnce({ cues: [{ startMs: 1_000, endMs: 3_000, text: 'Sentence.' }] });
  expect(await service.start(longInput, 'owner', () => true)).toEqual({
    ok: false,
    code: 'audio-boundary',
  });
});

it('只在所有片段均静音时报告无语音，首片失败后零后续请求', async () => {
  const transcribe = vi.fn<TranscribeAudio>().mockResolvedValue('no-speech');
  const service = longAudioService(transcribe);
  expect(await service.start(longInput, 'owner', () => true)).toEqual({
    ok: false,
    code: 'no-speech',
  });
  expect(transcribe).toHaveBeenCalledTimes(2);
  transcribe.mockClear().mockResolvedValueOnce(null);
  expect(await service.start(longInput, 'owner', () => true)).toEqual({
    ok: false,
    code: 'service',
  });
  expect(transcribe).toHaveBeenCalledTimes(1);
});
