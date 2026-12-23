'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('RJ/BJ/VJ 编号升降序排序兼容 6/8 位号段且无编号作品固定置末', async () => {
  const { parseWorkCode, compareWorkCode } = await import(pathToFileURL(path.resolve(__dirname, '..', 'shared', 'sort.ts')).href);

  assert.deepEqual(parseWorkCode(' rj01000000 '), { prefix: 'RJ', number: 1000000n });
  assert.deepEqual(parseWorkCode('RJ999999'), { prefix: 'RJ', number: 999999n });
  assert.equal(parseWorkCode('LOCAL-01'), null);
  assert.equal(parseWorkCode(null), null);

  const items = [
    { rjId: null, title: '本地乙' },
    { rjId: 'RJ01000000', title: '八位号' },
    { rjId: 'RJ999999', title: '六位号大' },
    { rjId: 'RJ100000', title: '六位号小' },
    { rjId: 'BJ100000', title: 'BJ号' },
    { rjId: null, title: '本地甲' },
    { rjId: 'VJ01000001', title: 'VJ号' },
  ];

  const asc = [...items].sort((a, b) => compareWorkCode(a, b, 'asc')).map(item => item.title);
  assert.deepEqual(asc, ['BJ号', '六位号小', '六位号大', '八位号', 'VJ号', '本地甲', '本地乙']);

  const desc = [...items].sort((a, b) => compareWorkCode(a, b, 'desc')).map(item => item.title);
  assert.deepEqual(desc, ['VJ号', '八位号', '六位号大', '六位号小', 'BJ号', '本地甲', '本地乙']);
});

test('发售日期升降序排序校验合法日期且无日期/非法日期固定置末', async () => {
  const { parseReleaseDate, compareReleaseDate } = await import(pathToFileURL(path.resolve(__dirname, '..', 'shared', 'sort.ts')).href);

  assert.equal(parseReleaseDate('2025-03-09'), 20250309);
  assert.equal(parseReleaseDate('2024/12/31 00:00:00'), 20241231);
  assert.equal(parseReleaseDate('2025-02-30'), null);
  assert.equal(parseReleaseDate(''), null);
  assert.equal(parseReleaseDate(null), null);

  const items = [
    { releaseDate: '', title: '无日期乙' },
    { releaseDate: '2024-01-15', title: '较早' },
    { releaseDate: '2026-08-03', title: '最新乙' },
    { releaseDate: '2026-08-03 12:00:00', title: '最新甲' },
    { releaseDate: '2025/05/01', title: '中间' },
    { releaseDate: '2025-02-29', title: '无日期甲' },
  ];

  const desc = [...items].sort((a, b) => compareReleaseDate(a, b, 'desc')).map(item => item.title);
  assert.deepEqual(desc, ['最新甲', '最新乙', '中间', '较早', '无日期甲', '无日期乙']);

  const asc = [...items].sort((a, b) => compareReleaseDate(a, b, 'asc')).map(item => item.title);
  assert.deepEqual(asc, ['较早', '中间', '最新甲', '最新乙', '无日期甲', '无日期乙']);
});
