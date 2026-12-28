'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isSubtitleExtension, decodeTextBuffer, parseSubtitle, matchSubtitles } = require('../desktop/subtitles.cjs');

function encodeUtf16Le(text, withBom = true) {
  const body = Buffer.from(text, 'utf16le');
  return withBom ? Buffer.concat([Buffer.from([0xff, 0xfe]), body]) : body;
}

function encodeUtf16Be(text) {
  const le = Buffer.from(text, 'utf16le');
  const be = Buffer.alloc(le.length);
  for (let i = 0; i < le.length; i += 2) {
    be[i] = le[i + 1];
    be[i + 1] = le[i];
  }
  return Buffer.concat([Buffer.from([0xfe, 0xff]), be]);
}

test('支持常见字幕扩展名与编码自动识别', () => {
  for (const ext of ['.lrc', '.LRC', '.vtt', '.srt', '.ass', '.ssa']) {
    assert.equal(isSubtitleExtension(ext), true);
  }
  assert.equal(isSubtitleExtension('.txt'), false);
  assert.equal(isSubtitleExtension('.mp3'), false);

  const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('雨声字幕 UTF-8', 'utf8')]);
  assert.equal(decodeTextBuffer(utf8Bom), '雨声字幕 UTF-8');
  assert.equal(decodeTextBuffer(encodeUtf16Le('雨の夜 UTF-16LE', true)), '雨の夜 UTF-16LE');
  assert.equal(decodeTextBuffer(encodeUtf16Be('雨の夜 UTF-16BE')), '雨の夜 UTF-16BE');

  // Shift_JIS: "あいうえお" -> 82 A0 82 A2 82 A4 82 A6 82 A8
  const sjisBytes = Buffer.from([0x82, 0xa0, 0x82, 0xa2, 0x82, 0xa4, 0x82, 0xa6, 0x82, 0xa8]);
  assert.equal(decodeTextBuffer(sjisBytes), 'あいうえお');

  // GBK/GB18030: "测试字幕" -> B2 E2 CA D4 D7 D6 C4 BB
  const gbkBytes = Buffer.from([0xb2, 0xe2, 0xca, 0xd4, 0xd7, 0xd6, 0xc4, 0xbb]);
  assert.equal(decodeTextBuffer(gbkBytes), '测试字幕');
});

test('LRC 解析支持多时间戳、offset、双语合并、空时间结束标记与纯文本降级', () => {
  const lrc = [
    '[ti:雨夜测试]',
    '[offset:500]',
    '[00:02.00]<00:02.10>第一句日语',
    '[00:02.00]第一句中文',
    '[00:05.50]',
    '[00:07.00][00:12.00]重复副歌',
  ].join('\n');
  const parsed = parseSubtitle(lrc, '.lrc');
  assert.equal(parsed.format, 'lrc');
  assert.equal(parsed.timed, true);
  assert.equal(parsed.cues.length, 3);
  assert.deepEqual(parsed.cues[0], { startMs: 1500, endMs: 5000, text: '第一句日语\n第一句中文' });
  assert.deepEqual(parsed.cues[1], { startMs: 6500, endMs: null, text: '重复副歌' });
  assert.deepEqual(parsed.cues[2], { startMs: 11500, endMs: null, text: '重复副歌' });

  const plain = parseSubtitle('第一行无时间文本\n\n第二行无时间文本', '.lrc');
  assert.equal(plain.timed, false);
  assert.deepEqual(plain.cues, [
    { startMs: -1, endMs: null, text: '第一行无时间文本' },
    { startMs: -1, endMs: null, text: '第二行无时间文本' },
  ]);
});

test('VTT、SRT 与 ASS/SSA 解析剥离样式标记并合并同时间双语', () => {
  const vtt = [
    'WEBVTT - Title',
    '',
    'NOTE 忽略注释',
    '',
    '00:01.000 --> 00:03.500 align:middle',
    '<v CV>早安，<i>老师</i> &amp; 同学</v>',
    '',
    '00:01.000 --> 00:03.500',
    'おはようございます',
  ].join('\n');
  const parsedVtt = parseSubtitle(vtt, '.vtt');
  assert.equal(parsedVtt.timed, true);
  assert.deepEqual(parsedVtt.cues, [{ startMs: 1000, endMs: 3500, text: '早安，老师 & 同学\nおはようございます' }]);

  const srt = [
    '1',
    '00:00:02,100 --> 00:00:04,250',
    '{\\an8}第一行 <b>加粗</b>',
    '第二行',
  ].join('\n');
  const parsedSrt = parseSubtitle(srt, '.srt');
  assert.deepEqual(parsedSrt.cues, [{ startMs: 2100, endMs: 4250, text: '第一行 加粗\n第二行' }]);

  const ass = [
    '[Script Info]',
    'Title: Test',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.50,0:00:04.00,Default,,0,0,0,,{\\i1}轻声\\N细语, 带逗号{\\i0}',
    'Dialogue: 0,0:00:05.00,0:00:06.00,Default,,0,0,0,,{\\p1}m 0 0 l 10 10{\\p0}',
  ].join('\n');
  const parsedAss = parseSubtitle(ass, '.ass');
  assert.deepEqual(parsedAss.cues, [{ startMs: 1500, endMs: 4000, text: '轻声\n细语, 带逗号' }]);
});

