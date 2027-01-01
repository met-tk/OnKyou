# 本地实时字幕运行时与模型说明

音境桌面端的本地实时字幕采用外置便携运行时架构（选项 A）：主程序安装包与便携版仅随附轻量的 Python 推理 Sidecar 脚本（`sidecar/onkyou_asr_server.py`）与项目内置 FFmpeg，不包含 Python、CUDA 或模型权重文件。用户在需要使用本地实时字幕时，按需下载或导入便携运行时与语音模型，既保证主程序包体积受控，也避免向操作系统全局 `PATH` 或注册表写入任何内容。

运行时、模型与应用缓存默认放在 `<dataDir>/live-asr/` 下。选择自定义目录后，卸载时保留该目录。电脑收听与已配对手机通过局域网收听都使用电脑端的进度。

## 自动保存和断点续算

「自动保存到音轨旁」默认开启。以 `01.wav` 为例，完成一个识别片段或一批翻译后会更新以下文件。

| 文件 | 内容 |
| --- | --- |
| `01.wav.onkyou.original.srt` | 已识别的原文 |
| `01.wav.onkyou.translated.srt` | 已有译文的句子，保留原时间戳 |
| `01.wav.onkyou.bilingual.srt` | 同一时间戳下原文在上、译文在下，待译句先显示原文 |
| `.01.wav.onkyou.asr.json` | 音频指纹、模型与声道信息、已处理时间段、原文和译文、自动生成文件的校验值 |

没有台词时只记录进度。有译文后才生成译文与双语文件。自动生成的 SRT 可手动选用，不参与默认字幕匹配，以免部分字幕阻止后续补录。应用会保留已有同名文件和手动修改过的字幕。目录只读或关闭自动保存时，应用仍会在自己的缓存中记录进度。

重听时，音境按音频指纹、识别模型、声道策略和预设版本匹配进度。更换电脑时，请连同以点开头的进度文件一起复制。仅凭 SRT 无法区分静音和未处理的时间段。清空应用缓存会保留作品目录中的文件，下次收听仍可从进度文件恢复。

例如，先处理了第 0 至 40 秒和第 70 至 100 秒，再打开整轨补全时，只需补第 40 至 70 秒。为减少断句，模型会在相邻片段接缝处多读取最多 2.5 秒的上下文。已有译文不会重复翻译。

整轨模式只补齐正在收听的音轨。切到「仅领先当前播放 90 秒」后，预读窗口随播放位置前进，跳过的区间会留到之后收听。预读暂歇或停止收听时按空闲设置卸载模型。所有活跃音轨都已转录完成后，空闲语音进程会退出，翻译进程在补译结束后退出。已完整缓存的音轨可以在没有运行时的电脑上直接显示。

## Sidecar 声学与协议设计

推理服务位于 `sidecar/onkyou_asr_server.py`，由桌面端主进程或后台同步守护进程按需拉起，仅绑定本机 `127.0.0.1` 随机端口并校验每次请求的 `Authorization: Bearer <token>`，同时监听 `stdin` EOF 防止父进程异常退出导致孤儿进程长期占用显存。

针对 ASMR / 同人音声的低音量气声、双耳环绕与非标准语速特点，Sidecar 内置以下强制声学规则：

