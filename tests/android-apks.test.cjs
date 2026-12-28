'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { androidApks, checkedOutputs } = require('../mobile/scripts/android-apks.cjs');

const version = '1.0.29';

function gradleMetadata() {
  const elements = ['universal', 'arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64'].map(abi => ({
    type: abi === 'universal' ? 'UNIVERSAL' : 'ONE_OF_MANY',
    filters: abi === 'universal' ? [] : [{ filterType: 'ABI', value: abi }],
    outputFile: `app-${abi}-debug.apk`,
    versionCode: 54,
    versionName: version,
  }));
  return { applicationId: 'app.onkyou.mobile', variantName: 'debug', elements };
}

test('Android 每个 ABI 都有独立附件，旧版本仍按原文件名获取通用包', () => {
  const metadata = gradleMetadata();
  metadata.elements.reverse();
  const apks = checkedOutputs(metadata, version);
  assert.deepEqual(apks, androidApks(version));
  assert.deepEqual(Object.fromEntries(apks.map(item => [item.outputFile, item.name])), {
    'app-universal-debug.apk': 'OnKyou-1.0.29-android-debug.apk',
    'app-arm64-v8a-debug.apk': 'OnKyou-1.0.29-android-arm64-v8a-debug.apk',
    'app-armeabi-v7a-debug.apk': 'OnKyou-1.0.29-android-armeabi-v7a-debug.apk',
    'app-x86-debug.apk': 'OnKyou-1.0.29-android-x86-debug.apk',
    'app-x86_64-debug.apk': 'OnKyou-1.0.29-android-x86_64-debug.apk',
  });
});

test('Android 打包遇到缺包、架构或版本不一致时停止', () => {
  for (const alter of [
    data => { data.elements.shift(); },
    data => { data.elements.pop(); },
    data => { data.elements[0].type = 'SINGLE'; },
    data => { data.elements[2].filters[0].value = 'arm64-v8a'; },
    data => { data.elements[1].versionCode++; },
    data => { data.elements[3].versionName = '1.0.28'; },
    data => { data.elements[4].outputFile = '../app-x86_64-debug.apk'; },
    data => { data.variantName = 'release'; },
  ]) {
    const metadata = gradleMetadata();
    alter(metadata);
    assert.throws(() => checkedOutputs(metadata, version), /Android 构建产物/);
  }
});
