'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function loadModule() {
  return import(pathToFileURL(path.resolve(__dirname, '..', 'shared', 'organizePreview.ts')).href);
}

test('整理预览默认隐藏无需变更项并按可变更、冲突、跳过稳定排序', async () => {
  const { buildOrganizePreviewView } = await loadModule();
  const items = [
    { workId: 'u1', status: 'unchanged' },
    { workId: 's1', status: 'skip' },
    { workId: 'c1', status: 'conflict' },
    { workId: 'u2', status: 'unchanged' },
    { workId: 'r1', status: 'ready' },
    { workId: 's2', status: 'skip' },
    { workId: 'r2', status: 'ready' },
    { workId: 'c2', status: 'conflict' },
  ];

  const hiddenView = buildOrganizePreviewView(items);
  assert.equal(hiddenView.hiddenUnchangedCount, 2);
  assert.equal(hiddenView.truncatedCount, 0);
  assert.deepEqual(
    hiddenView.displayedItems.map(item => item.workId),
    ['r1', 'r2', 'c1', 'c2', 's1', 's2'],
  );

  const expandedView = buildOrganizePreviewView(items, { hideUnchanged: false });
  assert.equal(expandedView.hiddenUnchangedCount, 0);
  assert.deepEqual(
    expandedView.displayedItems.map(item => item.workId),
    ['r1', 'r2', 'c1', 'c2', 's1', 's2', 'u1', 'u2'],
  );
});

test('整理预览在过滤和排序之后才应用展示数量上限，避免可变更项被无需变更项挤出视野', async () => {
  const { buildOrganizePreviewView } = await loadModule();
  const items = [];
  for (let i = 0; i < 150; i++) {
    items.push({ workId: `u-${i}`, status: 'unchanged' });
  }
  items.push({ workId: 'r-tail', status: 'ready' });
  items.push({ workId: 'c-tail', status: 'conflict' });

  const hiddenView = buildOrganizePreviewView(items, { hideUnchanged: true, limit: 120 });
  assert.equal(hiddenView.hiddenUnchangedCount, 150);
  assert.equal(hiddenView.truncatedCount, 0);
  assert.deepEqual(
    hiddenView.displayedItems.map(item => item.workId),
    ['r-tail', 'c-tail'],
  );

  const expandedView = buildOrganizePreviewView(items, { hideUnchanged: false, limit: 120 });
  assert.equal(expandedView.hiddenUnchangedCount, 0);
  assert.equal(expandedView.displayedItems.length, 120);
  assert.equal(expandedView.truncatedCount, 32);
  assert.equal(expandedView.displayedItems[0].workId, 'r-tail');
  assert.equal(expandedView.displayedItems[1].workId, 'c-tail');
});

test('整理预览全部项均为无需变更且默认隐藏时返回空展示列表并保留隐藏计数', async () => {
  const { buildOrganizePreviewView } = await loadModule();
  const items = [
    { workId: 'u1', status: 'unchanged' },
    { workId: 'u2', status: 'unchanged' },
    { workId: 'u3', status: 'unchanged' },
  ];

  const view = buildOrganizePreviewView(items, { hideUnchanged: true });
  assert.equal(view.displayedItems.length, 0);
  assert.equal(view.visibleItems.length, 0);
  assert.equal(view.hiddenUnchangedCount, 3);
  assert.equal(view.truncatedCount, 0);
});
