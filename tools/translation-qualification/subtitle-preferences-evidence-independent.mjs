// Independent offline probes of the frozen preference evidence oracle. No native or network.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { URL } from 'node:url';
import ts from 'typescript';
import baseContract from './subtitle-ui-contract.cjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const frozenFile =
  process.argv[2] ?? 'log/translation-integration-20261107/subtitle-preferences-tools-frozen.json';
const frozen = JSON.parse(fs.readFileSync(frozenFile, 'utf8'));
const bound = new Map();
for (const row of frozen.files) {
  const bytes = fs.readFileSync(row.archive ?? row.path);
  assert.equal(hash(bytes), row.sha256, row.path);
  bound.set(path.basename(row.path), bytes.toString('utf8'));
}
function moduleFromSource(source, ports, esm = false) {
  const module = { exports: {} };
  const code = esm
    ? ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
        },
      }).outputText
    : source;
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    URL,
    require: (name) => {
      assert.ok(Object.hasOwn(ports, name), name);
      return ports[name];
    },
  });
  return module.exports;
}
const C = moduleFromSource(bound.get('subtitle-preferences-contract.cjs'), {
  './subtitle-ui-contract.cjs': baseContract,
});
const { subtitlePreferencesIssues, requiredChecks } = moduleFromSource(
  bound.get('subtitle-preferences-result.mjs'),
  { './subtitle-preferences-contract.cjs': C, 'node:url': { URL } },
  true,
);
const source = bound.get('subtitle-preferences-result.test.mjs');
const ast = ts.createSourceFile('fixture.mjs', source, ts.ScriptTarget.Latest, true);
const fixtureNode = ast.statements.find(
  (n) => ts.isFunctionDeclaration(n) && n.name?.text === 'fixture',
);
assert.ok(fixtureNode);
const realm = vm.createContext({
  C,
  requiredChecks,
  clone: globalThis.structuredClone,
  sha: (n) => String(n).repeat(64),
});
vm.runInContext(fixtureNode.getText(ast) + ';globalThis.fixture=fixture;', realm);
const evaluate = (data) =>
  subtitlePreferencesIssues(data.r, { exitCode: 0, forced: false }, true, data.accounting);