- **禁止向 `anime-whisper` 传入 `initial_prompt`**：上游模型明确说明 `initial_prompt` 会引发严重幻觉与质量退化，Sidecar 内置 `forbidInitialPrompt` 断言，确保调用 `transcribe` 时绝不传递 `initial_prompt` 参数。
- **独立段级解码**：强制 `condition_on_previous_text=False` 与 `word_timestamps=False`，切断长静音或喘息引发的跨窗循环幻觉，并以段级时间戳稳定驱动字幕与桌面歌词。
- **放宽静音检测（Silero VAD）**：默认使用 `threshold=0.28`、`min_silence_duration_ms=800`、`speech_pad_ms=600`，并将 `no_speech_threshold` 调高至 `0.80`、`log_prob_threshold` 设为 `-1.2`，避免轻声耳语被误判为静音过滤。
- **双耳/双声道（Binaural）独立识别合并**：默认声道策略为 `dual-merge`。Sidecar 通过项目内置 `tools/ffmpeg/ffmpeg.exe` 分别以 `pan=mono|c0=c0` 与 `pan=mono|c0=c1` 提取左、右声道 16 kHz `float32` PCM 独立识别，再按时间戳重叠与文本相似度将居中重复台词合并为 `both`、保留左右耳不同并发台词；若原音频为单声道，则自动走单路避免重复计算。
- **后端抽象预留**：核心推理通过 `WhisperBackend` 抽象基类隔离，当前默认实现为 `FasterWhisperBackend`（CTranslate2 4.x），同时预留 `WhisperCppVulkanBackend` 扩展槽位，用于未来对接 `whisper.cpp` + Vulkan 与 `Aratako/anime-whisper-ggml` 以支持非 NVIDIA 显卡硬件加速。

## 便携运行时构建和校验

在项目根目录使用 Windows x64 Node.js 运行构建脚本。所有下载包、pip 缓存与临时目录均严格锁定在项目 `.cache/live-asr-build/` 内，不触碰系统 Python 或全局缓存。

```powershell
# 只读离线自检（不联网，校验配置、依赖清单与已有产物 SHA-256）
node scripts/build-asr-runtime.cjs --check
node scripts/build-asr-runtime.cjs --check --cpu

# 构建 Windows x64 CUDA 12 便携运行时（默认，推荐 NVIDIA 显卡）
node scripts/build-asr-runtime.cjs

# 构建轻量 CPU 便携运行时（跳过 nvidia-cublas-cu12 / nvidia-cudnn-cu12）
node scripts/build-asr-runtime.cjs --cpu

# 使用自定义 PyPI 镜像源加速构建
node scripts/build-asr-runtime.cjs --index-url https://pypi.tuna.tsinghua.edu.cn/simple
```

构建完成后，默认在 `release/live-asr-runtime/` 输出：

- `OnKyou-asr-runtime-win-x64-cu12.zip`（或 `OnKyou-asr-runtime-win-x64-cpu.zip`）
- 对应的 `.sha256` 校验文件
- `runtime-manifest-cuda12.json`（或 `runtime-manifest-cpu.json`）

离线构建时，可预先将嵌入式 Python 压缩包放入 `.cache/live-asr-build/downloads/python-3.11.9-embed-amd64.zip`。脚本会先核对固定 SHA-256 后再解压构建：

| 文件 | 来源 | SHA-256 |
| --- | --- | --- |
| `python-3.11.9-embed-amd64.zip` | [Python 官方发布](https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip) | `009d6bf7e3b2ddca3d784fa09f90fe54336d5b60f0e0f305c37f400bf83cfd3b` |

解压后的便携运行时根目录包含 `python.exe` 与 `manifest.json`（描述架构、变体、Python 版本、包版本及 CUDA DLL 相对路径）。Sidecar 启动时会在进程内局部调用 `os.add_dll_directory` 加载 `Lib/site-packages/nvidia/cublas/bin` 与 `cudnn/bin`，无需安装系统级 CUDA Toolkit 或修改环境变量。

## 模型来源与文件清单

