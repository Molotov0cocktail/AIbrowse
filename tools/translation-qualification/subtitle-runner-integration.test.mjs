import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import os from 'node:os';
import { test } from 'node:test';
import ts from 'typescript';
import selectionContract from './selection-ui-contract.cjs';

const runner = fs.readFileSync('tools/translation-qualification/input-ui-run.mjs', 'utf8');
const harness = fs.readFileSync('tools/translation-qualification/input-ui-harness.cjs', 'utf8');
const parse = (source) =>
  ts.createSourceFile('tool.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const runnerAst = parse(runner),
  harnessAst = parse(harness);
function find(ast, accept) {
  const result = [];
  function visit(node) {
    if (accept(node)) result.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return result;
}
const declaration = (name) =>
  find(
    runnerAst,
    (node) => ts.isVariableDeclaration(node) && node.name.getText(runnerAst) === name,
  )[0];
const assets = [
  'media-a.webm',
  'media-b.webm',
  'track-a.vtt',
  'track-a-alt.vtt',
  'track-b.vtt',
].map((name) => ({ name }));
const argumentCode =
  runner.slice(runner.indexOf('const args ='), runner.indexOf('const root =')) +
  ';({scenario,mode,nativeSeconds,subtitleMediaRoot,providerLimit,subtitleMedia,subtitleStage})';
function readArgs(args, root) {
  const loads = [];
  const result = vm.runInNewContext(argumentCode, {
    process: { argv: ['node', 'runner', ...args], env: { AIBROWSE_SUBTITLE_MEDIA_ROOT: root } },
    path,
    loadSubtitleMediaFixture(file) {
      loads.push(file);
      return { manifest: { assets } };
    },
  });
  return { result: JSON.parse(JSON.stringify(result)), loads };
}

test('实际subtitle CLI仅接受单一模式，媒体路径和120秒预算在启动前闭合', () => {
  const root = path.resolve('log/qualified-media-fixture');
  const { result, loads } = readArgs(['--subtitle'], root);
  assert.equal(result.scenario, 'subtitle');
  assert.equal(result.mode, 'FULL');
  assert.equal(result.nativeSeconds, 120);
  assert.equal(result.providerLimit, 20);
  assert.equal(result.subtitleStage, 'feasibility');
  assert.equal(result.subtitleMediaRoot, root);
  assert.deepEqual(loads, [root]);
  for (const args of [
    ['--subtitle', '--hover'],
    ['--subtitle', '--selection'],
    ['--subtitle', '--diagnostic'],
    ['--subtitle', '--subtitle'],
    ['--subtitle', '--subtitle-preferences'],
    ['--subtitle-preferences', '--diagnostic'],
    ['--subtitle-preferences', '--subtitle-preferences'],
    ['--byok', '--subtitle-preferences'],
    ['--byok', '--hover'],
    ['--byok', '--byok'],
  ])
    assert.throws(() => readArgs(args, root));
  assert.throws(() => readArgs(['--subtitle']), /绝对路径/);
  assert.throws(() => readArgs(['--subtitle'], 'relative-fixture'), /绝对路径/);
  const input = readArgs([], undefined);
  assert.deepEqual(input.loads, []);
  assert.equal(input.result.nativeSeconds, 180);
  const preferences = readArgs(['--subtitle-preferences'], root);
  assert.equal(preferences.result.scenario, 'subtitle');
  assert.equal(preferences.result.subtitleStage, 'preferences');
  assert.equal(preferences.result.nativeSeconds, 180);
  assert.equal(preferences.result.providerLimit, 20);
  assert.deepEqual(preferences.loads, [root]);
  assert.throws(() => readArgs(['--subtitle-preferences']), /绝对路径/);
  const byok = readArgs(['--byok']);
  assert.equal(byok.result.scenario, 'byok');
  assert.equal(byok.result.mode, 'FULL');
  assert.equal(byok.result.providerLimit, 0);
  assert.equal(byok.result.nativeSeconds, 180);
  assert.deepEqual(byok.loads, []);
});

test('实际binding含媒体清单与每个资产，非字幕场景不读取媒体', () => {
  const root = path.resolve('log/qualified-media-fixture');
  const read = (scenario, subtitleStage = 'feasibility') =>
    vm.runInNewContext(declaration('binding').initializer.getText(runnerAst), {
      sources: [],
      tree: () => [],
      originalInputSource: 'original',
      hash: () => 'bound',
      scenario,
      subtitleStage,
      subtitleMediaRoot: root,
      subtitleMedia: { manifest: { assets } },
      subtitleImageBindings:
        subtitleStage === 'preferences' ? [path.join(root, 'original.png')] : [],
      path,
    });
  const subtitle = read('subtitle');
  for (const name of ['manifest.json', ...assets.map((asset) => asset.name)])
    assert.equal(subtitle[path.join(root, name)], 'bound');
  for (const name of ['contract.cjs', 'scenario.cjs', 'result.mjs', 'result.test.mjs'])
    assert.equal(subtitle['tools/translation-qualification/subtitle-ui-' + name], 'bound');
  assert.equal(subtitle['tools/translation-qualification/probe-network-admission.cjs'], 'bound');
  assert.equal(
    subtitle['tools/translation-qualification/probe-network-admission.test.mjs'],
    'bound',
  );
  const legacy = read('input');
  assert.equal(Object.hasOwn(legacy, path.join(root, 'manifest.json')), false);
  const preferences = read('subtitle', 'preferences');
  assert.equal(preferences[path.join(root, 'original.png')], 'bound');
  assert.equal(Object.hasOwn(subtitle, path.join(root, 'original.png')), false);
  for (const name of ['contract.cjs', 'scenario.cjs', 'result.mjs', 'result.test.mjs']) {
    const file = 'tools/translation-qualification/subtitle-preferences-' + name;
    assert.equal(preferences[file], 'bound');
    assert.equal(Object.hasOwn(subtitle, file), false);
    assert.equal(Object.hasOwn(legacy, file), false);
  }
  const byok = read('byok');
  for (const name of ['contract.cjs', 'scenario.cjs', 'result.mjs', 'result.test.mjs']) {
    const file = 'tools/translation-qualification/byok-ui-' + name;
    assert.equal(byok[file], 'bound');
    assert.equal(Object.hasOwn(legacy, file), false);
    assert.equal(Object.hasOwn(preferences, file), false);
  }
});

test('BYOK实际dispatch只运行其零Provider场，不进入媒体/input/鼠标模式', async () => {
  const run = find(
    harnessAst,
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'run',
  )[0];
  const branch = run.body.statements.find(
    (node) =>
      ts.isIfStatement(node) && node.expression.getText(harnessAst) === "input.scenario === 'byok'",
  );
  assert(branch);
  for (const fails of [false, true]) {
    const calls = [],
      report = {},
      popup = () => 'popup';
    const promise = vm.runInNewContext('(async()=>{' + branch.getText(harnessAst) + '})()', {
      input: { scenario: 'byok', mode: 'FULL' },
      report,
      assert,
      page: {},
      win: {},
      tab: {},
      popupView: {},
      popup,
      check() {},
      until() {},
      delay() {},
      invoke() {},
      click() {},
      capture() {},
      live() {},
      root: 'fixture',
      persist() {
        calls.push('persist');
      },
      app: {
        quit() {
          calls.push('quit');
        },
      },
      require(name) {
        assert.equal(name, './byok-ui-scenario.cjs');
        return async (args) => {
          assert.equal(args.popup, popup);
          calls.push('scenario');
          if (fails) throw Error('controlled');
        };
      },
    });
    if (fails) await assert.rejects(promise, /controlled/);
    else await promise;
    assert.deepEqual(calls, fails ? ['scenario'] : ['scenario', 'persist', 'quit']);
    assert.equal(report.completed, fails ? undefined : true);
  }
});

test('实际临时profile启用明确区分host capability与未操作的原auto偏好', () => {
  const literal = find(
    harnessAst,
    (node) =>
      ts.isObjectLiteralExpression(node) &&
      node.properties.some((property) => property.name?.getText(harnessAst) === 'values') &&
      node.properties.some((property) => property.name?.getText(harnessAst) === 'revision'),
  )[0];
  const read = (scenario, subtitleStage) =>
    JSON.parse(
      JSON.stringify(
        vm.runInNewContext('(' + literal.getText(harnessAst) + ')', {
          input: { scenario, subtitleStage },
          require: () => selectionContract,
        }).values,
      ),
    );
  assert.deepEqual(read('subtitle').generalRule, { enableSubtitle: true });
  assert.equal(read('subtitle').subtitleTranslateService, 'aibrowse-model');
  assert.equal(Object.hasOwn(read('subtitle').generalRule, 'subtitleRule.add'), false);
  assert.equal(read('input').generalRule, undefined);
  assert.deepEqual(read('selection').generalRule, selectionContract.settings);
  const preferences = read('subtitle', 'preferences');
  assert.equal(preferences.generalRule, undefined);
  assert.equal(preferences.subtitleTranslateService, 'aibrowse-model');
});

test('实际subtitle dispatch不进入原鼠标模式及input/hover trace，失败不伪造完成', async () => {
  const run = find(
    harnessAst,
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'run',
  )[0];
  const statements = Array.from(run.body.statements);
  const index = statements.findIndex(
    (node) =>
      ts.isIfStatement(node) &&
      node.expression.getText(harnessAst) === "input.scenario === 'subtitle'",
  );
  assert(index > 0);
  assert.equal(
    statements[index + 1].getText(harnessAst),
    'await prepareMouseMode(page, popupView);',
  );
  const code = statements[index].getText(harnessAst);
  assert(!/debugger|prepareMouseMode|attachInputTrace|attachHoverTrace/.test(code));
  for (const stage of ['feasibility', 'preferences'])
    for (const fails of [false, true]) {
      const calls = [],
        report = {};
      const pending = vm.runInNewContext('(async()=>{' + code + '})()', {
        input: {
          scenario: 'subtitle',
          mode: 'FULL',
          subtitleStage: stage,
          subtitleExplicitCapabilitySetup: stage === 'feasibility',
        },
        page: {},
        win: {},
        tab: {},
        popupView: {},
        popup() {
          return 'actual-toolbar-popup';
        },
        report,
        assert,
        check() {},
        observeSubtitleTutorialImages() {},
        until() {},
        delay() {},
        invoke() {},
        click() {},
        capture() {},
        persist() {
          calls.push('persist');
        },
        live() {},
        root: 'fixture',
        app: {
          quit() {
            calls.push('quit');
          },
        },
        require(name) {
          assert.equal(
            name,
            stage === 'preferences'
              ? './subtitle-preferences-scenario.cjs'
              : './subtitle-ui-scenario.cjs',
          );
          return async (options) => {
            calls.push('scenario');
            assert.equal(
              typeof options.observeTutorialImages,
              stage === 'preferences' ? 'function' : 'undefined',
            );
            assert.equal(options.input.subtitleExplicitCapabilitySetup, stage === 'feasibility');
            assert.equal(options.popup(), 'actual-toolbar-popup');
            if (fails) throw Error('controlled-scenario-failure');
          };
        },
      });
      if (fails) await assert.rejects(pending, /controlled-scenario-failure/);
      else await pending;
      assert.deepEqual(calls, fails ? ['scenario'] : ['scenario', 'persist', 'quit']);
      assert.equal(report.completed, fails ? undefined : true);
    }
});

test('等待索引首次发布完成后才对读者可见，旧场与第二个请求不进入新held控制', () => {
  const hold = find(
    runnerAst,
    (node) => ts.isVariableDeclaration(node) && node.name.getText(runnerAst) === 'holdSubtitle',
  )[0].initializer.getText(runnerAst);
  const publication = find(
    runnerAst,
    (node) => ts.isIfStatement(node) && node.expression.getText(runnerAst) === 'holdSubtitle',
  )[0].getText(runnerAst);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'subtitle-held-'));
  const destination = path.join(parent, 'subtitle-held.json');
  const marker = path.join(parent, 'hold-next-subtitle');
  const context = vm.createContext({
    root: parent,
    path,
    subtitleStage: 'preferences',
    heldSubtitleIndex: null,
    index: 3,
    fs: {
      existsSync: fs.existsSync,
      writeFileSync(file, bytes, options) {
        fs.writeFileSync(file, bytes, options);
        assert.equal(fs.existsSync(destination), false);
        assert.equal(file, path.join(parent, 'subtitle-held.pending.json'));
      },
      renameSync: fs.renameSync,
    },
  });
  try {
    assert.equal(vm.runInContext(hold, context), false);
    fs.writeFileSync(marker, 'hold', { flag: 'wx' });
    assert.equal(vm.runInContext(hold, context), true);
    context.holdSubtitle = true;
    vm.runInContext(publication, context);
    assert.deepEqual(JSON.parse(fs.readFileSync(destination, 'utf8')), { index: 3 });
    assert.equal(context.heldSubtitleIndex, 3);
    assert.equal(vm.runInContext(hold, context), false);
    context.heldSubtitleIndex = null;
    context.subtitleStage = 'feasibility';
    assert.equal(vm.runInContext(hold, context), false);
    assert.equal(fs.existsSync(marker), true);
  } finally {
    const resolved = fs.realpathSync(parent),
      intended = fs.realpathSync(os.tmpdir());
    assert.equal(path.dirname(resolved), intended);
    fs.rmSync(resolved, { recursive: true });
  }
});
