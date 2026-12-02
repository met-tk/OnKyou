'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { prepareStorage, APP_ID } = require('../desktop/storage.cjs');

test('portable / installed storage, ownership, test override and junction boundaries', t => {
  fs.mkdirSync(path.join(__dirname, '..', 'test-results'), { recursive: true });
  const base = fs.mkdtempSync(path.join(__dirname, '..', 'test-results', 'storage-'));
  t.after(() => { fs.rmSync(base, { recursive: true, force: true }); });
  const appDir = path.join(base, 'app');
  const local = path.join(base, 'local');
  fs.mkdirSync(appDir); fs.mkdirSync(local);
  const args = { packaged: true, executable: path.join(appDir, 'OnKyou.exe'), projectRoot: base, localAppData: local };
  assert.equal(prepareStorage({ ...args, override: path.join(base, 'ignored') }).dataDir, path.join(appDir, 'data'));
  fs.writeFileSync(path.join(appDir, 'installed.json'), JSON.stringify({ appId: APP_ID, installed: true }));
  const installed = prepareStorage(args);
  assert.equal(installed.dataDir, path.join(local, 'OnKyou'));
  fs.writeFileSync(path.join(installed.dataDir, 'library.json'), 'preserve');
  prepareStorage(args);
  assert.equal(fs.readFileSync(path.join(installed.dataDir, 'library.json'), 'utf8'), 'preserve');
  assert.equal(prepareStorage({ ...args, testMode: true, override: path.join(base, 'test') }).dataDir, path.join(base, 'test'));
  fs.unlinkSync(path.join(installed.dataDir, '.onkyou-owned'));
  assert.throws(() => prepareStorage(args), /占用/);
  fs.writeFileSync(path.join(installed.dataDir, '.onkyou-owned'), 'another-app');
  assert.throws(() => prepareStorage(args), /不属于/);
  const external = path.join(base, 'media'); fs.mkdirSync(external);
  fs.writeFileSync(path.join(external, 'original.wav'), 'unchanged');
  const link = path.join(base, 'redirect'); fs.symlinkSync(external, link, 'junction');
  assert.throws(() => prepareStorage({ ...args, testMode: true, override: link }), /联接/);
  assert.equal(fs.readFileSync(path.join(external, 'original.wav'), 'utf8'), 'unchanged');
  // 仅移除本测试创建的链接，不递归清理目标。
  fs.unlinkSync(link);
});

test('安装版首次启动自动单向继承旧版 Otoha 数据且保护既有数据与所有权校验', t => {
  fs.mkdirSync(path.join(__dirname, '..', 'test-results'), { recursive: true });
  const base = fs.mkdtempSync(path.join(__dirname, '..', 'test-results', 'storage-migrate-'));
  t.after(() => { fs.rmSync(base, { recursive: true, force: true }); });

  const appDir = path.join(base, 'app');
  const local = path.join(base, 'local');
  fs.mkdirSync(appDir); fs.mkdirSync(local);
  fs.writeFileSync(path.join(appDir, 'installed.json'), JSON.stringify({ appId: APP_ID, installed: true }));
  const args = { packaged: true, executable: path.join(appDir, 'OnKyou.exe'), projectRoot: base, localAppData: local };

  // 1. 构造带非法所有权的旧目录，不应被迁移
  const badLocal = path.join(base, 'local-bad');
  fs.mkdirSync(path.join(badLocal, 'Otoha'), { recursive: true });
  fs.writeFileSync(path.join(badLocal, 'Otoha', '.otoha-owned'), 'wrong.app');
  fs.writeFileSync(path.join(badLocal, 'Otoha', 'library.json'), '{"bad":true}');
  prepareStorage({ ...args, localAppData: badLocal });
  assert.equal(fs.existsSync(path.join(badLocal, 'OnKyou', 'library.json')), false);

  // 2. 构造完整合法的 Otoha 旧数据目录，应单向复制 library.json 与 covers/
  const legacyDir = path.join(local, 'Otoha');
  fs.mkdirSync(path.join(legacyDir, 'covers'), { recursive: true });
  fs.writeFileSync(path.join(legacyDir, '.otoha-owned'), 'com.otoha.desktop');
  fs.writeFileSync(path.join(legacyDir, 'library.json'), '{"version":1,"works":[{"id":"w1"}]}');
  fs.writeFileSync(path.join(legacyDir, 'covers', 'c1.jpg'), 'jpegbytes');

  const migrated = prepareStorage(args);
  assert.equal(fs.readFileSync(path.join(migrated.dataDir, 'library.json'), 'utf8'), '{"version":1,"works":[{"id":"w1"}]}');
  assert.equal(fs.readFileSync(path.join(migrated.dataDir, 'covers', 'c1.jpg'), 'utf8'), 'jpegbytes');
  // 原 Otoha 目录毫发无损
  assert.equal(fs.readFileSync(path.join(legacyDir, 'library.json'), 'utf8'), '{"version":1,"works":[{"id":"w1"}]}');

  // 3. 当 OnKyou 已有 library.json 时不覆盖
  fs.writeFileSync(path.join(migrated.dataDir, 'library.json'), '{"version":1,"current":true}');
  fs.writeFileSync(path.join(legacyDir, 'library.json'), '{"stale":true}');
  prepareStorage(args);
  assert.equal(fs.readFileSync(path.join(migrated.dataDir, 'library.json'), 'utf8'), '{"version":1,"current":true}');
});
