// Replay the pinned original target-save-to-Undo chain; DOM and trust brands are synthetic.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import process from 'node:process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import ts from 'typescript';
import { fixture, source, functions } from './input-original.mjs';

const load = async (file) => {
  const output = await build({
    entryPoints: [file],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(
    createRequire(import.meta.url),
    module,
    module.exports,
  );
  return module.exports;
};
const { createClientInputGuard } = await load('src/main/translation/client-input-guard.ts');
const { patchClientInput } = await load('src/main/translation/client-input-patch.ts');
const { patchClientLifecycle } = await load('src/main/translation/client-lifecycle-patch.ts');
const { createClientLifecycle } = await load('src/main/translation/client-lifecycle.ts');
const candidate = patchClientInput(patchClientLifecycle(source), source);
const ast = ts.createSourceFile('candidate.js', candidate, 99, true, 1);
assert.equal(ast.parseDiagnostics.length, 0);
const patched = {};
function visit(node) {
  if (
    ts.isFunctionDeclaration(node) &&
    (Object.hasOwn(functions, node.name?.text) || ['mw', 'pw', 'tu'].includes(node.name?.text))
  )
    patched[node.name.text] = node.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
const results = [];
for (const mode of ['success', 'failed']) {
  let preference = 'en',
    commitCalls = 0,
    storageCalls = 0,
    invalidations = 0,
    bar,
    undo;
  const f = fixture({
    guarded: {
      factory: createClientInputGuard.toString(),
      functions: patched,
      lifeFactory: createClientLifecycle.toString(),
      transport: {
        begin: async (input) => ({
          operationId: input.operationId,
          generation: 1,
          service: 'google',
          targetLanguages: [input.requestedTargetLanguage, 'en'],
        }),
        fetch: async () => {
          throw Error('Original yl is the explicit translation port');
        },
        cancel: async () => true,
        commitTarget: async (input) => {
          commitCalls++;
          assert.equal(input.operationId, 'input_2');
          assert.equal(input.targetLanguage, 'fr');
          if (mode === 'failed') throw Error('Synthetic save failure');
          preference = input.targetLanguage;
          return { ...input, baseRevision: 1, previousRevision: 1, revision: 2 };
        },
      },
    },
  });
  Object.assign(f.sandbox, {
    fKe: () => true,
    HO: (value) => {
      bar = value;
    },
    Kge: (value) => {
      undo = value.onUndo;
    },
    VO() {},
    sme() {},
    ia: () => {
      invalidations++;
    },
    Ht: async () => {
      storageCalls++;
      return { inputTargetLanguage: 'en' };
    },
    mn: async () => {
      storageCalls++;
    },
    __aibrowseReadInputTarget: () => preference,
  });
  vm.runInContext(patched.mw + ';' + patched.pw + ';' + patched.tu, f.sandbox);
  f.ctx.config.inputTargetLanguage = 'en';
  const initial = f.start();
  await f.started;
  f.finish();
  await initial;
  assert.equal(f.node.value, 'translated');
  const guard = f.sandbox.__aibrowseInput;
  function own(ctx) {
    guard.bindBar(ctx, f.other, [f.other]);
    f.documentCallbacks.get('pointerdown')({
      type: 'pointerdown',
      isTrusted: true,
      target: f.other,
    });
    f.documentCallbacks.get('focusout')({ type: 'focusout', isTrusted: true, target: f.node });
    f.document.activeElement = f.other;
    const owner = guard.control({ type: 'click', isTrusted: true, target: f.other }, ctx);
    assert(owner);
    return owner;
  }
  const targetOwner = own(bar.ctx);
  await bar.onTargetLanguageChange('fr', targetOwner);
  assert.equal(commitCalls, 1);
  assert.equal(storageCalls, 0);
  assert.equal(invalidations, mode === 'success' ? 1 : 0);
  assert.equal(f.ctx.config.inputTargetLanguage, mode === 'success' ? 'fr' : 'en');
  assert.equal(guard.check(targetOwner), true);
  assert.equal(f.sandbox.tu({ inputTargetLanguage: 'en' }), mode === 'success' ? 'fr' : 'en');
  const callsBeforeUndo = f.calls.translation;
  const undoOwner = own(targetOwner);
  assert.equal(typeof undo, 'function');
  await undo(undoOwner);
  assert.equal(f.node.value, 'abcdef');
  assert.equal(f.calls.translation, callsBeforeUndo);
  assert.equal(commitCalls, 1);
  results.push({
    mode,
    pass: true,
    commitCalls,
    storageCalls,
    invalidations,
    translationCalls: f.calls.translation,
    undoAdditionalRequests: 0,
  });
}
const hash = (value) => createHash('sha256').update(value).digest('hex');
fs.writeFileSync(
  process.argv[3],
  JSON.stringify(
    {
      status: 'PASS_LIMITED_ORIGINAL_SAVE_UNDO',
      sourceSha: hash(source),
      candidateSha: hash(candidate),
      guardSha: hash(createClientInputGuard.toString()),
      results,
      externalRequests: 0,
      native: 'NOT RUN',
      limitations: [
        'Synthetic DOM, trust brands, persistence callback and translation port; original L2/D2/Undo/tu and production guard/lifecycle/patch are real.',
      ],
    },
    null,
    2,
  ) + '\n',
);
