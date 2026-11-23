import { describe, expect, it } from 'vitest';
import { createClientEventPolicy } from './client-event-policy';

describe('原客户端公开事件窄输入', () => {
  const policy = createClientEventPolicy();
  it('保留原弹窗开关、sheet及普通定位颜色', () => {
    expect(
      policy.popup({
        open: true,
        isSheet: false,
        style: 'top:20px; transform:translateX(-50%); width:400px',
        overlayStyle: 'background-color:rgba(0, 0, 0, .5)',
      }),
    ).toEqual({
      open: true,
      isSheet: false,
      style: 'top:20px;transform:translateX(-50%);width:400px',
      overlayStyle: 'background-color:rgba(0, 0, 0, .5)',
    });
    expect(policy.popup({})).not.toBeNull();
  });
  it.each([
    'background-image:url(https://canary.invalid)',
    'color:var(--site)',
    'width:expression(alert(1))',
    'background-color:u\\72l(https://canary.invalid)',
    '@import "https://canary.invalid"',
    '--x:red',
    'width:10px;unknown:yes',
    'color:red!important',
  ])('阻断资源或非闭合样式：%s', (style) => {
    expect(policy.popup({ style })).toBeNull();
    expect(policy.popup({ overlayStyle: style })).toBeNull();
  });
  it('拒绝getter、额外字段、错误类型和预算越界', () => {
    let reads = 0;
    expect(
      policy.popup({
        get style() {
          reads++;
          return '';
        },
      }),
    ).toBeNull();
    expect(reads).toBe(0);
    const inherited: unknown = Object.create({
      get style() {
        reads++;
        return 'width:400px';
      },
    });
    expect(policy.popup(inherited)?.style).toBe('');
    expect(reads).toBe(0);
    for (const input of [
      [],
      null,
      { open: 'true' },
      { isSheet: 1 },
      { style: 'x'.repeat(4097) },
      { arbitrary: true },
    ])
      expect(policy.popup(input)).toBeNull();
  });
  it.each([
    'setConfig',
    'setMiniConfigAsync',
    'syncAppSetting',
    'verifyServiceConnection',
    'getAsyncTranslateContent',
    'translatePage',
    'generateShareCardAsync',
  ])('网页不能通过第三方消息取得配置、网络或翻译权限：%s', (type) => {
    expect(policy.thirdParty(JSON.stringify({ type, data: {} }))).toBeNull();
  });
  it('只读状态与安全弹窗消息保留且不转发未知字段', () => {
    expect(policy.thirdParty('{"type":"getPageStatusAsync","id":"request-1"}')).toEqual({
      type: 'getPageStatusAsync',
      id: 'request-1',
      data: {},
    });
    expect(
      policy.thirdParty('{"type":"togglePopup","data":{"style":"width:400px"}}'),
    ).not.toBeNull();
    expect(
      policy.thirdParty(
        '{"type":"openPopup","data":{"style":"background-image:url(https://canary.invalid)"}}',
      ),
    ).toBeNull();
    expect(policy.thirdParty('{"type":"getPageStatusAsync","data":{"config":{}}}')).toBeNull();
  });
});
