import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import crypto from 'node:crypto';
import ts from 'typescript';
import vm from 'node:vm';

// Read only pinned program assets. Never open browser profile or account storage.
const identities = {
  'content_main.js': '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
  'popup.js': 'e7d197c2cf52d92a9a68021ae6cc04ae57eafef1514a65abcf7afdf18508d9b3',
  'options.js': 'bad5db63b2909756b43c1ecf73af9537f5cb29f908386f6a0e5de1b354c58058',
  'side-panel.js': '8dda902b668dc3f0635159ef1dae626a5a9ef15135f2136a85b80a5258df66da',
};
const needles = [
  'getAdvanceConditionInfo error',
  'sync tags-config error',
  'sync dynamic-i18n error',
  'flushUsageLimitDailyReport error',
  'run cron task failed',
  'connectivity_check',
];
const result = [];
for (const [file, expected] of Object.entries(identities)) {
  const text = fs.readFileSync(path.join(process.argv[2], file), 'utf8');
  if (crypto.createHash('sha256').update(text).digest('hex') !== expected)
    throw Error('固定程序身份不符');
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const findings = [];
  function visit(node) {
    if (ts.isStringLiteral(node) && needles.some((needle) => node.text.includes(needle))) {
      let owner = node.parent;
      while (
        owner &&
        !ts.isFunctionDeclaration(owner) &&
        !ts.isMethodDeclaration(owner) &&
        !ts.isArrowFunction(owner) &&
        !ts.isFunctionExpression(owner)
      )
        owner = owner.parent;
      findings.push({
        needle: node.text,
        offset: node.getStart(ast),
        owner: owner?.name?.getText(ast) ?? 'anonymous',
        ownerStart: owner?.getStart(ast),
        ownerEnd: owner?.end,
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  const callers = [];
  let selected = new Set(findings.map((item) => item.owner));
  for (let depth = 0; depth < 2; depth++) {
    const next = new Set();
    function scan(node) {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        selected.has(node.expression.text)
      ) {
        let owner = node.parent;
        while (
          owner &&
          !ts.isFunctionDeclaration(owner) &&
          !ts.isMethodDeclaration(owner) &&
          !ts.isArrowFunction(owner) &&
          !ts.isFunctionExpression(owner)
        )
          owner = owner.parent;
        const name = owner?.name?.getText(ast) ?? 'anonymous';
        callers.push({
          depth,
          callee: node.expression.text,
          owner: name,
          offset: node.getStart(ast),
          arguments: node.arguments.map((arg) => arg.getText(ast).slice(0, 160)),
        });
        next.add(name);
      }
      ts.forEachChild(node, scan);
    }
    scan(ast);
    selected = next;
  }
  const probes = [];
  if (file === 'content_main.js') {
    const declarations = new Map();
    function collect(node) {
      if (ts.isFunctionDeclaration(node) && node.name)
        declarations.set(node.name.text, node.getText(ast));
      ts.forEachChild(node, collect);
    }
    collect(ast);
    for (const allowSyntheticFingerprint of [false, true]) {
      const trace = [];
      const context = {
        Te: { getUserInfo: async () => null },
        Gt: () => false,
        Rf: () => false,
        SLe: () => false,
        sd: () => '',
        Ws: () => '',
        Do: async () => ({}),
        FY: async () => ({}),
        dK: async () => ({ usageLimitTotalCount: 0, usageLimitHardHit: false }),
        Mt: () => false,
        CLe: () => false,
        II: async () => '',
        cK: () => Number.MAX_SAFE_INTEGER,
        $t: () => ({ INSTALL_FROM: 'controlled-local' }),
        Br: () => '1.34.4',
        bo: () => 'windows',
        IE: () => '',
        rV: () => 0,
        iV: () => '',
        gy: () => false,
        qG: () => false,
        Mo: () => false,
        Ll: () => 0,
        Je: () => ({ any: false }),
        Bl: null,
        E7e: 26,
        Qn: async () => '',
        Hn: async () => '',
        Rn: async (key) => {
          trace.push({ kind: 'rejected-storage-write', key });
          throw Error('readonly');
        },
        k7e: async () => {
          trace.push({ kind: 'fingerprint-request' });
          if (!allowSyntheticFingerprint) throw Error('fingerprint not permitted');
          return 'synthetic-test-only';
        },
        I: { error: () => trace.push({ kind: 'caught-condition-error' }) },
      };
      const value = await vm.runInNewContext(
        ['zy', 'xd', 'vd'].map((name) => declarations.get(name)).join('\n') +
          ';zy({targetLanguage:"zh-CN",interfaceLanguage:"zh-CN"})',
        context,
      );
      probes.push({
        name: 'original-local-conditions',
        allowSyntheticFingerprint,
        returnedNull: value === null,
        trace,
      });
    }
    for (const disabled of [false, true]) {
      const trace = [];
      const config = {
        disableRuleUpdate: disabled,
        interval: 60000,
        rules: [{ id: 'synthetic-fixed-local-rule' }],
      };
      const before = JSON.stringify(config);
      const context = {
        bt: async () => config,
        Ke: () => null,
        I: { debug: () => {}, error: () => trace.push('caught-cron-error') },
        He: {
          local: {
            get: async () => undefined,
            set: async () => {
              trace.push('rejected-storage-write');
              throw Error('readonly');
            },
          },
        },
        Ev: 'cron-key',
        Wbe: () => trace.push('remote-config'),
        Lm: () => trace.push('remote-config'),
        MT: () => trace.push('remote-config'),
      };
      await vm.runInNewContext(
        ['Kbe', 'xM'].map((name) => declarations.get(name)).join('\n') + ';Kbe()',
        context,
      );
      probes.push({
        name: 'original-rule-cron',
        disabled,
        trace,
        localConfigUnchanged: before === JSON.stringify(config),
      });
    }
    for (const name of ['EX', 'wC']) {
      const trace = [];
      const context = {
        Xe: () => false,
        it: async () => {
          trace.push('remote-request');
          throw Error('denied');
        },
        I: { error: () => trace.push('caught-remote-error') },
      };
      const value = await vm.runInNewContext(
        declarations.get(name) + `;${name}(undefined)`,
        context,
      );
      probes.push({
        name,
        withoutRemoteVersion: true,
        noRemoteRequest: trace.length === 0,
        returnedNull: value === null,
      });
    }
  }
  result.push({ file, sha256: expected, findings, callers, probes });
}
process.stdout.write(JSON.stringify(result, null, 2) + '\n');
