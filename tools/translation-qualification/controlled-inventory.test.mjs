import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inventoryJavaScript } from './controlled-inventory.mjs';
import { applyControlledPatches } from './controlled-patch.mjs';
const hash = (value) => createHash('sha256').update(value).digest('hex');
test('枚举HTML/CSS/URL、动态属性和页面消息；原字符串不是接点', () => {
  const source =
    'function render(e,k,v){e.innerHTML=v;e.style.cssText=v;e[k]=v;e.src=v;window.addEventListener("message",v);window.postMessage(v);const x="e.innerHTML=v";}';
  const found = inventoryJavaScript(source, 'fixture.js');
  assert.equal(found.filter((x) => x.detail === 'innerHTML').length, 1);
  assert.equal(found.filter((x) => x.detail === 'cssText').length, 1);
  assert.equal(found.filter((x) => x.category === 'computed-assignment-review').length, 1);
  assert.equal(found.filter((x) => x.detail === 'src').length, 1);
  assert.equal(found.filter((x) => x.category === 'event-listener-review').length, 1);
  assert.equal(found.filter((x) => x.detail === 'postMessage').length, 1);
  for (const item of found) {
    assert.equal(item.function, 'render');
    assert.equal(hash(source.slice(item.start, item.end)), item.sha256);
  }
});
test('补丁绑定完整资产和唯一位置，改字节/重复/重叠均拒绝', () => {
  const source = 'const a=1;const b=2;';
  const before = 'const a=1;';
  const patch = { start: 0, end: before.length, sha256: hash(before), replacement: 'const a=3;' };
  assert.equal(applyControlledPatches(source, hash(source), [patch]), 'const a=3;const b=2;');
  assert.throws(() => applyControlledPatches(source + ' ', hash(source), [patch]), /摘要/);
  assert.throws(
    () => applyControlledPatches(source, hash(source), [{ ...patch, sha256: '0'.repeat(64) }]),
    /摘要/,
  );
  assert.throws(
    () => applyControlledPatches(before + before, hash(before + before), [patch]),
    /唯一性/,
  );
  assert.throws(() => applyControlledPatches(source, hash(source), [patch, patch]), /重叠/);
});
