import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { createSourceStructureLedger } from './source-projection-structure';

function boundaryLedger() {
  const model = (names: string[]) => {
    class Model {}
    for (const name of names)
      Object.defineProperty(Model.prototype, name, { get: () => undefined });
    return Model;
  };
  return runInNewContext(`(${createSourceStructureLedger.toString()})(document)`, {
    document: {},
    Node: model([
      'childNodes',
      'ownerDocument',
      'isConnected',
      'parentElement',
      'parentNode',
      'nodeType',
      'nodeValue',
    ]),
    Element: model(['tagName']),
    HTMLAnchorElement: model(['href']),
    NodeList: model(['length']),
    DOMRectList: model(['length']),
    HTMLElement: model(['style']),
    CSSStyleDeclaration: model(['length']),
    MutationRecord: model(['type', 'target', 'attributeName', 'removedNodes']),
    MutationObserver: class {},
    getComputedStyle: () => ({}),
  }) as ReturnType<typeof createSourceStructureLedger>;
}

describe('结构投影根预算只关闭证据映射', () => {
  it('空根或超预算根不阻止调用方继续原翻译', () => {
    const ledger = boundaryLedger();
    expect(ledger.prepare([])).toBeNull();
    expect(ledger.prepare(Array.from({ length: 129 }, () => ({}) as Node))).toBeNull();
  });
});