默认优先使用 [Hugging Face](https://huggingface.co) 官方源，可在设置中一键切换至 `hf-mirror.com` 镜像源，亦支持手动导入本地已下载的模型目录。所有模型均采用 CTranslate2 格式供 `faster-whisper` 离线加载（`local_files_only=True`）。

| 模型 ID | Hugging Face 仓库 | 上游基座 | 许可证 | 约计体积 | 推荐显存 | 必需文件清单 | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `anime-whisper-ct2-fp16` | [quantumcookie/anime-whisper-ct2-fp16](https://huggingface.co/quantumcookie/anime-whisper-ct2-fp16) | `litagin/anime-whisper`（基于 `kotoba-whisper-v2.0`） | MIT | 约 1.51 GB | 10 GB 及以上 | `model.bin`, `config.json`, `preprocessor_config.json`, `tokenizer.json`, `vocabulary.json` | 默认主推；强制禁用 `initial_prompt` |
| `anime-whisper-ct2-int8` | [quantumcookie/anime-whisper-ct2-int8](https://huggingface.co/quantumcookie/anime-whisper-ct2-int8) | `litagin/anime-whisper` | MIT | 约 0.76 GB | 6 GB 及以上 / CPU | `model.bin`, `config.json`, `preprocessor_config.json`, `tokenizer.json`, `vocabulary.json` | 低显存与 8 GB 显卡推荐；强制禁用 `initial_prompt` |
| `kotoba-whisper-v2-faster` | [kotoba-tech/kotoba-whisper-v2.0-faster](https://huggingface.co/kotoba-tech/kotoba-whisper-v2.0-faster) | `kotoba-tech/kotoba-whisper-v2.0` | Apache-2.0 | 约 1.51 GB | 8 GB 及以上 | `model.bin`, `config.json`, `preprocessor_config.json`, `tokenizer.json`, `vocabulary.json` | 清晰日语对话备选 |
| `whisper-large-v2` | [Systran/faster-whisper-large-v2](https://huggingface.co/Systran/faster-whisper-large-v2) | `openai/whisper-large-v2` | MIT | 约 3.09 GB | 10 GB 及以上 | `model.bin`, `config.json`, `tokenizer.json`, `vocabulary.txt` | 强噪声与多语种兜底（使用 `vocabulary.txt`，不含 `preprocessor_config.json`） |

说明：`anime-whisper` 与 `kotoba-whisper-v2.0` 基于 128 维梅尔频谱（Whisper v3 架构），本地目录必须包含 `preprocessor_config.json` 与 `vocabulary.json`；`whisper-large-v2` 使用 80 维梅尔频谱默认配置，依赖 `vocabulary.txt`。

## 运行时第三方组件与许可

便携运行时 ZIP 包含以下第三方组件，构建生成的 `manifest.json` 会记录精确版本号：

| 组件 | 用途 | 许可证 | 项目主页 |
| --- | --- | --- | --- |
| CPython 3.11.9 Embeddable | 独立便携 Python 解释器 | PSF-2.0 | [python.org](https://www.python.org/) |
| faster-whisper | Whisper 高速推理与 Silero VAD 封装 | MIT | [github.com/SYSTRAN/faster-whisper](https://github.com/SYSTRAN/faster-whisper) |
| CTranslate2 4.x | C++ / CUDA 量化 Transformer 推理引擎 | MIT | [github.com/OpenNMT/CTranslate2](https://github.com/OpenNMT/CTranslate2) |
| ONNX Runtime | Silero VAD 语音活动检测推理 | MIT | [onnxruntime.ai](https://onnxruntime.ai/) |
| NumPy | 16 kHz `float32` 音频张量处理 | BSD-3-Clause | [numpy.org](https://numpy.org/) |
| NVIDIA cuBLAS / cuDNN (CUDA 12) | Windows x64 GPU 推理动态库（仅 CUDA 变体） | NVIDIA Software License Agreement（可再分发运行时条款） | [developer.nvidia.com](https://developer.nvidia.com/cuda-toolkit) |

若分发包含 NVIDIA CUDA 12 动态库的便携运行时压缩包，须遵守 NVIDIA CUDA Toolkit 与 cuDNN EULA 中的可再分发运行时（Redistributable）条款；无需 GPU 加速时可分发纯开源许可的 `--cpu` 变体。

## 本地两段式翻译运行时与模型

音境支持在实时语音识别基础上启用可选的本地两段式翻译（原文 / 译文 / 双语三态即时切换，并同步驱动桌面歌词与手机悬浮歌词），亦支持对接用户自定义 OpenAI 兼容 API。本地翻译采用外置便携 `llama.cpp`（Windows x64 CUDA 12.4）运行时，存放于 `<dataDir>/live-asr/translate-runtime/`，翻译模型存放于 `<dataDir>/live-asr/translate-models/`，均随卸载清除（自定义目录除外），绝不修改系统 `PATH` 或注册表。

### 翻译运行时构建与校验

构建脚本位于 `scripts/build-translate-runtime.cjs`，从 `ggml-org/llama.cpp` 官方发行版（固定版本 `b13880`）下载 Windows x64 CUDA 12.4 二进制与 `cudart` 运行库，仅保留 `llama-server.exe`、全部必需 `.dll` 及许可证并生成 `manifest.json`。所有下载与临时目录严格锁定在项目 `.cache/live-translate-build/` 内。

```powershell
# 只读离线自检（校验上游 SHA-256 配置与已有产物校验和）
node scripts/build-translate-runtime.cjs --check

# 构建 Windows x64 CUDA 12.4 便携翻译运行时
node scripts/build-translate-runtime.cjs
```

构建产物位于 `release/live-asr-runtime/`：

| 文件 | 来源 / 说明 | SHA-256 |
| --- | --- | --- |
| `llama-b13880-bin-win-cuda-12.4-x64.zip` | [ggml-org/llama.cpp b13880](https://github.com/ggml-org/llama.cpp/releases/tag/b13880)（MIT） | `657ff47fece15f540d82dc7cd4fd351bb186a112566e87fd7976cf2e15195eba` |
| `cudart-llama-bin-win-cuda-12.4-x64.zip` | [ggml-org/llama.cpp b13880](https://github.com/ggml-org/llama.cpp/releases/tag/b13880)（NVIDIA 可再分发 CUDA 运行库） | `8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6` |
| `OnKyou-translate-runtime-win-x64-cu12.zip` | 裁剪后的音境便携翻译运行时（`792,501,815` 字节，约 `755.8 MiB`） | `5606966f2ecdff94763d851b3e032cff0b2deb3fe1aa6e59c981c9d01728f34c` |

### 翻译 GGUF 模型来源与文件清单

默认优先使用 [Hugging Face](https://huggingface.co) 官方源，共用偏好设置中的 `hf-mirror.com` 镜像切换，并支持本地导入单个 `.gguf` 文件或目录。

| 模型 ID | Hugging Face 仓库 | 精确文件名 | 约计体积 | LFS SHA-256 | 适用场景 |
| --- | --- | --- | --- | --- | --- |
| `sakura-7b-qwen2.5-q4km` | [SakuraLLM/Sakura-7B-Qwen2.5-v1.0-GGUF](https://huggingface.co/SakuraLLM/Sakura-7B-Qwen2.5-v1.0-GGUF) | `sakura-7b-qwen2.5-v1.0-iq4xs.gguf` | 约 4053 MiB（`4,250,298,208` B） | `30e82ca13bc1e321f4f7b77459d533d483d46200522dc5c31eef9d2f2a6335d6` | 高配显卡（12 GB 显存及以上），轻小说与同人音声日译中主力 |
| `sakura-1.5b-qwen2.5-q6k` | [shing3232/Sakura-1.5B-Qwen2.5-v1.0-GGUF-IMX](https://huggingface.co/shing3232/Sakura-1.5B-Qwen2.5-v1.0-GGUF-IMX) | `sakura-1.5b-qwen2.5-v1.0-Q5KS.gguf` | 约 1201 MiB（`1,259,173,504` B） | `6722487146c594984e4d222cae0b926c9715ffff712afb5f348b603417c01680` | 8 GB 显存与语音模型共存推荐，低延迟轻量化日译中 |
| `hy-mt-1.5-1.8b-q4km` | [tencent/HY-MT1.5-1.8B-GGUF](https://huggingface.co/tencent/HY-MT1.5-1.8B-GGUF) | `HY-MT1.5-1.8B-Q4_K_M.gguf` | 约 1081 MiB（`1,133,080,512` B） | `4383ac0c3c8e476de98ff979c2a3f069f8c4fb385e7860cf2d28da896cc477c7` | 轻量多语种通用翻译备选 |

