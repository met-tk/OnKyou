'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { LibraryStore, mediaUrl } = require('../desktop/library.cjs');

test('封面缩略图按源文件版本缓存；原图预览与音频路径不受影响', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-thumb-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'works');
  const workDir = path.join(root, 'RJ123456');
  await fs.mkdir(workDir, { recursive: true });
  const original = Buffer.from('original-cover-image');
  const cover = path.join(workDir, 'cover.png');
  await fs.writeFile(cover, original);
  await fs.writeFile(path.join(workDir, 'page.png'), 'original-page-image');
  await fs.writeFile(path.join(workDir, '01.mp3'), 'audio');
  let calls = 0;
  const thumbnail = Buffer.from('small-jpeg-thumbnail');
  const dataDir = path.join(directory, 'data');
  const store = new LibraryStore(dataDir, { createThumbnail: async () => { calls++; return thumbnail; } });
  await store.init();
  const work = (await store.addRoot(root)).works[0];
  assert.equal(work.coverUrl, `${mediaUrl(work.id, 'cover.png')}?thumb=1`);

  const responses = await Promise.all([store.mediaResponse(new Request(work.coverUrl)), store.mediaResponse(new Request(work.coverUrl))]);
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), thumbnail);
  }
  assert.equal(calls, 1);
  assert.equal((await fs.readdir(path.join(dataDir, 'thumbnails'))).length, 1);
  const etag = responses[0].headers.get('etag');
  assert.equal((await store.mediaResponse(new Request(work.coverUrl, { headers: { 'If-None-Match': etag } }))).status, 304);
  assert.deepEqual(Buffer.from(await (await store.mediaResponse(new Request(mediaUrl(work.id, 'cover.png')))).arrayBuffer()), original);
  const page = await store.mediaResponse(new Request(`${mediaUrl(work.id, 'page.png')}?thumb=1`));
  assert.equal(page.headers.get('content-type'), 'image/png');
  assert.equal(await page.text(), 'original-page-image');
  assert.deepEqual(await fs.readFile(cover), original);

  await fs.writeFile(cover, Buffer.concat([original, Buffer.from('updated')]));
  const updated = await store.mediaResponse(new Request(work.coverUrl));
  assert.equal(updated.status, 200);
  await updated.arrayBuffer();
  assert.equal(calls, 2);
  assert.equal((await fs.readdir(path.join(dataDir, 'thumbnails'))).length, 2);

  await fs.writeFile(cover, Buffer.concat([original, Buffer.from('updated-again')]));
  store.createThumbnail = async () => { throw new Error('decoder unavailable'); };
  const fallback = await store.mediaResponse(new Request(work.coverUrl));
  assert.equal(fallback.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await fallback.arrayBuffer()), await fs.readFile(cover));

  store.createThumbnail = async () => { calls++; return thumbnail; };
  const galleryPage = await store.mediaResponse(new Request(`${mediaUrl(work.id, 'page.png')}?thumb=gallery`));
  assert.equal(galleryPage.status, 200);
  assert.equal(galleryPage.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await galleryPage.arrayBuffer()), thumbnail);
  assert.equal(calls, 3);
  const galleryEtag = galleryPage.headers.get('etag');
  assert.equal((await store.mediaResponse(new Request(`${mediaUrl(work.id, 'page.png')}?thumb=gallery`, { headers: { 'If-None-Match': galleryEtag } }))).status, 304);
});
