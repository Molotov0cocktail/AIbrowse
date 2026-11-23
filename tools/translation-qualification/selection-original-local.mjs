import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';
import vm from 'node:vm';
import process from 'node:process';
const load = async (file) => {
  const result = await build({
      entryPoints: [file],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
    }),
    module = { exports: {} };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url),
    module,
    module.exports,
  );
  return module.exports;
};
const source = fs.readFileSync(
  'log/translation-integration-20261107/content-85fcf1e6-8c3b-4a84-b92d-94c3a4954ef5/client/content_main.js',
  'utf8',
);
const { patchClientSelection } = await load('src/main/translation/client-selection-patch.ts');
const { patchClientInput } = await load('src/main/translation/client-input-patch.ts');
const { patchClientHover } = await load('src/main/translation/client-hover-patch.ts');
const { patchClientLifecycle } = await load('src/main/translation/client-lifecycle-patch.ts');
const functions = (source) => {
  const ast = ts.createSourceFile('asset.js', source, 99, true, 1);
  assert.equal(
    ast.parseDiagnostics.length,
    0,
    ast.parseDiagnostics.map((d) => d.messageText).join('\n'),
  );
  const out = {};
  const visit = (node) => {
    if (
      ts.isFunctionDeclaration(node) &&
      ['The', 'tT', 'q0e', 'x0e', 'dXe', 'sF', 'Tt', '__aibrowseInputDetect'].includes(
        node.name?.text,
      )
    )
      out[node.name.text] = node.getText(ast);
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'l0e') {
      const find = (part) => {
        if (ts.isVariableDeclaration(part) && part.name.getText(ast) === 'L' && part.initializer)
          out.load = part.initializer.getText(ast);
        ts.forEachChild(part, find);
      };
      find(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return out;
};
const original = functions(source);
for (const life of [false, true]) {
  const patched = patchClientSelection(
    patchClientHover(
      patchClientInput(life ? patchClientLifecycle(source) : source, source),
      source,
    ),
    source,
  );
  const candidate = functions(patched);
  if (life) continue;
  for (const [
    sourceRecovery,
    enableSame,
    enableDetect,
    sourceLanguage,
    fallback,
    detected,
    target,
    expected,
  ] of [
    [true, false, true, 'auto', 'auto', 'en', 'en', false],
    [false, true, true, 'auto', 'auto', 'en', 'en', false],
    [false, false, false, 'en', 'auto', 'auto', 'en', true],
    [false, false, false, 'ja', 'auto', 'en', 'en', false],
    [false, false, false, 'auto', 'ja', 'en', 'ja', true],
    [false, false, true, 'auto', 'auto', 'zh-CN', 'zh-CN', true],
    [false, false, true, 'en', 'auto', 'auto', 'en', true],
    [false, false, true, 'auto', 'auto', 'auto', 'zh-CN', false],
  ]) {
    const dependencies = [],
      compared = [];
    const runtime = {
      xr: () => fallback,
      eNe: (text) => text,
      tNe: (values) => values.find((value) => value !== 'auto') ?? 'auto',
      Qe: () => false,
      ln: () => false,
      rG: [],
      I: { debug() {} },
      yb: async (kind) => {
        dependencies.push(kind);
        return kind === 'js-lib' || (kind === 'locale-chinese' && detected.startsWith('zh'))
          ? detected
          : 'auto';
      },
      D0: async () => {
        dependencies.push('server');
        return null;
      },
      Yr: (a, b, options) => {
        compared.push(options.ignoreZhCNandZhTW);
        return a === b;
      },
    };
    vm.createContext(runtime);
    vm.runInContext(
      candidate.sF + ';' + candidate.Tt + ';' + candidate.__aibrowseInputDetect,
      runtime,
    );
    const result = await runtime.sF(
      { text: 'x', sourceRecovery },
      {
        sourceLanguage,
        targetLanguage: target,
        rule: {
          enableServerDetectLanguage: enableDetect,
          ignoreZhCNandZhTW: true,
          selectionTranslation: { enableWhenSameLanguage: enableSame },
        },
      },
    );
    assert.equal(
      result,
      expected,
      JSON.stringify({
        sourceRecovery,
        enableSame,
        enableDetect,
        sourceLanguage,
        fallback,
        detected,
        target,
      }),
    );
    assert.deepEqual(
      dependencies.filter((kind) => ['google-model', 'background', 'server'].includes(kind)),
      [],
    );
    if (sourceRecovery || enableSame || !enableDetect) assert.equal(dependencies.length, 0);
    if (compared.length) assert.deepEqual(compared, [true]);
  }
  for (const [version, expected] of [
    [original, false],
    [candidate, true],
  ]) {
    const old = { getBoundingClientRect: () => ({}) },
      next = { getBoundingClientRect: () => ({}) };
    const context = {
      rn: () => false,
      Dg: (x) => x,
      Nh: () => false,
      v0e: () => false,
      lF: () => '',
      Ig() {},
      go: { text: 'same', range: old },
    };
    vm.createContext(context);
    vm.runInContext(version.The, context);
    context.The(
      {
        document: {},
        getSelection: () => ({
          isCollapsed: false,
          rangeCount: 1,
          toString: () => 'same',
          getRangeAt: () => next,
        }),
      },
      { config: {}, rule: {} },
    );
    assert.equal(context.go.range === next, expected);
  }
  assert.ok(!candidate.tT.includes('CustomEvent'));
  assert.ok(candidate.tT.includes('__aibrowseSelection.publish'));
  for (const stale of [false, true]) {
    let valid = true;
    const displayed = [],
      records = [];
    const ctx = {
      targetLanguage: 'zh-CN',
      url: 'https://example.test/',
      rule: { selectionTranslation: {} },
    };
    const runtime = {
      __aibrowseSelection: { check: () => valid, has: () => true },
      __aibrowseInputDetect: async () => 'en',
      zo: async () => ({ translationOptions: { translationService: 'google' } }),
      o0e: async () => {
        if (stale) valid = false;
        return '词的纯翻译';
      },
      nA: (value) => value,
      u() {},
      g() {},
      p() {},
      Ca() {},
      h: (value) => displayed.push(value),
      x() {},
      n: (record) => records.push(record),
      t: { aborted: false },
      s: ctx,
      Xw() {
        throw Error('词典不应进入');
      },
    };
    vm.createContext(runtime);
    const load = vm.runInContext('(' + candidate.load + ')', runtime);
    await load({ service: 'google', ctx, params: { originalText: 'word', contextText: 'word' } });
    assert.equal(records.length, stale ? 0 : 1);
    assert.equal(displayed.filter(Boolean).length, stale ? 0 : 1);
    vm.runInContext(candidate.dXe, runtime);
    valid = false;
    assert.equal(runtime.dXe({ translationText: 'old', localOwner: ctx }), null);
  }
}
process.stdout.write(
  JSON.stringify({
    ok: true,
    scope: '原The红绿、sF内嵌检测与原设置语义、l0e纯分支/晚响应、dXe与双装配；无网络/native',
    cases: 14,
  }) + '\n',
);
