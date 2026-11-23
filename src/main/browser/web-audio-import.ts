/// <reference lib="dom" />

import { lookup } from 'node:dns/promises';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet, type RequestOptions } from 'node:https';
import { isIP } from 'node:net';
import type { UserDocumentBinding } from '../translation/document-leases';
import { prepareWave } from '../translation/audio-transcription';
import type { WebAudioImportReply } from '../../shared/types/translation-workspace';
import { isAllowedPublicAddress, validatePublicUrl } from '../watch/network-policy';
import { findRecordedPlayer } from './subtitle-playback-clock';

const audioImportWorld = 1005;
const maxBytes = 12 * 1024 * 1024;
const timeoutMs = 8_000;

interface PlayerSnapshot {
  url: string;
  duration: number;
}

interface ScopedPlayer {
  id: string;
  verify(): boolean;
  release(): void;
}

// The isolated world supplies an owned player sample. It never makes acquisition requests.
function samplePlayer(
  id: string,
  verify: boolean,
  findPlayer: typeof findRecordedPlayer,
): PlayerSnapshot | boolean | null {
  const isolated = globalThis as typeof globalThis & { __aibrowseWaveImport?: ScopedPlayer };
  if (verify) {
    const state = isolated.__aibrowseWaveImport;
    if (state?.id !== id) return false;
    const current = state.verify();
    state.release();
    return current;
  }
  isolated.__aibrowseWaveImport?.release();
  const player = findPlayer();
  if (!player || player.mediaKeys || player.duration > 30 * 60) return null;
  const url = player.currentSrc;
  const duration = player.duration;
  const address = location.href;
  const reference = new WeakRef(player);
  const changed = (event: Event) => {
    if (event.isTrusted) state.release();
  };
  const state: ScopedPlayer = {
    id,
    verify: () => {
      const owned = reference.deref();
      return (
        location.href === address &&
        !!owned?.isConnected &&
        !owned.mediaKeys &&
        owned.currentSrc === url &&
        owned.duration === duration &&
        findPlayer() === owned
      );
    },
    release: () => {
      clearTimeout(expiry);
      const owned = reference.deref();
      owned?.removeEventListener('emptied', changed);
      owned?.removeEventListener('loadstart', changed);
      if (isolated.__aibrowseWaveImport === state) delete isolated.__aibrowseWaveImport;
    },
  };
  const expiry = setTimeout(state.release, 8_000);
  player.addEventListener('emptied', changed);
  player.addEventListener('loadstart', changed);
  isolated.__aibrowseWaveImport = state;
  return { url, duration };
}

function safeWaveUrl(value: unknown, documentUrl: string): URL | null {
  if (typeof value !== 'string' || value.length > 2048 || /[\p{Cc}\\]/u.test(value)) return null;
  const url = new URL(value);
  if (
    url.href !== value ||
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    new URL(documentUrl).origin !== url.origin ||
    url.username ||
    url.password ||
    url.href.includes('?') ||
    url.href.includes('#') ||
    !/\.wav$/i.test(url.pathname)
  )
    return null;
  if (url.hostname !== '127.0.0.1' && !validatePublicUrl(value).ok) return null;
  return url;
}

async function readWaveBody(response: IncomingMessage): Promise<ArrayBuffer | null> {
  const { headers } = response;
  const length = headers['content-length'] ?? '';
  const size = /^\d{1,8}$/.test(length) ? Number(length) : 0;
  const mime = headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (
    response.statusCode !== 200 ||
    !mime ||
    !['audio/wav', 'audio/x-wav', 'audio/wave'].includes(mime) ||
    headers['content-encoding'] ||
    size < 44 ||
    size > maxBytes
  )
    return null;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for await (const raw of response) {
    const chunk: unknown = raw;
    if (!Buffer.isBuffer(chunk) || chunk.length === 0 || offset + chunk.length > size) return null;
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return offset === size && response.complete ? bytes.buffer : null;
}

/** Direct single-hop transport, independent of the site's cookies, Service Worker and proxies. */
async function fetchWave(
  url: URL,
  signal: AbortSignal,
  isCurrent: () => boolean,
): Promise<ArrayBuffer | null> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const literal = isIP(host) !== 0;
  const resolved = literal
    ? [host]
    : (await lookup(host, { all: true })).map(({ address }) => address);
  if (
    !isCurrent() ||
    signal.aborted ||
    resolved.length === 0 ||
    (host !== '127.0.0.1' && !resolved.every(isAllowedPublicAddress))
  )
    return null;
  const secure = url.protocol === 'https:';
  const options: RequestOptions = {
    hostname: resolved[0],
    port: url.port || (secure ? 443 : 80),
    path: url.pathname,
    agent: false,
    signal,
    maxHeaderSize: 16_384,
    headers: { Host: url.host, 'Accept-Encoding': 'identity', 'Cache-Control': 'no-store' },
    ...(secure ? { rejectUnauthorized: true, servername: literal ? '' : host } : {}),
  };
  const get = secure ? httpsGet : httpGet;
  return new Promise((resolve) => {
    let body: Promise<ArrayBuffer | null> = Promise.resolve(null);
    const request = get(options, (response) => {
      body = readWaveBody(response)
        .catch(() => null)
        .finally(() => response.destroy());
    });
    request.on('error', () => undefined);
    request.once('close', () => void body.then(resolve));
  });
}

