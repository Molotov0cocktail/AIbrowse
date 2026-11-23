import { expect, it } from 'vitest';
import {
  GlossaryCsvError,
  inspectGlossaryCsv,
  parseGlossaryCsv,
  serializeGlossaryCsv,
} from './glossary-csv';
import { parseGlossary } from './glossary-store';

const bytes = (text: string) => Buffer.from(text, 'utf8');
const parse = (text: string) => parseGlossaryCsv(bytes(text)).glossaries;

it('保留三列、空译文、引号内逗号双引号换行和原始空白', () => {
  const entries = [{ k: ' spaced, "term" ', v: 'line1\r\nline2', tl: 'zh-CN' }];
  const output = serializeGlossaryCsv(entries);
  expect(Buffer.from(output).toString('utf8')).toBe(
    'source,target,tgt_lng\r\n" spaced, ""term"" ","line1\r\nline2",zh-CN',
  );
  expect(parseGlossaryCsv(output).glossaries).toEqual(entries);
  expect(parse('a,\nb,c')).toEqual([
    { k: 'a', v: '' },
    { k: 'b', v: 'c' },
  ]);
  expect(parse(' SOURCE , TARGET , TGT_LNG \r\na,b,')).toEqual([{ k: 'a', v: 'b' }]);
});

it('UTF8 BOM和旧GBK兼容，明确返回encoding且错误编码不替换', () => {
  expect(parseGlossaryCsv(bytes('\ufeffsource,target\na,中文')).encoding).toBe('utf-8');
  const gbk = Buffer.from([0x61, 0x2c, 0xd6, 0xd0, 0xce, 0xc4]);
  expect(parseGlossaryCsv(gbk)).toMatchObject({
    encoding: 'gbk',
    glossaries: [{ k: 'a', v: '中文' }],
  });
  expect(() => parseGlossaryCsv(Buffer.from([0x61, 0x2c, 0x81]))).toThrow(GlossaryCsvError);
});

it('保留同词多语言、相同词条与冒号组合，不执行原有损去重', () => {
  expect(parse('a,b,en\na,b,fr\na,b,en\na:b,c\na,b:c')).toHaveLength(5);
});

it.each([
  'a',
  'a,b,c,d',
  'source,target,unexpected\na,b,en',
  '"a,b',
  '"a"bad,b',
  'a"x,b',
  ',b',
  ' ,b',
])('坏形状整次拒绝：%s', (input) => {
  expect(() => parse(input)).toThrow(GlossaryCsvError);
});

it('空文件与空行产生空结果，调用者决定是否允许空库', () => {
  expect(parse('')).toEqual([]);
  expect(parse('\r\n\nsource,target,tgt_lng\r\n')).toEqual([]);
});

it('8MiB、10000条、字段长度与Store语言边界全部拒绝而非截断', () => {
  expect(() => inspectGlossaryCsv(new Uint8Array(8 * 1024 * 1024 + 1))).toThrow(GlossaryCsvError);
  expect(parse('a,b\n'.repeat(10000))).toHaveLength(10000);
  expect(() => parse('a,b\n'.repeat(10001))).toThrow(GlossaryCsvError);
  expect(() => parse(`${'a'.repeat(1025)},b`)).toThrow(GlossaryCsvError);
  expect(() => parse(`a,${'b'.repeat(4097)}`)).toThrow(GlossaryCsvError);
  for (const tl of ['zh-CN', 'en', 'auto', '']) {
    const glossaries = parse(`a,b,${tl}`);
    expect(() =>
      parseGlossary({ id: 'default', author: 'self', name: '', glossaries }),
    ).not.toThrow();
  }
  for (const tl of ['zh CN', '123', ' en ', 'a', 'abcd', 'en-abcdefghij'])
    expect(() => parse(`a,b,${tl}`)).toThrow(GlossaryCsvError);
  expect(() => serializeGlossaryCsv(Array.from({ length: 10001 }, () => ({ k: 'a' })))).toThrow(
    GlossaryCsvError,
  );
  expect(() =>
    serializeGlossaryCsv(Array.from({ length: 3000 }, () => ({ k: 'a', v: '中'.repeat(4096) }))),
  ).toThrow(GlossaryCsvError);
});

