import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { NativeImage, Size } from 'electron';
import type { UserDocumentBinding } from '../translation/document-leases';
import { comicSourceScript, comicSourceWorldId } from './comic-site-source';
import { qualifiedComicChapter } from '../../shared/translation-comic-site';
import { refineSmallTextBounds } from './local-ocr-text-bounds';
import {
  translationRegionLimits as limits,
  groupRecognizedBubble,
  type RegionCropRequest,
  type RegionCropReply,
  type RegionTranslateRequest,
  type RegionTextTranslateRequest,
  type RegionTranslateReply,
  type RegionImage,
  type RegionImageReply,
  type VisualTranslationBox,
  type VisualOcrBox,
  type RegionOcrReply,
  type RegionSelectionReference,
} from '../../shared/types/translation-region';

export interface RegionCaptureTarget {
  document: UserDocumentBinding;
  size: Size;
  isVisible(): boolean;
}

interface CaptureSession {
  id: string;
  owner: string;
  target: RegionCaptureTarget;
  mode: 'viewport' | 'comic';
  image?: { raster: NativeImage; width: number; height: number };
  selected?: {
    id: string;
    png?: Buffer;
    recognized?: readonly VisualOcrBox[];
    controller: AbortController;
  };
  dispose(): void;
}

interface VisionTarget {
  target: string;
  model: string;
  isCurrent(): boolean;
  translate(
    png: Buffer,
    targetLanguage: string,
    signal: AbortSignal,
    isCurrent: () => boolean,
  ): Promise<readonly VisualTranslationBox[] | null>;
  translateText?(
    boxes: readonly VisualOcrBox[],
    targetLanguage: string,
    signal: AbortSignal,
    isCurrent: () => boolean,
  ): Promise<readonly VisualTranslationBox[] | null>;
}

const allowedSize = ({ width, height }: Size) =>
  width >= limits.minimumEdge &&
  height >= limits.minimumEdge &&
  width <= limits.edge &&
  height <= limits.edge &&
  width * height <= limits.pixels;

function pngSize(buffer: Buffer): Size | null {
  if (
    buffer.length < 24 ||
    buffer.length > limits.bytes ||
    buffer.readBigUInt64BE(0) !== 0x89504e470d0a1a0an ||
    buffer.toString('ascii', 12, 16) !== 'IHDR'
  )
    return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

const preview = (buffer: Buffer, size: Size): RegionImage => ({
  ...size,
  png: 'data:image/png;base64,' + buffer.toString('base64'),
});

function orderLocalRecognition(
  boxes: readonly VisualOcrBox[],
  size: Size,
): readonly VisualOcrBox[] {
  if (boxes.length < 2) return boxes;
  const isVerticalColumn = (box: VisualOcrBox) =>
    box.confidence === 'clear' &&
    box.height * size.height >= 2 * box.width * size.width &&
    /^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]+$/u.test(
      box.source.replace(/[\p{P}\p{Zs}]/gu, ''),
    );
  if (boxes.some((box) => !isVerticalColumn(box))) return boxes;

  const top = Math.max(...boxes.map((box) => box.y));
  const bottom = Math.min(...boxes.map((box) => box.y + box.height));
  if (2 * (bottom - top) < Math.min(...boxes.map((box) => box.height))) return boxes;

  const ordered = [...boxes].sort((left, right) => right.x - left.x);
  return ordered.some((box, index) => index > 0 && box.x + box.width > ordered[index - 1]!.x)
    ? boxes
    : ordered;
}

function discardSelection(session: CaptureSession): void {
  session.selected?.controller.abort();
  delete session.selected;
}

