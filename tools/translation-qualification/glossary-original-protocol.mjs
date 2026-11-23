// Replay the fixed original glossary hash and metadata merge against synthetic state only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import process from 'node:process';
import console from 'node:console';
import { TextEncoder } from 'node:util';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';

const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const clone = globalThis.structuredClone;
function cleanup(root) {
  if (path.dirname(path.resolve(root)) !== path.resolve(os.tmpdir())) throw Error('夹具清理越界');
  fs.rmSync(root, { recursive: true, force: true });
}
function functions(file, expected, names) {
  const source = fs.readFileSync(file, 'utf8');
  if (sha(source) !== expected) throw Error('固定原模块摘要不符');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const pieces = {};
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text))
      pieces[node.name.text] = node.getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  if (Object.keys(pieces).length !== names.length) throw Error('原协议函数缺失');
  return pieces;
}
const optionSha = 'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058';
const backgroundSha = '0200d0d6e340217beb63d9e87036418be347685af418d8297eb368de77bd4ab4';
const options = functions(process.argv[2], optionSha, ['Qr', 't4', 'eL']);
const background = functions(process.argv[3], backgroundSha, ['Jw', 'Yw']);
const context = vm.createContext({
  crypto: crypto.webcrypto,
  TextEncoder,
  structuredClone: clone,
});
vm.runInContext(
  [...Object.values(options), ...Object.values(background)].join('\n') +
    '\nconst gt=Qr; const Xr=(work)=>work(); const zn=structuredClone;',
  context,
);
const originalHash = vm.runInContext('Qr', context);
const originalSave = vm.runInContext('Jw', context);
const bundled = await build({
  entryPoints: ['src/main/translation/glossary-store.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const { glossaryHash, TranslationGlossaryStore } = module.exports;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glossary-original-protocol-'));
const store = new TranslationGlossaryStore(path.join(root, 'glossaries.json'));
const term = {
  id: 'custom-original',
  author: 'self',
  name: '初始',
  description: '保留说明',
  matches: ['https://fixture.invalid/*'],
  active: true,
  useTermNameAsDomain: true,
  suffix: '后缀',
  langs: ['en', 'zh-CN'],
  order: 7,
  i18ns: { en: { name: 'Fixture', description: 'Synthetic' } },
  glossaries: [{ k: 'Ada', v: '艾达;阿达', tl: 'zh-CN', domain: '科技' }],
};
try {
  const first = store.save({ term, expectedHash: null });
  if (first.status !== 'saved') throw Error('合成夹具创建失败');
  const hashCases = [];
  for (const fixture of [
    term,
    first.term,
    {
      id: 'default',
      author: 'self',
      name: '',
      glossaries: [{ k: 'empty', v: '' }, { k: 'missing' }],
    },
  ]) {
    hashCases.push({
      id: fixture.id,
      equal: (await originalHash(fixture)) === glossaryHash(fixture),
    });
  }
  let originalState = clone(first.term);
  const original = await originalSave(
    {
      queryTerms: async () => clone(originalState),
      saveTerms: async (input) => {
        originalState = clone(input);
        return true;
      },
    },
    {
      term: { id: term.id, author: 'self', name: '只改名' },
      expectedHash: first.hash,
    },
  );
  const candidate = store.save({
    term: { id: term.id, author: 'self', name: '只改名' },
    expectedHash: first.hash,
  });
  if (candidate.status !== 'saved' || original.status !== 'saved') throw Error('合成更新失败');
  const fields = Object.keys(term).filter((key) => !['id', 'author', 'name'].includes(key));
  const metadata = fields.map((key) => ({
    field: key,
    originalPreserved: JSON.stringify(original.term[key]) === JSON.stringify(term[key]),
    candidatePreserved: JSON.stringify(candidate.term[key]) === JSON.stringify(term[key]),
  }));
  const pass =
    hashCases.every((value) => value.equal) &&
    metadata.every((value) => value.originalPreserved && value.candidatePreserved);
  console.log(
    JSON.stringify(
      {
        optionSha,
        backgroundSha,
        candidateSha: sha(fs.readFileSync('src/main/translation/glossary-store.ts')),
        functionHashes: Object.fromEntries(
          Object.entries({ ...options, ...background }).map(([name, source]) => [
            name,
            sha(source),
          ]),
        ),
        substitutions: [
          'Xr立即执行回调：本轮仅单个串行调用',
          'zn用structuredClone：本轮仅规范普通合成JSON',
          'gt使用固定原Qr算法',
          '原存储仅合成内存实现，无账户/云同步',
        ],
        hashCases,
        metadata,
        pass,
      },
      null,
      2,
    ),
  );
  if (!pass) process.exitCode = 1;
} finally {
  cleanup(root);
}
