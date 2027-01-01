'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');

const builder = require('../scripts/build-translate-runtime.cjs');

const rootDir = path.resolve(__dirname, '..');
const buildScript = path.join(rootDir, 'scripts', 'build-translate-runtime.cjs');
const docFile = path.join(rootDir, 'docs', 'LIVE_SUBTITLES.md');

test('翻译运行时构建脚本与文档严格零 emoji', async () => {
  const emojiPattern = /\p{Extended_Pictographic}/u;
  for (const filePath of [buildScript, docFile]) {
    const content = await fs.readFile(filePath, 'utf8');
    assert.ok(content.length > 200, `文件内容过短：${filePath}`);
    assert.equal(emojiPattern.test(content), false, `文件包含禁止的 emoji：${filePath}`);
  }
});

test('裁剪白名单仅保留 llama-server.exe、必需 DLL 与许可证，过滤无关工具', () => {
  const allowed = [
    'llama-server.exe',
    'llama.dll',
    'ggml.dll',
    'ggml-base.dll',
    'ggml-cpu-haswell.dll',
    'ggml-cuda.dll',
    'cudart64_12.dll',
    'cublas64_12.dll',
    'cublasLt64_12.dll',
    'LICENSE',
    'LICENSE.txt',
    'NOTICE',
  ];
  for (const name of allowed) {
    assert.equal(builder.shouldIncludeFile(name), true, `应保留：${name}`);
  }

  const excluded = [
    'llama-cli.exe',
    'llama-bench.exe',
    'llama-quantize.exe',
    'llama-perplexity.exe',
    'test-tokenizer-0.exe',
    'README.md',
    'llama.pdb',
  ];
  for (const name of excluded) {
    assert.equal(builder.shouldIncludeFile(name), false, `应裁剪排除：${name}`);
  }
});

test('翻译运行时 manifest.json 结构与核心清单校验一致', () => {
  const manifest = builder.buildTranslateRuntimeManifest({
    files: ['llama-server.exe', 'ggml-cuda.dll', 'cudart64_12.dll'],
    builtAt: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.name, 'onkyou-live-translate-runtime');
  assert.equal(manifest.version, '1.0.0');
  assert.equal(manifest.variant, 'cuda12');
  assert.equal(manifest.platform, 'win32');
  assert.equal(manifest.arch, 'x64');
  assert.equal(manifest.backend, 'llama.cpp');
  assert.equal(manifest.entry, 'llama-server.exe');
  assert.equal(manifest.cuda, true);
  assert.deepEqual(manifest.files, ['cudart64_12.dll', 'ggml-cuda.dll', 'llama-server.exe']);
  assert.equal(builder.getZipFileName(), 'OnKyou-translate-runtime-win-x64-cu12.zip');

  const coreManifestPath = path.join(rootDir, 'desktop', 'live-asr-manifest.cjs');
  if (existsSync(coreManifestPath)) {
    const core = require(coreManifestPath);
    const validator = core.validateTranslateRuntimeManifest || core.validateRuntimeManifest;
    if (typeof validator === 'function') {
      const checked = validator(manifest);
      assert.equal(checked.valid, true, checked.error);
      assert.equal(checked.manifest.entry, 'llama-server.exe');
      assert.equal(checked.manifest.cuda, true);
    }
  }
});

test('离线 --check 与 --help 自检通过且缓存锁定在 .cache/live-translate-build', async () => {
  const checkRes = await builder.checkBuildEnvironment();
  assert.equal(checkRes.ok, true);
  assert.equal(checkRes.variant, 'cuda12');
  assert.ok(
    checkRes.cacheRoot
      .toLowerCase()
      .includes(path.join('.cache', 'live-translate-build').toLowerCase()),
  );

  for (const args of [['--check'], ['--help']]) {
    const cliRes = spawnSync(process.execPath, [buildScript, ...args], {
      cwd: rootDir,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.equal(cliRes.status, 0, cliRes.stderr || cliRes.stdout);
  }
});
