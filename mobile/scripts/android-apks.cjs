'use strict';

const abis = ['arm64-v8a', 'armeabi-v7a', 'x86_64', 'x86'];

// Pre-1.0.29 clients only recognize the exact unsuffixed universal APK name.
function androidApks(version) {
  return [null, ...abis].map(abi => ({
    abi,
    name: `OnKyou-${version}-android${abi ? '-' + abi : ''}-debug.apk`,
    outputFile: `app-${abi || 'universal'}-debug.apk`,
  }));
}

function checkedOutputs(metadata, version) {
  const apks = androidApks(version);
  const outputs = metadata.elements;
  if (metadata.applicationId !== 'app.onkyou.mobile' || metadata.variantName !== 'debug'
      || !Array.isArray(outputs) || outputs.length !== apks.length) {
    throw new Error('Android 构建产物不完整，请同时生成通用包和四种架构包。');
  }
  for (const { abi, outputFile } of apks) {
    const output = outputs.find(item => item.outputFile === outputFile);
    const filters = output?.filters;
    const matches = abi
      ? output?.type === 'ONE_OF_MANY' && filters?.length === 1
          && filters[0].filterType === 'ABI' && filters[0].value === abi
      : output?.type === 'UNIVERSAL' && filters?.length === 0;
    if (!matches || output.versionName !== version || !Number.isInteger(output.versionCode)
        || output.versionCode !== outputs[0].versionCode) {
      throw new Error(`Android 构建产物的架构或版本不匹配：${outputFile}`);
    }
  }
  return apks;
}

module.exports = { androidApks, checkedOutputs };
