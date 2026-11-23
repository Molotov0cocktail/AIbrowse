import { contextBridge, ipcRenderer } from 'electron';
import {
  pdfReaderChannels,
  type PdfReadResult,
  type PdfRasterResult,
  type PdfExportResult,
  type PdfPrintReady,
  type PdfWorkerInput,
} from '../shared/translation-pdf-layout';

contextBridge.exposeInMainWorld('aibrowsePdfReader', {
  receive: (accept: (input: PdfWorkerInput) => void) => {
    ipcRenderer.once(pdfReaderChannels.input, (_event, input: PdfWorkerInput) => accept(input));
  },
  printed: (accept: (bytes: ArrayBuffer) => void) => {
    ipcRenderer.once(pdfReaderChannels.printed, (_event, bytes: ArrayBuffer) => accept(bytes));
  },
  respond: (result: PdfReadResult | PdfRasterResult | PdfExportResult | PdfPrintReady) =>
    ipcRenderer.send(pdfReaderChannels.result, result),
});
