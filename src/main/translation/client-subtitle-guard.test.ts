import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('字幕生产守卫在准确观察范围模型中闭合身份、迟到、shadow及预算', () => {
  const result = execFileSync(
    process.execPath,
    ['tools/translation-qualification/subtitle-guard-model.mjs'],
    { encoding: 'utf8', timeout: 30000 },
  );
  expect(JSON.parse(result)).toMatchObject({
    ok: true,
    serializedFactory: true,
    kind: 'offline-model-not-native',
  });
}, 30000);
