import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import ts from 'typescript';

export const identities = Object.freeze({
  'content_main.js': [
    '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
    'zy',
    'wC',
    'CZ',
    'Hs',
  ],
  'popup.js': [
    'e7d197c2cf52d92a9a68021ae6cc04ae57eafef1514a65abcf7afdf18508d9b3',
    'Ac',
    'Uw',
    'Vx',
    'B6',
  ],
  'options.js': [
    'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058',
    'Ax',
    'Vk',
    'fZ',
    'Iu',
  ],
  'side-panel.js': [
    '8dda902b668dc3f0635159ef1dae626a5a9ef15135f2136a85b80a5258df66da',
    'J2',
    'pM',
    'GU',
    'Js',
  ],
});
export const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');

/** Prototype facts for the approved Windows host, without vendor account or experiment identity. */
export function localConditions(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config))
    throw Error('本地条件参数无效');
  const language = (value) =>
    typeof value === 'string' && /^(?:auto|[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2})$/.test(value);
  if (!language(config.targetLanguage) || !language(config.interfaceLanguage))
    throw Error('本地条件语言无效');
  return Object.freeze({
    isPro: false,
    isMax: false,
    isLogin: false,
    isTeam: false,
    version: '1.34.4',
    versionNumber: 13404,
    // Original `platform` is a distribution/runtime enum, not an operating system.
    platform: 'other',
    isMobile: false,
    isMacOS: false,
    isMacSafari: false,
    targetLanguage: config.targetLanguage,
    interfaceLanguage: config.interfaceLanguage,
  });
}
export function pinLocalConfig(config) {
  return { ...config, disableRuleUpdate: true };
}

export function prototype(directory, file) {
  const identity = identities[file];
  if (!identity) throw Error('程序不在允许列表');
  const source = fs.readFileSync(path.join(directory, file), 'utf8');
  if (hash(source) !== identity[0]) throw Error('固定程序摘要不符');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const functions = new Map(),
    calls = [];
  const regionConstants = {};
  function visit(node) {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left) &&
      ts.isStringLiteral(node.right) &&
      ['mainland', 'oversea'].includes(node.right.text)
    )
      regionConstants[node.left.text] = node.right.text;
    if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) calls.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  const patches = [];
  const replace = (node, after, reason) =>
    patches.push({
      start: node.getStart(ast),
      end: node.end,
      before: node.getText(ast),
      after,
      reason,
    });
  replace(
    functions.get(identity[1]),
    `async function ${identity[1]}(e){return __localConditions(e)}`,
    '本地只读条件，无官方账号/实验身份',
  );
  replace(
    functions.get(identity[3]),
    `async function ${identity[3]}(){return {networkRegion:null,reason:"official_service_not_used"}}`,
    '官方网络区域未知，未发起探测',
  );
  for (const call of calls) {
    const name = call.expression.text;
    if (name === identity[2] || (file === 'content_main.js' && ['EX', 'Lae'].includes(name)))
      replace(call, 'null', '不调度远端语言/标签/用量报告');
  }
  patches.sort((a, b) => a.start - b.start);
  for (let i = 1; i < patches.length; i++)
    if (patches[i].start < patches[i - 1].end) throw Error('原型接点重叠');
  const rewrite = (start, end) => {
    let result = '',
      cursor = start;
    for (const patch of patches) {
      if (patch.start < start || patch.end > end) continue;
      result += source.slice(cursor, patch.start) + patch.after;
      cursor = patch.end;
    }
    return result + source.slice(cursor, end);
  };
  const declaration = (name, patched = false) => {
    const node = functions.get(name);
    if (!node) throw Error('原函数不存在：' + name);
    return patched ? rewrite(node.getStart(ast), node.end) : node.getText(ast);
  };
  const regionConsumer = functions.get(identity[4]);
  let regionMapper;
  function mapper(node) {
    if (
      ts.isSpreadAssignment(node) &&
      ts.isCallExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression)
    )
      regionMapper = node.expression.expression.text;
    ts.forEachChild(node, mapper);
  }
  mapper(regionConsumer);
  return {
    source,
    ast,
    functions,
    declaration,
    regionMapper,
    regionConstants,
    patched: rewrite(0, source.length),
    identity,
    summary: patches.map((p) => ({
      start: p.start,
      end: p.end,
      reason: p.reason,
      beforeSha256: hash(p.before),
      afterSha256: hash(p.after),
    })),
  };
}
