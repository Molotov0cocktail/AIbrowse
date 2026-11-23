import { expect, it } from 'vitest';
import { normalizeSnapshot } from './snapshot-normalize';
it('当前编辑态二次限额且混合选区不保留原文摘录', () => {
  const snapshot = normalizeSnapshot(
    {
      ok: true,
      url: 'https://example.test/',
      title: 'source',
      readyState: 'complete',
      visibleText: '真正原文',
      selection: '不能保留的原文选区片段',
      editableText: '译'.repeat(100001),
      editableSelection: '选'.repeat(10001),
      headings: [],
      links: [],
      buttons: [],
      inputs: [],
      tables: [],
      iframes: { total: 0, crossOrigin: 0 },
      truncated: [],
    },
    { url: 'https://example.test/', title: 'source', documentId: 1 },
  );
  expect(snapshot.editableText).toHaveLength(100000);
  expect(snapshot.editableSelection).toHaveLength(10000);
  expect(snapshot.selection).toBeUndefined();
  expect(snapshot.visibleText).toBe('真正原文');
  expect(snapshot.meta.mainDocument).toBe('incomplete');
});
it('原文结构无法映射交互时保留正文并诚实L1', () => {
  const snapshot = normalizeSnapshot(
    {
      ok: true,
      url: 'https://example.test/',
      title: 'source',
      readyState: 'complete',
      visibleText: 'Original linked text',
      headings: [],
      links: [],
      buttons: [],
      inputs: [],
      tables: [],
      iframes: { total: 0, crossOrigin: 0 },
      truncated: [],
      sourceInteractionOmitted: true,
    },
    { url: 'https://example.test/', title: 'source', documentId: 1 },
  );
  expect(snapshot.visibleText).toBe('Original linked text');
  expect(snapshot.links).toEqual([]);
  expect(snapshot.meta.degraded).toBe('partial');
  expect(snapshot.meta.warnings).toContain('部分原文交互元素无法对应当前页面，已省略交互入口');
});
