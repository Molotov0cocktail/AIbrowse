import { WebContentsView, type Session } from 'electron';
import type { IpcMainEvent } from 'electron';
import {
  pdfReaderChannels,
  pdfWorkspaceLimits as limits,
  type PdfRect,
  type PdfExportResult,
  type PdfExportFormat,
  type PdfLineTranslation,
  type PdfPageLayout,
  type PdfRasterResult,
  type PdfReadResult,
  type PdfWorkerInput,
} from '../../shared/translation-pdf-layout';
import type { VisualOcrBox } from '../../shared/types/translation-region';
import { exactTranslationRecord as exact } from './text-protocol';

export function checkedPdfReadResult(raw: unknown): PdfReadResult {
  const unavailable = { ok: false, code: 'unavailable' } as const;
  if (!raw || typeof raw !== 'object') return unavailable;
  if (exact(raw, ['ok', 'code']) && raw.ok === false) {
    return raw.code === 'limit' || raw.code === 'invalid'
      ? { ok: false, code: raw.code }
      : unavailable;
  }
  if (
    !exact(raw, ['ok', 'pages']) ||
    raw.ok !== true ||
    !Array.isArray(raw.pages) ||
    !raw.pages.length ||
    raw.pages.length > limits.pages
  )
    return unavailable;
  let characters = 0,
    count = 0,
    cells = 0;
  const extent = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 10_000;
  const pages: unknown[] = raw.pages;
  for (const [index, page] of pages.entries()) {
    if (
      !exact(page, ['width', 'height', 'incomplete', 'uncertain', 'regions']) ||
      !extent(page.width) ||
      !extent(page.height) ||
      typeof page.incomplete !== 'boolean' ||
      typeof page.uncertain !== 'boolean' ||
      (page.uncertain && !page.incomplete) ||
      !Array.isArray(page.regions) ||
      (count += page.regions.length) > limits.regions
    )
      return unavailable;
    const { width, height } = page;
    const box = (candidate: unknown): candidate is PdfRect =>
      exact(candidate, ['left', 'top', 'right', 'bottom']) &&
      typeof candidate.left === 'number' &&
      typeof candidate.top === 'number' &&
      typeof candidate.right === 'number' &&
      typeof candidate.bottom === 'number' &&
      candidate.left >= -0.75 &&
      candidate.right <= width + 0.75 &&
      candidate.right > candidate.left &&
      candidate.top >= -0.75 &&
      candidate.bottom <= height + 0.75 &&
      candidate.bottom > candidate.top;
    const seen = new Set<string>();
    const line = (candidate: unknown): boolean => {
      if (
        !exact(candidate, ['id', 'box', 'text']) ||
        !box(candidate.box) ||
        typeof candidate.id !== 'string' ||
        !candidate.id.startsWith(`${index + 1}-`) ||
        !/^\d{1,2}-\d{1,4}$/.test(candidate.id) ||
        seen.has(candidate.id) ||
        typeof candidate.text !== 'string' ||
        !candidate.text.trim() ||
        candidate.text.length > 4096 ||
        (characters += candidate.text.length) > limits.characters
      )
        return false;
      seen.add(candidate.id);
      return ++count <= limits.regions;
    };
    for (const region of page.regions as unknown[]) {
      if (
        exact(region, ['kind', 'box']) &&
        region.kind === 'ocr' &&
        box(region.box) &&
        page.incomplete
      )
        continue;
      if (
        exact(region, ['kind', 'box', 'line']) &&
        region.kind === 'line' &&
        box(region.box) &&
        line(region.line)
      )
        continue;
      if (
        !exact(region, ['kind', 'box', 'cells', 'columnEdges', 'rowEdges']) ||
        region.kind !== 'table' ||
        !box(region.box) ||
        !Array.isArray(region.cells) ||
        region.cells.length < 2 ||
        region.cells.length > 32
      )
        return unavailable;
      let columns = 0;
      for (const row of region.cells as unknown[]) {
        if (
          !Array.isArray(row) ||
          row.length < 2 ||
          row.length > 16 ||
          (columns && row.length !== columns) ||
          (cells += row.length) > limits.regions
        )
          return unavailable;
        columns = row.length;
        for (const cell of row as unknown[]) {
          if (!Array.isArray(cell) || cell.length > limits.regions || !cell.every(line))
            return unavailable;
        }
      }
      const ordered = (edges: unknown, count: number, start: number, end: number) =>
        Array.isArray(edges) &&
        edges.length === count + 1 &&
        edges[0] === start &&
        edges.at(-1) === end &&
        edges.every(
          (value, index) =>
            typeof value === 'number' &&
            Number.isFinite(value) &&
            (!index || value > edges[index - 1]),
        );
      if (
        !ordered(region.columnEdges, columns, region.box.left, region.box.right) ||
        !ordered(region.rowEdges, region.cells.length, region.box.top, region.box.bottom)
      )
        return unavailable;
    }
  }
  return { ok: true, pages } as PdfReadResult;
}