test('字幕自动匹配优先同目录同名与双语后缀，兼容平行目录与轨道序号', () => {
  const entries = [
    { path: 'WAV/tr01_开场.wav', name: 'tr01_开场.wav', parent: 'WAV', type: 'audio', extension: '.wav' },
    { path: 'WAV/tr02_雨夜.wav', name: 'tr02_雨夜.wav', parent: 'WAV', type: 'audio', extension: '.wav' },
    { path: 'WAV/tr02_雨夜.ja.lrc', name: 'tr02_雨夜.ja.lrc', parent: 'WAV', type: 'text', extension: '.lrc' },
    { path: 'WAV/tr02_雨夜.wav.vtt', name: 'tr02_雨夜.wav.vtt', parent: 'WAV', type: 'text', extension: '.vtt' },
    { path: '字幕/tr02_雨夜.zh-cn.srt', name: 'tr02_雨夜.zh-cn.srt', parent: '字幕', type: 'text', extension: '.srt' },
    { path: '字幕/01.lrc', name: '01.lrc', parent: '字幕', type: 'text', extension: '.lrc' },
    { path: '字幕/99_无关特典.ass', name: '99_无关特典.ass', parent: '字幕', type: 'text', extension: '.ass' },
    { path: 'readme.txt', name: 'readme.txt', parent: '', type: 'text', extension: '.txt' },
  ];

  const forTrack2 = matchSubtitles(entries, 'WAV/tr02_雨夜.wav');
  assert.equal(forTrack2.length, 5);
  assert.equal(forTrack2[0].path, 'WAV/tr02_雨夜.wav.vtt');
  assert.equal(forTrack2[0].matched, true);
  assert.equal(forTrack2[1].path, 'WAV/tr02_雨夜.ja.lrc');
  assert.equal(forTrack2[2].path, '字幕/tr02_雨夜.zh-cn.srt');
  assert.equal(forTrack2[2].label, '字幕 / tr02_雨夜.zh-cn.srt');
  const unrelated = forTrack2.find(item => item.path === '字幕/99_无关特典.ass');
  assert.equal(unrelated.matched, false);

  const forTrack1 = matchSubtitles(entries, 'WAV/tr01_开场.wav');
  assert.equal(forTrack1[0].path, '字幕/01.lrc');
  assert.equal(forTrack1[0].matched, true);

  const videoEntries = [
    { path: 'Video/clip01.mp4', name: 'clip01.mp4', parent: 'Video', type: 'video', extension: '.mp4' },
    { path: 'Video/clip01.mp4.srt', name: 'clip01.mp4.srt', parent: 'Video', type: 'text', extension: '.srt' },
    { path: 'Video/clip01.zh.lrc', name: 'clip01.zh.lrc', parent: 'Video', type: 'text', extension: '.lrc' },
  ];
  const forVideo = matchSubtitles(videoEntries, 'Video/clip01.mp4');
  assert.equal(forVideo.length, 2);
  assert.equal(forVideo[0].matched, true);
  assert.equal(forVideo[1].matched, true);
});

test('畸形未闭合定界符与大量同时间戳字幕行在线性时间内完成解析', () => {
  const started = Date.now();
  const maliciousAss = '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n'
    + `Dialogue: 0,0:00:01.00,0:00:05.00,Default,,0,0,0,,${'{\\p1'.repeat(50000)}`;
  const assResult = parseSubtitle(maliciousAss, '.ass');
  assert.equal(assResult.timed, true);

  const maliciousSrt = `1\n00:00:01,000 --> 00:00:03,000\n${'<'.repeat(200000)}`;
  const srtResult = parseSubtitle(maliciousSrt, '.srt');
  assert.equal(srtResult.timed, true);

  const hugeLrc = Array.from({ length: 20000 }, (_, i) => `[00:01.00]第${i}行`).join('\n');
  const lrcResult = parseSubtitle(hugeLrc, '.lrc');
  assert.equal(lrcResult.cues.length, 1);
  assert.ok(Date.now() - started < 1000, 'subtitle parsing must stay linear without ReDoS or quadratic blowup');
});
