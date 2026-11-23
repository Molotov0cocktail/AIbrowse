import { describe, it, expect } from 'vitest';
import { runInNewContext } from 'node:vm';
import { createClientBackgroundPolicy } from './client-background-policy';

describe('本地后台闭合条件', () => {
  const create = () =>
    runInNewContext(`(${createClientBackgroundPolicy.toString()})()`) as ReturnType<
      typeof createClientBackgroundPolicy
    >;
  it('条件和最终配置拒绝访问器，不执行普通getter', () => {
    const policy = create();
    let reads = 0;
    const getter = {
      get targetLanguage() {
        reads++;
        return 'en';
      },
      interfaceLanguage: 'en',
    };
    expect(() => policy.conditions(getter)).toThrow('访问器');
    expect(() =>
      policy.finalize(
        {},
        {
          get generalRule() {
            reads++;
            return {};
          },
        },
      ),
    ).toThrow('访问器');
    expect(reads).toBe(0);
    expect(() =>
      policy.conditions(Object.create({ targetLanguage: 'en', interfaceLanguage: 'en' })),
    ).toThrow();
  });
  it('自含序列化不依赖网络/存储，账号与实验字段不由输入授予', () => {
    const policy = create();
    const facts = policy.conditions({
      targetLanguage: 'zh-CN',
      interfaceLanguage: 'en',
      isPro: true,
      isLogin: true,
      abTagNumber: 0,
      installedAtTimestamp: 1,
      token: 'synthetic',
    });
    expect(facts).toMatchObject({
      isPro: false,
      isLogin: false,
      isMax: false,
      isTeam: false,
      platform: 'other',
      version: '1.34.4',
    });
    for (const key of [
      'token',
      'abTag',
      'abTagNumber',
      'installedDays',
      'installedAtTimestamp',
      'fakeUserId',
    ])
      expect(facts).not.toHaveProperty(key);
    expect(policy.region()).toEqual({ networkRegion: null, reason: 'official_service_not_used' });
    expect(() =>
      policy.conditions({ targetLanguage: 'bad value', interfaceLanguage: 'en' }),
    ).toThrow();
  });
  it('最终原合并结果保持宿主批准服务/划词选择及本地规则，关闭远端更新', () => {
    for (const service of ['google', 'bing', 'custom1'])
      for (const enable of [true, false]) {
        const policy = create(),
          rules = [{ id: 'fixture' }];
        const original = {
          translationService: 'free-model',
          disableRuleUpdate: false,
          rules,
          generalRule: {
            other: true,
            selectionTranslation: { enable: !enable, service: 'free-model', keep: true },
          },
        };
        const approved = {
          translationService: service,
          generalRule: { 'selectionTranslation.add': { enable, service } },
        };
        const result = policy.finalize(original, approved);
        expect(result).toMatchObject({
          translationService: service,
          disableRuleUpdate: true,
          generalRule: { other: true, selectionTranslation: { enable, service, keep: true } },
        });
        expect(result.rules).toBe(rules);
        expect(original.translationService).toBe('free-model');
      }
  });
});
