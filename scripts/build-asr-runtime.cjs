'use strict';

// 音境 OnKyou 选项 A 外置便携 ASR 运行时构建脚本（Windows x64）。
// 将嵌入式 Python 3.11.9 + faster-whisper + CTranslate2 4.x + ONNX Runtime + NumPy
//（以及默认 CUDA 12 模式下的 nvidia-cublas-cu12 / nvidia-cudnn-cu12）打包为独立便携 ZIP，
// 并生成 manifest.json 与 SHA-256 校验文件。
// 所有下载与 pip 缓存严格锁定在项目内 .cache/live-asr-build/，绝不污染系统全局环境。

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const cacheRoot = path.join(root, '.cache', 'live-asr-build');
const defaultOutDir = path.join(root, 'release', 'live-asr-runtime');
const requirementsPath = path.join(root, 'sidecar', 'requirements.txt');
const sidecarScriptPath = path.join(root, 'sidecar', 'onkyou_asr_server.py');

const RUNTIME_CONFIG = Object.freeze({
  schemaVersion: 1,
  name: 'onkyou-live-asr-runtime',
  version: '1.0.0',
  platform: 'win32',
  arch: 'x64',
  backend: 'faster-whisper',
  entry: 'python.exe',
  pythonEmbed: Object.freeze({
    version: '3.11.9',
    fileName: 'python-3.11.9-embed-amd64.zip',
    pthFileName: 'python311._pth',
    url: 'https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip',
    sha256: '009d6bf7e3b2ddca3d784fa09f90fe54336d5b60f0e0f305c37f400bf83cfd3b',
  }),
  getPip: Object.freeze({
    fileName: 'get-pip.py',
    url: 'https://bootstrap.pypa.io/get-pip.py',
  }),
  corePackageNames: Object.freeze(['faster-whisper', 'ctranslate2', 'onnxruntime', 'numpy']),
  cudaPackageNames: Object.freeze(['nvidia-cublas-cu12', 'nvidia-cudnn-cu12']),
  cudaDllRelativePaths: Object.freeze([
    'Lib/site-packages/nvidia/cublas/bin',
    'Lib/site-packages/nvidia/cudnn/bin',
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

function parseRequirements(text, { cpuOnly = false } = {}) {
  const specs = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.split('#', 1)[0].trim();
    if (!line) continue;
    const pkgName = line.split(/[<>=!~;\s\[]/, 1)[0].trim().toLowerCase();
    if (!pkgName) continue;
    if (cpuOnly && pkgName.startsWith('nvidia-')) continue;
    specs.push({ name: pkgName, spec: line });
  }
  return specs;
}

function patchPthContent(content) {
  const lines = String(content || '').split(/\r?\n/);
  let hasImportSite = false;
  let hasSitePackages = false;
  const patched = lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed === '#import site' || trimmed === 'import site') {
      hasImportSite = true;
      return 'import site';
    }
    if (trimmed.replace(/\\/g, '/').toLowerCase() === 'lib/site-packages') {
      hasSitePackages = true;
    }
    return line;
  });
  if (!hasSitePackages) {
    const insertIdx = patched.findIndex((line) => line.trim() === 'import site');
    if (insertIdx >= 0) patched.splice(insertIdx, 0, 'Lib\\site-packages');
    else patched.push('Lib\\site-packages');
  }
  if (!hasImportSite) {
    patched.push('import site');
  }
  return patched.join('\r\n').replace(/(\r\n)+$/, '\r\n');
}

function buildRuntimeManifest({ variant, packages, builtAt = new Date().toISOString() }) {
  const isCuda = variant === 'cuda12';
  return {
    schemaVersion: RUNTIME_CONFIG.schemaVersion,
    name: RUNTIME_CONFIG.name,
    version: RUNTIME_CONFIG.version,
    variant,
    platform: RUNTIME_CONFIG.platform,
    arch: RUNTIME_CONFIG.arch,
    pythonVersion: RUNTIME_CONFIG.pythonEmbed.version,
    entry: RUNTIME_CONFIG.entry,
    backend: RUNTIME_CONFIG.backend,
    cuda: isCuda,
    cudaRuntime: {
      cublas: isCuda,
      cudnn: isCuda,
      dllRelativePaths: isCuda ? [...RUNTIME_CONFIG.cudaDllRelativePaths] : [],
    },
    packages: packages || {},
    builtAt,
  };
}

function getZipFileName(variant) {
  const suffix = variant === 'cuda12' ? 'cu12' : variant;
  return `OnKyou-asr-runtime-win-${RUNTIME_CONFIG.arch}-${suffix}.zip`;
}

function parseCliArgs(argv) {
  const options = {
    checkOnly: false,
    cpuOnly: false,
    keepStaging: false,
    help: false,
    indexUrl: '',
    outDir: defaultOutDir,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') options.checkOnly = true;
    else if (arg === '--cpu') options.cpuOnly = true;
    else if (arg === '--keep-staging') options.keepStaging = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--index-url') {
      const next = argv[++i];
      if (!next) throw new Error('--index-url 缺少参数值。');
      options.indexUrl = next.trim();
    } else if (arg === '--out-dir') {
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
    '用法：node scripts/build-asr-runtime.cjs [选项]',
    '',
    '选项：',
    '  --check            只读离线自检（不联网、不写入文件），校验脚本配置、依赖清单与已有产物 SHA-256',
    '  --cpu              构建轻量 CPU 便携运行时（跳过 nvidia-cublas-cu12 / nvidia-cudnn-cu12）',
    '  --index-url <url>  指定自定义 PyPI 镜像源（例如国内镜像）',
    '  --out-dir <dir>    指定产物输出目录（默认 release/live-asr-runtime）',
    '  --keep-staging     保留 .cache/live-asr-build/staging 临时构建目录以便排查',
    '  --help             显示本帮助信息',
  ].join('\n'));
}

