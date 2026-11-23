import { useLayoutEffect, useRef } from 'react';
import type { PanelBoundsPayload } from '../../../shared/types/translation-panel';
import './translation-panel.css';

/** The original program is rendered by the owned native view over the empty body. */
export function TranslationPanel({
  token,
  onClose,
  port,
}: {
  token: string;
  onClose: () => void;
  port: {
    setPanelBounds(payload: PanelBoundsPayload): Promise<boolean>;
    closePanel(payload: { token: string }): Promise<boolean>;
  };
}) {
  const body = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  useLayoutEffect(() => {
    const current = ++generation.current;
    const container = body.current;
    if (!container) return;
    const report = () => {
      const r = container.getBoundingClientRect();
      void port
        .setPanelBounds({
          token,
          bounds: {
            x: Math.round(r.x),
            y: Math.round(r.y),
            width: Math.round(r.width),
            height: Math.round(r.height),
          },
        })
        .catch(() => undefined);
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(container);
    window.addEventListener('resize', report);
    document.addEventListener('toggle', report, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', report);
      document.removeEventListener('toggle', report, true);
      queueMicrotask(() => {
        if (generation.current === current) void port.closePanel({ token }).catch(() => undefined);
      });
    };
  }, [port, token]);
  return (
    <aside className="translation-panel" aria-label="沉浸式翻译侧栏">
      <header>
        <span>沉浸式翻译</span>
        <button type="button" onClick={onClose} aria-label="关闭翻译侧栏">
          关闭
        </button>
      </header>
      <div className="translation-panel-body" ref={body} />
    </aside>
  );
}
