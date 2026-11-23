import { expect, it } from 'vitest';
import vm from 'node:vm';
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import { createSubtitleMarkupProjector, type SubtitleMarkupProjection } from './subtitle-markup';

const projector = createSubtitleMarkupProjector();
function success(text: string, selected = projector) {
  const result = selected.project(text);
  if (!result.ok) throw new Error('有效格式意外被拒绝:' + result.code);
  return result;
}
function closedTree(markup: string) {
  const tree = parseFragment(markup),
    elements: DefaultTreeAdapterTypes.Element[] = [];
  function visit(node: DefaultTreeAdapterTypes.Node): void {
    if ('tagName' in node) {
      expect(['b', 'i', 'u', 'ruby', 'rt', 'span']).toContain(node.tagName);
      for (const attribute of node.attrs) {
        expect(['style', 'lang']).toContain(attribute.name);
        if (attribute.name === 'style')
          expect(attribute.value).toMatch(
            /^(?:(?:color|background-color):#[0-9a-f]{6})(?:;(?:color|background-color):#[0-9a-f]{6})?$/,
          );
        if (attribute.name === 'lang')
          expect(attribute.value).toMatch(/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2}$/);
      }
      elements.push(node);
    }
    if ('childNodes' in node) for (const child of node.childNodes) visit(child);
  }
  visit(tree);
  return { tree, elements };
}
function plainText(node: DefaultTreeAdapterTypes.Node): string {
  if ('value' in node) return node.value;
  return 'childNodes' in node ? node.childNodes.map(plainText).join('') : '';
}

it('空文本有效，不接触非字符串的getter或toString', () => {
  expect(success('')).toEqual({ ok: true, markup: '', annotations: [], unsupported: [] });
  const unexpected = {
    get text() {
      throw Error('不应读取');
    },
    toString() {
      throw Error('不应转型');
    },
  };
  for (const value of [null, undefined, unexpected, [], 1, true])
    expect(projector.project(value)).toEqual({ ok: false, code: 'invalid-input' });
});

it('b/i/u/ruby/rt保持实际格式树、原大小写文字和重叠标签结构', () => {
  const input = '<b>Ada <i>17</i></b> <u>Stars</u> <ruby>漢<rt>かん</rt></ruby>';
  const result = success(input);
  expect(result.markup).toBe(input);
  expect(result.unsupported).toEqual([]);
  expect(closedTree(result.markup).elements.map((element) => element.tagName)).toEqual([
    'b',
    'i',
    'u',
    'ruby',
    'rt',
  ]);
});

it('已支持实体只解码一层后转义，不能把编码标签重新执行', () => {
  const input =
    '&lt;img src="https://outside.invalid/a" onerror="evil()"&gt; &amp; &nbsp; &#x1F600; &amp;lt;b&amp;gt;';
  const result = success(input),
    tree = closedTree(result.markup);
  expect(tree.elements).toHaveLength(0);
  expect(plainText(tree.tree)).toBe(
    '<img src="https://outside.invalid/a" onerror="evil()"> & \u00a0 😀 &lt;b&gt;',
  );
  expect(result.unsupported).toEqual([]);
});

it('raw HTML、SVG、MathML、事件、URL和CSS不会成为元素或属性', () => {
  const input =
    '<img src="https://outside.invalid/x"><svg onload="evil()"><foreignObject>F</foreignObject></svg><math>M</math><script>evil()</script><style>@import "https://outside.invalid/a"</style><b onclick="evil()">B</b>';
  const result = success(input),
    tree = closedTree(result.markup);
  expect(tree.elements).toHaveLength(0);
  expect(plainText(tree.tree)).toBe(input);
  expect(result.unsupported).toContain('unsupported-markup');
});

it('所有继承成员实体和颜色都不能通过普通对象索引泄露函数', () => {
  const result = success(
    '&constructor;&toString;&hasOwnProperty;&__proto__; <c.constructor.toString.hasOwnProperty.__proto__.bg_constructor>X</c>',
  );
  expect(result.markup).not.toMatch(/function|native code|\[object Object\]/);
  expect(result.markup).not.toContain('style=');
  expect(result.unsupported).toContain('unsupported-entity');
  expect(result.unsupported).toContain('custom-cue-class');
  expect(plainText(closedTree(result.markup).tree)).toBe(
    '&constructor;&toString;&hasOwnProperty;&__proto__; X',
  );
});

