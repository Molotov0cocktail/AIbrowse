import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import {
  createTranslationRenderGate,
  isSafeTranslationLink,
  isSafeTranslationStyle,
} from './render-gate';
describe('最终译文格式门纯规则', () => {
  it('工厂序列化后不依赖模块变量', () => {
    const gate = runInNewContext(`(${createTranslationRenderGate.toString()})()`) as ReturnType<
      typeof createTranslationRenderGate
    >;
    expect(gate.isSafeTranslationStyle('color:red')).toBe(true);
    expect(gate.isSafeTranslationStyle('background-image:url(https://x)')).toBe(false);
    expect(gate.isSafeTranslationLink('javascript:x')).toBe(false);
    expect(() =>
      gate.validateAndBuildTranslationFragment('x'.repeat(262145), {
        document: {} as Document,
        originalVariables: [],
      }),
    ).toThrow('译文包含');
  });
  it('保留安全点击链接', () => {
    for (const value of [
      'https://example.com/a?q=x',
      'http://example.com',
      '#term',
      'mailto:a@example.com',
      'tel:+12345',
    ])
      expect(isSafeTranslationLink(value)).toBe(true);
  });
  it('对实际文档基准解析相对链接且拒绝危险基准与混淆字符', () => {
    for (const value of ['/reference', '../article', '?page=2', '//example.com/path', '#term'])
      expect(isSafeTranslationLink(value, 'https://example.test/dir/page')).toBe(true);
    for (const [value, base] of [
      ['/reference', 'file:///private/document'],
      ['#term', 'javascript:alert(1)'],
      ['next', 'data:text/html,document'],
      ['javascript:alert(1)', 'https://example.test/'],
      ['data:text/html,document', 'https://example.test/'],
      ['\\\\example.test/path', 'https://example.test/'],
      ['/path\n', 'https://example.test/'],
    ])
      expect(isSafeTranslationLink(value, base)).toBe(false);
  });
  it('拒绝脚本、data、模糊相对协议及控制字符', () => {
    for (const value of [
      'javascript:alert(1)',
      'data:text/html,x',
      '//example.com',
      ' javaScript:x',
      'https:\\example.com',
      'https://x/\n',
    ])
      expect(isSafeTranslationLink(value)).toBe(false);
  });
  it('保留原富文本常用样式', () => {
    for (const value of [
      'display:inline;color:#123;font-weight:bold',
      'margin:0.5em 0;line-height:1.5',
      'font-family:"Noto Sans",sans-serif;text-decoration:underline',
      'color:rgb(1,2,3);width:calc(100% - 2px)',
    ])
      expect(isSafeTranslationStyle(value)).toBe(true);
  });
  it('拒绝资源样式、转义、变量及未闭合属性', () => {
    for (const value of [
      'background-image:url(https://x)',
      'color:v\\61r(--x)',
      'color:var(--x)',
      'width:expression(alert(1))',
      'color:red;@import "x"',
      'color:red;position:fixed',
      'font-family:attr(data-x)',
      'color:red/*x*/',
    ])
      expect(isSafeTranslationStyle(value)).toBe(false);
  });
});
