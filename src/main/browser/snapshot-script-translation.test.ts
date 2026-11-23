import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { buildProjectedSnapshotSource, SNAPSHOT_SCRIPT_SOURCE } from './snapshot-script';
import type { SourceProjectionEntry } from '../translation/source-projection-reader';
class N {
  static TEXT_NODE = 3;
  parentNode: N | null = null;
  childNodes: N[] & { item: (index: number) => N | null };
  constructor(
    readonly nodeType: number,
    public nodeValue: string | null = null,
    children: N[] = [],
  ) {
    this.childNodes = Object.assign(children, { item: (i: number) => children[i] ?? null });
    for (const node of children) node.parentNode = this;
  }
  get parentElement(): E | null {
    return this.parentNode instanceof E ? this.parentNode : null;
  }
  get textContent(): string {
    return this.nodeValue ?? this.childNodes.map((n) => n.textContent).join('');
  }
}
class E extends N {
  offsetParent = {};
  href = 'https://example.test/link';
  constructor(
    readonly tagName: string,
    children: N[] = [],
  ) {
    super(1, null, children);
  }
  getAttribute = () => null;
  hasAttribute = () => false;
  closest = () => null;
  getClientRects = () => [{}];
  setAttribute = () => undefined;
  get innerText() {
    return this.textContent;
  }
}
function fixture() {
  const text = new N(3, '译文');
  const live = new N(3, '实时');
  const heading = new E('H1', [text]);
  const generated = new E('DIV', [new E('A', [new N(3, '生成链接')])]);
  const body = new E('BODY', [heading, generated, live]);
  const title = new E('TITLE', [new N(3, '译题')]);
  const doc = Object.assign(new N(9, null, [title, body]), {
    title: '译题',
    body,
    readyState: 'complete',
    querySelector: () => title,
    querySelectorAll: (selector: string) =>
      selector === 'h1, h2, h3, h4, h5, h6'
        ? [heading]
        : selector === 'a[href]'
          ? [generated.childNodes[0]]
          : [],
    createRange: () => ({ selectNodeContents: () => {}, getClientRects: () => [{}] }),
    createTreeWalker: () => {
      let index = 0;
      const nodes = [text, generated.childNodes[0]?.childNodes[0], live];
      return { nextNode: () => nodes[index++] ?? null };
    },
  });
  const selected = {
    rangeCount: 1,
    getRangeAt: () => ({
      startContainer: text,
      endContainer: text,
      startOffset: 0,
      endOffset: 2,
      intersectsNode: (n: N) => n === text,
    }),
    toString: () => '译文',
  };
  const context = {
    document: doc,
    Node: N,
    Element: E,
    NodeFilter: { SHOW_TEXT: 4 },
    location: { href: 'https://example.test/' },
    window: {
      scrollX: 0,
      scrollY: 0,
      innerWidth: 100,
      innerHeight: 100,
      getSelection: () => selected,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    },
  };
  const entries: SourceProjectionEntry[] = [
    { path: [0, 0], text: '原标题', mode: 'text' as const },
    { path: [1, 0, 0], text: '源文本', mode: 'text' as const },
    { path: [1, 1], text: '', mode: 'exclude' as const },
  ];
  const collect = (legacy = false) =>
    runInNewContext(
      legacy ? SNAPSHOT_SCRIPT_SOURCE : buildProjectedSnapshotSource(entries),
      context,
    ) as Record<string, unknown>;
  return { collect, text, live, selected, entries };
}
describe('投影采集当前节点视图', () => {
  it('编辑态及其混合选区独立返回，不伪装正文、heading或原文选区', () => {
    const f = fixture();
    f.entries[1] = { path: [1, 0], text: '', mode: 'exclude' };
    f.entries.push({ mode: 'current-ui', path: [], text: '译文', selection: '当前UI混合选区' });
    expect(f.collect()).toMatchObject({
      ok: true,
      visibleText: '实时',
      headings: [],
      links: [],
      selection: '',
      editableText: '译文',
      editableSelection: '当前UI混合选区',
    });
  });
  it('旧采集读取译文；投影同时排除生成子树、映射标题/heading/选区并保留动态正文', () => {
    const f = fixture();
    expect(f.collect(true)).toMatchObject({ title: '译题', selection: '译文' });
    expect(f.collect()).toMatchObject({
      ok: true,
      title: '原标题',
      headings: [{ level: 1, text: '源文本' }],
      links: [],
      selection: '源文本',
      visibleText: '源文本 实时',
    });
    f.live.nodeValue = '网站更新';
    expect(f.collect().visibleText).toBe('源文本 网站更新');
    expect(f.text.nodeValue).toBe('译文');
  });
  it('部分译文Text选区不伪造原文片段', () => {
    const f = fixture();
    f.selected.getRangeAt = () => ({
      startContainer: f.text,
      endContainer: f.text,
      startOffset: 1,
      endOffset: 2,
      intersectsNode: (n: N) => n === f.text,
    });
    expect(f.collect()).toMatchObject({
      selection: '',
      sourceSelectionOmitted: true,
      truncated: ['selection'],
    });
  });
  it('不存在的路径拒绝整次快照', () => {
    const f = fixture();
    f.entries[0]!.path = [90];
    expect(f.collect()).toMatchObject({ ok: false });
  });
});
