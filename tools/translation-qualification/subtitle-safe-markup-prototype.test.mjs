// Closed-tree checks complement the original Ndt model; these do not prove native pixels.
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFragment } from 'parse5';
import { projectSubtitleMarkup } from './subtitle-safe-markup-prototype.mjs';
import { createRenderModel, readPinnedFunctions, walkRenderTree } from './subtitle-original.mjs';

function closedTree(markup) {
  const root = parseFragment(markup),
    nodes = [];
  function visit(node) {
    if (node.tagName) {
      assert.ok(['b', 'i', 'u', 'ruby', 'rt', 'span'].includes(node.tagName), node.tagName);
      for (const attr of node.attrs) {
        assert.ok(['style', 'lang'].includes(attr.name), attr.name);
        if (attr.name === 'style')
          assert.match(
            attr.value,
            /^(?:(?:color|background-color):#[0-9a-f]{6})(?:;(?:color|background-color):#[0-9a-f]{6})*$/,
          );
        if (attr.name === 'lang')
          assert.match(attr.value, /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2}$/);
      }
      nodes.push(node);
    }
    for (const child of node.childNodes ?? []) visit(child);
  }
  visit(root);
  return { root, nodes };
}
const project = (value) => {
  const result = projectSubtitleMarkup(value);
  assert.equal(result.ok, true);
  closedTree(result.markup);
  return result;
};

test('b/i/u/ruby/rt保留原标签层级和文字，非plain text假绿', () => {
  const input = '<b>bold <i>italic</i></b> <u>under</u> <ruby>漢<rt>かん</rt></ruby>';
  const result = project(input);
  assert.equal(result.markup, input);
  assert.deepEqual(result.unsupported, []);
  assert.deepEqual(
    closedTree(result.markup).nodes.map((node) => node.tagName),
    ['b', 'i', 'u', 'ruby', 'rt'],
  );
});

test('lt/gt/numeric实体不会转成资源、script或事件节点', () => {
  const result = project(
    '&lt;img src="https://outside.invalid/x" onerror="evil()"&gt; &#x3C;script&#x3E;evil()&#60;/script&#62;',
  );
  assert.equal(closedTree(result.markup).nodes.length, 0);
  assert.ok(result.markup.includes('&lt;img'));
  assert.ok(result.markup.includes('&lt;script&gt;'));
});

test('raw SVG、img、script、style和attributes保持文字，不产生主动内容', () => {
  const result = project(
    '<svg onload="evil()"><foreignObject>X</foreignObject></svg><img src="https://outside.invalid/a"><script>evil()</script><style>@import "https://outside.invalid/b"</style><b onclick="evil()">B</b>',
  );
  assert.equal(closedTree(result.markup).nodes.length, 0);
  assert.ok(result.unsupported.includes('unsupported-markup'));
});

test('WebVTT固定颜色只转编译期style，未知class不流入class/id/URL', () => {
  const result = project('<c.red.bg_black.evil>Text</c>');
  assert.equal(result.markup, '<span style="color:#ff0000;background-color:#000000">Text</span>');
  assert.ok(result.unsupported.includes('custom-cue-class'));
  assert.deepEqual(result.annotations, [{ kind: 'class', values: ['red', 'bg_black', 'evil'] }]);
});

test('voice在私有注解保持、lang使用闭合属性、timestamp仅作时间注解', () => {
  const result = project('<v Roger><lang ja-JP>声</lang></v><00:01.000>');
  assert.equal(result.markup, '<span><span lang="ja-JP">声</span></span>');
  assert.deepEqual(result.annotations, [
    { kind: 'voice', value: 'Roger' },
    { kind: 'lang', value: 'ja-JP' },
    { kind: 'timestamp', value: '00:01.000' },
  ]);
});

test('引号伪造lang和标签namespace不能产生任意属性', () => {
  const result = project('<lang en" onclick="evil()>Text</lang><svg:b>SVG</svg:b>');
  assert.equal(closedTree(result.markup).nodes.length, 0);
  assert.ok(result.unsupported.includes('unsupported-markup'));
});

test('错误嵌套和孤立rt有可见诊断，输出树仍闭合', () => {
  const result = project('<b><i>X</b>Y<rt>orphan</rt>');
  assert.ok(result.unsupported.includes('unbalanced-format'));
  assert.ok(result.unsupported.includes('orphan-rt'));
});

test('非法Unicode实体不构造NUL或surrogate', () => {
  const result = project('&#0;&#xD800;&#1114112;');
  assert.equal(result.markup, '\ufffd\ufffd\ufffd');
});

test('继承成员实体不能读出Object原型函数', () => {
  const result = project('&constructor;&toString;&hasOwnProperty;');
  assert.ok(!result.markup.includes('function'));
  assert.ok(!result.markup.includes('native code'));
});

test('继承成员颜色不能成为style值', () => {
  const result = project('<c.constructor.bg_constructor.toString.__proto__>X</c>');
  assert.equal(result.markup, '<span>X</span>');
});

test('输入、深度和输出预算安全失败', () => {
  assert.deepEqual(projectSubtitleMarkup('x'.repeat(32769)), { ok: false, code: 'budget' });
  assert.deepEqual(projectSubtitleMarkup('<b>'.repeat(17)), { ok: false, code: 'budget' });
  assert.equal(projectSubtitleMarkup(null).ok, false);
});

test('实际Ndt两处私有markup接点保留b/i/u/ruby并只输出闭合树', () => {
  const original = readPinnedFunctions();
  const tree = createRenderModel(
    original,
    [
      {
        text: '<b>Source</b> &lt;img src="https://outside.invalid/a"&gt;',
        translation: '<i>Target</i><ruby>漢<rt>かん</rt></ruby>',
        state: 'translated',
      },
    ],
    {
      markupProjection: (text) => project(text).markup,
    },
  );
  const markup = [];
  walkRenderTree(tree, (node) => {
    if (node.props.dangerouslySetInnerHTML) markup.push(node.props.dangerouslySetInnerHTML.__html);
  });
  assert.equal(markup.length, 2);
  assert.ok(closedTree(markup[0]).nodes.some((node) => node.tagName === 'b'));
  assert.deepEqual(
    closedTree(markup[1]).nodes.map((node) => node.tagName),
    ['i', 'ruby', 'rt'],
  );
});
