/* global require, module */
/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const ts = require('typescript');

function locatePreact(source) {
  const ast = ts.createSourceFile(
    'loaded.js',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  function matching(root, predicate) {
    const found = [];
    function walk(node) {
      if (predicate(node)) found.push(node);
      ts.forEachChild(node, walk);
    }
    walk(root);
    return found;
  }
  function one(root, predicate) {
    const found = matching(root, predicate);
    assert.equal(found.length, 1);
    return found[0];
  }
  const fn = (name) =>
    one(ast, (node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
  const hook = (name) =>
    one(
      ast,
      (node) =>
        ts.isBinaryExpression(node) &&
        node.left.getText(ast) === 'qt.' + name &&
        ts.isFunctionExpression(node.right),
    ).right;
  const zlt = fn('Zlt');
  const effect = one(
    zlt,
    (node) =>
      ts.isCallExpression(node) &&
      node.expression.getText(ast) === 'K' &&
      node.arguments[0] &&
      ts.isArrowFunction(node.arguments[0]) &&
      node.arguments[0].body.getText(ast).includes('if(!Yo)'),
  ).arguments[0];
  const targetEffect = `typeof e.__==='function'&&Function.prototype.toString.call(e.__)===${JSON.stringify(effect.getText(ast))}`;
  const targetNode = "e?.type?.name==='Zlt'";
  const queueTarget = "bY.some(v=>v?.__v?.type?.name==='Zlt')";
  const diff = hook('diffed'),
    render = hook('__r'),
    schedule = fn('EDe'),
    flush = fn('MDe'),
    invoke = fn('dI');
  const afterQueue = one(
    diff,
    (node) => ts.isCallExpression(node) && node.expression.getText(ast) === 't.__H.__.forEach',
  );
  const afterRender = one(
    render,
    (node) =>
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      node.left.getText(ast) === 'cI',
  );
  const timerCallback = one(schedule, (node) => ts.isFunctionExpression(node));
  const componentGate = one(
    flush,
    (node) => ts.isIfStatement(node) && node.expression.getText(ast) === 'e.__P&&e.__H',
  );
  const exception = one(flush, (node) => ts.isCatchClause(node));
  const pending = 'e?.__c?.__H?.__h?.length??null';
  const component =
    '({mounted:!!e.__P,hasHooks:!!e.__H,pending:e.__H?.__h?.length??null,queueLength:bY.length})';
  const specs = [
    [
      'preact-diffed',
      diff.body.statements[0],
      targetNode,
      `({pending:${pending},queueLength:bY.length})`,
    ],
    [
      'preact-queued',
      afterQueue,
      targetNode,
      `({pending:${pending},queueLength:bY.length,queued:bY.includes(e.__c)})`,
    ],
    [
      'preact-render-before',
      render.body.statements[0],
      targetNode,
      `({pending:${pending},sameComponent:cI===e.__c,queueLength:bY.length})`,
    ],
    [
      'preact-render-after',
      afterRender,
      targetNode,
      `({pending:${pending},queueLength:bY.length})`,
    ],
    [
      'preact-schedule',
      schedule.body.statements[0],
      queueTarget,
      '({queueLength:bY.length,rafEnabled:yY})',
    ],
    [
      'preact-after-paint',
      timerCallback.body.statements[0],
      queueTarget,
      "({queueLength:bY.length,timeoutId:typeof r==='number'?r:null,rafId:typeof t==='number'?t:null})",
    ],
    ['preact-flush-component', componentGate, "e?.__v?.type?.name==='Zlt'", component],
    [
      'preact-effect',
      invoke.body.statements[0],
      targetEffect,
      "({hasCleanup:typeof e.__c==='function',queueLength:bY.length})",
    ],
    [
      'preact-exception',
      exception.block.statements[0],
      "e?.__v?.type?.name==='Zlt'",
      '({exception:true,pending:e.__H?.__h?.length??null,queueLength:bY.length})',
    ],
  ];
  return Object.fromEntries(
    specs.map(([kind, node, condition, expression]) => [
      kind,
      {
        start: node.getStart(ast),
        end: node.end,
        startLocation: ast.getLineAndCharacterOfPosition(node.getStart(ast)),
        endLocation: ast.getLineAndCharacterOfPosition(node.end),
        condition,
        expression,
      },
    ]),
  );
}
module.exports = { locatePreact };
