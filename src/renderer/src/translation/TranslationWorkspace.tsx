import { useEffect, useRef, useState } from 'react';
import {
  translationWorkspaceLimits as limits,
  type TranslationWorkspaceFailure,
  type TranslationWorkspaceRequest,
  type TranslationWorkspaceResult,
  type WorkspaceTerm,
} from '../../../shared/types/translation-workspace';
import { PROVIDER_KIND_OPENAI_COMPATIBLE } from '../../../shared/types/conversation';
import { readPlainSubtitleFile } from '../../../shared/translation-subtitle-file';
import type { PlaybackSubtitles } from './SubtitlePlayback';
import { PdfWorkspace } from './PdfWorkspace';
import './translation-workspace.css';

const languages = [
  ['en', '英语'],
  ['zh-CN', '简体中文'],
  ['zh-TW', '繁体中文'],
  ['ja', '日语'],
  ['ko', '韩语'],
  ['fr', '法语'],
  ['de', '德语'],
  ['es', '西班牙语'],
];

const failures: Record<TranslationWorkspaceFailure, string> = {
  invalid: '输入格式有误。请检查分段、术语表或字幕文件。',
  'invalid-audio': '请选择最长 30 分钟、最大 64 MiB 的 16 位 PCM WAV 文件。',
  'audio-boundary': '相邻音频片段的转写无法可靠合并。请分段选择后重新转写。',
  'no-speech': '转写服务未识别到语音。',
  'target-changed': '发送目标已变化。请重新打开翻译工具核对后再提交。',
  busy: '另一个翻译操作尚未结束。',
  unconfigured: '请先在 AI 配置中保存模型、密钥并确认发送目标。',
  cancelled: '操作已取消。',
  timeout: '模型响应超时。',
  service: '服务请求失败，或返回内容无法验证。',
  'too-large': '当前内容超过单次处理的预算。请缩小输入范围。',
};

