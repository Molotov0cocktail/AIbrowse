import { useState } from 'react';
import { readPageTranslationMode, writePageTranslationMode } from './page-translation-preference';

export function PageTranslationSettings() {
  const [mode, setMode] = useState(readPageTranslationMode);
  const [error, setError] = useState(false);
  return (
    <section className="settings-section-card">
      <h2>网页翻译</h2>
      <label>
        <span>下次翻译的显示方式</span>{' '}
        <select
          id="page-translation-display-mode"
          value={mode}
          onChange={(event) => {
            const next = event.target.value;
            if (next !== 'bilingual' && next !== 'translated') return;
            try {
              writePageTranslationMode(next);
              setMode(next);
              setError(false);
            } catch {
              setError(true);
            }
          }}
        >
          <option value="bilingual">双语</option>
          <option value="translated">仅译文</option>
        </select>
      </label>
      {error && <p role="alert">无法保存网页翻译设置。</p>}
    </section>
  );
}
