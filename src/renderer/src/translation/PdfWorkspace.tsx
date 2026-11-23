import { useEffect, useRef, useState } from 'react';
import {
  pdfWorkspaceLimits,
  resolvePdfPage,
  type PdfPageLayout,
  type PdfExportFormat,
} from '../../../shared/translation-pdf-layout';
import { preparePdfPrint } from '../../../shared/translation-pdf-export';
import { acceptPdfText, preparePdfText } from '../../../shared/translation-pdf-text';
import type { VisualOcrBox } from '../../../shared/types/translation-region';

type PdfRequestKind = 'read' | 'recognize' | 'translate' | 'export';

const pendingApi = (type: PdfRequestKind) =>
  type === 'translate' ? window.aibrowse.translationWorkspace : window.aibrowse.pdfWorkspace;

function previewUrl(bytes: ArrayBuffer): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(new Blob([bytes], { type: 'image/png' }));
  });
}

export function PdfWorkspace({ providerTarget }: { providerTarget: string | null }) {
  const [result, setResult] = useState<{
    name: string;
    id: string;
    pages: readonly PdfPageLayout[];
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [language, setLanguage] = useState('zh-CN');
  const [translations, setTranslations] = useState<ReadonlyMap<string, string>>(new Map());
  const [recognized, setRecognized] = useState<ReadonlyMap<string, readonly VisualOcrBox[]>>(
    new Map(),
  );
  const [preview, setPreview] = useState<{ page: number; url: string } | null>(null);
  const loaded = useRef<string | null>(null);
  const request = useRef<{ id: string; type: PdfRequestKind } | null>(null);
  useEffect(
    () => () => {
      const active = request.current;
      request.current = null;
      if (active)
        void pendingApi(active.type)
          .cancel(active.id)
          .catch(() => undefined);
      const document = loaded.current;
      loaded.current = null;
      if (document) void window.aibrowse.pdfWorkspace.release(document).catch(() => undefined);
    },
    [],
  );

  const cancel = () => {
    const active = request.current;
    if (!active) return;
    if (active.type === 'export') {
      void window.aibrowse.pdfWorkspace
        .cancel(active.id)
        .then((cancelled) => {
          if (cancelled && request.current?.id === active.id) {
            setNotice('正在取消保存…');
          }
        })
        .catch(() => undefined);
      return;
    }
    request.current = null;
    setBusy(false);
    setNotice(
      active.type === 'read'
        ? '已取消读取 PDF。'
        : active.type === 'recognize'
          ? '已取消本机识别。'
          : '已取消本页翻译。',
    );
    void pendingApi(active.type)
      .cancel(active.id)
      .catch(() => undefined);
  };

  const open = async (file: File) => {
    if (request.current) return;
    const previous = loaded.current;
    loaded.current = null;
    if (previous) void window.aibrowse.pdfWorkspace.release(previous).catch(() => undefined);
    setResult(null);
    setTranslations(new Map());
    setRecognized(new Map());
    setPreview(null);
    setNotice(null);
    if (!/\.pdf$/i.test(file.name) || file.size === 0 || file.size > pdfWorkspaceLimits.bytes) {
      setNotice('请选择不超过 16 MiB 的 PDF。');
      return;
    }
    const id = crypto.randomUUID();
    request.current = { id, type: 'read' };
    setBusy(true);
    try {
      const bytes = await file.arrayBuffer();
      if (id !== request.current?.id) return;
      const reply = await window.aibrowse.pdfWorkspace.read({ id, bytes });
      if (id !== request.current?.id) {
        if (reply.ok) void window.aibrowse.pdfWorkspace.release(id).catch(() => undefined);
        return;
      }
      if (reply.ok) {
        loaded.current = id;
        setResult({ name: file.name, id, pages: reply.pages });
      } else
        setNotice(
          reply.code === 'limit'
            ? '文件页数或版面超出当前处理预算。'
            : reply.code === 'invalid'
              ? '无法解析 PDF，文件可能损坏或已加密。'
              : reply.code === 'cancelled'
                ? '已取消读取 PDF。'
                : '暂时无法读取 PDF。',
        );
    } catch {
      if (id === request.current?.id) setNotice('暂时无法读取 PDF。');
    } finally {
      if (id === request.current?.id) {
        request.current = null;
        setBusy(false);
      }
    }
  };

  const recognize = async (page: number, region: number) => {
    if (!result || request.current) return;
    const id = crypto.randomUUID();
    const key = `${page}-${region}`;
    request.current = { id, type: 'recognize' };
    setBusy(true);
    setNotice(null);
    try {
      const reply = await window.aibrowse.pdfWorkspace.recognize({
        id,
        documentId: result.id,
        page,
        region,
      });
      if (request.current?.id !== id) return;
      if (!reply.ok) {
        setNotice('本机识别未完成，请核对 PDF、OCR 目录与模型。');
        return;
      }
      const url = await previewUrl(reply.preview);
      if (request.current?.id !== id) return;
      setPreview(url ? { page, url } : null);
      const updated = new Map(recognized);
      updated.set(key, reply.boxes);
      setRecognized(updated);
      setTranslations(
        (previous) => new Map([...previous].filter(([line]) => !line.startsWith(`${page}-`))),
      );
      setNotice(reply.boxes.length ? '扫描区域已识别。' : '此扫描区域仍待复核。');
    } catch {
      if (request.current?.id === id) setNotice('暂时无法本机识别此扫描区域。');
    } finally {
      if (request.current?.id === id) {
        request.current = null;
        setBusy(false);
      }
    }
  };

  const translate = async (page: PdfPageLayout) => {
    if (!providerTarget || request.current) return;
    const input = preparePdfText(page);
    if (!input) return;
    const id = crypto.randomUUID();
    request.current = { id, type: 'translate' };
    setBusy(true);
    setNotice(null);
    try {
      const reply = await window.aibrowse.translationWorkspace.run({
        id,
        kind: 'article',
        expectedTarget: providerTarget,
        sourceLanguage: 'auto',
        targetLanguage: language,
        text: input.text,
        glossary: '',
      });
      if (id !== request.current?.id) return;
      if (!reply.ok) {
        setNotice(
          reply.code === 'target-changed'
            ? '服务地址已变化，请重新打开翻译工具。'
            : '本页翻译失败，已保留原文。',
        );
        return;
      }
      const translated = acceptPdfText(input.lines, reply.result);
      if (!translated) {
        setNotice('本页译文未通过原文或数字核对，已保留原文。');
        return;
      }
      setTranslations((previous) => {
        const updated = new Map(previous);
        for (const [lineId, target] of translated) updated.set(lineId, target);
        return updated;
      });
      setNotice('本页译文已生成。');
    } catch {
      if (id === request.current?.id) setNotice('本页翻译失败，已保留原文。');
    } finally {
      if (id === request.current?.id) {
        request.current = null;
        setBusy(false);
      }
    }
  };

  const rows = [...translations].map(([id, target]) => ({ id, target }));
  const resolvedPages = result?.pages.map((page, i) => resolvePdfPage(page, i + 1, recognized));
  const canExport = resolvedPages && preparePdfPrint(resolvedPages, rows) !== null;
  const save = async (format: PdfExportFormat) => {
    if (!result || !canExport || request.current) return;
    const id = crypto.randomUUID();
    request.current = { id, type: 'export' };
    setBusy(true);
    setNotice(null);
    try {
      const reply = await window.aibrowse.pdfWorkspace.export({
        id,
        documentId: result.id,
        rows,
        format,
      });
      if (id !== request.current?.id) return;
      setNotice(
        reply === 'saved'
          ? '已保存 PDF。'
          : reply === 'saved-cleanup-failed'
            ? '已保存 PDF。保存目录中的临时副本清理失败。'
            : reply === 'cleanup-failed'
              ? '未保存 PDF。保存目录中的临时副本清理失败。'
              : reply === 'cancelled' || reply === 'expired'
                ? '已取消保存。'
                : '未能生成可核对的 PDF。请检查版面或选择新的文件名。',
      );
    } catch {
      if (id === request.current?.id) setNotice('暂时无法导出 PDF。');
    } finally {
      if (id === request.current?.id) {
        request.current = null;
        setBusy(false);
      }
    }
  };

  return (
    <div className="translation-pdf-workspace">
      <label>
        PDF 文件
        <input
          type="file"
          accept=".pdf,application/pdf"
          disabled={busy}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void open(file);
          }}
        />
      </label>
      <p>本地检查文字、表格和扫描区域。文件留在本机。最多 24 页、16 MiB。</p>
      {busy && (
        <button type="button" onClick={cancel}>
          {request.current?.type === 'read'
            ? '取消读取 PDF'
            : request.current?.type === 'recognize'
              ? '取消本机识别'
              : request.current?.type === 'export'
                ? '取消保存 PDF'
                : '取消本页翻译'}
        </button>
      )}
      {notice && <p role="status">{notice}</p>}
      {result && resolvedPages && (
        <div className="translation-pdf-pages">
          <p aria-live="polite">
            {result.name} · {result.pages.length} 页
          </p>
          {providerTarget && (
            <label>
              译文语言{' '}
              <select
                value={language}
                disabled={busy}
                onChange={(event) => {
                  setLanguage(event.target.value);
                  setTranslations(new Map());
                  setNotice(null);
                }}
              >
                <option value="zh-CN">简体中文</option>
                <option value="en">英语</option>
                <option value="ja">日语</option>
              </select>
            </label>
          )}
          {result.pages.map((page, i) => {
            const resolved = resolvedPages[i];
            return (
              <details key={i}>
                <summary>
                  第 {i + 1} 页{resolved.incomplete ? ' · 部分区域待识别' : ''}
                </summary>
                {preview?.page === i + 1 && (
                  <img
                    src={preview.url}
                    alt="最近识别的原始扫描区"
                    style={{ maxWidth: '100%', maxHeight: 420 }}
                  />
                )}
                {resolved.regions.map((region, index) => {
                  if (region.kind === 'line')
                    return (
                      <p key={region.line.id}>
                        {region.line.text}
                        {translations.has(region.line.id) && (
                          <span className="translation-pdf-target">
                            {translations.get(region.line.id)}
                          </span>
                        )}
                      </p>
                    );
                  if (region.kind === 'ocr') {
                    const original = page.regions.indexOf(region);
                    const detected = recognized.get(`${i + 1}-${original}`);
                    return (
                      <div key={index} className="translation-pdf-raster">
                        <p>扫描区域待识别</p>
                        {detected?.map((row, position) => (
                          <p key={position}>{row.source} · 待复核</p>
                        ))}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void recognize(i + 1, original)}
                        >
                          在本机识别此扫描区
                        </button>
                      </div>
                    );
                  }
                  return (
                    <table key={index}>
                      <tbody>
                        {region.cells.map((row, rowIndex) => (
                          <tr key={rowIndex}>
                            {row.map((cell, cellIndex) => (
                              <td key={cellIndex}>
                                {cell.map(({ text }) => text).join(' ')}
                                {cell.some(({ id }) => translations.has(id)) && (
                                  <span className="translation-pdf-target">
                                    {cell
                                      .map(({ id, text }) => translations.get(id) ?? text)
                                      .join(' ')}
                                  </span>
                                )}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  );
                })}
                {!page.regions.length && <p>此页暂无可读文字或图像区域。</p>}
                {providerTarget && preparePdfText(resolved) && (
                  <div className="translation-workspace-actions">
                    <p>
                      确认后将本页文字发送到 <code>{providerTarget}/chat/completions</code>
                      。文件、扫描画面、纯数字格和公式留在本机。
                    </p>
                    <button type="button" disabled={busy} onClick={() => void translate(resolved)}>
                      确认发送本页文字并翻译
                    </button>
                  </div>
                )}
              </details>
            );
          })}
          {canExport && (
            <div className="translation-workspace-actions">
              <button type="button" disabled={busy} onClick={() => void save('translated')}>
                导出译文 PDF
              </button>
              <button type="button" disabled={busy} onClick={() => void save('bilingual')}>
                导出双语 PDF
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
