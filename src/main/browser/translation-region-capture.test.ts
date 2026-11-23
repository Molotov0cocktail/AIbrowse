import { EventEmitter } from 'node:events';
import type { NativeImage } from 'electron';
import { expect, it, vi } from 'vitest';
import type { UserDocumentBinding } from '../translation/document-leases';
import { groupRecognizedBubble } from '../../shared/types/translation-region';
import { TranslationRegionCapture } from './translation-region-capture';

const id = '10000000-0000-4000-8000-000000000000';
const tabId = '20000000-0000-4000-8000-000000000000';
const open = () => true;

it('把同次识别的有序文字合成一个气泡并保留所有识别框的外界', () => {
  const first = { x: 8, y: 5, width: 35, height: 18, source: 'NO!', confidence: 'clear' as const };
  const second = {
    x: 4,
    y: 20,
    width: 50,
    height: 18,
    source: 'Do not touch.',
    confidence: 'uncertain' as const,
  };
  expect(groupRecognizedBubble([first, second])).toEqual({
    x: 4,
    y: 5,
    width: 50,
    height: 33,
    source: 'NO! Do not touch.',
    confidence: 'uncertain',
  });
  expect(groupRecognizedBubble([{ ...first, source: 'x'.repeat(2049) }])).toBeNull();
  const split = [
    { ...first, source: "Don'" },
    { ...first, x: 42, source: "'t" },
  ];
  expect(groupRecognizedBubble(split)?.source).toBe("Don't");
  expect(groupRecognizedBubble([split[0], { ...split[1], y: 40 }])?.source).toBe("Don' 't");
});

function image(width: number, height: number, scaleFactor = 1) {
  const png = Buffer.alloc(24);
  png.writeBigUInt64BE(0x89504e470d0a1a0an);
  png.write('IHDR', 12);
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  return {
    isEmpty: () => false,
    getScaleFactors: () => [scaleFactor],
    getSize: () => ({ width, height }),
    toPNG: vi.fn(() => png),
    toBitmap: vi.fn(() => Buffer.alloc(4 * width * height, 255)),
    crop: vi.fn((rect: Electron.Rectangle) => image(rect.width, rect.height)),
  };
}

function fixture(
  resolveVision?: ConstructorParameters<typeof TranslationRegionCapture>[2],
  recognizeLocal?: ConstructorParameters<typeof TranslationRegionCapture>[3],
) {
  const controller = new AbortController();
  const capturePage = vi.fn<() => Promise<ReturnType<typeof image>>>();
  const contents = Object.assign(new EventEmitter(), {
    capturePage,
    backgroundThrottling: true,
    isDestroyed: () => false,
  });
  const release = vi.fn(() => controller.abort());
  const document = {
    signal: controller.signal,
    identity: { tabId },
    webContents: contents,
    isCurrent: () => !controller.signal.aborted,
    release,
  } as unknown as UserDocumentBinding;
  const target = (selected: string) =>
    selected === tabId ? { document, size: { width: 320, height: 240 }, isVisible: open } : null;
  const raster = image(400, 300);
  const decode = vi.fn(() => raster as unknown as NativeImage);
  const service = new TranslationRegionCapture(target, decode, resolveVision, recognizeLocal);
  return { service, contents, capturePage, release, raster, decode };
}

