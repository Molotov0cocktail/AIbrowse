import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type {
  RegionImage,
  PixelSelection,
  SelectedRegion,
  VisualOcrBox,
  VisualTranslationBox,
} from '../../../shared/types/translation-region';
import { groupRecognizedBubble } from '../../../shared/types/translation-region';
import { PROVIDER_KIND_OPENAI_COMPATIBLE } from '../../../shared/types/conversation';
import { previewPoint, selectionPixels, type PreviewPoint } from './region-geometry';
import { composeComicImage } from './comic-render';
import type { ComicQueueEntry, ComicRendition } from './comic-queue';
import './translation-workspace.css';

export interface RegionPreview {
  id: string;
  image: RegionImage;
}

export function RegionPicker({
  preview,
  onClose,
  comicEntries,
  onComicReady,
}: {
  preview: RegionPreview;
  onClose(expired: boolean): void;
  comicEntries?: readonly ComicQueueEntry[];
  onComicReady?(page: number, rendition: ComicRendition): boolean;
}) {
  const [crop, setCrop] = useState<SelectedRegion | null>(null);
  const [drag, setDrag] = useState<{ start: PreviewPoint; end: PreviewPoint } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [provider, setProvider] = useState<{ target: string; model: string } | null>(null);
  const [targetLanguage, setTargetLanguage] = useState('zh-CN');
  const [boxes, setBoxes] = useState<readonly VisualTranslationBox[] | null>(null);
  const [recognized, setRecognized] = useState<readonly VisualOcrBox[] | null>(null);
  const [uploading, setUploading] = useState(false);
  const [sent, setSent] = useState(false);
  const [comic, setComic] = useState<string | null>(null);
  const [showComic, setShowComic] = useState(false);
  const [composing, setComposing] = useState(false);
  const [bubble, setBubble] = useState(false);
  const groupedBubble = bubble && recognized ? groupRecognizedBubble(recognized) : null;
  const [queuedView, setQueuedView] = useState<{ page: number; translated: boolean } | null>(null);
  const start = useRef<{ point: PreviewPoint; pointer: number } | null>(null);
  const live = useRef(true);
  const uploadingSelection = useRef<string | null>(null);
  const comicAttempt = useRef<string | null>(null);

  useEffect(() => {
    live.current = true;
    let valid = true;
    let next: ReturnType<typeof setTimeout>;
    const check = async () => {
      const current = await window.aibrowse.translationRegion.valid(preview.id).catch(() => false);
      if (!valid) return;
      if (current) next = setTimeout(() => void check(), 400);
      else onClose(true);
    };
    next = setTimeout(() => void check(), 400);
    return () => {
      valid = live.current = false;
      clearTimeout(next);
    };
  }, [preview.id, onClose]);

  useEffect(() => {
    let current = true;
    void window.aibrowse.config.providers
      .list()
      .then((list) => {
        const item = list.find(({ providerId }) => providerId === PROVIDER_KIND_OPENAI_COMPATIBLE);
        if (current && item?.hasKey && item.baseUrl && item.model)
          setProvider({ target: item.baseUrl, model: item.model });
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);

  const point = (event: PointerEvent<HTMLDivElement>) =>
    previewPoint(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect());

  const begin = (event: PointerEvent<HTMLDivElement>) => {
    if (busy || start.current || event.button !== 0 || !event.isPrimary) return;
    const position = point(event);
    start.current = { pointer: event.pointerId, point: position };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ start: position, end: position });
    setNotice('');
  };

  const finish = async (event: PointerEvent<HTMLDivElement>) => {
    const initial = start.current;
    if (!initial || initial.pointer !== event.pointerId) return;
    start.current = null;
    setDrag(null);
    const rect = selectionPixels(
      initial.point,
      point(event),
      preview.image.width,
      preview.image.height,
    );
    if (!rect) {
      setNotice('选区太小，请重新拖选。');
      return;
    }
    await selectRectangle(rect);
  };

  const selectRectangle = async (rect: PixelSelection) => {
    setBusy(true);
    try {
      const reply = await window.aibrowse.translationRegion.crop({ id: preview.id, rect });
      if (!live.current) return;
      if (reply.ok) setCrop(reply.image);
      else if (reply.code === 'expired') onClose(true);
      else setNotice('无法裁切当前选区，请重新拖选。');
    } catch {
      if (live.current) setNotice('无法读取选区。');
    } finally {
      if (live.current) setBusy(false);
    }
  };

  const reselect = async () => {
    uploadingSelection.current = null;
    comicAttempt.current = null;
    setComic(null);
    setShowComic(false);
    setComposing(false);
    setCrop(null);
    setUploading(false);
    setSent(false);
    setBoxes(null);
    setRecognized(null);
    setBubble(false);
    setNotice('');
    const discarded = await window.aibrowse.translationRegion
      .discard(preview.id)
      .catch(() => false);
    if (!live.current) return;
    if (!discarded) onClose(true);
  };

  const composeComic = async () => {
    if (!crop || !boxes?.length || comicAttempt.current) return;
    const id = crop.selectionId;
    comicAttempt.current = id;
    setComposing(true);
    setNotice('');
    try {
      const rendered = await composeComicImage(crop.png, boxes, bubble);
      if (!live.current || comicAttempt.current !== id) return;
      if (rendered) {
        setComic(rendered);
        setShowComic(true);
        const page = preview.image.comicPage;
        if (
          page &&
          crop.width === preview.image.width &&
          crop.height === preview.image.height &&
          onComicReady &&
          !onComicReady(page, { original: crop.png, translated: rendered })
        )
          setNotice('漫画译图已生成，本次队列暂时无法保留这张图片。');
      } else setNotice('当前气泡背景、识别框或译文长度无法可靠成图。已保留原图及识别结果。');
    } catch {
      if (live.current && comicAttempt.current === id) setNotice('无法生成漫画译图。');
    } finally {
      if (live.current && comicAttempt.current === id) {
        comicAttempt.current = null;
        setComposing(false);
      }
    }
  };

  const translate = async () => {
    if (
      !crop ||
      !provider ||
      sent ||
      uploadingSelection.current ||
      (recognized && (!recognized.length || (bubble ? !groupedBubble : recognized.length > 24)))
    )
      return;
    const selectionId = crop.selectionId;
    uploadingSelection.current = selectionId;
    setUploading(true);
    setNotice(recognized ? '正在翻译识别文字…' : '正在识别选区文字…');
    const current = () => live.current && uploadingSelection.current === selectionId;
    try {
      const input = {
        id: preview.id,
        selectionId,
        expectedTarget: provider.target,
        expectedModel: provider.model,
        targetLanguage,
      };
      const reply = recognized
        ? await window.aibrowse.translationRegion.translateText({ ...input, bubble })
        : await window.aibrowse.translationRegion.translate(input);
      if (!current()) return;
      if (reply.ok) {
        setBoxes(reply.boxes);
        setSent(true);
        setNotice(reply.boxes.length ? '' : '选区中没有识别到可翻译的文字。');
      } else if (reply.code === 'busy') {
        setNotice('上一项识别正在结束，请稍后再提交。');
      } else {
        setSent(true);
        setNotice(
          reply.code === 'target-changed' || reply.code === 'unconfigured'
            ? '视觉模型或发送地址已变化，请核对 AI 配置后重新圈选。'
            : reply.code === 'timeout'
              ? '识别服务响应超时。'
              : reply.code === 'expired'
                ? '选区已经失效，请重新圈选。'
                : recognized
                  ? '识别文字的翻译未完成，已保留本机结果。'
                  : '识别失败。请检查服务是否支持图像输入，或缩小选区后重试。',
        );
      }
    } catch {
      if (current()) {
        setSent(true);
        setNotice('图像翻译暂不可用。');
      }
    } finally {
      if (current()) {
        uploadingSelection.current = null;
        setUploading(false);
      }
    }
  };

  const recognize = async () => {
    if (!crop || sent || uploadingSelection.current) return;
    const selectionId = crop.selectionId;
    uploadingSelection.current = selectionId;
    setUploading(true);
    setRecognized(null);
    setNotice('正在准备本机识别…');
    const current = () => live.current && uploadingSelection.current === selectionId;
    try {
      const reply = await window.aibrowse.translationRegion.recognize({
        id: preview.id,
        selectionId,
      });
      if (!current()) return;
      if (reply.ok) {
        setRecognized(reply.boxes);
        setNotice(
          !reply.boxes.length
            ? '选区中没有识别出文字。'
            : reply.boxes.length > 24
              ? '识别行数超过单次翻译预算，请缩小选区。'
              : '',
        );
      } else
        setNotice(
          reply.code === 'expired' ? '选区已经失效。' : '本机识别未完成，请核对运行目录与模型。',
        );
    } catch {
      if (current()) setNotice('本机识别暂不可用。');
    } finally {
      if (current()) {
        uploadingSelection.current = null;
        setUploading(false);
      }
    }
  };

  const image = crop ?? preview.image;
  const visibleBoxes = boxes ?? recognized ?? [];
  const highlight = drag && {
    left: `${100 * Math.min(drag.start.x, drag.end.x)}%`,
    top: `${100 * Math.min(drag.start.y, drag.end.y)}%`,
    width: `${100 * Math.abs(drag.start.x - drag.end.x)}%`,
    height: `${100 * Math.abs(drag.start.y - drag.end.y)}%`,
  };
  const queuedImage =
    queuedView && comicEntries?.find(({ page }) => page === queuedView.page)?.rendition;

  return (
    <section className="translation-region" aria-labelledby="region-picker-title">
      <div className="translation-region-header">
        <h2 id="region-picker-title">
          {crop
            ? '选区预览'
            : preview.image.comicPage
              ? `漫画第 ${preview.image.comicPage} 页`
              : '圈选网页'}
        </h2>
        <div className="translation-workspace-actions">
          {crop && (
            <button type="button" onClick={() => void reselect()}>
              重新选择
            </button>
          )}
          {!crop && preview.image.comicPage && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void selectRectangle({
                  x: 0,
                  y: 0,
                  width: preview.image.width,
                  height: preview.image.height,
                })
              }
            >
              选择整页
            </button>
          )}
          <button type="button" onClick={() => onClose(false)}>
            返回浏览
          </button>
        </div>
      </div>
      {!!comicEntries?.length && (
        <details className="translation-comic-queue">
          <summary>本次漫画队列（{comicEntries.length} 页）</summary>
          <ol>
            {comicEntries.map(({ page, rendition }) => (
              <li key={page}>
                第 {page} 页 · {rendition ? '已成图' : '待成图'}{' '}
                {rendition && (
                  <button type="button" onClick={() => setQueuedView({ page, translated: true })}>
                    查看第 {page} 页成图
                  </button>
                )}
              </li>
            ))}
          </ol>
          {queuedImage && queuedView && (
            <div className="translation-crop-preview">
              <div className="translation-workspace-actions">
                <button
                  type="button"
                  onClick={() =>
                    setQueuedView({ ...queuedView, translated: !queuedView.translated })
                  }
                >
                  {queuedView.translated ? '查看队列原图' : '查看队列译图'}
                </button>
                <button type="button" onClick={() => setQueuedView(null)}>
                  关闭队列预览
                </button>
              </div>
              <img
                className="translation-region-crop"
                src={queuedView.translated ? queuedImage.translated : queuedImage.original}
                alt={queuedView.translated ? '队列译图' : '队列原图'}
              />
            </div>
          )}
        </details>
      )}
      <p>
        {crop
          ? `${crop.width} × ${crop.height} 像素`
          : '在冻结的网页画面上拖选。要圈选滚动后的内容，请返回网页滚动后再打开。'}
      </p>
      {crop ? (
        <>
          <div className="translation-crop-preview">
            <img
              className="translation-region-crop"
              src={showComic && comic ? comic : crop.png}
              alt={showComic ? '漫画译图' : '已选范围'}
              width={crop.width}
              height={crop.height}
            />
            {!comic &&
              visibleBoxes.map((box, index) => (
                <span
                  key={index}
                  aria-hidden="true"
                  className="translation-ocr-box"
                  style={{
                    left: `${box.x / 10}%`,
                    top: `${box.y / 10}%`,
                    width: `${box.width / 10}%`,
                    height: `${box.height / 10}%`,
                  }}
                >
                  {index + 1}
                </span>
              ))}
          </div>
          {!sent && !recognized && (
            <div className="translation-region-actions">
              <p>可选择本机 OCR 运行目录和模型，选区图像留在本机。</p>
              <button type="button" disabled={uploading} onClick={() => void recognize()}>
                在本机识别选区
              </button>
            </div>
          )}
          {provider ? (
            <div className="translation-region-actions">
              <p>
                确认后只发送{recognized ? '下方识别出的文字' : '预览中的裁片'}到{' '}
                <code>{provider.target}/chat/completions</code>，模型为{' '}
                <code>{provider.model}</code>。已提交的请求仍可能由服务处理或计费。
              </p>
              <label>
                目标语言{' '}
                <select
                  value={targetLanguage}
                  disabled={uploading || sent}
                  onChange={(event) => setTargetLanguage(event.target.value)}
                >
                  <option value="zh-CN">简体中文</option>
                  <option value="zh-TW">繁体中文</option>
                  <option value="en">英语</option>
                  <option value="ja">日语</option>
                  <option value="ko">韩语</option>
                </select>
              </label>
              {!!recognized?.length && (
                <label>
                  <input
                    type="checkbox"
                    checked={bubble}
                    disabled={uploading || sent}
                    onChange={(event) => setBubble(event.target.checked)}
                  />
                  把选区内的文字作为一个气泡
                </label>
              )}
              {groupedBubble && <p>合并后发送的文字：{groupedBubble.source}</p>}
              <button
                type="button"
                disabled={
                  uploading ||
                  sent ||
                  (!!recognized &&
                    (!recognized.length || (bubble ? !groupedBubble : recognized.length > 24)))
                }
                onClick={() => void translate()}
              >
                {recognized ? '确认发送识别文字并翻译' : '确认发送选区并翻译'}
              </button>
            </div>
          ) : (
            <p>请在 AI 配置中确认{recognized ? '文字翻译' : '支持图像输入的'}模型和发送地址。</p>
          )}
          {!!boxes?.length && (
            <div className="translation-workspace-actions">
              {comic ? (
                <button type="button" onClick={() => setShowComic((value) => !value)}>
                  {showComic ? '查看原图' : '查看译图'}
                </button>
              ) : (
                <>
                  <p>纯色气泡可成图。请先核对框内只包含需要替换的原字。</p>
                  <button type="button" disabled={composing} onClick={() => void composeComic()}>
                    生成漫画译图
                  </button>
                </>
              )}
            </div>
          )}
          {!!visibleBoxes.length && (
            <ol className="translation-ocr-results">
              {visibleBoxes.map((box, index) => (
                <li key={index}>
                  <p>{box.source}</p>
                  {'target' in box && typeof box.target === 'string' && <p>{box.target}</p>}
                  {box.confidence === 'uncertain' && <small>识别需复核</small>}
                </li>
              ))}
            </ol>
          )}
        </>
      ) : (
        <div
          className="translation-region-frame"
          onPointerDown={begin}
          onPointerMove={(event) => {
            const initial = start.current;
            if (initial?.pointer === event.pointerId)
              setDrag({ start: initial.point, end: point(event) });
          }}
          onPointerUp={(event) => void finish(event)}
          onLostPointerCapture={() => {
            start.current = null;
            setDrag(null);
          }}
        >
          <img
            src={image.png}
            alt="当前网页的冻结画面"
            width={image.width}
            height={image.height}
            draggable={false}
          />
          {highlight && (
            <div className="translation-region-highlight" style={highlight} aria-hidden="true" />
          )}
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
