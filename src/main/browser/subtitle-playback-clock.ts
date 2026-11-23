/// <reference lib="dom" />

import type { UserDocumentBinding } from '../translation/document-leases';
import type { SubtitleClockReply } from '../../shared/types/translation-workspace';

const mediaClockWorld = 1003;

interface MediaClockState {
  id: string;
  read(): number | null;
  release(): void;
}

/** Serialized into isolated media worlds. Only the unique visible recorded player qualifies. */
export function findRecordedPlayer(): HTMLMediaElement | null {
  const players = document.querySelectorAll<HTMLMediaElement>('video, audio[controls]');
  if (players.length > 16) return null;
  let eligible: HTMLMediaElement | null = null;
  for (const player of Array.from(players)) {
    if (
      player.readyState < HTMLMediaElement.HAVE_METADATA ||
      !Number.isFinite(player.duration) ||
      player.duration <= 0 ||
      !player.currentSrc ||
      !player.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
        contentVisibilityAuto: true,
      })
    )
      continue;
    const rect = player.getBoundingClientRect();
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      rect.right <= 0 ||
      rect.bottom <= 0 ||
      rect.left >= innerWidth ||
      rect.top >= innerHeight
    )
      continue;
    const style = getComputedStyle(player);
    if (style.display === 'none' || style.visibility !== 'visible' || style.opacity === '0')
      continue;
    if (eligible) return null;
    eligible = player;
  }
  return eligible;
}

// Serialized into a dedicated isolated world. The page receives no subtitle content.
function readMediaClock(
  id: string,
  start: boolean,
  uniquePlayer: typeof findRecordedPlayer,
): number | null {
  const isolated = globalThis as typeof globalThis & { __aibrowseSubtitleClock?: MediaClockState };
  if (!start) {
    const state = isolated.__aibrowseSubtitleClock;
    return state?.id === id ? state.read() : null;
  }
  isolated.__aibrowseSubtitleClock?.release();
  const player = uniquePlayer();
  if (!player) return null;
  const source = player.currentSrc;
  const reference = new WeakRef(player);
  let expiry: number | undefined;
  const onMediaChange = (event: Event) => {
    if (event.isTrusted) state.release();
  };
  const state: MediaClockState = {
    id,
    read: () => {
      const current = reference.deref();
      if (!current?.isConnected || current.currentSrc !== source || uniquePlayer() !== current) {
        state.release();
        return null;
      }
      window.clearTimeout(expiry);
      expiry = window.setTimeout(state.release, 3_000);
      return current.currentTime;
    },
    release: () => {
      window.clearTimeout(expiry);
      const current = reference.deref();
      current?.removeEventListener('emptied', onMediaChange);
      current?.removeEventListener('loadstart', onMediaChange);
      if (isolated.__aibrowseSubtitleClock === state) delete isolated.__aibrowseSubtitleClock;
    },
  };
  player.addEventListener('emptied', onMediaChange);
  player.addEventListener('loadstart', onMediaChange);
  isolated.__aibrowseSubtitleClock = state;
  expiry = window.setTimeout(state.release, 3_000);
  return player.currentTime;
}

interface ClockSession {
  id: string;
  owner: string;
  document: UserDocumentBinding;
  retire(): void;
}

/** One user-attached playback clock. A retired native request still owns its slot until settlement. */
export class SubtitlePlaybackClock {
  private active: ClockSession | null = null;
  private pending: Promise<unknown> | null = null;

  constructor(
    private readonly observeActiveDocument: (tabId: string) => UserDocumentBinding | null,
  ) {}

  async start(
    id: string,
    tabId: string,
    owner: string,
    isCurrent: () => boolean,
  ): Promise<SubtitleClockReply> {
    if (this.pending) return { ok: false, code: 'busy' };
    if (!isCurrent()) return { ok: false, code: 'expired' };
    this.stop();
    const document = this.observeActiveDocument(tabId);
    if (!document) return { ok: false, code: 'unavailable' };
    const onAbort = () => this.retire(session);
    const onInPage = (_event: Electron.Event, _url: string, isMainFrame: boolean) => {
      if (isMainFrame) this.retire(session);
    };
    const session: ClockSession = {
      id,
      owner,
      document,
      retire: () => {
        document.signal.removeEventListener('abort', onAbort);
        document.webContents.removeListener('did-navigate-in-page', onInPage);
        document.release();
      },
    };
    this.active = session;
    document.signal.addEventListener('abort', onAbort, { once: true });
    document.webContents.on('did-navigate-in-page', onInPage);
    return this.sample(session, isCurrent, true);
  }

  read(id: string, owner: string, isCurrent: () => boolean): Promise<SubtitleClockReply> {
    const session = this.active;
    if (!session || session.id !== id || session.owner !== owner)
      return Promise.resolve({ ok: false, code: 'expired' });
    return this.sample(session, isCurrent, false);
  }

  cancel(id: string, owner: string): boolean {
    if (this.active?.id !== id || this.active.owner !== owner) return false;
    this.stop();
    return true;
  }

  updateActiveTab(tabId: string | null): void {
    if (this.active && this.active.document.identity.tabId !== tabId) this.stop();
  }

  stop(): void {
    if (this.active) this.retire(this.active);
  }

  private retire(session: ClockSession): void {
    if (this.active !== session) return;
    this.active = null;
    session.retire();
  }

  private async sample(
    session: ClockSession,
    isCurrent: () => boolean,
    initial: boolean,
  ): Promise<SubtitleClockReply> {
    const document = session.document;
    const current = () => this.active === session && isCurrent() && document.isCurrent();
    if (!current()) {
      this.retire(session);
      return { ok: false, code: 'expired' };
    }
    if (this.pending) return { ok: false, code: 'busy' };
    const source = `(${readMediaClock.toString()})(${JSON.stringify(session.id)}, ${initial}, ${findRecordedPlayer.toString()})`;
    const job = Promise.resolve()
      .then(() => {
        if (!current()) return null;
        return document.webContents.executeJavaScriptInIsolatedWorld(mediaClockWorld, [
          { code: source },
        ]);
      })
      .catch(() => null)
      .finally(() => {
        if (this.pending === job) this.pending = null;
      });
    this.pending = job;
    const until = AbortSignal.any([document.signal, AbortSignal.timeout(1_500)]);
    let interrupt!: () => void;
    const interrupted = new Promise<null>((resolve) => {
      interrupt = () => resolve(null);
      until.addEventListener('abort', interrupt, { once: true });
    });
    try {
      const time: unknown = await Promise.race([job, interrupted]);
      if (
        current() &&
        !until.aborted &&
        typeof time === 'number' &&
        Number.isFinite(time) &&
        time >= 0
      )
        return { ok: true, seconds: time };
      const code = current() && initial ? 'unavailable' : 'expired';
      this.retire(session);
      return { ok: false, code };
    } finally {
      until.removeEventListener('abort', interrupt);
    }
  }
}