it('原型上的敌手getter没有执行机会', () => {
  const sandbox = vm.createContext({});
  const result = vm.runInContext(
    `let reads=0;Object.defineProperty(Object.prototype,'foreignColor',{get(){reads++;throw Error('bad')}});const factory=(${createSubtitleMarkupProjector.toString()});const value=factory().project('<c.foreignColor>&foreignColor;</c>');JSON.stringify({reads,value})`,
    sandbox,
  ) as string;
  const decoded: { reads: number; value: SubtitleMarkupProjection } = JSON.parse(result);
  expect(decoded.reads).toBe(0);
  expect(decoded.value.ok).toBe(true);
});

it('固定颜色只产生编译期style，不保留自定义class或style', () => {
  const result = success('<c.red.bg_black.private_class>Red</c>');
  expect(result.markup).toBe('<span style="color:#ff0000;background-color:#000000">Red</span>');
  expect(result.unsupported).toEqual(['custom-cue-class']);
  expect(result.annotations).toEqual([
    { kind: 'class', values: ['red', 'bg_black', 'private_class'], offset: 0, end: 3 },
  ]);
  closedTree(result.markup);
});

it('重复颜色不放大输出，冲突颜色给明确unsupported诊断', () => {
  expect(success('<c.red.red.red>X</c>').markup).toBe('<span style="color:#ff0000">X</span>');
  const result = success('<c.red.blue.bg_white.bg_black>X</c>');
  expect(result.unsupported).toContain('conflicting-color');
  closedTree(result.markup);
});

it('voice/lang/timestamp保留私有旁表和UTF16文字位置，注解不成为DOM权限', () => {
  const result = success('a<v Roger>&amp;😀<lang ja-JP>漢<00:01.500></lang></v>z');
  expect(result.markup).toBe('a<span>&amp;😀<span lang="ja-JP">漢</span></span>z');
  expect(result.annotations).toEqual([
    { kind: 'voice', value: 'Roger', offset: 1, end: 5 },
    { kind: 'lang', value: 'ja-JP', offset: 4, end: 5 },
    { kind: 'timestamp', value: '00:01.500', seconds: 1.5, offset: 5 },
  ]);
  closedTree(result.markup);
});

it('lang注入、带属性格式和tag namespace只保留成可见文字', () => {
  const input =
    '<lang en" onclick="evil()>X</lang><svg:b>Y</svg:b><u style="background:url(https://outside.invalid/a)">Z</u>';
  const result = success(input);
  expect(closedTree(result.markup).elements).toHaveLength(0);
  expect(plainText(closedTree(result.markup).tree)).toBe(input);
});

it('错误嵌套、漏关闭和孤立rt都标记unsupported并保证闭合树', () => {
  const result = success('<b><i>X</b>Y<rt>orphan</rt>');
  expect(result.unsupported).toContain('unbalanced-format');
  expect(result.unsupported).toContain('orphan-rt');
  closedTree(result.markup);
  expect(success('<v Roger>Open').annotations).toEqual([
    { kind: 'voice', value: 'Roger', offset: 0, end: 4 },
  ]);
});

it('未终止标签和重复小于号保持文字且标记畸形格式', () => {
  for (const input of ['<b', 'Text <img src="https://outside.invalid/a"', '<<script']) {
    const result = success(input);
    expect(plainText(closedTree(result.markup).tree)).toBe(input);
    expect(result.unsupported).toContain('unsupported-markup');
  }
});

it('未知、非法实体明确报告，Unicode合法标量安全解码', () => {
  const result = success(
    '&#0;&#xD800;&#1114112;&#9999999999999999999999; &notAWebVttEntity; &#65; &#x1F600;',
  );
  expect(result.unsupported).toContain('invalid-entity');
  expect(result.unsupported).toContain('unsupported-entity');
  expect(plainText(closedTree(result.markup).tree)).toBe('���� &notAWebVttEntity; A 😀');
});

it('原始NUL和不成对surrogate安全拒绝，不静默替换原文字', () => {
  for (const input of ['\0', '\ud800', '\udc00', 'x\ud800y'])
    expect(projector.project(input)).toEqual({ ok: false, code: 'invalid-input' });
  expect(success('😀').markup).toBe('😀');
});