async function checkBuildEnvironment({ cpuOnly = false, outDir = defaultOutDir } = {}) {
  await checkPlainPath(root);
  await checkPlainPath(sidecarScriptPath);
  await checkPlainPath(requirementsPath);

  assert.match(
    RUNTIME_CONFIG.pythonEmbed.sha256,
    /^[0-9a-f]{64}$/,
    '嵌入式 Python SHA-256 配置无效',
  );
  assert.ok(
    cacheRoot.toLowerCase().startsWith(path.join(root, '.cache').toLowerCase()),
    '构建缓存目录必须严格锁定在项目 .cache 目录内',
  );

  const reqText = await fs.readFile(requirementsPath, 'utf8');
  const parsed = parseRequirements(reqText, { cpuOnly });
  const names = new Set(parsed.map((item) => item.name));
  for (const core of RUNTIME_CONFIG.corePackageNames) {
    if (!names.has(core)) {
      throw new Error(`sidecar/requirements.txt 缺少必需依赖：${core}`);
    }
  }
  if (!cpuOnly) {
    for (const cudaPkg of RUNTIME_CONFIG.cudaPackageNames) {
      if (!names.has(cudaPkg)) {
        throw new Error(`CUDA 模式缺少必需依赖：${cudaPkg}`);
      }
    }
  } else {
    for (const name of names) {
      if (name.startsWith('nvidia-')) {
        throw new Error(`CPU 模式不应包含 NVIDIA 依赖：${name}`);
      }
    }
  }

  const variant = cpuOnly ? 'cpu' : 'cuda12';
  const zipPath = path.join(outDir, getZipFileName(variant));
  const shaPath = `${zipPath}.sha256`;
  let verifiedArtifact = null;

  try {
    await fs.access(zipPath);
    await fs.access(shaPath);
    const expectedLine = (await fs.readFile(shaPath, 'utf8')).trim();
    const expectedHash = expectedLine.split(/\s+/)[0].toLowerCase();
    const actualHash = await sha256File(zipPath);
    if (actualHash !== expectedHash) {
      throw new Error(`已有便携运行时 ZIP SHA-256 校验失败：${zipPath}`);
    }
    verifiedArtifact = { zipPath, sha256: actualHash };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  return {
    ok: true,
    variant,
    cacheRoot,
    requirementsCount: parsed.length,
    requirements: parsed.map((item) => item.spec),
    verifiedArtifact,
  };
}

async function downloadToCache(url, destFile, { expectedSha256 = '', tmpDir }) {
  try {
    const existingHash = await sha256File(destFile);
    if (!expectedSha256 || existingHash === expectedSha256) {
      return { filePath: destFile, sha256: existingHash, reused: true };
    }
    throw new Error(`缓存文件 SHA-256 不匹配，请删除后重试：${destFile}`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  console.log(`下载便携构建资源：${url}`);
  const response = await fetch(url, { signal: AbortSignal.timeout(600000) });
  if (!response.ok || !response.body) {
    throw new Error(`下载失败（HTTP ${response.status}）：${url}`);
  }
  const partFile = path.join(tmpDir, `${path.basename(destFile)}.${process.pid}.part`);
  await pipeline(response.body, createWriteStream(partFile, { flags: 'w' }));
  const actualHash = await sha256File(partFile);
  if (expectedSha256 && actualHash !== expectedSha256) {
    await fs.rm(partFile, { force: true });
    throw new Error(`下载文件 SHA-256 校验失败：期望 ${expectedSha256}，实际 ${actualHash}`);
  }
  await fs.rename(partFile, destFile);
  return { filePath: destFile, sha256: actualHash, reused: false };
}

function runChecked(exe, args, { cwd, env, label }) {
  const result = spawnSync(exe, args, {
    cwd,
    env,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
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

async function removePycacheDirs(dirPath) {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__pycache__') {
        await fs.rm(full, { recursive: true, force: true });
      } else {
        await removePycacheDirs(full);
      }
    } else if (entry.name.endsWith('.pyc') || entry.name.endsWith('.pyo')) {
      await fs.rm(full, { force: true });
    }
  }
}

async function pruneStagingBloat(stagingDir) {
  await removePycacheDirs(stagingDir);
  const sitePackages = path.join(stagingDir, 'Lib', 'site-packages');
  // 清理仅编译期需要的头文件与 .lib 静态导入库（Windows 运行期仅加载 bin/*.dll）
  const nvidiaDir = path.join(sitePackages, 'nvidia');
  try {
    const subs = await fs.readdir(nvidiaDir, { withFileTypes: true });
    for (const sub of subs) {
      if (!sub.isDirectory()) continue;
      for (const devOnly of ['include', 'lib']) {
        await fs.rm(path.join(nvidiaDir, sub.name, devOnly), { recursive: true, force: true });
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  // 清理构建期临时引导的 pip 与 Scripts，保持便携运行时精简
  await fs.rm(path.join(stagingDir, 'Scripts'), { recursive: true, force: true });
  try {
    const entries = await fs.readdir(sitePackages, { withFileTypes: true });
    for (const entry of entries) {
      if (/^(?:pip|wheel|setuptools)(?:[-.].*)?$/i.test(entry.name)) {
        await fs.rm(path.join(sitePackages, entry.name), { recursive: true, force: true });
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function buildRuntime(options = {}) {
  const {
    checkOnly = false,
    cpuOnly = false,
    keepStaging = false,
    indexUrl = '',
    outDir = defaultOutDir,
  } = options;

  const checkResult = await checkBuildEnvironment({ cpuOnly, outDir });
  if (checkOnly) {
    return checkResult;
  }

  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('便携 ASR 运行时构建仅支持 Windows x64 环境。');
  }

  const tarExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  await fs.access(tarExe);

  const variant = cpuOnly ? 'cpu' : 'cuda12';
  const downloadsDir = await ensurePlainDir(root, ['.cache', 'live-asr-build', 'downloads']);
  const pipCacheDir = await ensurePlainDir(root, ['.cache', 'live-asr-build', 'pip-cache']);
  const tmpDir = await ensurePlainDir(root, ['.cache', 'live-asr-build', 'tmp']);
  const stagingParent = await ensurePlainDir(root, ['.cache', 'live-asr-build', 'staging']);
  await fs.mkdir(outDir, { recursive: true });
  await checkPlainPath(outDir);

  const pythonZipPath = path.join(downloadsDir, RUNTIME_CONFIG.pythonEmbed.fileName);
  const getPipPath = path.join(downloadsDir, RUNTIME_CONFIG.getPip.fileName);

  await downloadToCache(RUNTIME_CONFIG.pythonEmbed.url, pythonZipPath, {
    expectedSha256: RUNTIME_CONFIG.pythonEmbed.sha256,
    tmpDir,
  });
  await downloadToCache(RUNTIME_CONFIG.getPip.url, getPipPath, { tmpDir });

  const stagingDir = await fs.mkdtemp(path.join(stagingParent, `runtime-${variant}-`));
  const zipFileName = getZipFileName(variant);
  const finalZipPath = path.join(outDir, zipFileName);
  const tempZipPath = path.join(tmpDir, `${path.basename(zipFileName, '.zip')}.${process.pid}.zip`);

  try {
    console.log(`解压嵌入式 Python ${RUNTIME_CONFIG.pythonEmbed.version} 至沙盒目录...`);
    runChecked(tarExe, ['-xf', pythonZipPath, '-C', stagingDir], {
      cwd: root,
      label: '解压嵌入式 Python',
    });

    const pthPath = path.join(stagingDir, RUNTIME_CONFIG.pythonEmbed.pthFileName);
    const pthRaw = await fs.readFile(pthPath, 'utf8');
    await fs.writeFile(pthPath, patchPthContent(pthRaw), 'utf8');
    // 嵌入式 Python 解压后默认不含 Lib\site-packages；须先建目录，避免 pip 判定不可写而回退 --user
    await fs.mkdir(path.join(stagingDir, 'Lib', 'site-packages'), { recursive: true });

    const pythonExe = path.join(stagingDir, RUNTIME_CONFIG.entry);
    const isolatedEnv = {
      ...process.env,
      PIP_CACHE_DIR: pipCacheDir,
      PIP_CONFIG_FILE: os.devnull,
      PIP_USER: '0',
      PIP_DISABLE_PIP_VERSION_CHECK: '1',
      PYTHONNOUSERSITE: '1',
      PYTHONUTF8: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      TEMP: tmpDir,
      TMP: tmpDir,
    };
    delete isolatedEnv.PIP_NO_USER;
    if (indexUrl) {
      isolatedEnv.PIP_INDEX_URL = indexUrl;
    }

    console.log('在沙盒便携 Python 内初始化 pip（不触碰系统全局环境）...');
    const getPipArgs = [getPipPath, '--no-warn-script-location', '--cache-dir', pipCacheDir];
    if (indexUrl) getPipArgs.push('--index-url', indexUrl);
    runChecked(pythonExe, getPipArgs, {
      cwd: stagingDir,
      env: isolatedEnv,
      label: '初始化便携 pip',
    });

    console.log(`安装 ${variant} 运行时依赖（共 ${checkResult.requirements.length} 项）...`);
    const installArgs = [
      '-m',
      'pip',
      'install',
      '--no-warn-script-location',
      '--prefer-binary',
      '--cache-dir',
      pipCacheDir,
      ...(indexUrl ? ['--index-url', indexUrl] : []),
      ...checkResult.requirements,
    ];
    runChecked(pythonExe, installArgs, {
      cwd: stagingDir,
      env: isolatedEnv,
      label: '安装便携运行时依赖',
    });

    // 记录完整已安装包版本清单
    const listOut = runChecked(pythonExe, ['-m', 'pip', 'list', '--format=json'], {
      cwd: stagingDir,
      env: isolatedEnv,
      label: '导出依赖版本清单',
    });
    const packages = {};
    for (const item of JSON.parse(listOut.stdout || '[]')) {
      if (item && item.name) {
        packages[String(item.name).toLowerCase()] = String(item.version || '');
      }
    }

    await pruneStagingBloat(stagingDir);

    // 精简后再次校验核心模块可正常导入，且 CUDA 模式下 cuBLAS / cuDNN DLL 目录真实存在并可注册
    const verifyCode = [
      'import os, sys',
      'base = os.path.dirname(os.path.abspath(sys.executable))',
      'handles = []',
      ...(cpuOnly
        ? []
        : [
            'for rel in ("Lib/site-packages/nvidia/cublas/bin", "Lib/site-packages/nvidia/cudnn/bin"):',
            '    full = os.path.join(base, rel)',
            '    assert os.path.isdir(full), f"缺少 CUDA DLL 目录: {full}"',
            '    dlls = [f for f in os.listdir(full) if f.lower().endswith(".dll")]',
            '    assert dlls, f"CUDA DLL 目录为空: {full}"',
            '    if hasattr(os, "add_dll_directory"): handles.append(os.add_dll_directory(full))',
            '    os.environ["PATH"] = full + os.pathsep + os.environ.get("PATH", "")',
          ]),
      'import numpy, onnxruntime, ctranslate2, faster_whisper',
      'print("VERIFY_OK")',
    ].join('\n');
    const verifyOut = runChecked(pythonExe, ['-c', verifyCode], {
      cwd: stagingDir,
      env: isolatedEnv,
      label: '校验便携运行时导入与 DLL',
    });
    if (!verifyOut.stdout.includes('VERIFY_OK')) {
      throw new Error('便携运行时导入校验未返回预期标记。');
    }

    const builtAt = new Date().toISOString();
    const manifestObj = buildRuntimeManifest({ variant, packages, builtAt });
    await fs.writeFile(
      path.join(stagingDir, 'manifest.json'),
      `${JSON.stringify(manifestObj, null, 2)}\n`,
      'utf8',
    );

    console.log(`打包便携运行时 ZIP（DEFLATE 标准压缩）：${finalZipPath}`);
    const zipScript = [
      'import os, sys, zipfile',
      'src, dst = sys.argv[1], sys.argv[2]',
      'with zipfile.ZipFile(dst, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as zf:',
      '    for cur, dirs, files in os.walk(src):',
      '        dirs.sort()',
      '        files.sort()',
      '        for name in files:',
      '            full = os.path.join(cur, name)',
      '            arc = os.path.relpath(full, src).replace(os.sep, "/")',
      '            zf.write(full, arc)',
      'with zipfile.ZipFile(dst, "r") as zf:',
      '    names = set(zf.namelist())',
      '    assert "manifest.json" in names and "python.exe" in names, "ZIP 根目录缺少 manifest.json 或 python.exe"',
      'print(f"ZIP_OK:{len(names)}")',
    ].join('\n');
    const zipOut = runChecked(pythonExe, ['-c', zipScript, stagingDir, tempZipPath], {
      cwd: root,
      env: isolatedEnv,
      label: '压缩便携运行时 ZIP',
    });
    if (!zipOut.stdout.includes('ZIP_OK:')) {
      throw new Error('便携运行时 ZIP 校验未通过。');
    }
    await fs.rename(tempZipPath, finalZipPath);

    const zipSha256 = await sha256File(finalZipPath);
    const zipStat = await fs.stat(finalZipPath);
    await fs.writeFile(`${finalZipPath}.sha256`, `${zipSha256}  ${zipFileName}\n`, 'utf8');

    const releaseManifestPath = path.join(outDir, `runtime-manifest-${variant}.json`);
    const releaseManifest = {
      ...manifestObj,
      fileName: zipFileName,
      sizeBytes: zipStat.size,
      sha256: zipSha256,
    };
    await fs.writeFile(releaseManifestPath, `${JSON.stringify(releaseManifest, null, 2)}\n`, 'utf8');

    return {
      ok: true,
      variant,
      zipPath: finalZipPath,
      sha256Path: `${finalZipPath}.sha256`,
      releaseManifestPath,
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
  RUNTIME_CONFIG,
  cacheRoot,
  defaultOutDir,
  parseRequirements,
  patchPthContent,
  buildRuntimeManifest,
  getZipFileName,
  parseCliArgs,
  checkBuildEnvironment,
  buildRuntime,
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
  buildRuntime(cli)
    .then((result) => {
      if (cli.checkOnly) {
        const artifactNote = result.verifiedArtifact
          ? `；已校验产物 ${path.basename(result.verifiedArtifact.zipPath)}`
          : '；尚未发现本地已构建 ZIP（只读模式未联网）';
        console.log(
          `便携 ASR 运行时构建脚本自检通过（模式：${result.variant}，依赖数：${result.requirementsCount}${artifactNote}）。`,
        );
      } else {
        const sizeMb = (result.sizeBytes / (1024 * 1024)).toFixed(1);
        console.log(`便携 ASR 运行时构建完成：${result.zipPath}（${sizeMb} MiB，SHA-256: ${result.sha256}）`);
      }
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
