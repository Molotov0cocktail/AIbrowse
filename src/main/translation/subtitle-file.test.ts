import { expect, it } from 'vitest';
import { parseSubtitleFile, writeSubtitleTranslations } from './subtitle-file';

it('保留原编号、合法重叠和毫秒，双语及译文导出逐条覆盖', () => {
  const input =
    '07\r\n00:00:01,040 --> 00:00:04,002\r\nAda counted \r\n\r\n09\r\n00:00:03,000 --> 00:00:06,000\r\n17 stars.\r\n';
  const file = parseSubtitleFile(input)!;
  expect(file.extension).toBe('srt');
  expect(file.groups).toEqual([['cue1'], ['cue2']]);
  const translated = [
    { id: 'cue1', text: '艾达数了' },
    { id: 'cue2', text: '17 颗星。' },
  ];
  expect(writeSubtitleTranslations(file, translated, 'bilingual')).toBe(
    '07\n00:00:01,040 --> 00:00:04,002\nAda counted \n艾达数了\n\n09\n00:00:03,000 --> 00:00:06,000\n17 stars.\n17 颗星。\n',
  );
  expect(writeSubtitleTranslations(file, translated, 'translated')).toBe(
    '07\n00:00:01,040 --> 00:00:04,002\n艾达数了\n\n09\n00:00:03,000 --> 00:00:06,000\n17 颗星。\n',
  );
  expect(writeSubtitleTranslations(file, translated.toReversed(), 'translated')).toBeNull();
  expect(
    writeSubtitleTranslations(
      file,
      [{ ...translated[0], text: '伪造\n\n字幕' }, translated[1]],
      'translated',
    ),
  ).toBeNull();
});

it('保留WebVTT标题、可选标识和时间行，拒绝会被静默丢失的结构', () => {
  const file = parseSubtitleFile(
    '\uFEFFWEBVTT Test\n\nfirst\n00:01.000 --> 00:02.100\nOne\n\n00:02.100 --> 00:03.000\nmore.\n',
  )!;
  expect(file.groups).toEqual([['cue1', 'cue2']]);
  expect(
    writeSubtitleTranslations(
      file,
      [
        { id: 'cue1', text: '再来' },
        { id: 'cue2', text: '一次。' },
      ],
      'translated',
    ),
  ).toBe(
    'WEBVTT Test\n\nfirst\n00:01.000 --> 00:02.100\n再来\n\n00:02.100 --> 00:03.000\n一次。\n',
  );
  for (const body of [
    'STYLE\n::cue { color: white }\n\n00:01.000 --> 00:02.000\nOne',
    'NOTE private\n\n00:01.000 --> 00:02.000\nOne',
    '00:01.000 --> 00:02.000 align:start\nOne',
    '00:02.000 --> 00:01.000\nOne',
    '00:01.000 --> 00:02.000\n<i>One</i>',
  ])
    expect(parseSubtitleFile('WEBVTT\n\n' + body)).toBeNull();
});
