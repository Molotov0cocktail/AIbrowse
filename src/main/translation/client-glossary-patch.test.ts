import { expect, it } from 'vitest';
import { addClientTermReferences } from './client-glossary-patch';
const request = {
  body: JSON.stringify({ text_list: ['cats and cats'], source_lang: 'en', target_lang: 'zh-CN' }),
};
const term = {
  articleTerminologyIdentity: { glossaryId: 'default', entryIndex: 0 },
  k: 'cat',
  v: '不可由客户端上传',
};
it('保留原请求，只发送去重的命中身份，不上传正文或domain', () => {
  const result = addClientTermReferences(request, [term, term, { k: 'unbound' }]);
  expect(JSON.parse(result.body)).toEqual({
    ...JSON.parse(request.body),
    termRefs: [{ glossaryId: 'default', entryIndex: 0 }],
  });
  expect(request.body).not.toContain('termRefs');
});
it('越界和超量拒绝，独立调用无引用串批', () => {
  expect(() =>
    addClientTermReferences(request, [
      { articleTerminologyIdentity: { glossaryId: 'default', entryIndex: -1 } },
    ]),
  ).toThrow();
  expect(() =>
    addClientTermReferences(
      request,
      Array.from({ length: 129 }, (_, entryIndex) => ({
        articleTerminologyIdentity: { glossaryId: 'default', entryIndex },
      })),
    ),
  ).toThrow();
  expect(JSON.parse(addClientTermReferences(request, []).body).termRefs).toEqual([]);
});
