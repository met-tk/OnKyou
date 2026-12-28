# Windows 局域网视频转码工具

音境通过单独的进程调用 [FFmpeg 和 ffprobe](https://ffmpeg.org/download.html)。使用 [Gyan 9.1 Essentials Windows x64 静态构建](https://github.com/GyanD/codexffmpeg/releases/tag/9.1)，内含 libx264 和 AAC 编码器。两份可执行文件共约 211 MiB。无需全局安装 FFmpeg，脚本不会修改 PATH 或注册表。

## 准备和校验

在项目根目录用 Windows x64 Node.js 运行以下命令。打包时会自动完成第一步。开发环境如需测试电脑端转码，可先手动执行。

```powershell
node scripts/setup-ffmpeg.cjs
node scripts/setup-ffmpeg.cjs --check
.\tools\ffmpeg\ffmpeg.exe -hide_banner -version
.\tools\ffmpeg\ffprobe.exe -hide_banner -version
node scripts/package.cjs --check
```

工具位于 `tools/ffmpeg/`，ZIP 缓存位于 `.cache/ffmpeg/`。离线构建可预先把[固定版本 ZIP](https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip) 放到 `.cache/ffmpeg/ffmpeg-9.1-essentials_build.zip`。脚本核对 SHA-256 后调用 Windows 自带的 tar.exe，仅提取两个程序、许可和构建记录。已准备好的工具会先校验再复用。校验失败时检查来源，移走报错指向的文件再重试。`--check` 只读，不会联网。

| 文件 | SHA-256 |
| --- | --- |
| ffmpeg-9.1-essentials_build.zip | `b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd` |
| ffmpeg.exe | `ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07` |
| ffprobe.exe | `df0199f606faa88e9ad192732a7c3987acfb647663534c297772e17730611a08` |

便携版和安装版将程序放在 `resources/app/tools/ffmpeg/`。只复制指定文件并校验目标文件，开发目录中的其他文件不会进入发行包。升级工具时需同时核对上游发布摘要、脚本中的文件摘要、编解码器、来源和许可证，并确认 Windows 更新包仍小于 512 MiB。

## 许可和源码

此构建使用 [GNU GPL v3](https://www.gnu.org/licenses/gpl-3.0.html)，发布方文件未经修改。完整许可见 `licenses/FFmpeg-GPL-3.0.txt`。上游构建记录保存在 `licenses/FFmpeg-build.txt`，末尾列有外部库的具体版本。运行 `ffmpeg.exe -buildconf` 可查看配置参数。

- [FFmpeg 源码快照](https://github.com/FFmpeg/FFmpeg/archive/74e4393595cf2b5857f0da925c4e0dd74ea306e5.tar.gz) 与 [Gyan 标明的提交](https://github.com/FFmpeg/FFmpeg/commit/74e4393595cf2b5857f0da925c4e0dd74ea306e5) 对应。
- [外部库清单](https://www.gyan.dev/ffmpeg/builds/#libraries) 中的 x264 使用 [VideoLAN 源码](https://code.videolan.org/videolan/x264)，本次版本为 0.165.3223。AAC 编码使用 FFmpeg 内置实现。
- 分发者须按 [GPLv3 第 6 节](https://www.gnu.org/licenses/gpl-3.0.html#section6) 提供完整对应源码及必要的构建材料，并在下载二进制文件的位置说明获取方式。FFmpeg 主仓库的源码快照不含单独维护的外部库。

## 外部组件源码索引

下表按原始构建记录末尾的版本清单排列。带 Git 提交号的条目指向对应快照，其余条目采用同版本上游或 [MSYS2 源码包](https://repo.msys2.org/mingw/sources/)。x264 编码输出中的版本标识为 `core 165 r3223 0480cb0`。

| 组件与源码入口 | 发布方版本 |
| --- | --- |
| [amf-headers](https://repo.msys2.org/mingw/sources/mingw-w64-amf-headers-1.5.3-1.src.tar.zst) | `1.5.3-1` |
| [aom](https://aomedia.googlesource.com/aom/+/e0425ecc02018ed18a942d46aa08be4972726d2d) | `v3.15.3-196-ge0425ecc02` |
| [avisynth+](https://github.com/AviSynth/AviSynthPlus/archive/b5ec8855269abc00cb67aa38f73b9f070453bc77.tar.gz) | `v3.7.6-82-gb5ec8855` |
| [cairo](https://gitlab.freedesktop.org/cairo/cairo/-/archive/07adef44b00a9765e9bdb92c4e6f3772debc83c2/cairo-07adef44b00a9765e9bdb92c4e6f3772debc83c2.tar.gz) | `1.18.6-9-g07adef44b` |
| [curl](https://github.com/curl/curl/archive/9637d6b8444ce4fdd8d58eb2cf7ec9a5770a82ac.tar.gz) | `curl-8_23_0-379-g9637d6b844` |
| [ffnvcodec](https://github.com/FFmpeg/nv-codec-headers/archive/f2053071ea93137255b6dcf42e9b4c9e0965a44e.tar.gz) | `n13.1.15.0-4-gf205307` |
| [freetype](https://github.com/freetype/freetype/archive/dbb00e529e69a2be629a9ef98498e4f9b188aab1.tar.gz) | `VER-2-15-0-30-gdbb00e52` |
| [fribidi](https://github.com/fribidi/fribidi/archive/15393e4937aa95bcf865d92143735746aeb654fa.tar.gz) | `v1.0.18` |
| [game-music-emu](https://github.com/libgme/game-music-emu/archive/8238afd9503a59ffcec0e2685584d5ce819ad7c6.tar.gz) | `0.6.3-250-g8238afd` |
| [gsm](https://repo.msys2.org/mingw/sources/mingw-w64-gsm-1.0.24-1.src.tar.zst) | `1.0.24-1` |
| [harfbuzz](https://github.com/harfbuzz/harfbuzz/archive/7621b1cf8e127ad8fde0c0014d92e55687506f2f.tar.gz) | `15.1.0-143-g7621b1cf` |
| [lame](https://repo.msys2.org/mingw/sources/mingw-w64-lame-4.0-1.src.tar.zst) | `4.0-1` |
| [libass](https://github.com/libass/libass/archive/21b5a54fceff49c126c201d4b51c6445287a5072.tar.gz) | `0.17.5-25-g21b5a54` |
| [libssh](https://repo.msys2.org/mingw/sources/mingw-w64-libssh-0.12.2-1.src.tar.zst) | `0.12.2-1` |
| [libvo-amrwbenc](https://github.com/mstorsjo/vo-amrwbenc/archive/884dd247dbeb6b2bd2cd3291c4872de95700291f.tar.gz) | `v0.1.3-7-g884dd24` |
| [libvpl](https://github.com/intel/libvpl/archive/412c5cffe3022d5ebb8a955c3b30afe7bd2e3929.tar.gz) | `v2.17.0-2-g412c5cf` |
| [libwebp](https://github.com/webmproject/libwebp/archive/7c382bd1c50c292af29409c9300835ba2084bc3a.tar.gz) | `v1.6.0-398-g7c382bd` |
| [openal-soft](https://github.com/kcat/openal-soft/archive/255a0e278578bb369cf1a095c7c9657bf449a80e.tar.gz) | `255a0e2785` |
| [opencore-amr](https://repo.msys2.org/mingw/sources/mingw-w64-opencore-amr-0.1.6-1.src.tar.zst) | `0.1.6-1` |
| [openjpeg2](https://repo.msys2.org/mingw/sources/mingw-w64-openjpeg2-2.5.4-2.src.tar.zst) | `2.5.4-2` |
| [openmpt](https://github.com/OpenMPT/openmpt/archive/8ec17a9c2084ac43720fec0f5c973cb7a9ab3b53.tar.gz) | `libopenmpt-0.2.6774-beta20-11233-g8ec17a9c` |
| [opus](https://github.com/xiph/opus/archive/0145a6248c2171bb6c4e03fb54fe016b5123e37e.tar.gz) | `v1.6.1-101-g0145a624` |
| [rubberband](https://github.com/breakfastquay/rubberband/archive/e4296ac80b1170018a110bc326fd0d45a0eb27d6.tar.gz) | `v4.0.0-2-ge4296ac` |
| [SDL](https://github.com/libsdl-org/SDL/archive/fda4ece2775c80faf42e548c1631b4dd91b74469.tar.gz) | `release-3.4.0-1837-gfda4ece27` |
| [speex](https://github.com/xiph/speex/archive/09b569d1b437e5edccf3406a38714ad795e46d38.tar.gz) | `Speex-1.2.1-58-g09b569d` |
| [srt](https://github.com/Haivision/srt/archive/80e0bc48adb8dbc0d4d4635a65a08f31ebd20022.tar.gz) | `v1.5.7-25-g80e0bc4` |
| [theora](https://github.com/xiph/theora/archive/28fd5ec77f0ad0e07a371cef1047828116f6bd8a.tar.gz) | `v1.2.0alpha1-224-g28fd5ec` |
| [vaapi](https://github.com/intel/libva/archive/f052e984e0c8bf10784198cc311b23c567b1367f.tar.gz) | `2.11.0.pre1-281-gf052e984` |
| [vapoursynth](https://github.com/vapoursynth/vapoursynth/archive/dfe97e09ee0dd76ba495635dbd776361ed66c273.tar.gz) | `R82-2-gdfe97e09` |
| [vidstab](https://github.com/georgmartius/vid.stab/archive/e2445c4081658318223762a696eb1c645c2d7168.tar.gz) | `v1.1.0-291-ge2445c4` |
| [vmaf](https://github.com/Netflix/vmaf/archive/a6ed0f18285cab504b779bbccb0bbaddc3bf44c2.tar.gz) | `v3.2.1-71-ga6ed0f1` |
| [vorbis](https://github.com/xiph/vorbis/archive/1b75110b5a2754ba1931d82dd83cb822b266a21d.tar.gz) | `v1.3.7-37-g1b75110b` |
| [vpx](https://github.com/webmproject/libvpx/archive/e019cffb8afbe2a4bd4b8af31f8bb6f7985f0e93.tar.gz) | `v1.17.0-100-ge019cffb8` |
| [x264](https://github.com/mirror/x264/archive/0480cb05fa188d37ae87e8f4fd8f1aea3711f7ee.tar.gz) | `0.165.3223` |
| [x265](https://github.com/Multicorewareinc/x265/archive/0aa4121746654e88564d0dfa16143f60ad6eabff.tar.gz) | `4.3-107-g0aa41217` |
| [xvidcore](https://repo.msys2.org/mingw/sources/mingw-w64-xvidcore-1.3.7-5.src.tar.zst) | `1.3.7-5` |
| [zeromq](https://repo.msys2.org/mingw/sources/mingw-w64-zeromq-4.3.5-5.src.tar.zst) | `4.3.5-5` |
| [zimg](https://github.com/sekrit-twc/zimg/archive/67e0603271c080e22c8429856dd4a8a56587e61e.tar.gz) | `release-3.0.6-253-g67e0603` |

上游配置还列出 [bzip2](https://sourceware.org/bzip2/)、[GMP](https://gmplib.org/)、[GnuTLS](https://www.gnutls.org/download.html)、[libiconv](https://www.gnu.org/software/libiconv/)、[Fontconfig](https://gitlab.freedesktop.org/fontconfig/fontconfig)、[libxml2](https://gitlab.gnome.org/GNOME/libxml2)、[XZ / liblzma](https://tukaani.org/xz/) 和 [zlib](https://zlib.net/)。发布方未在该记录中注明这些库的精确版本，也未随 ZIP 提供完整构建脚本。需要进一步核对时可按[构建维护者的说明](https://github.com/GyanD/codexffmpeg/issues/260#issuecomment-7057531903)索取材料。
