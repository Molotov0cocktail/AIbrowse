/* global process */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import C from './selection-ui-contract.cjs';
const file = path.join(
  process.env.LOCALAPPDATA ?? '',
  'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0/content_main.js',
);
test(
  '固定原1.34.4图标、open-shadow浮层、译文容器和关闭控件接点存在',
  { skip: !fs.existsSync(file) },
  () => {
    const source = fs.readFileSync(file, 'utf8');
    assert.equal(
      createHash('sha256').update(source).digest('hex'),
      '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
    );
    const ast = ts.createSourceFile(
        'original.js',
        source,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS,
      ),
      functions = {},
      vars = {};
    const visit = (node) => {
      if (
        ts.isFunctionDeclaration(node) &&
        ['Ro', 'q0e', 'd$e', 'fhe', 'LXe', 'MXe'].includes(node.name?.text)
      ) {
        assert.equal(functions[node.name.text], undefined);
        functions[node.name.text] = node.getText(ast);
      }
      if (
        ts.isVariableDeclaration(node) &&
        ['KB', 'ZB', 'hu', 'l0e'].includes(node.name.getText(ast))
      )
        vars[node.name.getText(ast)] = node.getText(ast);
      ts.forEachChild(node, visit);
    };
    visit(ast);
    assert.equal(Object.keys(functions).length, 6);
    assert(source.includes('V="immersive-translate"'));
    assert.equal(vars.KB, 'KB=`${V}-selection-translation-button`');
    assert.equal(vars.ZB, 'ZB=`${V}-modal-selection-root`');
    assert.equal(C.iconHost, 'immersive-translate-selection-translation-button');
    assert.equal(C.modalHost, 'immersive-translate-modal-selection-root');
    assert.equal(vars.hu, 'hu="imt-selection-translation"');
    assert(functions.LXe.includes('class:`${hu}-button icon-btn`'));
    assert(functions.fhe.includes('triggerModeForIcon==="click"'));
    assert(functions.fhe.includes('s.addEventListener("click",f)'));
    assert(functions['d$e'].includes('t.document.addEventListener("mouseup",n)'));
    assert(functions.Ro.includes('attachShadow({mode:"open"})'));
    assert(functions.q0e.includes('r.abort(),H0e(as)'));
    assert(functions.MXe.includes('class:"icon-wrapper-no-bg close-icon header-icon"'));
    assert(vars.l0e.includes('className:"selection-translation-result-text"'));
  },
);
test('正控scenario仅读Range几何，原icon/close入口使用native事件；synthetic明确独立负控', () => {
  const source = fs.readFileSync(
    'tools/translation-qualification/selection-ui-scenario.cjs',
    'utf8',
  );
  assert(!/__aibrowseSelection|executeJavaScriptInIsolatedWorld|\.click\(\)/.test(source));
  const delivery = fs.readFileSync(
    'tools/translation-qualification/selection-ui-delivery.cjs',
    'utf8',
  );
  assert(source.includes('delivery.send(selectionMouseEvent(event), role)'));
  assert(delivery.includes("page.debugger.sendCommand('Input.dispatchMouseEvent', value)"));
  assert(!source.includes('Debugger.enable'));
  assert(source.includes("await phase('synthetic-selection')"));
  assert(source.includes("await phase('synthetic-icon')"));
  assert(source.includes("selectionStage = 'positive'"));
  assert(source.includes('geometryOnly:true') || source.includes('geometryOnly: true'));
  assert.equal(C.settings['selectionTranslation.add'].triggerMode, 'icon');
  assert.equal(C.settings['selectionTranslation.add'].triggerModeForIcon, 'click');
});