assert.equal(evaluate(realm.fixture()).length, 0);
const rows = [];
const probe = (name, mutate) => {
  const data = realm.fixture();
  mutate(data);
  const issues = evaluate(data);
  rows.push({ name, expected: 'REJECT', actual: issues.length ? 'REJECT' : 'ACCEPT', issues });
};
probe('旧阶段请求冒充本次held', (data) => {
  data.r.subtitlePreferences.held.index = 0;
  data.r.subtitlePreferences.cancelObserved = { index: 0, aborted: [0] };
  data.accounting.aborted = [0];
});
probe('控制器来源含额外普通污染正文', (data) => {
  data.r.subtitlePreferences.sourceSnapshots[0].snapshot.visibleText += ' unrelated injected text';
});
probe('同一安装回执重复冒充五次重装', (data) => {
  const reused = data.r.nativeScripts[0];
  data.r.nativeScripts = [reused];
  for (const save of data.r.subtitlePreferences.saves) {
    save.installBefore = 1;
    save.installAfter = 2;
    save.install = reused;
  }
});
probe('重新打开的窗口重复同一销毁身份', (data) => {
  data.r.subtitlePreferences.surfaces = Array.from({ length: 6 }, () => ({
    pageId: 2,
    destroyed: true,
  }));
});
probe('全部原生媒体控件投递只剩无身份true声明', (data) => {
  data.r.subtitlePreferences.nativeLedger.controls = Array.from({ length: 10 }, () => ({
    trusted: true,
  }));
});
probe('首两设置同时意外更改不相关偏好', (data) => {
  const p = data.r.subtitlePreferences;
  for (const save of p.saves) save.after.settings.values.service = 'google';
});
if (realm.fixture().r.subtitlePreferences.beforeAutoOff) {
  probe('自动关闭前指定held已abort', (data) => {
    data.r.subtitlePreferences.beforeAutoOff.accounting.aborted.push(
      data.r.subtitlePreferences.held.index,
    );
  });
  probe('自动关闭前指定held已release', (data) => {
    data.r.subtitlePreferences.beforeAutoOff.accounting.released.push(
      data.r.subtitlePreferences.held.index,
    );
  });
  probe('自动关闭前不存在活跃物理请求', (data) => {
    data.r.subtitlePreferences.beforeAutoOff.accounting.providerConcurrent = 0;
  });
  probe('held关联为旧授权实例', (data) => {
    data.r.subtitlePreferences.beforeAutoOff.authority = 1024;
  });
  probe('held解除释放早于取消实采', (data) => {
    data.r.subtitlePreferences.releaseObserved.observedAtMs =
      data.r.subtitlePreferences.cancelObserved.observedAtMs - 1;
  });
  probe('取消前已经释放该held', (data) => {
    data.r.subtitlePreferences.cancelObserved.accounting.released.push(
      data.r.subtitlePreferences.held.index,
    );
  });
  probe('开启关闭超出排除timeout预算', (data) => {
    const p = data.r.subtitlePreferences;
    data.r.clicks[p.saves[4].clickIndex].actual.receivedAtMs =
      data.r.clicks[p.saves[3].clickIndex].actual.receivedAtMs + 20000;
  });
  for (const key of ['pageErrors', 'uiErrors', 'pausedErrors']) {
    probe('错误采集缺失-' + key, (data) => {
      delete data.r[key];
    });
    probe('错误采集非空-' + key, (data) => {
      data.r[key].push('独立错误反例');
    });
  }
  probe('真实change降为不可信', (data) => {
    data.r.subtitlePreferences.saves[4].observation.rows[0].trusted = false;
  });
}
// Inspect only the already-authorized fixed public extension program, not profile data.
const originalFile = path.join(
  process.env.LOCALAPPDATA,
  'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/options.js',
);
const original = fs.readFileSync(originalFile);
assert.equal(hash(original), 'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058');
const originalAst = ts.createSourceFile(
  'options.js',
  original.toString('utf8'),
  ts.ScriptTarget.Latest,
  true,
);
let originalY;
const visit = (node) => {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'Y_') originalY = node;
  ts.forEachChild(node, visit);
};
visit(originalAst);
assert.ok(originalY);
const originalShape = [];
for (const id of [C.ids.auto, C.ids.disabled]) {
  const candidates = [];
  const collect = (node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(originalAst) === 'c' &&
      node.arguments[0]?.getText(originalAst) === '"div"' &&
      node.getText(originalAst).includes(id) &&
      node.arguments[1]?.getText(originalAst).startsWith('{class:"nav",')
    )
      candidates.push(node);
    ts.forEachChild(node, collect);
  };
  collect(originalY);
  assert.equal(candidates.length, 1);
  const state = {
    generalRule: {
      subtitleRule: { autoEnableSubtitle: true, disabled: false },
      'subtitleRule.add': {},
    },
  };
  let saved;
  const element = vm.runInNewContext(candidates[0].getText(originalAst), {
    c: (tag, props) => ({ tag, props }),
    Ze: 'OriginalHeading',
    l: (key) => key,
    t: state,
    i: (fn) => {
      saved = fn(state);
    },
  });
  const [heading, label] = element.props.children,
    input = label.props.children;
  assert.equal(heading.props.title, id);
  assert.equal(label.tag, 'label');
  assert.equal(label.props.for, id);
  assert.equal(input.tag, 'input');
  assert.equal(input.props.type, 'checkbox');
  assert.equal(input.props.name, id);
  assert.equal(input.props.id, id);
  const key = id === C.ids.auto ? 'autoEnableSubtitle' : 'disabled';
  input.props.onChange({ target: { checked: !input.props.checked } });
  assert.equal(saved.generalRule['subtitleRule.add'][key], !input.props.checked);
  originalShape.push({
    id,
    sourceNodeSha256: hash(candidates[0].getText(originalAst)),
    emptyLabelWithInput: true,
    adjacentOriginalTitle: true,
    callbackWrites: 'generalRule.subtitleRule.add.' + key,
  });
}
let handler;
const observedWindow = {};
vm.runInNewContext('(' + C.observePreferences.toString() + ')()', {
  document: {
    addEventListener: (name, callback) => {
      assert.equal(name, 'change');
      handler = callback;
    },
  },
  window: observedWindow,
});
handler({
  target: { id: C.ids.auto, name: C.ids.auto, checked: false },
  type: 'change',
  isTrusted: false,
});
assert.equal(observedWindow.__subtitlePreferenceObservation().rows[0].trusted, false);
const report = {
  frozenFile,
  frozenAggregate: frozen.aggregate,
  toolHashes: frozen.files,
  findings: rows,
  originalOptionsSha256: hash(original),
  originalShape,
  changeObservationPreservesUntrusted: true,
  native: 0,
  network: 0,
  provider: 0,
};
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
process.exitCode = rows.every((row) => row.actual === 'REJECT') ? 0 : 1;
