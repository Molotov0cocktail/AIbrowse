// Replay original pinned popup open/visibility functions through the production facade.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import process from 'node:process';
import console from 'node:console';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { build } from 'esbuild';
import ts from 'typescript';
const raw = fs.readFileSync(path.join(process.argv[2], 'popup.js'), 'utf8');
assert.equal(
  createHash('sha256').update(raw).digest('hex'),
  'e7d197c2cf52d92a9a68021ae6cc04ae57eafef1514a65abcf7afdf18508d9b3',
);
const ast = ts.createSourceFile('popup.js', raw, 99, true, 1),
  selected = {};
function visit(node) {
  if (
    ts.isFunctionDeclaration(node) &&
    ['Moe', 'Eoe', 'koe', 'Soe', 'z6', 'Nm'].includes(node.name?.text)
  )
    selected[node.name.text] = node.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert.equal(Object.keys(selected).length, 6);
const built = await build({
  entryPoints: ['src/main/translation/ui-facade.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  plugins: process.argv.includes('--original-gate')
    ? [
        {
          name: 'replay-original-required-target-tab',
          setup(builder) {
            builder.onLoad({ filter: /[/\\]ui-facade\.ts$/ }, (args) => {
              const source = fs.readFileSync(args.path, 'utf8');
              assert.equal(source.split('const defaultTextEntry =').length, 2);
              return {
                contents: source.replace(
                  'const defaultTextEntry =',
                  'const defaultTextEntry = false &&',
                ),
                loader: 'ts',
              };
            });
          },
        },
      ]
    : [],
});
const module = await import(
  'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64')
);
let open = false;
const commands = [],
  messages = [];
const facade = module.createTranslationUiFacade({
  kind: 'popup',
  hasGesture: () => true,
  read: async () => ({
    settings: { revision: 1, values: {} },
    target: { id: 3, url: 'https://fixture.invalid/', title: '合成' },
  }),
  save: async () => {
    throw Error('unexpected save');
  },
  report() {},
  command: async (name, data) => {
    commands.push({ name, data });
    if (name === 'isSidePanelOpen') return open;
    if (name === 'openSidePanel') {
      open = true;
      return true;
    }
    throw Error('unexpected command');
  },
});
const sandbox = vm.createContext({
  Be: facade.browser,
  j6: () => new Promise(() => {}),
  Le: async (address, payload) => {
    payload = JSON.parse(JSON.stringify(payload));
    messages.push({ address, payload });
    const value =
      address === 'background'
        ? await facade.browser.runtime.sendMessage({ payload })
        : await facade.browser.tabs.sendMessage(3, { payload });
    return value.data;
  },
});
vm.runInContext(Object.values(selected).join('\n'), sandbox);
const before = await sandbox.Eoe();
const result = await sandbox.Moe(true);
if (process.argv.includes('--original-gate')) {
  assert.equal(open, false);
  assert.equal(result.source, 'failed');
  console.log(
    JSON.stringify(
      {
        status: 'EXPECTED_RED_ORIGINAL_REQUIRED_TARGET_TAB',
        scope: '仅回放旧targetTab必需门；其余为当前facade',
        commands,
        messages,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}
assert.equal(open, true, '原Moe必须真实打开宿主侧栏');
assert.equal(result.source, 'native');
assert.equal(result.shouldCloseMock, false);
assert(!messages.some((value) => value.payload.data?.forceMock));
assert.equal(await sandbox.koe(before), true);
open = false;
assert.equal(await sandbox.koe(before), false);
console.log(
  JSON.stringify({ status: 'PASS_ORIGINAL_POPUP_MORE_SETTINGS', commands, messages }, null, 2),
);