it('本机识别只取当前裁片，识别文字发送使用绑定原文并完全不调用图像服务', async () => {
  const row = {
    x: 20,
    y: 30,
    width: 100,
    height: 60,
    source: '原文',
    confidence: 'clear' as const,
  };
  const translated = { ...row, target: '译文' };
  const remoteImage = vi.fn(async () => []);
  const remoteText = vi.fn(async () => [translated]);
  const recognizeLocal = vi.fn(async () => [row]);
  const target = {
    target: 'https://fixture.test',
    model: 'text-model',
    isCurrent: open,
    translate: remoteImage,
    translateText: remoteText,
  };
  const { service, capturePage } = fixture(() => target, recognizeLocal);
  capturePage.mockResolvedValue(image(400, 300));
  const crop = () =>
    service.crop({ id, rect: { x: 11, y: 10, width: 20, height: 40 } }, 'ui', open);
  expect(await service.start(id, tabId, 'ui', open)).toMatchObject({ ok: true });
  const selected = crop();
  if (!selected.ok) throw new Error('测试裁片未准备');
  const ref = { id, selectionId: selected.image.selectionId };
  const request = {
    ...ref,
    expectedTarget: target.target,
    expectedModel: target.model,
    targetLanguage: 'zh-CN',
  };
  expect(await service.translate(request, 'ui', open, 'text')).toMatchObject({ ok: false });
  expect(await service.recognize(ref, 'different-owner', open)).toMatchObject({
    ok: false,
    code: 'expired',
  });
  expect(await service.recognize(ref, 'ui', open)).toEqual({ ok: true, boxes: [row] });
  const expected = Buffer.from(selected.image.png.split(',')[1], 'base64');
  expect(recognizeLocal).toHaveBeenCalledExactlyOnceWith(
    expected,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(await service.translate(request, 'ui', open, 'text')).toEqual({
    ok: true,
    boxes: [translated],
  });
  expect(remoteText).toHaveBeenCalledExactlyOnceWith(
    [row],
    'zh-CN',
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(remoteImage).not.toHaveBeenCalled();
  expect(await service.translate(request, 'ui', open, 'text')).toMatchObject({
    ok: false,
    code: 'expired',
  });
  service.clear();
});

const leftColumn = {
  x: 456,
  y: 124,
  width: 71,
  height: 324,
  source: '資料を保管',
  confidence: 'clear' as const,
};
const rightColumn = {
  x: 725,
  y: 121,
  width: 73,
  height: 460,
  source: '午前九時に集合',
  confidence: 'clear' as const,
};

it.skipIf(process.platform !== 'win32')(
  '圈选本机识别收紧同一裁片的小字框并保留文字，以及原裁片发送边界',
  async () => {
    const row = {
      x: 100,
      y: 100,
      width: 500,
      height: 320,
      source: 'Small type',
      confidence: 'clear' as const,
    };
    const local = vi.fn(async () => [row]);
    const { service, capturePage, decode } = fixture(undefined, local);
    capturePage.mockResolvedValue(image(400, 300));
    expect(await service.start(id, tabId, 'ui', open)).toMatchObject({ ok: true });
    const crop = service.crop({ id, rect: { x: 80, y: 50, width: 200, height: 100 } }, 'ui', open);
    if (!crop.ok) throw new Error('测试裁片未准备');
    const pixels = image(100, 32);
    const bitmap = Buffer.alloc(4 * 100 * 32, 255);
    for (let y = 8; y < 25; y++)
      for (let x = 8; x < 92; x++) bitmap.writeUInt32LE(0xff000000, 4 * (y * 100 + x));
    pixels.toBitmap.mockReturnValue(bitmap);
    const decoded = image(200, 100);
    decoded.crop.mockReturnValue(pixels);
    decode.mockReturnValueOnce(decoded as unknown as NativeImage);
    expect(
      await service.recognize({ id, selectionId: crop.image.selectionId }, 'ui', open),
    ).toEqual({
      ok: true,
      boxes: [{ ...row, x: 130, y: 160, width: 440, height: 210 }],
    });
    expect(decoded.crop).toHaveBeenCalledExactlyOnceWith({ x: 20, y: 10, width: 100, height: 32 });
    expect(local).toHaveBeenCalledExactlyOnceWith(
      Buffer.from(crop.image.png.split(',')[1], 'base64'),
      expect.any(AbortSignal),
      expect.any(Function),
    );
    service.clear();
  },
);

it('可判定的日文纵列从右向左预览，确认时发送同一顺序且图像留在本机', async () => {
  const raw = Object.freeze([leftColumn, rightColumn]);
  const remoteText = vi.fn(async () => []);
  const remoteImage = vi.fn(async () => []);
  const target = {
    target: 'https://fixture.test',
    model: 'text-model',
    isCurrent: open,
    translate: remoteImage,
    translateText: remoteText,
  };
  const { service, capturePage } = fixture(
    () => target,
    async () => raw,
  );
  capturePage.mockResolvedValue(image(400, 300));
  expect(await service.start(id, tabId, 'ui', open)).toMatchObject({ ok: true });
  const selected = service.crop({ id, rect: { x: 0, y: 0, width: 220, height: 250 } }, 'ui', open);
  if (!selected.ok) throw new Error('测试裁片未准备');
  const ref = { id, selectionId: selected.image.selectionId };
  const ordered = [rightColumn, leftColumn];
  expect(await service.recognize(ref, 'ui', open)).toEqual({ ok: true, boxes: ordered });
  expect(remoteText).not.toHaveBeenCalled();
  expect(
    await service.translate(
      {
        ...ref,
        expectedTarget: target.target,
        expectedModel: target.model,
        targetLanguage: 'zh-CN',
      },
      'ui',
      open,
      'text',
    ),
  ).toEqual({ ok: true, boxes: [] });
  expect(remoteText).toHaveBeenCalledExactlyOnceWith(
    ordered,
    'zh-CN',
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(remoteImage).not.toHaveBeenCalled();
  expect(raw).toEqual([leftColumn, rightColumn]);
  service.clear();
});

it.each([
  ['混合文字', { ...rightColumn, source: '午前9時' }, 250],
  ['低置信', { ...rightColumn, confidence: 'uncertain' as const }, 250],
  ['横向重叠', { ...rightColumn, x: 486 }, 250],
  ['纵向错位', { ...rightColumn, y: 520 }, 250],
  ['实际像素为横框', rightColumn, 25],
] as const)('保留%s的识别原序', async (_case, candidate, height) => {
  const raw = [leftColumn, candidate];
  const { service, capturePage } = fixture(undefined, async () => raw);
  capturePage.mockResolvedValue(image(400, 300));
  expect(await service.start(id, tabId, 'ui', open)).toMatchObject({ ok: true });
  const selected = service.crop({ id, rect: { x: 0, y: 0, width: 310, height } }, 'ui', open);
  if (!selected.ok) throw new Error('测试裁片未准备');
  expect(
    await service.recognize({ id, selectionId: selected.image.selectionId }, 'ui', open),
  ).toEqual({ ok: true, boxes: raw });
  service.clear();
});

it('用设备像素编码原图，裁片只来自同一预览且必须位于其内', async () => {
  const { service, contents, capturePage, raster } = fixture();
  const actual = image(400, 300, 1.25);
  capturePage.mockResolvedValue(actual);
  expect(await service.start(id, tabId, 'ui', open)).toMatchObject({
    ok: true,
    image: { width: 400, height: 300 },
  });
  expect(actual.toPNG).toHaveBeenCalledWith({ scaleFactor: 1.25 });
  const rect = { x: 11, y: 25, width: 47, height: 50 };
  expect(service.crop({ id, rect: { ...rect, x: 354 } }, 'ui', open)).toEqual({
    ok: false,
    code: 'invalid-region',
  });
  expect(service.crop({ id, rect }, 'other', open)).toEqual({ ok: false, code: 'expired' });
  expect(raster.crop).not.toHaveBeenCalled();
  expect(service.crop({ id, rect }, 'ui', open)).toMatchObject({
    ok: true,
    image: { width: 47, height: 50 },
  });
  expect(raster.crop).toHaveBeenCalledExactlyOnceWith(rect);
  contents.emit('did-navigate-in-page', {}, 'fixture', true);
  expect(service.valid(id, 'ui', open)).toBe(false);
  expect(service.crop({ id, rect }, 'ui', open)).toEqual({ ok: false, code: 'expired' });
});

it('切标签撤销截屏，晚到的NativeImage不编码、不再转交', async () => {
  const { service, capturePage, release } = fixture();
  let settle!: (result: ReturnType<typeof image>) => void;
  capturePage.mockImplementation(
    () =>
      new Promise((resolve) => {
        settle = resolve;
      }),
  );
  const result = service.start(id, tabId, 'ui', open);
  await Promise.resolve();
  service.updateActiveTab('elsewhere');
  expect(await result).toEqual({ ok: false, code: 'expired' });
  expect(await service.start(id, tabId, 'ui', open)).toEqual({ ok: false, code: 'busy' });
  const actual = image(400, 300, 1.25);
  settle(actual);
  await Promise.resolve();
  expect(actual.toPNG).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it('只对尚未绘制的合成面有界补采，不在失效后补采', async () => {
  const healthy = fixture();
  healthy.capturePage
    .mockRejectedValueOnce(Error('Current display surface not available for capture'))
    .mockImplementationOnce(async () => {
      expect(healthy.contents.backgroundThrottling).toBe(false);
      return image(400, 300);
    });
  expect(await healthy.service.start(id, tabId, 'ui', open)).toMatchObject({ ok: true });
  expect(healthy.capturePage).toHaveBeenCalledTimes(2);
  expect(healthy.contents.backgroundThrottling).toBe(true);
  healthy.service.clear();

  const closed = fixture();
  closed.capturePage.mockRejectedValue(Error('Current display surface not available for capture'));
  const start = closed.service.start(id, tabId, 'ui', open);
  await Promise.resolve();
  closed.service.cancel(id, 'ui');
  expect(await start).toEqual({ ok: false, code: 'expired' });
  expect(closed.capturePage).toHaveBeenCalledTimes(1);

  const reject = fixture();
  reject.capturePage.mockRejectedValue(Error('Frame Gone'));
  expect(await reject.service.start(id, tabId, 'ui', open)).toEqual({
    ok: false,
    code: 'unavailable',
  });
  expect(reject.capturePage).toHaveBeenCalledTimes(1);
});

it('补采挂起时撤销会立即恢复节流设置，原生请求结算前仍保留物理槽', async () => {
  const { service, contents, capturePage } = fixture();
  let enter!: () => void;
  let settle!: (result: ReturnType<typeof image>) => void;
  const started = new Promise<void>((resolve) => {
    enter = resolve;
  });
  capturePage
    .mockRejectedValueOnce(Error('Current display surface not available for capture'))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
          enter();
        }),
    );
  const task = service.start(id, tabId, 'ui', open);
  await started;
  expect(contents.backgroundThrottling).toBe(false);
  expect(service.cancel(id, 'ui')).toBe(true);
  expect(contents.backgroundThrottling).toBe(true);
  expect(await task).toEqual({ ok: false, code: 'expired' });
  expect(await service.start(id, tabId, 'ui', open)).toEqual({ ok: false, code: 'busy' });
  const raw = image(400, 300);
  settle(raw);
  await Promise.resolve();
  expect(raw.toPNG).not.toHaveBeenCalled();
});

it('确认前无提交，确认只消费精确裁片一次；换目标和重新选择拒绝旧票据', async () => {
  const target = 'https://vision.invalid/v1';
  const send = vi.fn(async (png: Buffer) => {
    expect(png.readUInt32BE(16)).toBe(30);
    expect(png.readUInt32BE(20)).toBe(40);
    return [];
  });
  const { service, capturePage } = fixture(() => ({
    target,
    model: 'fixture',
    isCurrent: open,
    translate: send,
  }));
  capturePage.mockResolvedValue(image(400, 300));
  await service.start(id, tabId, 'ui', open);
  const crop = service.crop({ id, rect: { x: 10, y: 50, width: 30, height: 40 } }, 'ui', open);
  if (!crop.ok) throw Error('夹具未裁切');
  const intent = {
    id,
    selectionId: crop.image.selectionId,
    expectedTarget: target,
    expectedModel: 'fixture',
    targetLanguage: 'en',
  };
  expect(send).not.toHaveBeenCalled();
  expect(
    await service.translate({ ...intent, expectedTarget: target + '/changed' }, 'ui', open),
  ).toEqual({ ok: false, code: 'target-changed' });
  expect(await service.translate({ ...intent, expectedModel: 'other' }, 'ui', open)).toEqual({
    ok: false,
    code: 'target-changed',
  });
  expect(await service.translate(intent, 'other', open)).toEqual({ ok: false, code: 'expired' });
  expect(send).not.toHaveBeenCalled();
  expect(await service.translate(intent, 'ui', open)).toEqual({ ok: true, boxes: [] });
  expect(await service.translate(intent, 'ui', open)).toEqual({ ok: false, code: 'expired' });
  expect(send).toHaveBeenCalledOnce();
  const later = service.crop({ id, rect: { x: 10, y: 50, width: 30, height: 40 } }, 'ui', open);
  if (!later.ok) throw Error('新夹具未裁切');
  expect(service.discard(id, 'ui', open)).toBe(true);
  expect(
    await service.translate({ ...intent, selectionId: later.image.selectionId }, 'ui', open),
  ).toEqual({ ok: false, code: 'expired' });
  expect(send).toHaveBeenCalledOnce();
  service.clear();
});

it('重新圈选中止已确认请求并保留物理槽，旧答复不可关联新裁片', async () => {
  let end!: () => void;
  let actualSignal!: AbortSignal;
  const send = vi.fn(async (_png: Buffer, _language: string, signal: AbortSignal) => {
    actualSignal = signal;
    await new Promise<void>((resolve) => {
      end = resolve;
    });
    return [];
  });
  const target = 'https://vision.invalid/v1';
  const { service, capturePage } = fixture(() => ({
    target,
    model: 'fixture',
    isCurrent: open,
    translate: send,
  }));
  capturePage.mockResolvedValue(image(400, 300));
  await service.start(id, tabId, 'ui', open);
  const intent = () => {
    const crop = service.crop({ id, rect: { x: 10, y: 50, width: 30, height: 40 } }, 'ui', open);
    if (!crop.ok) throw Error('夹具未裁切');
    return {
      id,
      selectionId: crop.image.selectionId,
      expectedTarget: target,
      expectedModel: 'fixture',
      targetLanguage: 'en',
    };
  };
  const first = service.translate(intent(), 'ui', open);
  const next = intent();
  expect(actualSignal.aborted).toBe(true);
  expect(await service.translate(next, 'ui', open)).toEqual({ ok: false, code: 'busy' });
  end();
  expect(await first).toEqual({ ok: false, code: 'expired' });
  send.mockResolvedValueOnce([]);
  expect(await service.translate(next, 'ui', open)).toEqual({ ok: true, boxes: [] });
  expect(send).toHaveBeenCalledTimes(2);
  service.clear();
});
