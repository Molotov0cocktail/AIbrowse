import { expect, it } from 'vitest';
import { readPlainSubtitleFile, subtitleCuesAtTime } from './translation-subtitle-file';

it('在暂停、正反向跳转、重叠与间隙选择原时间轴的双语字幕', () => {
  const input =
    'WEBVTT\n\nsource-A\n00:02.100 --> 00:04.000\nBlue library.\n蓝色图书馆。\n\n' +
    'source-B\n00:03.000 --> 00:05.000\nWe are open.\n我们营业了。\n\n' +
    '00:06.000 --> 00:08.000\nSee you.\n再见。\n';
  const file = readPlainSubtitleFile(input, 512_000);
  expect(file?.rows[0]).toMatchObject({
    label: 'source-A',
    timing: '00:02.100 --> 00:04.000',
    text: 'Blue library.\n蓝色图书馆。',
  });
  const playing = (time: number) => subtitleCuesAtTime(file!.rows, time).map((cue) => cue.id);
  expect(playing(2.099)).toEqual([]);
  expect(playing(2.1)).toEqual(['cue1']);
  expect(playing(3.999)).toEqual(['cue1', 'cue2']);
  expect(playing(4)).toEqual(['cue2']);
  expect(playing(5)).toEqual([]);
  expect(playing(7.9)).toEqual(['cue3']);
  expect(playing(3.5)).toEqual(['cue1', 'cue2']);
  expect(playing(3.5)).toEqual(['cue1', 'cue2']);
});

it('拒绝超出预算、倒序字幕和可改变显示语义的 HTML', () => {
  const cue = '1\n00:00:02,000 --> 00:00:07,000\nValid.\n';
  expect(readPlainSubtitleFile(cue, cue.length - 1)).toBeNull();
  expect(readPlainSubtitleFile(cue.replace('Valid.', '<b>Unexpected.</b>'), 100)).toBeNull();
  expect(
    readPlainSubtitleFile(cue + '\n2\n00:00:01,000 --> 00:00:02,000\nEarlier.\n', 100),
  ).toBeNull();
});
