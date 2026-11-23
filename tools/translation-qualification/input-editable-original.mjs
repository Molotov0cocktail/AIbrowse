import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';
import {
  ORIGINAL_CONTENT_SHA,
  ORIGINAL_FUNCTIONS,
  extractEditableOriginal,
} from './input-editable-feasibility-original.mjs';

export async function extractGuardedEditable(directory) {
  const original = extractEditableOriginal(directory);
  const source = fs.readFileSync(path.join(directory, 'content_main.js'), 'utf8');
  const result = await build({
    entryPoints: ['src/main/translation/client-input-patch.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url),
    module,
    module.exports,
  );
  const candidate = module.exports.patchClientInput(source, source);
  const ast = ts.createSourceFile(
      'candidate.js',
      candidate,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    ),
    functions = {};
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && ORIGINAL_FUNCTIONS.includes(node.name?.text))
      functions[node.name.text] = node.getText(ast);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  if (Object.keys(functions).length !== ORIGINAL_FUNCTIONS.length)
    throw Error('guarded原函数提取不完整');
  return { sourceSha256: ORIGINAL_CONTENT_SHA, originalIdentities: original.identities, functions };
}
