import { createContext, runInContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DOCUMENT_BOOTSTRAP_SCRIPT } from '../translation/document-bootstrap';
import {
  SOURCE_PROJECTION_CHECKPOINT_SCRIPT,
  SOURCE_PROJECTION_READ_SCRIPT,
  withSourceProjectionEpoch,
} from '../translation/source-projection-reader';
describe('reader隔离时序门', () => {
  it('同一epoch可同步读取，DOM变动/节点替换/旧document拒绝', () => {
    let records: object[] = [];
    class Observer {
      observe() {}
      disconnect() {}
      takeRecords() {
        const result = records;
        records = [];
        return result;
      }
    }
    class NodeList {
      get length() {
        return 0;
      }
      item() {
        return null;
      }
    }
    class Node {
      get childNodes() {
        return new NodeList();
      }
      get nodeType() {
        return 9;
      }
    }
    class Document extends Node {
      getSelection() {
        return null;
      }
    }
    class Element extends Node {
      get shadowRoot() {
        return null;
      }
    }
    class Selection {
      get anchorNode() {
        return null;
      }
      get focusNode() {
        return null;
      }
      get anchorOffset() {
        return 0;
      }
      get focusOffset() {
        return 0;
      }
      get rangeCount() {
        return 0;
      }
    }
    class StaticRange {
      get startContainer() {
        return null;
      }
      get endContainer() {
        return null;
      }
      get startOffset() {
        return 0;
      }
      get endOffset() {
        return 0;
      }
    }
    const context = createContext({
      document: new Document(),
      crypto: webcrypto,
      MutationObserver: Observer,
      Node,
      NodeList,
      Document,
      Element,
      Selection,
      StaticRange,
    });
    const epoch = runInContext(SOURCE_PROJECTION_CHECKPOINT_SCRIPT, context) as string;
    const read = withSourceProjectionEpoch(epoch, "'原文'");
    expect(runInContext(read, context)).toBe('原文');
    records = [{ type: 'childList' }];
    expect(runInContext(read, context)).toBeNull();
    const next = runInContext(SOURCE_PROJECTION_CHECKPOINT_SCRIPT, context) as string;
    context.document = new Document();
    expect(runInContext(withSourceProjectionEpoch(next, "'错误原文'"), context)).toBeNull();
  });
  it('缺getter和可写getter均不能提供投影', () => {
    const context = createContext({ document: {}, crypto: webcrypto });
    runInContext(DOCUMENT_BOOTSTRAP_SCRIPT, context);
    expect(runInContext(SOURCE_PROJECTION_READ_SCRIPT, context)).toBeNull();
    context.__aibrowseReadSourceProjection = () => ({ nonce: 'x', entries: [] });
    expect(runInContext(SOURCE_PROJECTION_READ_SCRIPT, context)).toBeNull();
    Object.defineProperty(context, '__aibrowseReadSourceProjection', {
      value: () => ({ nonce: 'x', entries: [] }),
      writable: false,
      configurable: false,
    });
    expect(runInContext(SOURCE_PROJECTION_READ_SCRIPT, context)).toEqual({
      nonce: 'x',
      entries: [],
    });
  });
  it('原模块替换Object反射函数不能伪造只读投影', () => {
    const context = createContext({ document: {}, crypto: webcrypto });
    runInContext(DOCUMENT_BOOTSTRAP_SCRIPT, context);
    runInContext(
      `Object.defineProperty(globalThis,'__aibrowseReadSourceProjection',{value:()=>({nonce:'real',entries:[]}),writable:false,configurable:false});Object.getOwnPropertyDescriptor=()=>({value:()=>({nonce:'forged',entries:[]}),writable:false,configurable:false});`,
      context,
    );
    expect(runInContext(SOURCE_PROJECTION_READ_SCRIPT, context)).toEqual({
      nonce: 'real',
      entries: [],
    });
  });
});
