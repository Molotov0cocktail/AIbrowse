import ts from 'typescript';
import type { Plugin } from 'vite';

const PRELOAD_FILES = new Set([
  'index.js',
  'qualified-userscripts.js',
  'translation-ui.js',
  'pdf-reader.js',
]);

/** electron-vite 5.0.0 progress hooks assume a TTY; their transformations only print/count. */
export function disableNonTtyIsolatedProgress(plugins: readonly Plugin[], isTTY: boolean): void {
  if (isTTY) return;
  for (const plugin of plugins) {
    if (plugin.name === 'vite:isolate-entries') delete plugin.renderStart;
    if (plugin.name === 'vite:transform-reporter') delete plugin.transform;
  }
}

/** Validate emitted JavaScript, including raw CommonJS calls not tracked as Rollup imports. */
export function assertSandboxPreload(fileName: string, code: string): void {
  if (!PRELOAD_FILES.has(fileName)) throw new Error('沙箱 preload 出现非独立入口文件');
  const source = ts.createSourceFile(
    fileName,
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const invalid = (): never => {
    throw new Error(`沙箱 preload 存在不允许的运行时模块加载：${fileName}`);
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) ||
      (ts.isExportDeclaration(node) && node.moduleSpecifier) ||
      (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
    )
      invalid();
    if (ts.isIdentifier(node) && node.text === 'require') {
      const parent = node.parent;
      if (
        !ts.isCallExpression(parent) ||
        parent.expression !== node ||
        parent.arguments.length !== 1 ||
        !ts.isStringLiteral(parent.arguments[0]) ||
        parent.arguments[0].text !== 'electron'
      )
        invalid();
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

/** Isolated electron-vite entries are assets in the outer build and chunks in inner builds. */
export function sandboxPreloadBoundary(): Plugin {
  return {
    name: 'sandbox-preload-boundary',
    enforce: 'post',
    configResolved(config) {
      // Both inner entry builds and the outer bundle inherit this plugin. Keep warnings/errors.
      disableNonTtyIsolatedProgress(config.plugins, process.stdout.isTTY === true);
    },
    generateBundle(_options, bundle) {
      if (Object.keys(bundle).length === 0) this.error('沙箱 preload 构建没有入口');
      for (const item of Object.values(bundle)) {
        const code =
          item.type === 'chunk'
            ? item.code
            : typeof item.source === 'string'
              ? item.source
              : new TextDecoder('utf-8', { fatal: true }).decode(item.source);
        assertSandboxPreload(item.fileName, code);
      }
    },
  };
}
