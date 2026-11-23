import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// Conservative syntactic candidates, not a claim of complete semantic dataflow.
export function inventoryJavaScript(text, filename) {
  const file = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const records = [];
  const stack = [];
  const add = (node, category, detail) => {
    const start = node.getStart(file);
    const code = node.getText(file);
    records.push({
      category,
      detail,
      start,
      end: node.end,
      function: stack.at(-1) ?? '<module>',
      sha256: createHash('sha256').update(code).digest('hex'),
      code,
    });
  };
  const propertyName = (node) =>
    ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)
        ? node.argumentExpression.text
        : null;
  function walk(node) {
    const isFunction = ts.isFunctionLike(node);
    if (isFunction) stack.push(node.name?.getText(file) ?? `<anonymous@${node.pos}>`);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      const prop = propertyName(node.left);
      if (
        ['innerHTML', 'outerHTML', 'srcdoc', 'cssText', 'textContent', 'nodeValue'].includes(prop)
      )
        add(node, 'markup-style-text-assignment', prop);
      if (
        ['src', 'href', 'action', 'formAction', 'data', 'poster', 'srcset', 'location'].includes(
          prop,
        )
      )
        add(node, 'url-assignment', prop);
      if (
        ts.isElementAccessExpression(node.left) &&
        !ts.isStringLiteral(node.left.argumentExpression)
      )
        add(node, 'computed-assignment-review', node.left.getText(file));
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expression = node.expression;
      const name =
        propertyName(expression) ?? (ts.isIdentifier(expression) ? expression.text : null);
      if (
        [
          'setAttribute',
          'setAttributeNS',
          'insertAdjacentHTML',
          'write',
          'writeln',
          'createContextualFragment',
          'parseFromString',
          'createHTML',
          'createScript',
          'createScriptURL',
          'replaceSync',
          'replace',
          'insertRule',
          'setProperty',
          'appendChild',
          'append',
          'prepend',
          'insertBefore',
          'replaceChild',
          'replaceWith',
        ].includes(name)
      )
        add(node, 'dom-mutation-review', name);
      if (name === 'createElement' || name === 'createElementNS')
        add(node, 'element-creation', node.arguments?.map((a) => a.getText(file)).join(',') ?? '');
      if (
        [
          'fetch',
          'XMLHttpRequest',
          'WebSocket',
          'EventSource',
          'Worker',
          'SharedWorker',
          'sendBeacon',
          'open',
          'sendMessage',
          'connect',
          'postMessage',
          'dispatchEvent',
          'CustomEvent',
          'BroadcastChannel',
          'eval',
          'Function',
        ].includes(name)
      )
        add(node, 'network-script-message-review', name);
      if (name === 'addEventListener')
        add(node, 'event-listener-review', node.arguments?.[0]?.getText(file) ?? '');
    }
    if (
      ts.isPropertyAssignment(node) &&
      ['dangerouslySetInnerHTML', 'src', 'href', 'srcdoc', 'style', 'onMessage'].includes(
        node.name.getText(file),
      )
    )
      add(node, 'declarative-render-review', node.name.getText(file));
    ts.forEachChild(node, walk);
    if (isFunction) stack.pop();
  }
  walk(file);
  return records;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [assetRoot, identityPath] = process.argv.slice(2);
  if (!assetRoot || !identityPath || !path.isAbsolute(assetRoot))
    throw new Error('需要原程序目录和固定身份清单');
  const identity = JSON.parse(fs.readFileSync(identityPath, 'utf8'));
  if (!Array.isArray(identity.client?.files)) throw new Error('缺少已验证资产清单');
  const output = path.resolve(
    'log/translation-integration-20261107/controlled-inventory-' + randomUUID(),
  );
  fs.mkdirSync(output);
  const summaries = [];
  for (const asset of identity.client.files.filter((item) => item.path.endsWith('.js'))) {
    if (asset.path.split(/[\\/]/).some((part) => part === '..' || part.includes(':')))
      throw new Error('路径不合法');
    const bytes = fs.readFileSync(path.join(assetRoot, asset.path));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== asset.sha256) throw new Error('固定摘要不符：' + asset.path);
    const records = inventoryJavaScript(bytes.toString('utf8'), asset.path);
    fs.writeFileSync(
      path.join(output, asset.path.replaceAll('/', '__') + '.json'),
      JSON.stringify({ asset: asset.path, sha256, records }, null, 2),
    );
    summaries.push({
      asset: asset.path,
      sha256,
      candidates: records.length,
      categories: records.reduce(
        (result, item) => ({ ...result, [item.category]: (result[item.category] ?? 0) + 1 }),
        {},
      ),
    });
  }
  const result = {
    scope: '固定资产完整语法候选枚举；不证明数据流闭合，不构成安全通过',
    output,
    summaries,
  };
  fs.writeFileSync(path.join(output, 'summary.json'), JSON.stringify(result, null, 2));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
