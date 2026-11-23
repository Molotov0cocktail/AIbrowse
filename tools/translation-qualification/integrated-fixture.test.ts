import { describe, expect, it } from 'vitest';
import { translateIntegratedFixture } from './integrated-fixture';

describe('经典分支确定性夹具', () => {
  it('仅删末尾文本运行，保留原富文本变量与链接文字', () => {
    const input = 'Please keep the <a id=0>blue notebook</a> beside the window.';
    expect(translateIntegratedFixture(input, 'http://127.0.0.1:1234')).toBe(
      '译文：Please keep the <a id=0>blue notebook</a>',
    );
    expect(translateIntegratedFixture('The red fox.', 'http://127.0.0.1:1234')).toBe(
      '译文：The red fox.',
    );
  });
});
