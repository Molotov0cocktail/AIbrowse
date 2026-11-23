import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import ts from 'typescript';

export const ORIGINAL_CONTENT_SHA =
  '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e';
export const ORIGINAL_FUNCTIONS = Object.freeze([
  'Aw',
  'D2',
  'L2',
  'Mme',
  'Eme',
  'kme',
  'Dme',
  'Lme',
  'Ime',
  'I2',
  'lKe',
  '_me',
  'uKe',
  'Tme',
  'cKe',
  'Fn',
  'fg',
  'cHe',
  'dHe',
  'gHe',
  '$se',
  'fw',
  'mw',
  'pw',
  'JO',
  '$O',
  'zc',
  'mme',
  'dKe',
  'bme',
]);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** AST extraction follows input-original.mjs; selected original function bodies are never rewritten. */
export function extractEditableOriginal(directory) {
  if (!path.isAbsolute(directory)) throw Error('需要固定原程序绝对路径');
  const source = fs.readFileSync(path.join(directory, 'content_main.js'), 'utf8');
  if (hash(source) !== ORIGINAL_CONTENT_SHA) throw Error('富文本可行性原程序身份不符');
  const ast = ts.createSourceFile(
    'content_main.js',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const functions = {},
    identities = {};
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && ORIGINAL_FUNCTIONS.includes(node.name?.text)) {
      const name = node.name.text;
      if (functions[name]) throw Error('原函数名称不唯一');
      functions[name] = node.getText(ast);
      identities[name] = {
        start: node.getStart(ast),
        end: node.end,
        sha256: hash(functions[name]),
      };
      if (source.slice(identities[name].start, identities[name].end) !== functions[name])
        throw Error('原函数字节提取不一致');
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  if (Object.keys(functions).length !== ORIGINAL_FUNCTIONS.length)
    throw Error('缺少实际原富文本函数');
  return { sourceSha256: hash(source), functions, identities };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(JSON.stringify(extractEditableOriginal(process.argv[2])) + '\n');
}
