import fs from 'node:fs';
import process from 'node:process';
import ts from 'typescript';
import { prototype, identities, hash } from './client-background-prototype.mjs';
const plans = {};
for (const file of Object.keys(identities)) {
  const p = prototype(process.argv[2], file);
  const rows = p.summary.map((entry, index) => ({ ...entry, index }));
  // Production uses a shared, self-contained policy. Store only offsets, kinds and digests.
  const entries = [];
  for (const row of rows) {
    let replaceStart = row.start,
      replaceEnd = row.end;
    if (row.reason.startsWith('不调度')) {
      const locate = (node) => {
        if (
          ts.isCallExpression(node) &&
          node.getStart(p.ast) === row.start &&
          ts.isAwaitExpression(node.parent)
        ) {
          replaceStart = node.parent.getStart(p.ast);
          replaceEnd = node.parent.end;
        }
        ts.forEachChild(node, locate);
      };
      locate(p.ast);
    }
    let start = replaceStart,
      end = replaceEnd;
    while (
      p.source.indexOf(p.source.slice(start, end)) !== start ||
      p.source.indexOf(p.source.slice(start, end), end) >= 0
    ) {
      start = Math.max(0, start - 1);
    }
    const before = p.source.slice(start, end);
    const kind = row.reason.startsWith('本地')
      ? 'conditions'
      : row.reason.startsWith('官方')
        ? 'region'
        : 'skip';
    entries.push({
      start,
      end,
      replaceStart,
      replaceEnd,
      sha256: hash(before),
      kind,
      name: kind === 'conditions' ? p.identity[1] : kind === 'region' ? p.identity[3] : '',
    });
  }
  if (file === 'content_main.js') {
    for (const before of ['ept(),tpt(e.config),', 'ZY(m),m']) {
      const start = p.source.indexOf(before);
      if (start < 0 || p.source.indexOf(before, start + before.length) >= 0)
        throw Error('生产调度接点不唯一');
      entries.push({
        start,
        end: start + before.length,
        replaceStart: start,
        replaceEnd: start + before.length,
        sha256: hash(before),
        kind: before.startsWith('ept') ? 'skip-managed' : 'finalize',
        name: '',
      });
    }
    for (const before of ['xM(Y.interval,!0),', 'uE.clearStrictTicks(),']) {
      const start = p.source.indexOf(before);
      if (start < 0 || p.source.indexOf(before, start + before.length) >= 0)
        throw Error('后台启动接点不唯一');
      entries.push({
        start,
        end: start + before.length,
        replaceStart: start,
        replaceEnd: start + before.length,
        sha256: hash(before),
        kind: 'skip-managed',
        name: '',
      });
    }
    for (const [before, kind] of [
      ['return s[r]=c,await sL(s),u}', 'usage-summary-readonly'],
      ['u&&!Cse.has(u)&&(Cse.set(u,!0),dC(u))', 'local-usage-scene'],
      ['lb(e==="Translated"?Lt():"")', 'retirement-referrer-write'],
    ]) {
      const start = p.source.indexOf(before);
      if (start < 0 || p.source.indexOf(before, start + before.length) >= 0)
        throw Error('本机使用统计接点不唯一');
      entries.push({
        start,
        end: start + before.length,
        replaceStart: start,
        replaceEnd: start + before.length,
        sha256: hash(before),
        kind,
        name: '',
      });
    }
    for (const [name, kind] of [
      ['qm', 'skip-extension-menu'],
      ['SC', 'skip-subtitle-telemetry'],
    ]) {
      const scheduled = p.functions.get(name);
      if (!scheduled) throw Error('原后台调度函数缺失');
      entries.push({
        start: scheduled.getStart(p.ast),
        end: scheduled.end,
        replaceStart: scheduled.getStart(p.ast),
        replaceEnd: scheduled.end,
        sha256: hash(scheduled.getText(p.ast)),
        kind,
        name,
      });
    }
  }
  if (file === 'popup.js') {
    const calls = [];
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        node.expression.getText(p.ast) === 'I0' &&
        node.getText(p.ast) === 'I0("popupEventReport",!1,{key:"show_popup",params:{}})'
      )
        calls.push(node);
      ts.forEachChild(node, visit);
    };
    visit(p.ast);
    if (calls.length !== 1) throw Error('原弹窗启动遥测接点不唯一');
    const call = calls[0];
    entries.push({
      start: call.getStart(p.ast),
      end: call.end,
      replaceStart: call.getStart(p.ast),
      replaceEnd: call.end,
      sha256: hash(call.getText(p.ast)),
      kind: 'skip-popup-startup-telemetry',
      name: '',
    });
  }
  const device = {
    'popup.js': ['Ju', 'qo'],
    'options.js': ['H0', 'Oo'],
    'content_main.js': ['Zc', 'Io'],
  }[file];
  const addNode = (node, kind, name = '') => {
    if (!node) throw Error('原启动接点缺失');
    const before = node.getText(p.ast),
      start = node.getStart(p.ast);
    if (p.source.indexOf(before) !== start || p.source.indexOf(before, node.end) >= 0)
      throw Error('原启动接点不唯一');
    entries.push({
      start,
      end: node.end,
      replaceStart: start,
      replaceEnd: node.end,
      sha256: hash(before),
      kind,
      name,
    });
  };
  if (device) {
    const node = p.functions.get(device[0]);
    for (const value of ['!0', '!1']) {
      const call = `${device[1]}({...t,confirmSupportMouse:${value}})`;
      if (node?.getText(p.ast).split(call).length !== 2) throw Error('自动设备写接点不唯一');
    }
    addNode(node, 'automatic-device-memory', device[1]);
  }
  if (file === 'content_main.js') addNode(p.functions.get('vb'), 'skip-extension-badge', 'vb');
  if (file === 'options.js') {
    const matches = { probe: [], report: [] };
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'catch' &&
        node.expression.expression.getText(p.ast) === 'SZ("s")'
      )
        matches.probe.push(node);
      if (
        ts.isAwaitExpression(node) &&
        ts.isCallExpression(node.expression) &&
        node.expression.expression.getText(p.ast) === 'GZ'
      )
        matches.report.push(node);
      ts.forEachChild(node, visit);
    };
    visit(p.ast);
    for (const [name, nodes] of Object.entries(matches)) {
      if (nodes.length !== 1) throw Error('原官方启动调度不唯一');
      addNode(nodes[0], 'skip-official-ui-schedule', name);
    }
  }
  const freeModel = [...p.functions.values()].filter(
    (node) =>
      node.getText(p.ast).includes('forceApplyFreeModel') &&
      node.getText(p.ast).includes('freeModelModeLock'),
  );
  if (freeModel.length !== 1) throw Error('官方服务模式函数不唯一');
  const freeName = freeModel[0].name.text;
  const freeCalls = [];
  const findFree = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === freeName
    )
      freeCalls.push(node);
    ts.forEachChild(node, findFree);
  };
  findFree(p.ast);
  if (freeCalls.length !== 1 || !ts.isIdentifier(freeCalls[0].arguments[0]))
    throw Error('官方服务模式调用不唯一');
  const freeCall = freeCalls[0],
    freeScope = ts.isAwaitExpression(freeCall.parent) ? freeCall.parent : freeCall;
  entries.push({
    start: freeScope.getStart(p.ast),
    end: freeScope.end,
    replaceStart: freeScope.getStart(p.ast),
    replaceEnd: freeScope.end,
    sha256: hash(freeScope.getText(p.ast)),
    kind: 'disable-free-model',
    name: freeCall.arguments[0].text,
  });
  plans[file] = { sha256: p.identity[0], entries };
}
fs.writeFileSync(
  'src/main/translation/client-background-plan.ts',
  `// Generated by tools/translation-qualification/client-background-plan.mjs. No original program bytes.\nexport const CLIENT_BACKGROUND_PLAN = ${JSON.stringify(plans)} as const;\n`,
);
process.stdout.write(
  JSON.stringify({
    packages: Object.keys(plans).length,
    entries: Object.values(plans).reduce((n, p) => n + p.entries.length, 0),
  }) + '\n',
);
