import { createHash } from 'node:crypto';
const digest = (value) => createHash('sha256').update(value).digest('hex');

// Each patch is bound to the complete original asset and an exact, unique span.
export function applyControlledPatches(original, expectedAssetSha256, patches) {
  if (digest(original) !== expectedAssetSha256) throw new Error('原资产摘要不符');
  const ordered = [...patches].sort((a, b) => a.start - b.start);
  let previousEnd = 0;
  for (const patch of ordered) {
    if (
      !Number.isInteger(patch.start) ||
      !Number.isInteger(patch.end) ||
      patch.start < previousEnd ||
      patch.end <= patch.start ||
      patch.end > original.length
    )
      throw new Error('补丁接点重叠或越界');
    const before = original.slice(patch.start, patch.end);
    if (
      digest(before) !== patch.sha256 ||
      original.indexOf(before) !== patch.start ||
      original.indexOf(before, patch.start + 1) !== -1
    )
      throw new Error('补丁接点摘要或唯一性不符');
    if (typeof patch.replacement !== 'string') throw new Error('补丁替换内容无效');
    previousEnd = patch.end;
  }
  let result = original;
  for (const patch of ordered.reverse())
    result = result.slice(0, patch.start) + patch.replacement + result.slice(patch.end);
  return result;
}