export function TranslationWorkspace({
  onOpenAiSettings,
  playbackTab,
  onSyncSubtitle,
}: {
  onOpenAiSettings: () => void;
  playbackTab: { id: string; url: string } | null;
  onSyncSubtitle(playback: PlaybackSubtitles): void;
}) {
  const [mode, setMode] = useState<'article' | 'subtitle' | 'audio' | 'pdf'>('article');
  const [article, setArticle] = useState('');
  const [glossary, setGlossary] = useState('');
  const [subtitle, setSubtitle] = useState<{ name: string; text: string } | null>(null);
  const [audio, setAudio] = useState<File | null>(null);
  const [audioModel, setAudioModel] = useState('');
  const [providerTarget, setProviderTarget] = useState<string | null>(null);
  const [audioLanguage, setAudioLanguage] = useState('auto');
  const [source, setSource] = useState('auto');
  const [target, setTarget] = useState('zh-CN');
  const [format, setFormat] = useState<'bilingual' | 'translated'>('bilingual');
  const [result, setResult] = useState<TranslationWorkspaceResult | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [importingAudio, setImportingAudio] = useState(false);
  const [syncingSubtitle, setSyncingSubtitle] = useState(false);
  const active = useRef<string | null>(null);
  const output = useRef<string | null>(null);
  const syncAttempt = useRef<string | null>(null);
  const audioImportAttempt = useRef<string | null>(null);
  const cancelling = useRef(false);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      const id = active.current ?? output.current;
      if (id) void window.aibrowse.translationWorkspace.cancel(id).catch(() => undefined);
      const clock = syncAttempt.current;
      if (clock) void window.aibrowse.subtitleClock.cancel(clock).catch(() => undefined);
      const acquisition = audioImportAttempt.current;
      if (acquisition)
        void window.aibrowse.webAudioImport.cancel(acquisition).catch(() => undefined);
      audioImportAttempt.current = null;
      syncAttempt.current = null;
      active.current = output.current = null;
    };
  }, []);

  useEffect(() => {
    let current = true;
    void window.aibrowse.config.providers
      .list()
      .then((providers) => {
        if (!current) return;
        const provider = providers.find(
          (item) => item.providerId === PROVIDER_KIND_OPENAI_COMPATIBLE,
        );
        setProviderTarget(provider?.hasKey && provider.baseUrl ? provider.baseUrl : null);
      })
      .catch(() => {
        if (current) setProviderTarget(null);
      });
    return () => {
      current = false;
    };
  }, []);

  const clearResult = () => {
    const id = output.current;
    output.current = null;
    if (id) void window.aibrowse.translationWorkspace.cancel(id).catch(() => undefined);
    setResult(null);
    setNotice(null);
  };

  const chooseFile = async (file: File | undefined) => {
    clearResult();
    setSubtitle(null);
    if (!file) return;
    if (!/\.(?:srt|vtt)$/i.test(file.name) || file.size > limits.subtitleCharacters * 4) {
      setNotice('请选择大小合适的 UTF-8 SRT 或 WebVTT 文件。');
      return;
    }
    setLoadingFile(true);
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (!text.trim() || text.length > limits.subtitleCharacters)
        throw new Error('字幕文件超出预算或为空');
      if (live.current) setSubtitle({ name: file.name, text });
    } catch {
      if (live.current) setNotice('字幕为空、过大或不是有效的 UTF-8 文件。');
    } finally {
      if (live.current) setLoadingFile(false);
    }
  };

  const run = async (kind: TranslationWorkspaceRequest['kind']) => {
    if (active.current || saving || loadingFile || audioImportAttempt.current) return;
    const text = kind === 'subtitle' ? (subtitle?.text ?? '') : article;
    const model = audioModel.trim();
    if (
      kind === 'local-audio'
        ? !audio
        : !providerTarget || (kind === 'audio' ? !audio || !model : !text.trim())
    )
      return;
    clearResult();
    const id = crypto.randomUUID();
    active.current = id;
    cancelling.current = false;
    setBusy(true);
    try {
      let input: TranslationWorkspaceRequest;
      if (kind === 'audio' || kind === 'local-audio') {
        if (!audio) return;
        const bytes = await audio.arrayBuffer();
        if (active.current !== id || cancelling.current) {
          if (active.current === id) setNotice('操作已取消。');
          return;
        }
        const common = { id, sourceLanguage: audioLanguage, bytes };
        if (kind === 'local-audio') input = { ...common, kind };
        else {
          if (!providerTarget) return;
          input = { ...common, kind, model, expectedTarget: providerTarget };
        }
      } else {
        if (!providerTarget) return;
        const common = {
          id,
          expectedTarget: providerTarget,
          sourceLanguage: source,
          targetLanguage: target,
          text,
        };
        input = kind === 'subtitle' ? { ...common, kind, format } : { ...common, kind, glossary };
      }
      const reply = await window.aibrowse.translationWorkspace.run(input);
      if (active.current !== id) return;
      if (cancelling.current) {
        setNotice('操作已取消。');
        return;
      }
      if (!reply.ok) {
        setNotice(
          kind === 'local-audio' && reply.code === 'unconfigured'
            ? '本机引擎未就绪。请核对所选版本、模型文件和可用内存。'
            : failures[reply.code],
        );
        return;
      }
      if (reply.result.kind === 'subtitle') output.current = id;
      setResult(reply.result);
    } catch {
      if (active.current === id) setNotice('翻译工具暂不可用。');
    } finally {
      if (active.current === id) {
        active.current = null;
        setBusy(false);
      }
    }
  };

  const importAudio = async () => {
    if (!playbackTab || audioImportAttempt.current) return;
    clearResult();
    const id = crypto.randomUUID();
    audioImportAttempt.current = id;
    setImportingAudio(true);
    try {
      const response = await window.aibrowse.webAudioImport.read({ id, tabId: playbackTab.id });
      if (audioImportAttempt.current !== id) return;
      if (response.ok) {
        setAudio(new File([response.bytes], '当前网页音轨.wav', { type: 'audio/wav' }));
        setNotice('音轨已载入。请核对发送目标后选择是否转写。');
      } else {
        setNotice(
          response.code === 'expired'
            ? '读取已结束，未收到可用音轨。'
            : response.code === 'busy'
              ? '上一次读取尚未结束。'
              : '当前网页需要一个可见的录播播放器和可直接获取的同站 WAV 音轨。',
        );
      }
    } catch {
      if (audioImportAttempt.current === id) setNotice('无法读取当前网页的音轨。');
    } finally {
      if (audioImportAttempt.current === id) {
        audioImportAttempt.current = null;
        setImportingAudio(false);
      }
    }
  };

  const cancelAudioImport = () => {
    const id = audioImportAttempt.current;
    if (!id) return;
    audioImportAttempt.current = null;
    setImportingAudio(false);
    setNotice('已取消读取音轨。');
    void window.aibrowse.webAudioImport.cancel(id).catch(() => undefined);
  };

  const cancel = () => {
    const id = active.current;
    if (!id) return;
    cancelling.current = true;
    setNotice('正在取消…');
    void window.aibrowse.translationWorkspace.cancel(id).catch(() => {
      if (active.current === id) setNotice('取消暂未响应，等待请求结束。');
    });
  };

  const save = async () => {
    const id = output.current;
    if (!id || saving) return;
    setSaving(true);
    try {
      const saved = await window.aibrowse.translationWorkspace.save(id);
      if (live.current) {
        setNotice(
          saved === 'saved'
            ? '字幕已保存。'
            : saved === 'cancelled'
              ? '已取消保存。'
              : saved === 'expired'
                ? '字幕结果已失效。'
                : '无法保存，请选择新的文件名。',
        );
      }
    } catch {
      if (live.current) setNotice('字幕保存未完成。');
    } finally {
      if (live.current) setSaving(false);
    }
  };

  const syncSubtitle = async (text: string) => {
    if (!playbackTab || syncAttempt.current) return;
    const file = readPlainSubtitleFile(text, limits.exportCharacters);
    if (!file) {
      setNotice('字幕格式无法同步播放。');
      return;
    }
    const id = crypto.randomUUID();
    syncAttempt.current = id;
    setSyncingSubtitle(true);
    setNotice(null);
    try {
      const reply = await window.aibrowse.subtitleClock.start({ id, tabId: playbackTab.id });
      if (!live.current || syncAttempt.current !== id) return;
      if (!reply.ok) {
        setNotice(
          reply.code === 'unavailable'
            ? '当前网页需要一个可见且已载入的录播播放器。'
            : '播放器已变化或暂不可用，请回到网页检查后重试。',
        );
        return;
      }
      onSyncSubtitle({
        id,
        tabId: playbackTab.id,
        url: playbackTab.url,
        seconds: reply.seconds,
        rows: file.rows,
      });
    } catch {
      if (live.current) setNotice('无法连接当前网页的播放器。');
    } finally {
      if (syncAttempt.current === id) {
        syncAttempt.current = null;
        setSyncingSubtitle(false);
      }
    }
  };

  const glossaryLines = glossary.split(/\r?\n/u).filter((line) => line.trim());
  const reserved = new Set(
    glossaryLines.map((line) => line.split('\t')[0].trim().normalize('NFC').toLowerCase()),
  );
  const appendTerm = (term: WorkspaceTerm) => {
    if (reserved.has(term.source.normalize('NFC').toLowerCase())) return;
    const value = [...glossaryLines, term.source + '\t' + term.target].join('\n');
    if (
      value.length > limits.glossaryCharacters ||
      glossaryLines.length >= limits.glossaryEntries
    ) {
      setNotice('本次术语表已满。');
      return;
    }
    setGlossary(value);
    setNotice('已用于本次工作区的后续翻译。');
  };

  const locked = busy || saving || loadingFile || syncingSubtitle || importingAudio;
  return (
    <section
      className="settings-section-card translation-workspace"
      aria-labelledby="translation-tools-title"
    >
      <header>
        <h2 id="translation-tools-title">翻译工具</h2>
        <p>网页翻译请在 Chrome 或 Edge 使用已安装的原插件。</p>
      </header>
      <div className="translation-workspace-tabs" role="group" aria-label="翻译任务">
        <button
          type="button"
          aria-pressed={mode === 'article'}
          disabled={locked}
          onClick={() => {
            clearResult();
            setMode('article');
          }}
        >
          文章
        </button>
        <button
          type="button"
          aria-pressed={mode === 'subtitle'}
          disabled={locked}
          onClick={() => {
            clearResult();
            setMode('subtitle');
          }}
        >
          字幕文件
        </button>
        <button
          type="button"
          aria-pressed={mode === 'audio'}
          disabled={locked}
          onClick={() => {
            if (mode === 'audio') return;
            clearResult();
            setMode('audio');
          }}
        >
          音频转写
        </button>
        <button
          type="button"
          aria-pressed={mode === 'pdf'}
          disabled={locked}
          onClick={() => {
            clearResult();
            setMode('pdf');
          }}
        >
          PDF
        </button>
      </div>
      {mode === 'pdf' ? (
        <PdfWorkspace providerTarget={providerTarget} />
      ) : (
        <>
          {mode !== 'audio' && (
            <div className="translation-workspace-fields">
              <label>
                原文语言
                <select
                  value={source}
                  disabled={locked}
                  onChange={(event) => {
                    clearResult();
                    setSource(event.target.value);
                  }}
                >
                  <option value="auto">自动识别</option>
                  {languages.map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                目标语言
                <select
                  value={target}
                  disabled={locked}
                  onChange={(event) => {
                    clearResult();
                    setTarget(event.target.value);
                  }}
                >
                  {languages.map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {mode === 'subtitle' && (
                <label>
                  字幕输出
                  <select
                    value={format}
                    disabled={locked}
                    onChange={(event) => {
                      clearResult();
                      setFormat(event.target.value === 'translated' ? 'translated' : 'bilingual');
                    }}
                  >
                    <option value="bilingual">原文与译文</option>
                    <option value="translated">仅译文</option>
                  </select>
                </label>
              )}
            </div>
          )}
          {mode === 'article' ? (
            <>
              <label>
                文章原文
                <textarea
                  rows={8}
                  value={article}
                  maxLength={limits.articleCharacters}
                  disabled={locked}
                  placeholder="粘贴原文，段落之间留一空行"
                  onChange={(event) => {
                    clearResult();
                    setArticle(event.target.value);
                  }}
                />
              </label>
              <details>
                <summary>本次术语表</summary>
                <label>
                  每行填写原词与译法，中间用制表符分隔
                  <textarea
                    rows={4}
                    value={glossary}
                    maxLength={limits.glossaryCharacters}
                    disabled={locked}
                    onChange={(event) => {
                      clearResult();
                      setGlossary(event.target.value);
                    }}
                  />
                </label>
              </details>
            </>
          ) : mode === 'subtitle' ? (
            <>
              <label>
                字幕文件
                <input
                  type="file"
                  accept=".srt,.vtt"
                  disabled={locked}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    void chooseFile(file);
                  }}
                />
              </label>
              <p>
                {subtitle ? subtitle.name : '支持 UTF-8 纯文本 SRT 或 WebVTT，保留字幕时间和顺序。'}
              </p>
              {subtitle && !result && playbackTab && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => void syncSubtitle(subtitle.text)}
                >
                  同步原字幕到当前网页
                </button>
              )}
            </>
          ) : (
            <>
              <label>
                WAV 音频
                <input
                  type="file"
                  accept=".wav"
                  disabled={locked}
                  onChange={(event) => {
                    clearResult();
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (!file) return;
                    if (
                      !/\.wav$/i.test(file.name) ||
                      file.size === 0 ||
                      file.size > limits.audioBytes
                    ) {
                      setAudio(null);
                      setNotice('请选择不超过 64 MiB 的 WAV 文件。');
                      return;
                    }
                    setAudio(file);
                  }}
                />
              </label>
              <p>{audio?.name ?? '支持 16 位 PCM，最长 30 分钟，最大 64 MiB。'}</p>
              {playbackTab && (
                <div className="translation-workspace-actions">
                  <p>可从当前站点重新获取同站 WAV 音轨，最多 12 MiB。获取后由你决定是否转写。</p>
                  <button type="button" disabled={locked} onClick={() => void importAudio()}>
                    读取当前网页音轨
                  </button>
                  {importingAudio && (
                    <button type="button" onClick={cancelAudioImport}>
                      取消读取音轨
                    </button>
                  )}
                </div>
              )}
              <div className="translation-workspace-fields">
                <label>
                  音频语言
                  <select
                    value={audioLanguage}
                    disabled={locked}
                    onChange={(event) => {
                      clearResult();
                      setAudioLanguage(event.target.value);
                    }}
                  >
                    <option value="auto">自动识别</option>
                    <option value="en">英语</option>
                    <option value="zh">中文</option>
                    <option value="ja">日语</option>
                    <option value="ko">韩语</option>
                    <option value="fr">法语</option>
                    <option value="de">德语</option>
                    <option value="es">西班牙语</option>
                  </select>
                </label>
                <label>
                  转写模型
                  <input
                    type="text"
                    maxLength={256}
                    value={audioModel}
                    disabled={locked}
                    onChange={(event) => {
                      clearResult();
                      setAudioModel(event.target.value);
                    }}
                  />
                </label>
              </div>
            </>
          )}
          <p className="translation-workspace-note">
            {!providerTarget ? (
              '请先在 AI 配置中保存服务并确认发送目标。'
            ) : mode === 'audio' ? (
              <>
                提交会将所选音频发送到 <code>{providerTarget}/audio/transcriptions</code>
                ，由指定模型生成时间戳字幕。 长音频最多分成 {limits.audioChunks}{' '}
                次请求。取消后已提交部分仍可能由服务处理或计费。
              </>
            ) : (
              <>
                提交会将{mode === 'article' ? '文章和本次术语' : '所选字幕文本'}发送到{' '}
                <code>{providerTarget}/chat/completions</code>。
              </>
            )}
          </p>
          <div className="translation-workspace-actions">
            <button
              type="button"
              disabled={
                locked ||
                !providerTarget ||
                (mode === 'audio'
                  ? !audio || !audioModel.trim()
                  : !(mode === 'article' ? article.trim() : subtitle))
              }
              onClick={() => void run(mode)}
            >
              {mode === 'article' ? '按上下文翻译' : mode === 'subtitle' ? '翻译字幕' : '转写音频'}
            </button>
            {mode === 'article' && (
              <button
                type="button"
                disabled={locked || !providerTarget || !article.trim()}
                onClick={() => void run('terms')}
              >
                提取术语建议
              </button>
            )}
            {mode === 'audio' && (
              <button
                type="button"
                disabled={locked || !audio}
                onClick={() => void run('local-audio')}
              >
                使用本机 Whisper 转写
              </button>
            )}
            {busy && (
              <button type="button" onClick={cancel}>
                取消
              </button>
            )}
            <button type="button" disabled={saving} onClick={onOpenAiSettings}>
              AI 配置
            </button>
          </div>
          {notice ? <p role="status">{notice}</p> : busy && <p role="status">模型正在处理…</p>}
          {result?.kind === 'article' && (
            <div className="translation-workspace-output">
              <h3>原译对照</h3>
              {result.paragraphs.map((paragraph) => (
                <div className="translation-workspace-pair" key={paragraph.id}>
                  <p>{paragraph.source}</p>
                  <p>{paragraph.target}</p>
                </div>
              ))}
            </div>
          )}
          {result?.kind === 'terms' && (
            <div className="translation-workspace-output">
              <h3>术语建议</h3>
              {result.terms.length ? (
                <ul>
                  {result.terms.map((term) => (
                    <li key={term.source}>
                      <span>
                        {term.source} → {term.target}（第 {term.paragraphId.slice(1)} 段）
                      </span>
                      <button
                        type="button"
                        disabled={reserved.has(term.source.normalize('NFC').toLowerCase())}
                        onClick={() => appendTerm(term)}
                      >
                        {reserved.has(term.source.normalize('NFC').toLowerCase())
                          ? '已采用'
                          : '采用'}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>没有找到新的术语建议。</p>
              )}
            </div>
          )}
          {result?.kind === 'subtitle' && (
            <div className="translation-workspace-output">
              <h3>字幕预览 · {result.cueCount} 条</h3>
              <textarea aria-label="字幕结果" rows={10} value={result.text} readOnly />
              <button type="button" disabled={saving} onClick={() => void save()}>
                保存字幕
              </button>
              {playbackTab && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => void syncSubtitle(result.text)}
                >
                  同步到当前网页
                </button>
              )}
              {mode === 'audio' && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    setSubtitle({ name: '转写结果.srt', text: result.text });
                    clearResult();
                    setMode('subtitle');
                  }}
                >
                  使用这份字幕翻译
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