function checkedPdfExportResult(raw: unknown): PdfExportResult {
  if (
    exact(raw, ['ok', 'pdf']) &&
    raw.ok === true &&
    raw.pdf instanceof ArrayBuffer &&
    raw.pdf.byteLength >= 8 &&
    raw.pdf.byteLength <= limits.bytes &&
    Buffer.from(raw.pdf, 0, 5).toString('ascii') === '%PDF-'
  )
    return { ok: true, pdf: raw.pdf };
  return { ok: false, code: 'unavailable' };
}

function checkedPdfRasterResult(raw: unknown): PdfRasterResult {
  if (
    exact(raw, ['ok', 'png']) &&
    raw.ok === true &&
    raw.png instanceof ArrayBuffer &&
    raw.png.byteLength >= 33 &&
    raw.png.byteLength <= 12 * 1024 ** 2
  ) {
    const png = Buffer.from(raw.png);
    const width = png.readUInt32BE(16),
      height = png.readUInt32BE(20);
    if (
      png.readBigUInt64BE(0) === 0x89504e470d0a1a0an &&
      png.toString('ascii', 12, 16) === 'IHDR' &&
      width >= 8 &&
      height >= 8 &&
      width <= 4096 &&
      height <= 4096 &&
      width * height <= 12_000_000
    )
      return { ok: true, png: raw.png };
  }
  return { ok: false, code: 'unavailable' };
}

export class PdfReader {
  private active: { id: string; owner: string; cancel(): void } | null = null;
  private document: {
    id: string;
    owner: string;
    bytes: ArrayBuffer;
    pages: readonly PdfPageLayout[];
    recognized: Map<string, readonly VisualOcrBox[]>;
  } | null = null;

  constructor(
    private readonly session: Session,
    private readonly preload: string,
    private readonly entry: string,
  ) {
    const entryUrl = new URL(entry);
    const directory = new URL('.', entry).href;
    session.setPermissionCheckHandler(() => false);
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.webRequest.onBeforeRequest((details, callback) => {
      const allowed =
        details.method === 'GET' &&
        (details.url === entry ||
          (entryUrl.protocol === 'http:'
            ? new URL(details.url).origin === entryUrl.origin
            : details.url.startsWith(directory) &&
              /^assets\/[a-z0-9_-]+\.js$/i.test(details.url.slice(directory.length))));
      callback({ cancel: !allowed });
    });
  }

  async read(
    id: string,
    owner: string,
    bytes: ArrayBuffer,
    isCurrent: () => boolean,
  ): Promise<PdfReadResult> {
    if (this.active || this.document?.id === id || !isCurrent())
      return { ok: false, code: 'unavailable' };
    const document = {
      id,
      owner,
      bytes,
      pages: [] as readonly PdfPageLayout[],
      recognized: new Map<string, readonly VisualOcrBox[]>(),
    };
    this.document = document;
    const current = () => this.document === document && isCurrent();
    const result = await this.run(
      id,
      owner,
      { kind: 'read', bytes },
      checkedPdfReadResult,
      current,
    );
    if (result.ok && current()) document.pages = result.pages;
    else if (this.document === document) this.document = null;
    return result;
  }

  rasterize(
    id: string,
    owner: string,
    documentId: string,
    page: number,
    region: number,
    isCurrent: () => boolean,
  ): Promise<PdfRasterResult> {
    const document = this.document;
    if (
      document?.id !== documentId ||
      document.owner !== owner ||
      document.pages[page - 1]?.regions[region]?.kind !== 'ocr'
    )
      return Promise.resolve({ ok: false, code: 'invalid' });
    return this.run(
      id,
      owner,
      { kind: 'raster', bytes: document.bytes, page, region },
      checkedPdfRasterResult,
      () => this.document === document && isCurrent(),
    );
  }

  recordRecognition(
    documentId: string,
    owner: string,
    page: number,
    region: number,
    boxes: readonly VisualOcrBox[],
  ): boolean {
    const document = this.document;
    if (
      document?.id !== documentId ||
      document.owner !== owner ||
      document.pages[page - 1]?.regions[region]?.kind !== 'ocr'
    )
      return false;
    const key = `${page}-${region}`;
    if (document.recognized.size >= 64 && !document.recognized.has(key)) return false;
    let characters = boxes.reduce((sum, { source }) => sum + source.length, 0);
    let rows = boxes.length;
    for (const [id, group] of document.recognized) {
      if (id === key) continue;
      rows += group.length;
      for (const { source } of group) characters += source.length;
    }
    if (rows > limits.regions || characters > limits.characters) return false;
    document.recognized.set(key, boxes);
    return true;
  }

  export(
    id: string,
    owner: string,
    documentId: string,
    rows: readonly PdfLineTranslation[],
    format: PdfExportFormat,
    isCurrent: () => boolean,
  ): Promise<PdfExportResult> {
    const document = this.document;
    if (document?.id !== documentId || document.owner !== owner || !document.pages.length)
      return Promise.resolve({ ok: false, code: 'invalid' });
    return this.run(
      id,
      owner,
      { kind: 'export', bytes: document.bytes, rows, recognized: document.recognized, format },
      checkedPdfExportResult,
      () => this.document === document && isCurrent(),
    );
  }

