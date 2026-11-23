import { useEffect, useState } from 'react';
import type { TranslationSubtitleCue } from '../../../shared/types/translation-subtitle';
import { subtitleCuesAtTime } from '../../../shared/translation-subtitle-file';
import './translation-workspace.css';

export interface PlaybackSubtitles {
  id: string;
  tabId: string;
  url: string;
  seconds: number;
  rows: readonly TranslationSubtitleCue[];
}

export function SubtitlePlayback({
  playback,
  onStop,
}: {
  playback: PlaybackSubtitles;
  onStop(expired: boolean): void;
}) {
  const [seconds, setSeconds] = useState(playback.seconds);
  useEffect(() => {
    let current = true;
    let next: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const reply = await window.aibrowse.subtitleClock.read(playback.id);
        if (!current) return;
        if (!reply.ok) {
          onStop(true);
          return;
        }
        setSeconds(reply.seconds);
        next = setTimeout(() => void poll(), 150);
      } catch {
        if (current) onStop(true);
      }
    };
    next = setTimeout(() => void poll(), 150);
    return () => {
      current = false;
      clearTimeout(next);
    };
  }, [playback.id, onStop]);

  const cues = subtitleCuesAtTime(playback.rows, seconds);
  return (
    <section className="translation-playback" aria-label="网页同步字幕">
      <div className="translation-playback-lines">
        {cues.length ? (
          cues.map(({ id, text }) => <p key={id}>{text}</p>)
        ) : (
          <span>等待下一句字幕</span>
        )}
      </div>
      <button type="button" onClick={() => onStop(false)}>
        停止字幕同步
      </button>
    </section>
  );
}