async function captureViewport(
  target: RegionCaptureTarget,
  isCurrent: () => boolean,
  signal: AbortSignal,
): Promise<NativeImage | null> {
  const contents = target.document.webContents;
  let unthrottled = false;
  const restore = () => {
    if (!unthrottled) return;
    unthrottled = false;
    if (!contents.isDestroyed()) contents.backgroundThrottling = true;
  };
  signal.addEventListener('abort', restore, { once: true });
  try {
    for (const wakeup of [0, 120, 300]) {
      if (wakeup) await delay(wakeup, undefined, { signal });
      if (signal.aborted || !isCurrent() || !target.isVisible()) return null;
      try {
        return await contents.capturePage(undefined, { stayHidden: true });
      } catch (error) {
        // An active view can lack a compositor surface while Chromium throttles its frames.
        if (
          !(error instanceof Error) ||
          error.message !== 'Current display surface not available for capture' ||
          signal.aborted ||
          !isCurrent() ||
          !target.isVisible()
        )
          return null;
        if (!unthrottled && contents.backgroundThrottling) {
          contents.backgroundThrottling = false;
          unthrottled = true;
        }
      }
    }
    return null;
  } finally {
    signal.removeEventListener('abort', restore);
    restore();
  }
}

/** Holds the native original and crops from the exact raster presented to the user. */
export class TranslationRegionCapture {
  private session: CaptureSession | null = null;
  private pending: Promise<unknown> | null = null;
  private sending = false;

  constructor(
    private readonly selectTarget: (tabId: string) => RegionCaptureTarget | null,
    private readonly decode: (png: Buffer) => NativeImage,
    private readonly resolveVision: () => VisionTarget | null = () => null,
    private readonly recognizeLocal: (
      png: Buffer,
      signal: AbortSignal,
      isCurrent: () => boolean,
    ) => Promise<readonly VisualOcrBox[] | null> = async () => null,
  ) {}

  async start(
    id: string,
    tabId: string,
    owner: string,
    isCurrent: () => boolean,
    mode: 'viewport' | 'comic' = 'viewport',
  ): Promise<RegionImageReply> {
    if (this.pending) return { ok: false, code: 'busy' };
    if (!isCurrent()) return { ok: false, code: 'expired' };
    this.clear();
    const target = this.selectTarget(tabId);
    if (!target) return { ok: false, code: 'unavailable' };
    const document = target.document;
    const chapter =
      mode === 'comic' ? qualifiedComicChapter(document.webContents.getURL()) : undefined;
    if (mode === 'comic' && !chapter) {
      document.release();
      return { ok: false, code: 'image-missing' };
    }
    if (!allowedSize(target.size)) {
      document.release();
      return { ok: false, code: 'too-large' };
    }
    const cancel = () => this.retire(session);
    const onNavigation = (_event: unknown, _url: string, isMainFrame: boolean) => {
      if (isMainFrame) cancel();
    };
    const timer = setTimeout(cancel, limits.lifetimeMs);
    timer.unref();
    const session: CaptureSession = {
      id,
      owner,
      target,
      mode,
      dispose: () => {
        clearTimeout(timer);
        document.signal.removeEventListener('abort', cancel);
        document.webContents.removeListener('did-navigate-in-page', onNavigation);
        delete session.image;
        discardSelection(session);
        document.release();
      },
    };
    this.session = session;
    document.signal.addEventListener('abort', cancel, { once: true });
    document.webContents.on('did-navigate-in-page', onNavigation);
    const current = () => isCurrent() && this.session === session && document.isCurrent();
    const until = AbortSignal.any([document.signal, AbortSignal.timeout(5_000)]);
    const pending = Promise.resolve()
      .then(async () => {
        if (mode === 'viewport')
          return {
            kind: 'viewport' as const,
            image: await captureViewport(target, current, until),
          };
        if (until.aborted || !current() || !target.isVisible()) return null;
        const raw: unknown = await document.webContents.executeJavaScriptInIsolatedWorld(
          comicSourceWorldId,
          [{ code: comicSourceScript }],
        );
        return { kind: 'comic' as const, raw };
      })
      .catch(() => null)
      .finally(() => {
        if (this.pending === pending) this.pending = null;
      });
    this.pending = pending;
    let interrupt!: () => void;
    const interruption = new Promise<null>((resolve) => {
      interrupt = () => resolve(null);
      if (until.aborted) interrupt();
      else until.addEventListener('abort', interrupt, { once: true });
    });
    try {
      const captured = await Promise.race([pending, interruption]);
      if (!current()) return { ok: false, code: 'expired' };
      if (!captured || until.aborted || !target.isVisible())
        return { ok: false, code: 'unavailable' };
      let encoded: Buffer;
      let page: number | undefined;
      if (captured.kind === 'comic') {
        const raw = captured.raw;
        if (!raw || typeof raw !== 'object') return { ok: false, code: 'image-missing' };
        const candidate = raw as Record<string, unknown>;
        if (candidate.status === 'loading') return { ok: false, code: 'image-loading' };
        if (candidate.status === 'broken') return { ok: false, code: 'image-broken' };
        if (candidate.status === 'too-large') return { ok: false, code: 'too-large' };
        const prefix = 'data:image/png;base64,';
        if (
          candidate.status !== 'ready' ||
          typeof candidate.page !== 'number' ||
          !Number.isInteger(candidate.page) ||
          candidate.page < 1 ||
          candidate.page > (chapter?.pages ?? 0) ||
          typeof candidate.png !== 'string' ||
          !candidate.png.startsWith(prefix) ||
          candidate.png.length > prefix.length + 4 * Math.ceil(limits.bytes / 3)
        )
          return { ok: false, code: 'image-missing' };
        page = candidate.page;
        encoded = Buffer.from(candidate.png.slice(prefix.length), 'base64');
      } else {
        const image = captured.image;
        if (!image || image.isEmpty()) return { ok: false, code: 'unavailable' };
        const scaleFactor = Math.max(...image.getScaleFactors());
        if (
          !Number.isFinite(scaleFactor) ||
          scaleFactor <= 0 ||
          !allowedSize(image.getSize(scaleFactor))
        )
          return { ok: false, code: 'too-large' };
        encoded = image.toPNG({ scaleFactor });
      }
      const size = pngSize(encoded);
      if (!size || !allowedSize(size)) return { ok: false, code: 'too-large' };
      const raster = this.decode(encoded);
      const decoded = raster.getSize(1);
      if (raster.isEmpty() || decoded.width !== size.width || decoded.height !== size.height)
        return { ok: false, code: 'unavailable' };
      session.image = { ...size, raster };
      return {
        ok: true,
        image: {
          ...preview(encoded, size),
          ...(page
            ? {
                comicPage: page,
                comicDocument: createHash('sha256')
                  .update(JSON.stringify(document.identity))
                  .digest('hex'),
              }
            : {}),
        },
      };
    } catch {
      return { ok: false, code: 'unavailable' };
    } finally {
      until.removeEventListener('abort', interrupt);
      if (!session.image) this.retire(session);
    }
  }

