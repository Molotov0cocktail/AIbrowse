import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';

const directory = path.join(
  process.env.LOCALAPPDATA!,
  'Google/Chrome/User Data/Default/Extensions/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/1.34.4_0',
);
const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
it('富文本可行性提取实际30函数逐字节绑定固定程序，未重写Aw/D2/L2正文', () => {
  const output = execFileSync(
    process.execPath,
    ['tools/translation-qualification/input-editable-feasibility-original.mjs', directory],
    { encoding: 'utf8', timeout: 10000 },
  );
  const extracted = JSON.parse(output) as {
    sourceSha256: string;
    functions: Record<string, string>;
    identities: Record<string, { start: number; end: number; sha256: string }>;
  };
  const source = fs.readFileSync(path.join(directory, 'content_main.js'), 'utf8');
  expect(extracted.sourceSha256).toBe(
    '18c1956a1037dc48ea990d9ce751ea0249dca62c1f6ec5ef57c061e07c5abe5e',
  );
  expect(Object.keys(extracted.functions)).toHaveLength(30);
  for (const [name, body] of Object.entries(extracted.functions)) {
    const identity = extracted.identities[name];
    expect(body).toBe(source.slice(identity.start, identity.end));
    expect(hash(body)).toBe(identity.sha256);
  }
  expect(() => new vm.Script(Object.values(extracted.functions).join('\n'))).not.toThrow();
  expect(extracted.functions.Aw).toContain('y.cloneRange()');
  expect(extracted.functions.D2).toContain('for(let p of[...Pme,Dme,Lme,Ime])');
  expect(extracted.functions.L2).toContain('onUndo:()=>N(x,S,C)');
});
it('缺失原资产失败，不创建任何替代原函数', () => {
  expect(() =>
    execFileSync(
      process.execPath,
      [
        'tools/translation-qualification/input-editable-feasibility-original.mjs',
        'D:/AIbrowse/log/does-not-exist',
      ],
      { encoding: 'utf8', timeout: 10000, stdio: 'pipe' },
    ),
  ).toThrow();
});
