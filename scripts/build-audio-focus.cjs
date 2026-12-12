'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'desktop', 'AudioFocus.cs');
const cache = path.join(root, '.cache');
const directory = path.join(cache, 'audio-focus');
const output = path.join(directory, 'OnKyou.AudioFocus.exe');

function buildAudioFocus() {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('专注模式助手需要在 Windows x64 下构建。');
  }
  const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!fs.existsSync(csc)) throw new Error('未找到 Windows 自带的 .NET Framework 64 位 C# 编译器。');
  for (const dir of [cache, directory]) {
    fs.mkdirSync(dir, { recursive: true });
    if (fs.lstatSync(dir).isSymbolicLink() || fs.realpathSync(dir).toLowerCase() !== dir.toLowerCase()) {
      throw new Error('专注模式助手的构建目录不能是符号链接或目录联接。');
    }
  }
  // 先在项目内独立编译，成功后再替换。编译失败时禁止打包旧版助手。
  const staging = fs.mkdtempSync(path.join(directory, 'build-'));
  const candidate = path.join(staging, path.basename(output));
  try {
    const result = spawnSync(csc, [
      '/nologo', '/utf8output', '/codepage:65001', '/langversion:5',
      '/target:exe', '/platform:x64', '/optimize+', '/out:' + candidate, source,
    ], {
      cwd: root, windowsHide: true, encoding: 'utf8', timeout: 60000,
      env: { ...process.env, TEMP: staging, TMP: staging },
    });
    if (result.error || result.status !== 0) {
      throw new Error('专注模式助手编译失败。' + (result.error?.message || result.stdout + result.stderr));
    }
    const bytes = fs.readFileSync(candidate);
    if (bytes.length < 64 || bytes.toString('ascii', 0, 2) !== 'MZ') throw new Error('专注模式助手不是有效的可执行文件。');
    fs.renameSync(candidate, output);
    return output;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

module.exports = buildAudioFocus;
if (require.main === module) {
  try { console.log('专注模式助手已生成 ' + buildAudioFocus()); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
