import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
it('生产划词guard冻结选区、拒绝ABA与假事件并按CAS后重新授权服务', () => {
  const output = execFileSync(
    process.execPath,
    ['tools/translation-qualification/selection-original-guard.mjs'],
    { encoding: 'utf8', timeout: 30000 },
  );
  expect(JSON.parse(output)).toMatchObject({ ok: true, cases: 17 });
}, 30000);
