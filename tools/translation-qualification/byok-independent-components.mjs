// Offline review of the actual first-party callbacks and pinned original service component.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import process from 'node:process';
import console from 'node:console';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers';
import ts from 'typescript';
import { build } from 'esbuild';
const rows = [];
async function check(name, fn) {
  try {
    await fn();
    rows.push({ name, pass: true });
  } catch (error) {
    rows.push({ name, pass: false, error: error.message });
  }
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
const componentSource = fs.readFileSync('src/renderer/src/ai/ProviderSettings.tsx', 'utf8');
function providerFixture(mode) {
  const state = [],
    effects = [],
    calls = [];
  let index = 0;
  const module = { exports: {} };
  const jsx = (type, props) => ({ type, props });
  const react = {
    useState: (initial) => {
      const slot = index++;
      if (!(slot in state)) state[slot] = initial;
      return [
        state[slot],
        (value) => {
          state[slot] = value;
        },
      ];
    },
    useEffect: (fn) => {
      if (!effects.length) effects.push(fn);
    },
  };
  const providers = {
    hasKey: async () => true,
    list: async () => [
      { providerId: 'openai-compatible', baseUrl: 'https://example.test/v1', model: 'fixture' },
    ],
    setKey: async (_id, key) => {
      calls.push({ operation: 'setKey', deletion: key === '' });
      if (mode === 'throw') throw Error('synthetic failure');
      return mode !== 'false';
    },
    set: async () => mode !== 'config-false',
  };
  const code = ts.transpileModule(componentSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    window: { aibrowse: { config: { providers } } },
    require: (name) =>
      name === 'react'
        ? react
        : name === 'react/jsx-runtime'
          ? { jsx, jsxs: jsx }
          : { PROVIDER_KIND_OPENAI_COMPATIBLE: 'openai-compatible' },
  });
  const render = () => {
    index = 0;
    return module.exports.ProviderSettings({});
  };
  const find = (node, className) => {
    if (!node || typeof node !== 'object') return null;
    if (node.props?.className === className) return node;
    for (const child of [node.props?.children].flat()) {
      const found = find(child, className);
      if (found) return found;
    }
    return null;
  };
  render();
  effects[0]();
  return { render, find, calls };
}
for (const operation of ['save', 'remove-key']) {
  for (const mode of [
    'success',
    'false',
    'throw',
    ...(operation === 'save' ? ['config-false'] : []),
  ]) {
    await check(`第一方实际${operation}回调/${mode}/密码框清空`, async () => {
      const f = providerFixture(mode);
      await tick();
      f.find(f.render(), 'ai-settings-key').props.onChange({
        target: { value: 'synthetic-review-only-secret' },
      });
      f.find(f.render(), 'ai-settings-' + operation).props.onClick();
      await tick();
      await tick();
      assert.equal(f.calls.length, 1);
      assert.equal(f.calls[0].deletion, operation === 'remove-key');
      assert.equal(
        f.find(f.render(), 'ai-settings-key').props.value.length,
        0,
        '操作结束后密码框仍包含未提交输入',
      );
    });
  }
}
const candidate = JSON.parse(
  fs.readFileSync('log/translation-integration-20261107/ui-byok-candidate.json', 'utf8'),
);
const original = fs.readFileSync(candidate.originalProgramAssetPath, 'utf8');
assert.equal(
  createHash('sha256').update(original).digest('hex'),
  candidate.originalProgramAssetSha256,
);
const bundled = await build({
  stdin: {
    contents: `export {patchByokUi} from './src/main/translation/ui-byok-patch'; export {patchGlossaryFileUi} from './src/main/translation/ui-glossary-file-patch'; export {patchLocalBackupUi} from './src/main/translation/ui-local-backup-patch'; export {patchBackgroundUi} from './src/main/translation/client-background-patch';`,
    resolveDir: process.cwd(),
  },
  platform: 'node',
  format: 'cjs',
  bundle: true,
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const api = module.exports;
const patched = api.patchBackgroundUi(
  api.patchByokUi(api.patchLocalBackupUi(api.patchGlossaryFileUi(original), original), original),
  original,
  'options.js',
).script;
function declarations(source) {
  const ast = ts.createSourceFile('options.js', source, ts.ScriptTarget.Latest, true),
    result = new Map();
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name) result.set(node.name.text, node.getText(ast));
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return result;
}
const funcs = declarations(patched),
  old = declarations(original);
for (const service of ['custom1', 'google-free', 'bing-free', 'custom2']) {
  await check(`实际原Pae/完整生产patch/${service}/回调与权益不变`, async () => {
    const effects = [],
      sends = [],
      events = new Map(),
      state = [];
    let value = false,
      liveSetter = 0;
    const serviceItem = {
      id: service,
      config: { group: 'custom' },
      explicitProps: [],
      optionalProps: [],
    };
    const context = {
      U: () => [
        null,
        (next) => {
          state.push(next);
          liveSetter++;
        },
      ],
      $: (fn) => effects.push(fn),
      c: (tag, props) => (typeof tag === 'function' ? tag(props) : { tag, ...props }),
      Ke: () => [{}, () => {}],
      He: {},
      pw: () => false,
      K: () => ({ t: () => 'unchanged' }),
      zm: () => service,
      Eae: () => serviceItem,
      Co: '__official__',
      Ky: () => null,
      Ce: (fn) => fn(),
      XNe: () => ({ basicServiceItem: {}, advancedServiceItem: {}, hasAdvancedProps: false }),
      eOe: () => ({
        mainBasicServiceItem: {},
        trailingSystemPromptServiceItem: {},
        hasTrailingSystemPrompt: false,
      }),
      tOe: 'original-header',
      fae: 'original-footer',
      z: { AUTH_PRICING_URL: 'https://example.test' },
      browser: {
        runtime: {
          sendMessage: async (input) => {
            sends.push(input);
            return { ok: true, data: { hasKey: value } };
          },
        },
      },
      window: {
        addEventListener: (name, fn) => events.set(name, fn),
        removeEventListener: (name) => events.delete(name),
      },
    };
    const realm = vm.createContext(context);
    vm.runInContext(funcs.get('__aibrowseByok') + ';' + funcs.get('Pae'), realm);
    const input = {
      ctx: { config: { translationServices: { [service]: { type: 'custom' } } }, localConfig: {} },
    };
    const rendered = realm.Pae(input);
    const injected = rendered.children[1];
    vm.runInContext(old.get('Pae'), realm);
    const oldTree = realm.Pae(input);
    const stripped = { ...rendered, children: rendered.children.filter((_node, i) => i !== 1) };
    assert.equal(JSON.stringify(stripped), JSON.stringify(oldTree));
    assert.equal(Boolean(injected), service === 'custom1');
    if (service === 'custom1') {
      assert.equal(injected.children[1].onClick, undefined);
      assert.equal(injected.children[1].type, 'button');
      const dispose = effects[0]();
      await tick();
      assert.equal(state.at(-1), false);
      value = true;
      events.get('focus')();
      await tick();
      assert.equal(state.at(-1), true);
      assert.ok(
        sends.every(
          (request) => JSON.stringify(request) === '{"payload":{"method":"byokState","data":{}}}',
        ),
      );
      const before = liveSetter;
      events.get('focus')();
      dispose();
      await tick();
      assert.equal(liveSetter, before);
      assert.equal(events.size, 0);
    }
  });
}
console.log(
  JSON.stringify(
    {
      kind: '独立离线实际组件回调',
      rows,
      passed: rows.filter((row) => row.pass).length,
      total: rows.length,
    },
    null,
    2,
  ),
);
if (rows.some((row) => !row.pass)) process.exitCode = 1;
