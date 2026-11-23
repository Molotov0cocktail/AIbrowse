import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { CLIENT_INTERACTION_PATCHES } from '../../src/main/translation/client-interaction-patch';
import { patchClientInput } from '../../src/main/translation/client-input-patch';
import { assetHash } from '../../src/main/translation/client-assets';

const sourcePath = process.env.AIBROWSE_INPUT_GUARD_SOURCE;
let candidate: string | undefined;
function fixture(
  options: {
    trusted?: boolean;
    busy?: boolean;
    enabled?: boolean;
    disabled?: boolean;
    admitted?: boolean;
    repeat?: boolean;
    composing?: boolean;
  } = {},
) {
  if (!candidate) {
    const source = readFileSync(sourcePath!, 'utf8');
    expect(assetHash(source)).toBe(
      '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
    );
    let patched = source;
    for (const patch of CLIENT_INTERACTION_PATCHES) {
      expect(patched.split(patch.before)).toHaveLength(2);
      patched = patched.replace(patch.before, patch.after);
    }
    candidate = patchClientInput(patched);
  }
  const names = [
    '_he',
    'N$e',
    'Nhe',
    'X7',
    '$7',
    'KG',
    'YG',
    'J7',
    'hx',
    'my',
    'p8e',
    'bx',
    'QG',
    '_$e',
    'R$e',
    'O$e',
  ];
  const initialNames = ['xm', 'g8e', 'm8e', 'f8e'];
  const functions = new Map<string, string>(),
    initializers = new Map<string, string>();
  const ast = ts.createSourceFile(
    'candidate.js',
    candidate,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) {
      expect(functions.has(node.name.text)).toBe(false);
      functions.set(node.name.text, node.getText(ast));
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      initialNames.includes(node.name.text) &&
      node.initializer
    )
      initializers.set(node.name.text, node.initializer.getText(ast));
    if (
      ts.isBinaryExpression(node) &&
      ts.isIdentifier(node.left) &&
      initialNames.includes(node.left.text) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    )
      initializers.set(node.left.text, node.right.getText(ast));
    ts.forEachChild(node, visit);
  };
  visit(ast);
  expect(functions.size).toBe(names.length);
  expect(initializers.size).toBe(initialNames.length);
  const token = Object.freeze({ privateTicket: true });
  const begin = vi.fn(() => (options.admitted === false ? null : { kind: 'value', ctx: token }));
  const Cme = vi.fn(async () => undefined),
    publicMessage = vi.fn(async () => undefined);
  let listener: (event: object) => void = () => {
    throw Error('未安装原监听器');
  };
  const doc = {
    addEventListener: (_type: string, fn: (event: object) => void) => {
      listener = fn;
    },
    removeEventListener() {},
  };
  // Native event brands, key normalization, platform flags and the already-reviewed guard are explicit ports.
  const context = vm.createContext({
    document: doc,
    TV: () => 'chrome',
    Qe: () => false,
    ln: () => false,
    Hu: (value: string) => value,
    __aibrowseTrustedInput: () => options.trusted !== false,
    __aibrowseInput: { begin },
    Ag: () => ({ editable: true }),
    Cme,
    B$e: publicMessage,
    co: options.busy === true,
    ui: () => options.disabled === true,
    khe: (_event: object, key: string) => key === 'Alt+I',
  });
  vm.runInContext(
    [...initializers].map(([name, value]) => `const ${name}=${value};`).join('\n') +
      '\n' +
      [...functions.values()].join('\n'),
    context,
  );
  const install = context._$e as (ctx: object) => void;
  install({
    config: {
      rawUserConfig: {},
      shortcuts: { translateInputBox: 'Alt+I' },
      translationServices: {},
      enableInputTranslation: options.enabled !== false,
    },
    rule: {},
  });
  const invoke = async () => {
    listener({
      isComposing: options.composing === true,
      repeat: options.repeat === true,
      preventDefault() {},
    });
    await Promise.resolve();
    await Promise.resolve();
  };
  return { begin, Cme, publicMessage, token, invoke };
}

describe.skipIf(!sourcePath)('固定原映射至输入私有入口的独立窄链', () => {
  it('默认 Alt+I 经原映射和入口，只传 guard 返回的私有 ctx', async () => {
    const f = fixture();
    await f.invoke();
    expect(f.begin).toHaveBeenCalledTimes(1);
    expect(f.Cme).toHaveBeenCalledExactlyOnceWith(f.token);
    expect(f.publicMessage).not.toHaveBeenCalled();
  });
  it.each([
    ['untrusted', { trusted: false }],
    ['busy', { busy: true }],
    ['disabled-setting', { enabled: false }],
    ['disabled-mode', { disabled: true }],
    ['repeat', { repeat: true }],
    ['composition', { composing: true }],
  ] as const)('%s 不分配输入私有票据', async (_label, options) => {
    const f = fixture(options);
    await f.invoke();
    expect(f.begin).not.toHaveBeenCalled();
    expect(f.Cme).not.toHaveBeenCalled();
    expect(f.publicMessage).not.toHaveBeenCalled();
  });
  it('映射准入不能绕过私有 guard 的元素拒绝', async () => {
    const f = fixture({ admitted: false });
    await f.invoke();
    expect(f.begin).toHaveBeenCalledTimes(1);
    expect(f.Cme).not.toHaveBeenCalled();
    expect(f.publicMessage).not.toHaveBeenCalled();
  });
});
