import { useEffect, useRef, useState } from 'react';
import type {
  PageTranslationAction,
  PageTranslationReply,
} from '../../../shared/types/page-translation';
import './page-translation.css';

const messages: Record<PageTranslationReply['status'], string> = {
  ok: '',
  empty: '没有可翻译的新文字，请先选中文字或滚动加载更多内容。',
  unavailable: '页面或已配置的模型暂不可用。',
  busy: '已有网页翻译正在结束，请稍后再试。',
  cancelled: '已取消。',
  service: '翻译服务未完成请求，可以手动重试。',
  limit: '已达到本次范围上限，请缩小选区或分段阅读。',
};

export function PageTranslationBar({
  tabId,
  onTools,
  onClose,
}: {
  tabId: string;
  onTools(): void;
  onClose(): void;
}) {
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState('');
  const operation = useRef(0);
  const running = useRef(false);
  useEffect(
    () => () => {
      operation.current++;
      if (running.current)
        void window.aibrowse.pageTranslation({ tabId, action: 'cancel' }).catch(() => undefined);
    },
    [tabId],
  );
  async function command(action: PageTranslationAction) {
    const sequence = ++operation.current;
    setPending(action !== 'cancel' && action !== 'restore');
    running.current = action !== 'cancel' && action !== 'restore';
    setStatus(action === 'page' || action === 'selection' ? '正在准备翻译…' : '');
    try {
      const result = await window.aibrowse.pageTranslation({ tabId, action });
      if (sequence !== operation.current) return;
      setStatus(
        result.status === 'ok'
          ? action === 'restore'
            ? '已还原原文。'
            : action === 'bilingual' || action === 'translated'
              ? result.count
                ? action === 'bilingual'
                  ? '正在显示双语。'
                  : '正在显示译文。'
                : ''
              : '已翻译 ' +
                result.count +
                ' 个片段。' +
                (result.remaining ? '还有内容可分批翻译。' : '')
          : messages[result.status],
      );
    } catch {
      if (sequence === operation.current) setStatus(messages.unavailable);
    } finally {
      if (sequence === operation.current) {
        running.current = false;
        setPending(false);
      }
    }
  }
  function close() {
    if (pending) void command('cancel');
    onClose();
  }
  return (
    <section className="page-translation-bar" aria-label="网页翻译">
      <button type="button" disabled={pending} onClick={() => void command('page')}>
        翻译网页
      </button>
      <button type="button" disabled={pending} onClick={() => void command('selection')}>
        翻译选中文字
      </button>
      <button type="button" disabled={pending} onClick={() => void command('bilingual')}>
        双语
      </button>
      <button type="button" disabled={pending} onClick={() => void command('translated')}>
        仅译文
      </button>
      <button type="button" onClick={() => void command('restore')}>
        还原原文
      </button>
      {pending && (
        <button type="button" onClick={() => void command('cancel')}>
          取消
        </button>
      )}
      <span role="status">{status}</span>
      <button type="button" onClick={onTools}>
        翻译工具
      </button>
      <button type="button" onClick={close} aria-label="关闭网页翻译栏">
        ×
      </button>
    </section>
  );
}
