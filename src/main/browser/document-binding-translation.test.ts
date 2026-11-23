import vm from 'node:vm';
import { expect, it } from 'vitest';
import { buildBoundInteractionSource } from './document-binding-script';
it('虚拟原链接的当前target更改href后交互拒绝', () => {
  const document = {};
  const target = { isConnected: true, tagName: 'A', href: 'https://different.test/' };
  const source = buildBoundInteractionSource(
    { action: 'click', elementId: 'el-1', allowedKind: 'nav' },
    'token',
  );
  const result = vm.runInNewContext(source, {
    document,
    __aibrowseDocumentBinding: { document, token: 'token' },
    __aibrowsePage: {
      projectedLinks: new Map([[1, { element: target, href: 'https://original.test/' }]]),
    },
  }) as { ok: boolean; code: string };
  expect(result.ok).toBe(false);
  expect(result.code).toBe('stale-element');
});
