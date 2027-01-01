'use strict';

// 音境 OnKyou 便携本地翻译运行时构建脚本（Windows x64 CUDA 12.4，基于 ggml-org/llama.cpp）。
// 从官方 Release 下载 Windows x64 CUDA 12.4 二进制与 cudart 运行库，
// 裁剪仅保留 llama-server.exe、全部必需 .dll（ggml*.dll / llama.dll / cudart64_12.dll / cublas*.dll 等）与许可证，
// 生成 manifest.json 并打包为标准 DEFLATE ZIP 与 .sha256 校验文件。
// 所有构建缓存严格锁定在项目 .cache/live-translate-build/，绝不污染系统全局环境。

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const cacheRoot = path.join(root, '.cache', 'live-translate-build');
const defaultOutDir = path.join(root, 'release', 'live-asr-runtime');

const TRANSLATE_RUNTIME_CONFIG = Object.freeze({
  schemaVersion: 1,
  name: 'onkyou-live-translate-runtime',
  version: '1.0.0',
  variant: 'cuda12',
  platform: 'win32',
  arch: 'x64',
  backend: 'llama.cpp',
  entry: 'llama-server.exe',
  upstreamTag: 'b13880',
  upstreamRepo: 'ggml-org/llama.cpp',
  license: 'MIT',
  archiveName: 'OnKyou-translate-runtime-win-x64-cu12.zip',
  assets: Object.freeze({
    llamaBin: Object.freeze({
      fileName: 'llama-b13880-bin-win-cuda-12.4-x64.zip',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13880/llama-b13880-bin-win-cuda-12.4-x64.zip',
      sha256: '657ff47fece15f540d82dc7cd4fd351bb186a112566e87fd7976cf2e15195eba',
    }),
    cudart: Object.freeze({
      fileName: 'cudart-llama-bin-win-cuda-12.4-x64.zip',
      url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13880/cudart-llama-bin-win-cuda-12.4-x64.zip',
      sha256: '8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6',
    }),
  }),
  requiredFiles: Object.freeze([
    'llama-server.exe',
    'llama.dll',
    'ggml.dll',
    'ggml-base.dll',
    'ggml-cuda.dll',
    'cudart64_12.dll',
    'cublas64_12.dll',
    'cublasLt64_12.dll',
  ]),
  mirrors: Object.freeze([
    'https://hk.gh-proxy.org',
    'https://ghproxy.icu',
    'https://fastfile.asfd.cn',
  ]),
});

const samePath = (a, b) => a.toLowerCase() === b.toLowerCase();

async function checkPlainPath(targetPath) {
  const stat = await fs.lstat(targetPath);
  if (stat.isSymbolicLink() || !samePath(await fs.realpath(targetPath), targetPath)) {
    throw new Error(`路径包含符号链接或目录联接，已拒绝操作：${targetPath}`);
  }
  return stat;
}

