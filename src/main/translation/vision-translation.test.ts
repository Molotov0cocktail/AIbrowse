import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ConfigStore } from '../ai/config-store';
import { CredentialTargetGuard } from '../ai/credential-target-guard';
import { SecureCredentialStoreImpl } from '../ai/credential-store';
import { parseVisionBoxes, translateImageRegion } from './vision-translation';

const rows = [
  { x: 20, y: 100, width: 200, height: 170, source: '文字', target: 'Text', confidence: 'clear' },
  {
    x: 480,
    y: 30,
    width: 200,
    height: 170,
    source: 'ことば',
    target: 'Words',
    confidence: 'uncertain',
  },
] as const;

it('保留服务阅读次序和多语文字；闭合框严格限于输入图像', () => {
  expect(parseVisionBoxes(rows)).toEqual(rows);
  expect(parseVisionBoxes([])).toEqual([]);
  for (const invalid of [
    { width: 0 },
    { height: 1.25 },
    { x: 900 },
    { y: -1 },
    { source: ' ' },
    { target: 'x\uD810' },
    { confidence: 0.98 },
    { image: 'excess' },
  ])
    expect(parseVisionBoxes([{ ...rows[0], ...invalid }])).toBeNull();
  expect(parseVisionBoxes(Array.from({ length: 129 }, () => rows[0]))).toBeNull();
});

it('只把已编码的裁片交给已验证目标，凭据变更或畸形答复不交付', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aibrowse-vision-boundary-'));
  try {
    const credentials = new SecureCredentialStoreImpl(root, {
      isAvailable: () => true,
      encrypt: (text) => Buffer.from(text).toString('base64'),
      decrypt: (text) => Buffer.from(text, 'base64').toString('utf8'),
    });
    const store = new ConfigStore(root, credentials);
    const config = {
      providerId: 'openai-compatible',
      baseUrl: 'https://test.invalid/v1',
      model: 'vision-fixture',
    };
    const guard = new CredentialTargetGuard({
      configStore: store,
      credentials,
      confirm: async () => true,
    });
    expect(await credentials.set(config.providerId, 'fixture-key')).toBe(true);
    expect(await guard.updateConfig(config, { isCurrent: () => true })).toBe(true);
    const trusted = store.get(config.providerId)!;
    const png = Buffer.from('only-selected-png');
    const response = () =>
      Response.json({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(rows) } }],
      });
    const fetcher = vi.fn<typeof fetch>(async (address, options) => {
      expect(address).toBe('https://test.invalid/v1/chat/completions');
      expect(options?.redirect).toBe('error');
      expect(new Headers(options?.headers).get('authorization')).toBe('Bearer fixture-key');
      expect(JSON.parse(String(options?.body))).toMatchObject({
        stream: false,
        messages: [
          expect.objectContaining({ role: 'system' }),
          {
            role: 'user',
            content: [
              { type: 'text', text: '目标语言：en' },
              {
                type: 'image_url',
                image_url: { url: 'data:image/png;base64,' + png.toString('base64') },
              },
            ],
          },
        ],
      });
      return response();
    });
    vi.stubGlobal('fetch', fetcher);
    const signal = new AbortController().signal;
    const execute = (snapshot = trusted) =>
      translateImageRegion(snapshot, credentials, png, 'en', signal, () => true);
    expect(await execute({ ...trusted })).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
    expect(await execute()).toEqual(rows);
    fetcher.mockResolvedValueOnce(
      Response.json({ choices: [{ finish_reason: 'length', message: { content: '[]' } }] }),
    );
    expect(await execute()).toBeNull();
    fetcher.mockImplementationOnce(async () => {
      await credentials.set(config.providerId, 'fixture-changed');
      return response();
    });
    expect(await execute()).toBeNull();
    expect(await execute()).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllGlobals();
    rmSync(root, { recursive: true, force: true });
  }
});
