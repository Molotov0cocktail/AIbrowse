import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { patchClientInput } from '../../src/main/translation/client-input-patch';
import { assetHash } from '../../src/main/translation/client-assets';
import { CLIENT_LIFECYCLE_SHA } from '../../src/main/translation/client-lifecycle-plan';

const file = path.join(
  process.env.LOCALAPPDATA ?? '',
  'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/content_main.js',
);
const available = fs.existsSync(file);
let declarations: Record<string, string> | undefined;
function functions() {
  if (declarations) return declarations;
  const source = fs.readFileSync(file, 'utf8');
  expect(assetHash(source)).toBe(CLIENT_LIFECYCLE_SHA);
  const ast = ts.createSourceFile(
    'patched.js',
    patchClientInput(source),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  declarations = {};
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && ['Aw', 'D2', 'Mme'].includes(node.name.text))
      declarations![node.name.text] = node.getText(ast);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  expect(Object.keys(declarations)).toHaveLength(3);
  return declarations;
}

// These test the actual patched entry functions; DOM/trust/translation are explicit ports.
for (const mode of ['translation', 'dual-before', 'dual-after', 'dual-force']) {
  it.skipIf(!available)('原D2保留Mme语义并仅调用CE提交：' + mode, async () => {
    const writeEditable = vi.fn(() => true),
      require = vi.fn();
    const root = { innerHTML: '<b>Original</b>' },
      config = {
        inputTranslationMode: mode === 'translation' ? 'translation' : 'dual',
        translationPosition: mode === 'dual-before' ? 'before' : 'after',
      };
    const ctx = { config };
    const context = vm.createContext({
      __aibrowseInput: { require, isEditable: () => true, writeEditable },
      HTMLInputElement: class {},
      HTMLTextAreaElement: class {},
      Fn: () => 'Original',
    });
    vm.runInContext(functions().Mme + '\n' + functions().D2, context);
    expect(
      await context.D2(ctx, {}, root, 'Line1\nLine2', { forceReplace: mode === 'dual-force' }),
    ).toBe(true);
    const expected =
      mode === 'dual-after'
        ? 'Original\nLine1\nLine2'
        : mode === 'dual-before'
          ? 'Line1\nLine2\nOriginal'
          : 'Line1\nLine2';
    expect(require).toHaveBeenCalledExactlyOnceWith(ctx);
    expect(writeEditable).toHaveBeenCalledExactlyOnceWith(ctx, root, expected, 'whole');
  });
}

it.skipIf(!available)('原D2的CE提交失败不进入任何原fallback或追加写入', async () => {
  const writeEditable = vi.fn(() => false),
    fallback = vi.fn(() => {
      throw Error('不得fallback');
    });
  const context = vm.createContext({
    __aibrowseInput: { require() {}, isEditable: () => true, writeEditable },
    Mme: () => ({ text: 'Result' }),
    lKe: fallback,
    Pme: [fallback],
    Dme: fallback,
    Lme: fallback,
    Ime: fallback,
  });
  vm.runInContext(functions().D2, context);
  expect(await context.D2({ config: {} }, {}, {}, 'Result')).toBe(false);
  expect(writeEditable).toHaveBeenCalledTimes(1);
  expect(fallback).not.toHaveBeenCalled();
});

it.skipIf(!available)('原Aw的CE选区提交传播实际inputOwner并绕开原选区恢复和fallback', async () => {
  const owner = {},
    root = { innerHTML: 'Original' },
    writeEditable = vi.fn(() => true),
    forbidden = vi.fn(() => {
      throw Error('不得旧式选区写回');
    });
  let callback: ((text: string, meta: object) => Promise<boolean>) | undefined;
  const context = vm.createContext({
    __aibrowseInput: { check: () => true, isEditable: () => true, writeEditable },
    ui: () => false,
    qo: 0,
    co: false,
    I2: () => false,
    zc: () => true,
    getSelection: () => ({}),
    eB: () => ({}),
    E2: async () => true,
    tB: async () => ({ code: 'en', endContent: 'Original' }),
    L2: async (value: { onWrite: typeof callback }) => {
      callback = value.onWrite;
      return true;
    },
    Yp() {},
    Mme: () => ({ text: 'Expected' }),
    cKe: forbidden,
    Pme: [forbidden],
  });
  vm.runInContext(functions().Aw, context);
  const ctx = { config: { enableInputTranslation: true }, rule: {} };
  await context.Aw(ctx, {}, 'Original', 'shortcutKey', {
    activeEle: root,
    editableSelectionRange: {},
    inputReplaceRange: null,
  });
  expect(callback).toBeTypeOf('function');
  expect(
    await callback!('Translated', { expectedWrittenText: 'Expected', inputOwner: owner }),
  ).toBe(true);
  expect(writeEditable).toHaveBeenCalledExactlyOnceWith(owner, root, 'Expected', 'selection');
  expect(forbidden).not.toHaveBeenCalled();
});