async function ensurePlainDir(baseDir, relativeParts) {
  await checkPlainPath(baseDir);
  let current = baseDir;
  for (const part of relativeParts) {
    current = path.join(current, part);
    try {
      await fs.mkdir(current);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const stat = await checkPlainPath(current);
    if (!stat.isDirectory()) throw new Error(`目标并非目录：${current}`);
  }
  return current;
}

async function sha256File(filePath) {
  const stat = await checkPlainPath(filePath);
  if (!stat.isFile()) throw new Error(`校验目标并非文件：${filePath}`);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

function shouldIncludeFile(fileName) {
  const base = path.basename(String(fileName || ''));
  if (!base) return false;
  const lower = base.toLowerCase();
  if (lower === 'llama-server.exe') return true;
  if (lower.endsWith('.dll')) return true;
  if (/^license(?:\.[^.]+)?$|^notice(?:\.[^.]+)?$/i.test(base)) return true;
  return false;
}

function buildTranslateRuntimeManifest({ files = [], builtAt = new Date().toISOString() } = {}) {
  return {
    schemaVersion: TRANSLATE_RUNTIME_CONFIG.schemaVersion,
    name: TRANSLATE_RUNTIME_CONFIG.name,
    version: TRANSLATE_RUNTIME_CONFIG.version,
    upstreamTag: TRANSLATE_RUNTIME_CONFIG.upstreamTag,
    upstreamRepo: TRANSLATE_RUNTIME_CONFIG.upstreamRepo,
    variant: TRANSLATE_RUNTIME_CONFIG.variant,
    platform: TRANSLATE_RUNTIME_CONFIG.platform,
    arch: TRANSLATE_RUNTIME_CONFIG.arch,
    backend: TRANSLATE_RUNTIME_CONFIG.backend,
    entry: TRANSLATE_RUNTIME_CONFIG.entry,
    cuda: true,
    license: TRANSLATE_RUNTIME_CONFIG.license,
    files: [...files].sort(),
    builtAt,
  };
}

function getZipFileName() {
  return TRANSLATE_RUNTIME_CONFIG.archiveName;
}

function parseCliArgs(argv) {
  const options = {
    checkOnly: false,
    keepStaging: false,
    help: false,
    outDir: defaultOutDir,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') options.checkOnly = true;
    else if (arg === '--keep-staging') options.keepStaging = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--out-dir') {
      const next = argv[++i];
      if (!next) throw new Error('--out-dir 缺少参数值。');
      options.outDir = path.resolve(next);
    } else {
      throw new Error(`未知命令行参数：${arg}`);
    }
  }
  return options;
}

function printHelp() {
  console.log([
    '用法：node scripts/build-translate-runtime.cjs [选项]',
    '',
    '选项：',
    '  --check          只读离线自检（不联网、不写入文件），校验脚本配置、上游 SHA-256 与已有产物校验和',
    '  --out-dir <dir>  指定产物输出目录（默认 release/live-asr-runtime）',
    '  --keep-staging   保留 .cache/live-translate-build/staging 临时构建目录以便排查',
    '  --help           显示本帮助信息',
  ].join('\n'));
}

async function checkBuildEnvironment({ outDir = defaultOutDir } = {}) {
  await checkPlainPath(root);
  assert.match(
    TRANSLATE_RUNTIME_CONFIG.assets.llamaBin.sha256,
    /^[0-9a-f]{64}$/,
    'llama.cpp 二进制包 SHA-256 配置无效',
  );
  assert.match(
    TRANSLATE_RUNTIME_CONFIG.assets.cudart.sha256,
    /^[0-9a-f]{64}$/,
    'cudart 运行库包 SHA-256 配置无效',
  );
  assert.ok(
    cacheRoot.toLowerCase().startsWith(path.join(root, '.cache').toLowerCase()),
    '构建缓存目录必须严格锁定在项目 .cache 目录内',
  );

  const zipPath = path.join(outDir, getZipFileName());
  const shaPath = `${zipPath}.sha256`;
  let verifiedArtifact = null;

  try {
    await fs.access(zipPath);
    await fs.access(shaPath);
    const expectedLine = (await fs.readFile(shaPath, 'utf8')).trim();
    const expectedHash = expectedLine.split(/\s+/)[0].toLowerCase();
    const actualHash = await sha256File(zipPath);
    if (actualHash !== expectedHash) {
      throw new Error(`已有翻译运行时 ZIP SHA-256 校验失败：${zipPath}`);
    }
    verifiedArtifact = { zipPath, sha256: actualHash };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  return {
    ok: true,
    upstreamTag: TRANSLATE_RUNTIME_CONFIG.upstreamTag,
    variant: TRANSLATE_RUNTIME_CONFIG.variant,
    cacheRoot,
    verifiedArtifact,
  };
}

async function downloadWithMirrors(url, destFile, { expectedSha256, tmpDir }) {
  try {
    const existingHash = await sha256File(destFile);
    if (!expectedSha256 || existingHash === expectedSha256) {
      return { filePath: destFile, sha256: existingHash, reused: true };
    }
    throw new Error(`缓存文件 SHA-256 不匹配，请删除后重试：${destFile}`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const candidateUrls = [
    url,
    ...TRANSLATE_RUNTIME_CONFIG.mirrors.map((mirror) => `${mirror.replace(/\/+$/, '')}/${url}`),
  ];

  let lastErr = null;
  for (const candidate of candidateUrls) {
    const partFile = path.join(tmpDir, `${path.basename(destFile)}.${process.pid}.part`);
    try {
      console.log(`下载上游构建资产：${candidate}`);
      const response = await fetch(candidate, {
        redirect: 'follow',
        signal: AbortSignal.timeout(600000),
      });
      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status}`);
      }
      await pipeline(response.body, createWriteStream(partFile, { flags: 'w' }));
      const actualHash = await sha256File(partFile);
      if (expectedSha256 && actualHash !== expectedSha256) {
        await fs.rm(partFile, { force: true });
        throw new Error(`SHA-256 校验失败（期望 ${expectedSha256}，实际 ${actualHash}）`);
      }
      await fs.rename(partFile, destFile);
      return { filePath: destFile, sha256: actualHash, reused: false };
    } catch (error) {
      await fs.rm(partFile, { force: true }).catch(() => {});
      lastErr = error;
      console.error(`下载尝试失败，准备切换备用地址：${error.message}`);
    }
  }
  throw new Error(`无法下载 ${path.basename(destFile)}：${lastErr?.message || '未知错误'}`);
}

function runChecked(exe, args, { cwd, env, label }) {
  const result = spawnSync(exe, args, {
    cwd,
    env,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`${label} 启动失败：${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim();
    throw new Error(`${label} 失败（退出码 ${result.status}）：${detail}`);
  }
  return result;
}

async function collectFilesFlat(srcDir, destDir, copiedSet) {
  const walk = async (cur) => {
    const entries = await fs.readdir(cur, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && shouldIncludeFile(entry.name)) {
        const targetName = entry.name;
        const targetPath = path.join(destDir, targetName);
        await fs.copyFile(full, targetPath);
        copiedSet.add(targetName);
      }
    }
  };
  await walk(srcDir);
}

async function buildTranslateRuntime(options = {}) {
  const { checkOnly = false, keepStaging = false, outDir = defaultOutDir } = options;

  const checkResult = await checkBuildEnvironment({ outDir });
  if (checkOnly) return checkResult;

  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('便携翻译运行时构建仅支持 Windows x64 环境。');
  }

  const tarExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  await fs.access(tarExe);

  const downloadsDir = await ensurePlainDir(root, ['.cache', 'live-translate-build', 'downloads']);
  const tmpDir = await ensurePlainDir(root, ['.cache', 'live-translate-build', 'tmp']);
  const stagingParent = await ensurePlainDir(root, ['.cache', 'live-translate-build', 'staging']);
  await fs.mkdir(outDir, { recursive: true });
  await checkPlainPath(outDir);

  const llamaZip = path.join(downloadsDir, TRANSLATE_RUNTIME_CONFIG.assets.llamaBin.fileName);
  const cudartZip = path.join(downloadsDir, TRANSLATE_RUNTIME_CONFIG.assets.cudart.fileName);

  await downloadWithMirrors(TRANSLATE_RUNTIME_CONFIG.assets.llamaBin.url, llamaZip, {
    expectedSha256: TRANSLATE_RUNTIME_CONFIG.assets.llamaBin.sha256,
    tmpDir,
  });
  await downloadWithMirrors(TRANSLATE_RUNTIME_CONFIG.assets.cudart.url, cudartZip, {
    expectedSha256: TRANSLATE_RUNTIME_CONFIG.assets.cudart.sha256,
    tmpDir,
  });

  const stagingDir = await fs.mkdtemp(path.join(stagingParent, 'translate-cu12-'));
  const rawLlamaDir = path.join(stagingDir, 'raw-llama');
  const rawCudartDir = path.join(stagingDir, 'raw-cudart');
  const assembledDir = path.join(stagingDir, 'assembled');
  const zipFileName = getZipFileName();
  const finalZipPath = path.join(outDir, zipFileName);
  const tempZipPath = path.join(tmpDir, `${path.basename(zipFileName, '.zip')}.${process.pid}.zip`);

  try {
    await fs.mkdir(rawLlamaDir, { recursive: true });
    await fs.mkdir(rawCudartDir, { recursive: true });
    await fs.mkdir(assembledDir, { recursive: true });

    console.log(`解压 llama.cpp ${TRANSLATE_RUNTIME_CONFIG.upstreamTag} 二进制与 CUDA 12.4 运行库...`);
    runChecked(tarExe, ['-xf', llamaZip, '-C', rawLlamaDir], {
      cwd: root,
      label: '解压 llama.cpp 二进制包',
    });
    runChecked(tarExe, ['-xf', cudartZip, '-C', rawCudartDir], {
      cwd: root,
      label: '解压 cudart CUDA 运行库包',
    });

    const copiedFiles = new Set();
    await collectFilesFlat(rawLlamaDir, assembledDir, copiedFiles);
    await collectFilesFlat(rawCudartDir, assembledDir, copiedFiles);

    // 确认全部必需文件均已就位
    const lowerSet = new Set([...copiedFiles].map((f) => f.toLowerCase()));
    const missing = TRANSLATE_RUNTIME_CONFIG.requiredFiles.filter(
      (req) => !lowerSet.has(req.toLowerCase()),
    );
    if (missing.length) {
      throw new Error(`裁剪后的翻译运行时缺少必需文件：${missing.join('、')}`);
    }

    // 写入 llama.cpp MIT 许可说明与构建清单（若上游包内未附带 LICENSE 则补充声明）
    if (![...copiedFiles].some((f) => /^license/i.test(f))) {
      const noticeText = [
        `Upstream: https://github.com/${TRANSLATE_RUNTIME_CONFIG.upstreamRepo} (tag ${TRANSLATE_RUNTIME_CONFIG.upstreamTag})`,
        'License: MIT License (llama.cpp) + NVIDIA CUDA Redistributable Runtime (cudart/cublas)',
        'This archive contains unmodified llama-server.exe and required runtime DLLs from official ggml-org/llama.cpp releases.',
      ].join('\r\n') + '\r\n';
      await fs.writeFile(path.join(assembledDir, 'LICENSE-llama-cpp.txt'), noticeText, 'utf8');
      copiedFiles.add('LICENSE-llama-cpp.txt');
    }

    // 冒烟校验：运行 llama-server.exe --version 确认全部 DLL 依赖完整可加载
    const serverExe = path.join(assembledDir, TRANSLATE_RUNTIME_CONFIG.entry);
    console.log('执行 llama-server.exe --version DLL 依赖冒烟校验...');
    runChecked(serverExe, ['--version'], {
      cwd: assembledDir,
      label: '校验 llama-server.exe 依赖',
    });

    const builtAt = new Date().toISOString();
    const manifestObj = buildTranslateRuntimeManifest({
      files: [...copiedFiles],
      builtAt,
    });
    await fs.writeFile(
      path.join(assembledDir, 'manifest.json'),
      `${JSON.stringify(manifestObj, null, 2)}\n`,
      'utf8',
    );

    console.log(`打包便携翻译运行时 ZIP（DEFLATE 标准压缩）：${finalZipPath}`);
    const psZip = [
      "$ErrorActionPreference = 'Stop'",
      'Add-Type -AssemblyName System.IO.Compression',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      '$src = [System.IO.Path]::GetFullPath($env:ONKYOU_SRC_DIR)',
      '$dst = [System.IO.Path]::GetFullPath($env:ONKYOU_DST_ZIP)',
      'if (Test-Path $dst) { Remove-Item -Force $dst }',
      '$zip = [System.IO.Compression.ZipFile]::Open($dst, [System.IO.Compression.ZipArchiveMode]::Create)',
      'try {',
      '  $items = Get-ChildItem -LiteralPath $src -Recurse -File | Sort-Object FullName',
      '  foreach ($item in $items) {',
      '    $rel = $item.FullName.Substring($src.Length).TrimStart("\\", "/").Replace("\\", "/")',
      '    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $item.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null',
      '  }',
      '} finally { $zip.Dispose() }',
      '$verify = [System.IO.Compression.ZipFile]::OpenRead($dst)',
      'try {',
      '  $names = $verify.Entries | ForEach-Object { $_.FullName }',
      '  if (-not ($names -contains "manifest.json") -or -not ($names -contains "llama-server.exe")) {',
      '    throw "ZIP 根目录缺少 manifest.json 或 llama-server.exe"',
      '  }',
      '  Write-Output ("ZIP_OK:" + $verify.Entries.Count)',
      '} finally { $verify.Dispose() }',
    ].join('; ');

    const zipOut = runChecked(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psZip],
      {
        cwd: root,
        env: { ...process.env, ONKYOU_SRC_DIR: assembledDir, ONKYOU_DST_ZIP: tempZipPath },
        label: '压缩便携翻译运行时 ZIP',
      },
    );
    if (!zipOut.stdout.includes('ZIP_OK:')) {
      throw new Error('便携翻译运行时 ZIP 校验未通过。');
    }

    await fs.rename(tempZipPath, finalZipPath);

    const zipSha256 = await sha256File(finalZipPath);
    const zipStat = await fs.stat(finalZipPath);
    await fs.writeFile(`${finalZipPath}.sha256`, `${zipSha256}  ${zipFileName}\n`, 'utf8');

    return {
      ok: true,
      variant: TRANSLATE_RUNTIME_CONFIG.variant,
      upstreamTag: TRANSLATE_RUNTIME_CONFIG.upstreamTag,
      zipPath: finalZipPath,
      sha256Path: `${finalZipPath}.sha256`,
      sizeBytes: zipStat.size,
      sha256: zipSha256,
      manifest: manifestObj,
    };
  } finally {
    await fs.rm(tempZipPath, { force: true });
    if (!keepStaging) {
      await fs.rm(stagingDir, { recursive: true, force: true });
    }
  }
}

module.exports = {
  TRANSLATE_RUNTIME_CONFIG,
  cacheRoot,
  defaultOutDir,
  shouldIncludeFile,
  buildTranslateRuntimeManifest,
  getZipFileName,
  parseCliArgs,
  checkBuildEnvironment,
  buildTranslateRuntime,
};

if (require.main === module) {
  let cli;
  try {
    cli = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  if (cli.help) {
    printHelp();
    return;
  }
  buildTranslateRuntime(cli)
    .then((result) => {
      if (cli.checkOnly) {
        const artifactNote = result.verifiedArtifact
          ? `；已校验产物 ${path.basename(result.verifiedArtifact.zipPath)}`
          : '；尚未发现本地已构建 ZIP（只读模式未联网）';
        console.log(
          `便携翻译运行时构建脚本自检通过（上游：llama.cpp ${result.upstreamTag}，模式：${result.variant}${artifactNote}）。`,
        );
      } else {
        const sizeMb = (result.sizeBytes / (1024 * 1024)).toFixed(1);
        console.log(
          `便携翻译运行时构建完成：${result.zipPath}（${sizeMb} MiB，SHA-256: ${result.sha256}）`,
        );
      }
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
