import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { verifyGuardianBytes } from './package-policy';

it('guardian 必须与 ASAR 中唯一固定清单匹配，拒绝篡改与扩展字段', () => {
  const bytes = Buffer.from('synthetic-helper');
  const manifest = {
    version: 1,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  expect(verifyGuardianBytes(manifest, bytes)).toBe(manifest.sha256);
  expect(() => verifyGuardianBytes(manifest, Buffer.from('synthetic-helpez'))).toThrow();
  expect(() => verifyGuardianBytes({ ...manifest, path: 'other.exe' }, bytes)).toThrow();
  expect(() => verifyGuardianBytes({ ...manifest, bytes: 0 }, Buffer.alloc(0))).toThrow();
});

import {
  findForbiddenArchivePaths,
  isAllowedArchivePath,
  normalizeArchivePath,
} from './package-policy';

describe('release package positive allowlist', () => {
  it('只接纳固定托盘图标，不开放任意资源目录', () => {
    expect(isAllowedArchivePath('resources/aibrowse.ico')).toBe(true);
    expect(isAllowedArchivePath('resources/other.ico')).toBe(false);
    expect(isAllowedArchivePath('resources/app-preferences.json')).toBe(false);
    expect(isAllowedArchivePath('resources/qualified-userscripts/ac-baidu.json')).toBe(true);
    expect(isAllowedArchivePath('resources/qualified-userscripts/github-zh.json')).toBe(true);
    expect(isAllowedArchivePath('resources/qualified-userscripts/other.json')).toBe(false);
    expect(isAllowedArchivePath('resources/qualified-userscripts/state.json')).toBe(false);
  });
  it('accepts only fixed release outputs and the qualified production dependency closure', () => {
    expect(isAllowedArchivePath('out/release/main/index.js')).toBe(true);
    expect(isAllowedArchivePath('out/release/main/runtime-a1b2.js')).toBe(true);
    expect(isAllowedArchivePath('out/release/preload/index.js')).toBe(true);
    expect(isAllowedArchivePath('out/release/preload/qualified-userscripts.js')).toBe(true);
    expect(isAllowedArchivePath('out/release/preload/pdf-reader.js')).toBe(true);
    expect(isAllowedArchivePath('out/release/renderer/pdf-reader.html')).toBe(true);
    expect(isAllowedArchivePath('resources/pdfjs/LICENSE.txt')).toBe(true);
    expect(isAllowedArchivePath('resources/pdfjs/other.txt')).toBe(false);
    expect(isAllowedArchivePath('resources/pdf-lib/LICENSE.txt')).toBe(true);
    expect(isAllowedArchivePath('resources/pdf-lib/other.txt')).toBe(false);
    expect(isAllowedArchivePath('out/release/preload/translation-ui.js')).toBe(false);
    expect(isAllowedArchivePath('out/release/preload/other.js')).toBe(false);
    expect(isAllowedArchivePath('out/release/main/idm-handoff-integrity.json')).toBe(false);
    expect(isAllowedArchivePath('resources/idm/idm-handoff.exe')).toBe(false);
    expect(isAllowedArchivePath('out/release/main/other-helper.json')).toBe(false);
    expect(isAllowedArchivePath('out/release/renderer/assets/index-a1b2.js')).toBe(true);
    expect(isAllowedArchivePath('node_modules/parse5/dist/index.js')).toBe(true);

    expect(isAllowedArchivePath('out/main/index.js')).toBe(false);
    expect(isAllowedArchivePath('src/main/index.ts')).toBe(false);
    expect(isAllowedArchivePath('tools/release/verify-package.ts')).toBe(false);
    expect(isAllowedArchivePath('node_modules/react/index.js')).toBe(false);
  });

  it('rejects test, qualification, native and source-map payloads inside allowed roots', () => {
    expect(
      findForbiddenArchivePaths([
        'out/release/main/index.js',
        'out/release/main/qualification.js',
        'node_modules/parse5/dist/index.js.map',
        'node_modules/entities/src/index.ts',
        'out/release/main/release-modules.json',
      ]),
    ).toEqual([
      'node_modules/entities/src/index.ts',
      'node_modules/parse5/dist/index.js.map',
      'out/release/main/qualification.js',
      'out/release/main/release-modules.json',
    ]);
  });

  it('normalizes ASAR platform separators and leading separators', () => {
    expect(normalizeArchivePath('\\out\\release\\main\\index.js')).toBe(
      'out/release/main/index.js',
    );
  });
});
