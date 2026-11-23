// Read only two retained qualification manifests and their content-addressed archives.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const result = [];
for (const name of [
  'subtitle-ui-2a1147f2-4595-40b8-8659-5380f19c3295',
  'subtitle-ui-7e9cd9b0-9d2f-47cd-8e7a-07d1c50f9cbe',
]) {
  const root = path.resolve('log/translation-integration-20261107', name);
  const input = JSON.parse(fs.readFileSync(path.join(root, 'input.json'), 'utf8'));
  const index = JSON.parse(fs.readFileSync(path.join(root, 'bound-candidate.json'), 'utf8'));
  const tools = JSON.parse(fs.readFileSync(path.join(root, 'bound-tools.json'), 'utf8'));
  const relativeBindings = Object.keys(input.binding)
    .filter((file) => !path.isAbsolute(file))
    .sort();
  assert.deepEqual(Object.keys(index).sort(), relativeBindings);
  let bytes = 0;
  for (const [original, entry] of Object.entries(index)) {
    assert.match(entry.sha256, /^[a-f0-9]{64}$/);
    assert.equal(input.binding[original], entry.sha256);
    assert.equal(entry.file, path.join('bound-candidate', entry.sha256));
    const file = path.resolve(root, entry.file);
    assert.equal(path.dirname(file), path.join(root, 'bound-candidate'));
    const stat = fs.lstatSync(file);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1);
    assert.equal(stat.size, entry.bytes);
    assert.equal(hash(file), entry.sha256);
    assert.equal(path.relative(root, fs.realpathSync(file)), entry.file);
    bytes += entry.bytes;
  }
  for (const [original, entry] of Object.entries(tools)) {
    assert.equal(entry.sha256, input.binding[original]);
    assert.equal(entry.file, path.join('bound-tools', path.basename(original)));
    const file = path.resolve(root, entry.file);
    assert.equal(path.dirname(file), path.join(root, 'bound-tools'));
    assert.equal(hash(file), entry.sha256);
  }
  result.push({
    name,
    candidateFiles: Object.keys(index).length,
    candidateBytes: bytes,
    toolFiles: Object.keys(tools).length,
    inputSha256: hash(path.join(root, 'input.json')),
    candidateIndexSha256: hash(path.join(root, 'bound-candidate.json')),
    pass: true,
  });
}
process.stdout.write(
  JSON.stringify(
    {
      status: 'PASS retained archive bytes only',
      result,
      limits: [
        'not native behavior or network evidence',
        'no profile, source-text, credential or installed-program reads',
      ],
    },
    null,
    2,
  ) + '\n',
);
