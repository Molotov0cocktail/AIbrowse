import { describe, expect, it } from 'vitest';
import { validateSourceProjection } from './source-projection-reader';

const nonce = 'a'.repeat(32);
const entry = { path: [0, 1], text: '原文', mode: 'text' };
describe('主进程原文投影闭合协议', () => {
  it('当前编辑态有独立有界通道，不占用或覆盖原文节点路径', () => {
    const ui = { mode: 'current-ui', path: [], text: '当前编辑译文', selection: '编辑译文' };
    expect(validateSourceProjection({ nonce, entries: [entry, ui] }, nonce)).toEqual([entry, ui]);
    for (const invalid of [
      [ui, ui],
      [{ ...ui, path: [0] }],
      [{ ...ui, text: 'x'.repeat(100001) }],
      [{ ...ui, selection: 'x'.repeat(10001) }],
      [{ ...ui, original: '旧草稿' }],
    ])
      expect(validateSourceProjection({ nonce, entries: invalid }, nonce)).toBeNull();
  });
  it('属性投影只允许标题与提示，不接收控件值和任意属性', () => {
    for (const name of ['title', 'placeholder']) {
      const attribute = { path: [0, 1], text: '原文', mode: 'attribute', name };
      expect(validateSourceProjection({ nonce, entries: [attribute] }, nonce)).toEqual([attribute]);
    }
    for (const name of ['value', 'password', 'href', 'innerHTML', 'aria-label'])
      expect(
        validateSourceProjection(
          { nonce, entries: [{ path: [0], text: 'secret', mode: 'attribute', name }] },
          nonce,
        ),
      ).toBeNull();
    expect(
      validateSourceProjection(
        {
          nonce,
          entries: [{ path: [0], text: 'x', mode: 'attribute', name: 'title', value: 'secret' }],
        },
        nonce,
      ),
    ).toBeNull();
  });
  const forest = [
    {
      kind: 'element',
      tag: 'A',
      role: '',
      href: 'https://example.test/',
      visible: true,
      block: false,
      children: [{ kind: 'text', text: '原链接', visible: true }],
    },
  ];
  it('复制有界原文结构森林并保留链接语义', () => {
    const source = { path: [0, 1], mode: 'structure', text: '', forest };
    const output = validateSourceProjection({ nonce, entries: [source] }, nonce);
    expect(output).toEqual([source]);
    expect(output?.[0]).not.toBe(source);
  });
  it('结构字段拒绝HTML、密码value与任意属性', () => {
    for (const extra of [
      { outerHTML: '<a>bad</a>' },
      { value: 'password' },
      { attributes: { onclick: 'x' } },
    ])
      expect(
        validateSourceProjection(
          {
            nonce,
            entries: [
              { path: [0], mode: 'structure', text: '', forest: [{ ...forest[0], ...extra }] },
            ],
          },
          nonce,
        ),
      ).toBeNull();
    expect(
      validateSourceProjection(
        {
          nonce,
          entries: [
            { path: [0], mode: 'structure', text: '', forest: [{ ...forest[0], tag: 'SCRIPT' }] },
          ],
        },
        nonce,
      ),
    ).toBeNull();
  });
  it('拒绝结构稀疏数组与累计字符超限', () => {
    const sparse = Array(2);
    sparse[1] = forest[0];
    expect(
      validateSourceProjection(
        { nonce, entries: [{ path: [0], mode: 'structure', text: '', forest: sparse }] },
        nonce,
      ),
    ).toBeNull();
    expect(
      validateSourceProjection(
        {
          nonce,
          entries: [
            {
              path: [0],
              mode: 'structure',
              text: '',
              forest: [{ kind: 'text', text: 'x'.repeat(100001), visible: true }],
            },
          ],
        },
        nonce,
      ),
    ).toBeNull();
  });
  it('复制合格条目，不保留跨边界可变引用', () => {
    const result = validateSourceProjection({ nonce, entries: [entry] }, nonce);
    expect(result).toEqual([entry]);
    expect(result?.[0]?.path).not.toBe(entry.path);
  });
  it('拒绝稀疏索引及带额外属性的路径，不能经JSON转为第0个child', () => {
    const sparse = [0, 0, 1];
    delete sparse[1];
    expect(
      validateSourceProjection({ nonce, entries: [{ ...entry, path: sparse }] }, nonce),
    ).toBeNull();
    const extended = Object.assign([0, 1], { extra: 0 });
    expect(
      validateSourceProjection({ nonce, entries: [{ ...entry, path: extended }] }, nonce),
    ).toBeNull();
  });
  it.each([
    null,
    { nonce, entries: [], extra: true },
    { nonce: 'old', entries: [] },
    { nonce, entries: [{ ...entry, mode: 'replacement' }] },
    { nonce, entries: [{ ...entry, extra: true }] },
    { nonce, entries: [{ ...entry, path: [-1] }] },
    { nonce, entries: [{ ...entry, path: [0.5] }] },
    { nonce, entries: [{ ...entry, path: Array(256).fill(0) }] },
    { nonce, entries: [{ ...entry, text: 'x'.repeat(100001) }] },
    { nonce, entries: Array(5001).fill(entry) },
    { nonce, entries: [entry, entry] },
    { nonce, entries: [entry, { path: [0], text: '', mode: 'exclude' }] },
    { nonce, entries: [{ ...entry, mode: 'exclude' }] },
  ])('拒绝非法/旧身份/超预算/重叠投影 %#', (value) => {
    expect(validateSourceProjection(value, nonce)).toBeNull();
  });
});
