import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import console from 'node:console';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { CLIENT_INPUT_LANGUAGES } from '../../src/main/translation/client-input-policy.ts';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const source = fs.readFileSync(path.join(process.argv[2], 'content_main.js'), 'utf8');
assert.equal(hash(source), '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e');
const original = source.slice(212306, 214555);
assert.equal(hash(original), 'cf081db8fad605cd0546b96a2b51606152e6a8a07c141952ca571cbdf38c74b8');
const catalogue = JSON.parse(original);
assert.equal(catalogue.length, 116);
assert(
  catalogue.every(
    (item) =>
      Array.isArray(item) && item.length === 2 && item.every((value) => typeof value === 'string'),
  ),
);
const inputCatalogue = source.slice(186261, 186972);
assert.equal(
  hash(inputCatalogue),
  'e7c25dffba367cf5480ede2c54d6cc93f0cac58ec99ee51079ed43b1a8eba900',
);
const inputCodes = JSON.parse(inputCatalogue);
assert.equal(inputCodes.length, 128);
assert(catalogue.every(([code]) => inputCodes.includes(code)));
assert.deepEqual(
  [...CLIENT_INPUT_LANGUAGES].sort(),
  inputCodes.filter((code) => code !== 'auto').sort(),
);
console.log(
  JSON.stringify(
    {
      pass: true,
      sourceSha256: hash(source),
      modelCatalogueSha256: hash(original),
      inputCatalogueSha256: hash(inputCatalogue),
      targets: CLIENT_INPUT_LANGUAGES.length,
      calls: 0,
      scope: '原ni输入前缀/目标栏目录与main逐项一致；Nf是其子集，不证明免费服务逐语种质量',
    },
    null,
    2,
  ),
);