  private run<T>(
    id: string,
    owner: string,
    input: PdfWorkerInput,
    project: (raw: unknown) => T,
    isCurrent: () => boolean,
  ): Promise<T | Extract<PdfReadResult, { ok: false }>> {
    if (this.active || !isCurrent()) return Promise.resolve({ ok: false, code: 'unavailable' });
    const view = new WebContentsView({
      webPreferences: {
        session: this.session,
        preload: this.preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
      },
    });
    const contents = view.webContents;
    const ipc = contents.ipc;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-frame-navigate', (event) => event.preventDefault());
    contents.on('will-redirect', (event) => event.preventDefault());
    return new Promise((resolve) => {
      let final: (T | Extract<PdfReadResult, { ok: false }>) | undefined;
      let destroyed = false;
      let printing = false;
      let printed = false;
      let physicalPrint: Promise<void> | null = null;
      const complete = () => {
        if (!destroyed || physicalPrint) return;
        if (this.active === job) this.active = null;
        resolve(
          isCurrent()
            ? (final ?? { ok: false, code: 'unavailable' })
            : { ok: false, code: 'cancelled' },
        );
      };
      const finish = (result: T | Extract<PdfReadResult, { ok: false }>) => {
        if (final !== undefined) return;
        final = result;
        clearTimeout(timeout);
        ipc.removeListener(pdfReaderChannels.result, response);
        if (!contents.isDestroyed()) contents.close();
      };
      const response = (event: IpcMainEvent, raw: unknown) => {
        if (
          !contents.isDestroyed() &&
          event.sender === contents &&
          event.senderFrame === contents.mainFrame &&
          contents.getURL() === this.entry
        ) {
          try {
            if (input.kind === 'export' && exact(raw, ['print', 'width', 'height', 'pages'])) {
              const { print, width, height, pages } = raw;
              if (
                printing ||
                !isCurrent() ||
                print !== true ||
                typeof width !== 'number' ||
                typeof height !== 'number' ||
                !(width >= 72 && width <= 1440 && height >= 72 && height <= 1440) ||
                typeof pages !== 'number' ||
                !Number.isInteger(pages) ||
                pages < 1 ||
                pages > limits.pages
              ) {
                finish({ ok: false, code: 'unavailable' });
                return;
              }
              printing = true;
              physicalPrint = contents
                .printToPDF({
                  pageSize: { width: width / 72, height: height / 72 },
                  printBackground: true,
                  margins: { top: 0, bottom: 0, left: 0, right: 0 },
                })
                .then((pdf) => {
                  if (final !== undefined || contents.isDestroyed()) return;
                  if (!isCurrent() || pdf.length < 8 || pdf.length > limits.bytes) {
                    finish({ ok: false, code: 'unavailable' });
                    return;
                  }
                  printed = true;
                  contents.send(pdfReaderChannels.printed, Uint8Array.from(pdf).buffer);
                })
                .catch(() => finish({ ok: false, code: 'unavailable' }))
                .finally(() => {
                  physicalPrint = null;
                  complete();
                });
              return;
            }
            if (input.kind === 'export' && !printed) {
              finish({ ok: false, code: 'unavailable' });
              return;
            }
            finish(project(raw));
          } catch {
            finish({ ok: false, code: 'unavailable' });
          }
        }
      };
      const job = { id, owner, cancel: () => finish({ ok: false, code: 'cancelled' }) };
      this.active = job;
      const timeout = setTimeout(
        () => finish({ ok: false, code: 'unavailable' }),
        input.kind === 'export' ? 30_000 : 15_000,
      );
      contents.once('destroyed', () => {
        destroyed = true;
        finish({ ok: false, code: 'unavailable' });
        complete();
      });
      contents.once('render-process-gone', () => finish({ ok: false, code: 'unavailable' }));
      ipc.on(pdfReaderChannels.result, response);
      void contents
        .loadURL(this.entry)
        .then(() => {
          if (final !== undefined || contents.isDestroyed()) return;
          if (!isCurrent() || contents.getURL() !== this.entry) {
            finish({ ok: false, code: 'cancelled' });
            return;
          }
          contents.send(pdfReaderChannels.input, input);
        })
        .catch(() => finish({ ok: false, code: 'unavailable' }));
    });
  }

  cancel(id: string, owner: string): boolean {
    if (this.active?.id !== id || this.active.owner !== owner) return false;
    this.active.cancel();
    return true;
  }

  release(id: string, owner: string): boolean {
    if (!this.owns(id, owner)) return false;
    this.stop();
    return true;
  }

  owns(id: string, owner: string): boolean {
    return this.document?.id === id && this.document.owner === owner;
  }

  bind(id: string, owner: string): () => boolean {
    const document = this.document;
    return document?.id === id && document.owner === owner
      ? () => this.document === document
      : () => false;
  }

  stop(): void {
    this.document = null;
    this.active?.cancel();
  }
}