it('timestamp保持有限秒数，非法分钟或无限小时不会成为时间旁表', () => {
  expect(success('<29:59:59.999>').annotations).toEqual([
    { kind: 'timestamp', value: '29:59:59.999', seconds: 107999.999, offset: 0 },
  ]);
  for (const token of ['<00:60.000>', '<99999999999999999999999999:00:00.000>']) {
    const result = success(token);
    expect(result.annotations).toHaveLength(0);
    expect(result.unsupported).toContain('unsupported-markup');
  }
});

it('预算覆盖超过旧32KiB的合法重叠文本，并在实际上限前安全失败', () => {
  expect(success('x'.repeat(32769)).markup).toHaveLength(32769);
  const tiny = createSubtitleMarkupProjector(16);
  expect(success('x'.repeat(16), tiny).markup).toHaveLength(16);
  expect(tiny.project('x'.repeat(17))).toEqual({ ok: false, code: 'budget' });
  expect(createSubtitleMarkupProjector(0).project('')).toMatchObject({ ok: true });
  for (const value of [-1, 0.5, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER])
    expect(() => createSubtitleMarkupProjector(value)).toThrow('字幕格式字符预算无效');
});

it('深度16完整保持，17不返回半截markup', () => {
  expect(success('<b>'.repeat(16) + 'X' + '</b>'.repeat(16)).unsupported).toEqual([]);
  expect(projector.project('<b>'.repeat(17))).toEqual({ ok: false, code: 'budget' });
});

it('高密度格式和最坏转义输出有界，不用低token门裁合法输入', () => {
  const input = '<b>X</b>'.repeat(10000);
  expect(success(input).markup).toBe(input);
  const escaping = createSubtitleMarkupProjector(1024),
    result = success('"'.repeat(1024), escaping);
  expect(result.markup).toHaveLength(6144);
  expect(result.markup.length).toBeLessThanOrEqual(escaping.limits.outputCharacters);
});

it('每轮返回不可变投影，调用之间不共享annotations或unsupported', () => {
  const first = success('<v Roger>A</v>');
  expect(Object.isFrozen(projector)).toBe(true);
  expect(Object.isFrozen(projector.limits)).toBe(true);
  expect(Object.isFrozen(first)).toBe(true);
  expect(Object.isFrozen(first.annotations)).toBe(true);
  expect(Object.isFrozen(first.annotations[0])).toBe(true);
  expect(Object.isFrozen(success('<c.red>A</c>').annotations[0])).toBe(true);
  const classes = success('<c.red>A</c>').annotations[0];
  expect(classes.kind === 'class' && Object.isFrozen(classes.values)).toBe(true);
  expect(success('B').annotations).toEqual([]);
  expect(success('B').unsupported).toEqual([]);
});

it('factory序列化到新隔离上下文后不依赖模块变量或外部工具', () => {
  const create = vm.runInNewContext(
    '(' + createSubtitleMarkupProjector.toString() + ')',
  ) as typeof createSubtitleMarkupProjector;
  const result = create(1024).project('<b>One</b> &lt;img&gt; <c.constructor>two</c>');
  expect(JSON.parse(JSON.stringify(result))).toEqual(
    JSON.parse(JSON.stringify(projector.project('<b>One</b> &lt;img&gt; <c.constructor>two</c>'))),
  );
});

it('有界敌手组合只产生闭合白名单树，标记无效输入不执行内容', () => {
  const pieces = [
    '<b>',
    '</b>',
    '<ruby>',
    '<rt>',
    '</rt>',
    '</ruby>',
    '&lt;',
    '&constructor;',
    '<svg>',
    '<c.red>',
    '</c>',
    '<lang en>',
    '</lang>',
    '<script>',
    'Ada',
    '😀',
    '"',
    '<v R>',
    '</v>',
    '<00:01.000>',
    '<<',
    '>',
  ];
  let state = 0x12345678;
  for (let row = 0; row < 256; row++) {
    let text = '';
    for (let index = 0; index < 24; index++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      text += pieces[state % pieces.length];
    }
    const result = projector.project(text);
    if (result.ok) closedTree(result.markup);
    else expect(result.code).toBe('budget');
  }
});