  crop(input: RegionCropRequest, owner: string, isCurrent: () => boolean): RegionCropReply {
    const current = this.current(input.id, owner, isCurrent);
    const source = current?.image;
    if (!current || !source) return { ok: false, code: 'expired' };
    discardSelection(current);
    const { rect } = input;
    if (
      !allowedSize(rect) ||
      rect.x < 0 ||
      rect.y < 0 ||
      rect.x + rect.width > source.width ||
      rect.y + rect.height > source.height
    )
      return { ok: false, code: 'invalid-region' };
    try {
      const encoded = source.raster.crop(rect).toPNG({ scaleFactor: 1 });
      const size = pngSize(encoded);
      if (!size || size.width !== rect.width || size.height !== rect.height)
        return { ok: false, code: 'unavailable' };
      const selectionId = randomUUID();
      current.selected = { id: selectionId, png: encoded, controller: new AbortController() };
      return { ok: true, image: { ...preview(encoded, size), selectionId } };
    } catch {
      return { ok: false, code: 'unavailable' };
    }
  }

  discard(id: string, owner: string, isCurrent: () => boolean): boolean {
    const session = this.current(id, owner, isCurrent);
    if (!session) return false;
    discardSelection(session);
    return true;
  }

  async recognize(
    input: RegionSelectionReference,
    owner: string,
    isCurrent: () => boolean,
  ): Promise<RegionOcrReply> {
    const session = this.current(input.id, owner, isCurrent);
    const selected = session?.selected;
    const png = selected?.png;
    if (!session || !selected || selected.id !== input.selectionId || !png)
      return { ok: false, code: 'expired' };
    if (this.sending) return { ok: false, code: 'busy' };
    const current = () =>
      this.current(input.id, owner, isCurrent) === session && session.selected === selected;
    const budget = AbortSignal.timeout(45_000);
    const signal = AbortSignal.any([budget, selected.controller.signal]);
    this.sending = true;
    delete selected.recognized;
    try {
      const boxes = await this.recognizeLocal(png, signal, current);
      if (current() && !signal.aborted && boxes) {
        const size = pngSize(png);
        const ordered = size ? orderLocalRecognition(boxes, size) : boxes;
        let recognized = ordered;
        if (size && session.mode === 'viewport' && process.platform === 'win32') {
          let raster: NativeImage | undefined;
          const refined = refineSmallTextBounds(ordered, size, (rect) => {
            raster ??= this.decode(png);
            const decoded = raster.getSize(1);
            if (decoded.width !== size.width || decoded.height !== size.height)
              return Buffer.alloc(0);
            return raster.crop(rect).toBitmap({ scaleFactor: 1 });
          });
          if (
            refined !== ordered &&
            groupRecognizedBubble(refined)?.source === groupRecognizedBubble(ordered)?.source
          )
            recognized = refined;
        }
        if (current() && !signal.aborted) {
          selected.recognized = recognized;
          return { ok: true, boxes: recognized };
        }
      }
    } catch {
      // Local runtime paths and engine output belong only in the task.
    } finally {
      this.sending = false;
    }
    return { ok: false, code: !current() ? 'expired' : budget.aborted ? 'timeout' : 'unavailable' };
  }