interface ImportJob {
  id: string;
  owner: string;
  document: UserDocumentBinding;
  controller: AbortController;
}

export class WebAudioImport {
  private job: ImportJob | null = null;

  constructor(
    private readonly observeDocument: (tabId: string) => UserDocumentBinding | null,
    private readonly load = fetchWave,
  ) {}

  async read(
    id: string,
    tabId: string,
    owner: string,
    isCurrent: () => boolean,
  ): Promise<WebAudioImportReply> {
    if (!isCurrent()) return { ok: false, code: 'expired' };
    if (this.job) return { ok: false, code: 'busy' };
    const document = this.observeDocument(tabId);
    if (!document) return { ok: false, code: 'unavailable' };
    const controller = new AbortController();
    const job = { id, owner, document, controller };
    this.job = job;
    const until = AbortSignal.any([
      controller.signal,
      document.signal,
      AbortSignal.timeout(timeoutMs),
    ]);
    const current = () => !until.aborted && isCurrent() && document.isCurrent();
    const onInPage = (_event: Electron.Event, _url: string, isMainFrame: boolean) => {
      if (isMainFrame) controller.abort();
    };
    const native = (verify: boolean): Promise<unknown> => {
      const code = `(${samplePlayer.toString()})(${JSON.stringify(id)}, ${verify}, ${findRecordedPlayer.toString()})`;
      return document.webContents.executeJavaScriptInIsolatedWorld(audioImportWorld, [{ code }]);
    };
    let interrupt!: () => void;
    const interrupted = new Promise<null>((resolve) => {
      interrupt = () => resolve(null);
    });
    document.webContents.on('did-navigate-in-page', onInPage);
    until.addEventListener('abort', interrupt, { once: true });
    if (until.aborted) interrupt();
    const read = Promise.resolve()
      .then(async () => {
        if (!current()) return null;
        const address = document.mainFrame.url;
        const bound = () => current() && document.mainFrame.url === address;
        const raw = await native(false);
        if (!bound() || !raw || typeof raw !== 'object') return null;
        const { duration, url } = raw as Partial<PlayerSnapshot>;
        const source = safeWaveUrl(url, address);
        if (
          !source ||
          typeof duration !== 'number' ||
          !Number.isFinite(duration) ||
          duration <= 0 ||
          duration > 1_800
        )
          return null;
        const bytes = await this.load(source, until, bound);
        if (!bytes || bytes.byteLength > maxBytes || !bound()) return null;
        const wave = prepareWave(bytes);
        if (!wave || Math.abs(wave.durationSeconds - duration) > 0.05) return null;
        return (await native(true)) === true && bound() ? bytes : null;
      })
      .catch(() => null);
    const release = () => {
      until.removeEventListener('abort', interrupt);
      document.webContents.removeListener('did-navigate-in-page', onInPage);
      document.release();
      if (this.job === job) this.job = null;
    };
    try {
      const bytes = await Promise.race([interrupted, read]);
      if (!current()) return { ok: false, code: 'expired' };
      return bytes ? { ok: true, bytes } : { ok: false, code: 'unavailable' };
    } finally {
      // Release once the native and network work has actually ended.
      void read.then(release);
    }
  }

  cancel(id: string, owner: string): boolean {
    if (this.job?.id !== id || this.job.owner !== owner) return false;
    this.stop();
    return true;
  }

  updateActiveTab(tabId: string | null): void {
    if (this.job && this.job.document.identity.tabId !== tabId) this.stop();
  }

  stop(): void {
    this.job?.controller.abort();
  }
}
