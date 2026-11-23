import { describe, expect, it } from 'vitest';
import { isByokRoute, parseByokState } from './ui-byok';
describe('原服务凭据窄投影', () => {
  it('只允许原options的精确custom1路由', () => {
    expect(isByokRoute('aibrowse-translation-ui://client/options.html#services/custom1')).toBe(
      true,
    );
    for (const href of [
      'https://client/options.html#services/custom1',
      'aibrowse-translation-ui://client/popup.html#services/custom1',
      'aibrowse-translation-ui://client/options.html#services/custom2',
    ])
      expect(isByokRoute(href)).toBe(false);
  });
  it('只有hasKey可返回原UI，拒绝秘密与额外字段', () => {
    expect(parseByokState({ hasKey: true })).toEqual({ hasKey: true });
    expect(parseByokState({ hasKey: false, apiKey: 'synthetic-secret' })).toBeNull();
    expect(parseByokState({ hasKey: 'true' })).toBeNull();
  });
});