  async translate(
    input: RegionTranslateRequest | RegionTextTranslateRequest,
    owner: string,
    isCurrent: () => boolean,
    mode: 'image' | 'text' = 'image',
  ): Promise<RegionTranslateReply> {
    const session = this.current(input.id, owner, isCurrent);
    const selected = session?.selected;
    const png = selected?.png;
    let text = selected?.recognized;
    if (!session || !selected || selected.id !== input.selectionId || !png)
      return { ok: false, code: 'expired' };
    if (this.sending) return { ok: false, code: 'busy' };
    if (mode === 'text' && 'bubble' in input && input.bubble && text) {
      const grouped = groupRecognizedBubble(text);
      text = grouped ? [grouped] : undefined;
    }
    if (mode === 'text' && (!text?.length || text.length > 24))
      return { ok: false, code: 'service' };
    const vision = this.resolveVision();
    if (!vision) return { ok: false, code: 'unconfigured' };
    if (vision.target !== input.expectedTarget || vision.model !== input.expectedModel)
      return { ok: false, code: 'target-changed' };
    const current = () =>
      this.current(input.id, owner, isCurrent) === session &&
      session.selected === selected &&
      vision.isCurrent();
    if (!current()) return { ok: false, code: 'expired' };
    const budget = AbortSignal.timeout(45_000);
    const signal = AbortSignal.any([selected.controller.signal, budget]);
    this.sending = true;
    delete selected.png;
    delete selected.recognized;
    try {
      const boxes =
        mode === 'text' && text
          ? ((await vision.translateText?.(text, input.targetLanguage, signal, current)) ?? null)
          : await vision.translate(png, input.targetLanguage, signal, current);
      if (current() && !signal.aborted && boxes !== null) return { ok: true, boxes };
    } catch {
      // Transport details and response text stay out of logs and UI errors.
    } finally {
      this.sending = false;
    }
    return { ok: false, code: !current() ? 'expired' : budget.aborted ? 'timeout' : 'service' };
  }

  valid(id: string, owner: string, isCurrent: () => boolean): boolean {
    return this.current(id, owner, isCurrent)?.image !== undefined;
  }

  cancel(id: string, owner: string): boolean {
    if (this.session?.id !== id || this.session.owner !== owner) return false;
    this.clear();
    return true;
  }

  updateActiveTab(tabId: string | null): void {
    if (this.session && this.session.target.document.identity.tabId !== tabId) this.clear();
  }

  clear(): void {
    if (this.session) this.retire(this.session);
  }

  private current(id: string, owner: string, isCurrent: () => boolean): CaptureSession | null {
    const session = this.session;
    if (!session || session.id !== id || session.owner !== owner) return null;
    if (isCurrent() && session.target.document.isCurrent()) return session;
    this.retire(session);
    return null;
  }

  private retire(session: CaptureSession): void {
    if (this.session !== session) return;
    this.session = null;
    session.dispose();
  }
}