it('危险首字符、前置空白和控制字符均保护，Store数据不变', () => {
  const values = [
    '=1',
    '+1',
    '-1',
    '@x',
    ' =1',
    '\u00a0=1',
    '\ttext',
    '\rtext',
    '\ntext',
    '\0text',
    '\u0085text',
  ];
  const entries = values.map((k) => Object.freeze({ k, v: k, tl: 'en' }));
  const output = serializeGlossaryCsv(Object.freeze(entries));
  expect(inspectGlossaryCsv(output)).toMatchObject({
    needsFormulaDecision: true,
    rowCount: values.length,
  });
  expect(parseGlossaryCsv(output).glossaries.map((row) => row.k)).toEqual(
    values.map((value) => "'" + value),
  );
  expect(parseGlossaryCsv(output, 'restoreSafeExport').glossaries).toEqual(entries);
  expect(entries.map((row) => row.k)).toEqual(values);
});

it('歧义必须显式选择，默认保留，仅去除一次符合闭合规则的单引号', () => {
  const originalFormula = serializeGlossaryCsv([{ k: '=1', v: '' }]);
  const originalLiteral = serializeGlossaryCsv([{ k: "'=1", v: '' }]);
  expect(originalFormula).toEqual(originalLiteral);
  expect(parseGlossaryCsv(originalLiteral).glossaries[0]?.k).toBe("'=1");
  expect(parseGlossaryCsv(originalLiteral, 'restoreSafeExport').glossaries[0]?.k).toBe('=1');
  expect(parseGlossaryCsv(bytes("'word,''=1"), 'restoreSafeExport').glossaries).toEqual([
    { k: "'word", v: "''=1" },
  ]);
  expect(() => parseGlossaryCsv(bytes('a,b'), 'cancel' as 'preserve')).toThrow(GlossaryCsvError);
});

it('保护增加的单字符不阻止合法边界值显式还原', () => {
  const entries = [{ k: '=' + 'a'.repeat(1023), v: '=' + 'b'.repeat(4095) }];
  const output = serializeGlossaryCsv(entries);
  expect(inspectGlossaryCsv(output).needsFormulaDecision).toBe(true);
  expect(() => parseGlossaryCsv(output)).toThrow(GlossaryCsvError);
  expect(parseGlossaryCsv(output, 'restoreSafeExport').glossaries).toEqual(entries);
});

it('原始单引号加纯空白仍可按原文导入，显式还原为空词则拒绝', () => {
  const literal = serializeGlossaryCsv([{ k: "'\t", v: '' }]);
  expect(inspectGlossaryCsv(literal).needsFormulaDecision).toBe(true);
  expect(parseGlossaryCsv(literal).glossaries).toEqual([{ k: "'\t", v: '' }]);
  expect(() => parseGlossaryCsv(literal, 'restoreSafeExport')).toThrow(GlossaryCsvError);
});

it('导出仅三列，无domain/metadata备份承诺，拒绝getter与非标数组', () => {
  expect(
    parseGlossaryCsv(serializeGlossaryCsv([{ k: 'a', domain: 'physics' }])).glossaries,
  ).toEqual([{ k: 'a', v: '' }]);
  let reads = 0;
  const row = {
    get k() {
      reads++;
      return 'a';
    },
  };
  expect(() => serializeGlossaryCsv([row])).toThrow(GlossaryCsvError);
  expect(reads).toBe(0);
  expect(() => serializeGlossaryCsv(new Array(1))).toThrow(GlossaryCsvError);
  expect(() => serializeGlossaryCsv([{ k: '\ud800' }])).toThrow(GlossaryCsvError);
});
