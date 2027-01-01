#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
音境 OnKyou 本地实时字幕推理 Sidecar 服务。

职责边界：
- 仅绑定本机 127.0.0.1，所有 HTTP 接口强制校验 Authorization: Bearer <token>。
- 通过项目内置 tools/ffmpeg/ffmpeg.exe 管道解码任意音频格式与精确切片，输出 16kHz float32 PCM。
- 针对 ASMR / 同人音声场景实施强制声学规则：
  1) anime-whisper 严禁传递 initial_prompt（内置 forbidInitialPrompt 断言保护）；
  2) 强制 condition_on_previous_text=False 与 word_timestamps=False（仅段级时间戳）；
  3) 默认放宽 Silero VAD（threshold=0.28, min_silence_duration_ms=800, speech_pad_ms=600），
     调高 no_speech_threshold=0.80，log_prob_threshold=-1.2；
  4) 双声道默认 dual-merge 分别提取左/右声道识别并按时间重叠与文本相似度去重合并，
     单声道音频自动走单路避免重复计算。
- 通过后台守护线程监听 sys.stdin EOF，父进程断开或异常退出时自动释放显存并安全结束。
- 通过 WhisperBackend 抽象基类隔离推理引擎，为未来 whisper.cpp + Vulkan + GGML 预留扩展槽位。
"""

from __future__ import annotations

import abc
import argparse
import array
from collections import OrderedDict
import ctypes
from dataclasses import dataclass
import difflib
import gc
import hmac
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
import re
import select
import site
import subprocess
import sys
import threading
import time
import unicodedata
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

# 禁止在项目或只读安装目录下生成 __pycache__
sys.dont_write_bytecode = True


# Windows 控制台默认代码页可能为 GBK，强制统一为 UTF-8 避免日语/中文输出异常
if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
if hasattr(sys.stderr, "reconfigure"):
    try:
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass


SAMPLE_RATE = 16000
MAX_REQUEST_BODY_BYTES = 1024 * 1024
PROBE_CACHE_MAX_ITEMS = 64

# 默认 ASMR / 同人音声声学参数
DEFAULT_CHANNEL_MODE = "dual-merge"
VALID_CHANNEL_MODES = ("dual-merge", "mono", "left", "right")
DEFAULT_VAD_THRESHOLD = 0.28
DEFAULT_VAD_MIN_SILENCE_MS = 800
DEFAULT_VAD_SPEECH_PAD_MS = 600
DEFAULT_NO_SPEECH_THRESHOLD = 0.80
DEFAULT_LOG_PROB_THRESHOLD = -1.2
DEFAULT_BEAM_SIZE = 5

# 保存 os.add_dll_directory 返回的句柄，防止被垃圾回收后目录失效
_DLL_DIR_HANDLES: List[Any] = []
_DLL_BOOTSTRAPPED = False
_DLL_BOOTSTRAP_LOCK = threading.Lock()


def log_stderr(message: str) -> None:
    """仅向 stderr 输出诊断日志，确保 stdout 协议流纯净。"""
    try:
        sys.stderr.write(f"[onkyou-asr] {message}\n")
        sys.stderr.flush()
    except Exception:
        pass


def bootstrap_portable_cuda_dlls() -> List[str]:
    """
    为 Windows 嵌入式便携 Python 运行时按进程局部注册 NVIDIA cuBLAS / cuDNN DLL 目录。
    不修改操作系统全局 PATH 或注册表。
    """
    global _DLL_BOOTSTRAPPED
    with _DLL_BOOTSTRAP_LOCK:
        if _DLL_BOOTSTRAPPED:
            return []
        _DLL_BOOTSTRAPPED = True
        if os.name != "nt":
            return []

        candidate_roots: List[str] = []
        exe_dir = os.path.dirname(os.path.abspath(sys.executable))
        for base in [
            exe_dir,
            os.path.join(exe_dir, "Lib", "site-packages"),
            os.path.join(sys.prefix, "Lib", "site-packages"),
        ]:
            if base and base not in candidate_roots:
                candidate_roots.append(base)
        try:
            for sp in site.getsitepackages():
                if sp and sp not in candidate_roots:
                    candidate_roots.append(sp)
        except Exception:
            pass

        subpaths = (
            os.path.join("nvidia", "cublas", "bin"),
            os.path.join("nvidia", "cublas", "lib"),
            os.path.join("nvidia", "cudnn", "bin"),
            os.path.join("nvidia", "cudnn", "lib"),
            os.path.join("nvidia", "cuda_runtime", "bin"),
            os.path.join("nvidia", "cuda_runtime", "lib"),
            os.path.join("ctranslate2"),
        )

        added: List[str] = []
        seen = set()
        current_path = os.environ.get("PATH", "")
        path_parts = [p for p in current_path.split(os.pathsep) if p]
        lower_path_parts = {p.lower() for p in path_parts}

        for root in candidate_roots:
            for rel in subpaths:
                full = os.path.abspath(os.path.join(root, rel))
                key = full.lower()
                if key in seen or not os.path.isdir(full):
                    continue
                seen.add(key)
                if hasattr(os, "add_dll_directory"):
                    try:
                        _DLL_DIR_HANDLES.append(os.add_dll_directory(full))
                    except OSError as exc:
                        log_stderr(f"注册 DLL 目录失败（已忽略）: {full} ({exc})")
                if key not in lower_path_parts:
                    path_parts.insert(0, full)
                    lower_path_parts.add(key)
                added.append(full)

        if added:
            os.environ["PATH"] = os.pathsep.join(path_parts)
            log_stderr(f"已注入便携 CUDA/推理 DLL 目录 {len(added)} 项")
        return added


class SidecarError(Exception):
    """带明确协议错误码和 HTTP 状态码的业务异常。"""

    def __init__(self, code: str, message: str, status: int = HTTPStatus.BAD_REQUEST):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = int(status)


class CudaOomError(SidecarError):
    """显存不足异常，供上层自动降级 INT8。"""

    def __init__(self, message: str):
        super().__init__("CUDA_OOM", message, HTTPStatus.SERVICE_UNAVAILABLE)


class ForbiddenParameterError(SidecarError):
    """触犯声学规则禁令（例如向 anime-whisper 传入 initial_prompt）。"""

    def __init__(self, message: str):
        super().__init__("FORBIDDEN_INITIAL_PROMPT", message, HTTPStatus.BAD_REQUEST)


class CancelledError(Exception):
    """协作取消中断信号。"""


def is_cuda_oom_error(exc: BaseException) -> bool:
    """识别 CTranslate2 / CUDA / cuBLAS / cuDNN 显存不足异常。"""
    text = f"{type(exc).__name__}: {exc}".lower()
    patterns = (
        "out of memory",
        "cuda failed with error out of memory",
        "cudaerrormemoryallocation",
        "cublas_status_alloc_failed",
        "cudnn_status_alloc_failed",
        "insufficient memory",
        "failed to allocate",
        "cuda allocation",
        "memory allocation failed",
    )
    return any(p in text for p in patterns)


def clamp_float(value: Any, default: float, min_val: float, max_val: float) -> float:
    if value is None:
        return default
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(num):
        return default
    return max(min_val, min(max_val, num))


def clamp_int(value: Any, default: int, min_val: int, max_val: int) -> int:
    if value is None:
        return default
    try:
        num = int(round(float(value)))
    except (TypeError, ValueError):
        return default
    return max(min_val, min(max_val, num))


def is_initial_prompt_forbidden(
    model_id: Optional[str] = None,
    model_dir: Optional[str] = None,
    forbid_initial_prompt: Optional[bool] = None,
) -> bool:
    """
    判断当前模型是否严禁传入 initial_prompt。
    对 anime-whisper 系列模型强制返回 True，不受外部参数覆写。
    """
    if forbid_initial_prompt is True:
        return True
    candidates = [
        (model_id or "").strip().lower(),
        os.path.basename(os.path.normpath(model_dir)).lower() if model_dir else "",
        (model_dir or "").strip().lower(),
    ]
    for text in candidates:
        if "anime-whisper" in text or "anime_whisper" in text:
            return True
    return False


def is_timestamp_free_model(
    model_id: Optional[str] = None,
    model_dir: Optional[str] = None,
) -> bool:
    """
    判断模型是否为无时间戳微调模型（如 litagin/anime-whisper）。
    此类模型直接输出 Whisper 内部时间戳会坍缩为 0.00~0.06s，需先经 Silero VAD 切分独立语段，
    再以 without_timestamps=True 逐段推理并回填精确 VAD 起止时间。
    """
    candidates = [
        (model_id or "").strip().lower(),
        os.path.basename(os.path.normpath(model_dir)).lower() if model_dir else "",
        (model_dir or "").strip().lower(),
    ]
    return any("anime-whisper" in text or "anime_whisper" in text for text in candidates)


def infer_default_language(
    requested_language: Optional[str],
    model_id: Optional[str],
    model_dir: Optional[str],
) -> Optional[str]:
    """
    若请求明确指定非 auto 语言则直接使用；
    未指定时，对日语专精模型（anime-whisper / kotoba-whisper）默认使用 ja，其余交由模型自动检测。
    """
    if isinstance(requested_language, str):
        cleaned = requested_language.strip().lower()
        if cleaned and cleaned != "auto":
            return cleaned
    probe = f"{model_id or ''} {model_dir or ''}".lower()
    if any(tag in probe for tag in ("anime-whisper", "anime_whisper", "kotoba-whisper", "kotoba_whisper")):
        return "ja"
    return None


@dataclass
class TranscribeOptions:
    vad_threshold: float = DEFAULT_VAD_THRESHOLD
    vad_min_silence_ms: int = DEFAULT_VAD_MIN_SILENCE_MS
    vad_speech_pad_ms: int = DEFAULT_VAD_SPEECH_PAD_MS
    no_speech_threshold: float = DEFAULT_NO_SPEECH_THRESHOLD
    log_prob_threshold: float = DEFAULT_LOG_PROB_THRESHOLD
    language: Optional[str] = None
    beam_size: int = DEFAULT_BEAM_SIZE
    initial_prompt: Optional[str] = None
    forbid_initial_prompt: Optional[bool] = None
    # 供模拟测试与扩展使用的上下文元信息（绝不直接透传给 Whisper）
    channel_label: str = "mono"
    audio_path: str = ""
    start_sec: float = 0.0
    duration_sec: Optional[float] = None
    mock_delay_ms: int = 0


@dataclass
class RawSegment:
    start: float
    end: float
    text: str
    avg_logprob: float = -0.3
    no_speech_prob: float = 0.05


@dataclass
class OutputSegment:
    start_ms: int
    end_ms: int
    text: str
    channel: str
    avg_logprob: float
    no_speech_prob: float

    def to_dict(self) -> Dict[str, Any]:
        return {
            "startMs": int(self.start_ms),
            "endMs": int(self.end_ms),
            "text": self.text,
            "channel": self.channel,
            "avgLogprob": round(float(self.avg_logprob), 4),
            "noSpeechProb": round(float(self.no_speech_prob), 4),
        }


def assert_transcribe_kwargs_safe(
    kwargs: Dict[str, Any],
    *,
    model_id: Optional[str] = None,
    model_dir: Optional[str] = None,
    forbid_initial_prompt: Optional[bool] = None,
) -> None:
    """
    强制声学与防幻觉保护断言：
    1) anime-whisper 或 forbidInitialPrompt=True 时，kwargs 中绝不能出现 initial_prompt 键；
    2) condition_on_previous_text 必须严格为 False；
    3) word_timestamps 必须严格为 False（段级时间戳）。
    """
    forbidden = is_initial_prompt_forbidden(model_id, model_dir, forbid_initial_prompt)
    if forbidden and "initial_prompt" in kwargs:
        raise ForbiddenParameterError(
            "安全断言触发：anime-whisper 严禁在 transcribe 参数中传递 initial_prompt。"
        )
    if kwargs.get("condition_on_previous_text") is not False:
        raise AssertionError("condition_on_previous_text 必须强制为 False")
    if kwargs.get("word_timestamps") is not False:
        raise AssertionError("word_timestamps 必须强制为 False")


def build_transcribe_kwargs(
    options: TranscribeOptions,
    *,
    model_id: Optional[str] = None,
    model_dir: Optional[str] = None,
) -> Dict[str, Any]:
    """构建符合 ASMR/同人音声声学规则的 faster-whisper transcribe 参数字典。"""
    forbidden = is_initial_prompt_forbidden(model_id, model_dir, options.forbid_initial_prompt)
    if forbidden and options.initial_prompt is not None:
        raise ForbiddenParameterError(
            "当前模型禁止传入 initial_prompt（anime-whisper 传入 initial_prompt 会导致严重幻觉与质量退化）。"
        )

    lang = infer_default_language(options.language, model_id, model_dir)
    kwargs: Dict[str, Any] = {
        "beam_size": clamp_int(options.beam_size, DEFAULT_BEAM_SIZE, 1, 8),
        "condition_on_previous_text": False,
        "word_timestamps": False,
        "vad_filter": True,
        "vad_parameters": {
            "threshold": clamp_float(options.vad_threshold, DEFAULT_VAD_THRESHOLD, 0.05, 0.95),
            "min_silence_duration_ms": clamp_int(
                options.vad_min_silence_ms, DEFAULT_VAD_MIN_SILENCE_MS, 50, 10000
            ),
            "speech_pad_ms": clamp_int(
                options.vad_speech_pad_ms, DEFAULT_VAD_SPEECH_PAD_MS, 0, 3000
            ),
        },
        "no_speech_threshold": clamp_float(
            options.no_speech_threshold, DEFAULT_NO_SPEECH_THRESHOLD, 0.05, 0.99
        ),
        "log_prob_threshold": clamp_float(
            options.log_prob_threshold, DEFAULT_LOG_PROB_THRESHOLD, -5.0, 0.0
        ),
        "repetition_penalty": 1.0,
        "no_repeat_ngram_size": 0,
    }
    if lang:
        kwargs["language"] = lang

    # 仅在明确允许且调用方非空传入时才附带 initial_prompt；严禁对 anime-whisper 写入该键
    if (not forbidden) and options.initial_prompt is not None:
        cleaned_prompt = str(options.initial_prompt).strip()
        if cleaned_prompt:
            kwargs["initial_prompt"] = cleaned_prompt

    assert_transcribe_kwargs_safe(
        kwargs,
        model_id=model_id,
        model_dir=model_dir,
        forbid_initial_prompt=forbidden,
    )
    return kwargs


# -----------------------------
# 双声道（Binaural）文本归一化与去重合并
# -----------------------------

_STRIP_PUNCT_RE = re.compile(
    r"[\s\u3000、。，．・,.\-!?！？…‥ー～~「」『』（）()\[\]【】<>《》\"'`‘’“”:;：；/\\|_]+"
)


def normalize_text_for_compare(text: str) -> str:
    """归一化台词文本以便跨声道相似度比对（兼容日语/中文/英文与全角符号）。"""
    if not text:
        return ""
    norm = unicodedata.normalize("NFKC", text).strip().lower()
    norm = _STRIP_PUNCT_RE.sub("", norm)
    return norm


def text_similarity(text_a: str, text_b: str) -> float:
    """计算两段台词的综合相似度（0.0 ~ 1.0）。"""
    norm_a = normalize_text_for_compare(text_a)
    norm_b = normalize_text_for_compare(text_b)
    if not norm_a or not norm_b:
        return 0.0
    if norm_a == norm_b:
        return 1.0
    short_s, long_s = (norm_a, norm_b) if len(norm_a) <= len(norm_b) else (norm_b, norm_a)
    seq_ratio = difflib.SequenceMatcher(None, norm_a, norm_b).ratio()
    if len(short_s) >= 3 and short_s in long_s:
        contain_ratio = min(0.95, 0.78 + 0.22 * (len(short_s) / max(1, len(long_s))))
        return max(seq_ratio, contain_ratio)
    return seq_ratio


def _segment_confidence(seg: OutputSegment) -> float:
    """综合对数概率与无语音概率评估识别置信度，越高越可信。"""
    return float(seg.avg_logprob) - 0.5 * float(seg.no_speech_prob)


def _should_merge_binaural_pair(left: OutputSegment, right: OutputSegment) -> Tuple[bool, float]:
    """
    判断左右声道的两条识别片段是否属于同一句居中人声（需要去重合并）。
    若同时间段左右耳台词内容不同（典型双耳左右声道分轨），返回 False 以双轨保留。
    """
    overlap_ms = max(0, min(left.end_ms, right.end_ms) - max(left.start_ms, right.start_ms))
    min_dur = max(1, min(left.end_ms - left.start_ms, right.end_ms - right.start_ms))
    union_dur = max(1, max(left.end_ms, right.end_ms) - min(left.start_ms, right.start_ms))
    overlap_ratio = overlap_ms / min_dur
    iou = overlap_ms / union_dur
    gap_ms = max(left.start_ms, right.start_ms) - min(left.end_ms, right.end_ms)

    # 时间相距过远直接不合并
    if gap_ms > 400:
        return False, 0.0

    sim = text_similarity(left.text, right.text)
    if sim <= 0.0:
        return False, 0.0

    # 完全相同的归一化文本，只要重叠或间隙 <= 400ms 即视为双耳重复
    if sim >= 0.99 and (overlap_ms > 0 or gap_ms <= 400):
        return True, sim + iou

    # 高度相似且时间显著重叠
    if sim >= 0.72 and (overlap_ratio >= 0.35 or overlap_ms >= 300):
        return True, sim + iou

    # 极高相似度且仅有微小偏移（<= 250ms）
    if sim >= 0.85 and gap_ms <= 250:
        return True, sim + iou

    return False, 0.0


def merge_binaural_segments(
    left_segments: Sequence[OutputSegment],
    right_segments: Sequence[OutputSegment],
) -> List[OutputSegment]:
    """
    将左声道与右声道分别识别出的片段按时间重叠与文本相似度去重合并：
    - 命中居中重复句：合并为 channel='both'，优先选取更高置信度文本；
    - 左右耳独立台词或并发不同语句：保留各自 channel='left' / 'right'；
    - 输出按 (startMs, endMs, channelOrder, text) 稳定排序。
    """
    clean_left = [
        OutputSegment(
            start_ms=max(0, int(s.start_ms)),
            end_ms=max(max(0, int(s.start_ms)) + 1, int(s.end_ms)),
            text=s.text.strip(),
            channel="left",
            avg_logprob=float(s.avg_logprob),
            no_speech_prob=float(s.no_speech_prob),
        )
        for s in left_segments
        if s.text and s.text.strip()
    ]
    clean_right = [
        OutputSegment(
            start_ms=max(0, int(s.start_ms)),
            end_ms=max(max(0, int(s.start_ms)) + 1, int(s.end_ms)),
            text=s.text.strip(),
            channel="right",
            avg_logprob=float(s.avg_logprob),
            no_speech_prob=float(s.no_speech_prob),
        )
        for s in right_segments
        if s.text and s.text.strip()
    ]

    # 贪心最优配对：先计算所有可合并候选对，按综合得分降序做一对一匹配
    candidates: List[Tuple[float, int, int]] = []
    for li, lseg in enumerate(clean_left):
        for ri, rseg in enumerate(clean_right):
            matched, score = _should_merge_binaural_pair(lseg, rseg)
            if matched:
                candidates.append((score, li, ri))
    candidates.sort(key=lambda item: item[0], reverse=True)

    used_left = set()
    used_right = set()
    merged: List[OutputSegment] = []

    for _, li, ri in candidates:
        if li in used_left or ri in used_right:
            continue
        used_left.add(li)
        used_right.add(ri)
        lseg = clean_left[li]
        rseg = clean_right[ri]
        l_score = _segment_confidence(lseg)
        r_score = _segment_confidence(rseg)

        # 置信度接近时优先选包含更完整台词的一侧，否则选高置信度一侧
        if abs(l_score - r_score) <= 0.12:
            norm_l = normalize_text_for_compare(lseg.text)
            norm_r = normalize_text_for_compare(rseg.text)
            if norm_l in norm_r and len(norm_r) > len(norm_l):
                winner = rseg
            elif norm_r in norm_l and len(norm_l) > len(norm_r):
                winner = lseg
            else:
                winner = lseg if l_score >= r_score else rseg
        else:
            winner = lseg if l_score >= r_score else rseg

        overlap_ms = max(0, min(lseg.end_ms, rseg.end_ms) - max(lseg.start_ms, rseg.start_ms))
        union_dur = max(1, max(lseg.end_ms, rseg.end_ms) - min(lseg.start_ms, rseg.start_ms))
        iou = overlap_ms / union_dur
        if iou >= 0.40:
            start_ms = min(lseg.start_ms, rseg.start_ms)
            end_ms = max(lseg.end_ms, rseg.end_ms)
        else:
            start_ms = winner.start_ms
            end_ms = winner.end_ms

        merged.append(
            OutputSegment(
                start_ms=start_ms,
                end_ms=max(start_ms + 1, end_ms),
                text=winner.text,
                channel="both",
                avg_logprob=max(lseg.avg_logprob, rseg.avg_logprob),
                no_speech_prob=min(lseg.no_speech_prob, rseg.no_speech_prob),
            )
        )

    for li, lseg in enumerate(clean_left):
        if li not in used_left:
            merged.append(lseg)
    for ri, rseg in enumerate(clean_right):
        if ri not in used_right:
            merged.append(rseg)

    channel_order = {"both": 0, "mono": 1, "left": 2, "right": 3}
    merged.sort(key=lambda s: (s.start_ms, s.end_ms, channel_order.get(s.channel, 9), s.text))
    return merged


# -----------------------------
# FFmpeg / FFprobe 管道探测与解码
# -----------------------------

def _win_creation_flags() -> int:
    if os.name == "nt":
        return getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    return 0


def _run_cancellable_process(
    cmd: Sequence[str],
    cancel_event: Optional[threading.Event],
    *,
    timeout_sec: float = 120.0,
) -> Tuple[int, bytes, bytes]:
    """
    执行外部命令（ffmpeg / ffprobe）并在等待期间轮询 cancel_event。
    一旦触发取消信号，立即强杀子进程并抛出 CancelledError。
    """
    if cancel_event is not None and cancel_event.is_set():
        raise CancelledError("任务在启动解码前已取消")

    proc = subprocess.Popen(
        list(cmd),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        shell=False,
        creationflags=_win_creation_flags(),
    )
    stdout_chunks: List[bytes] = []
    stderr_chunks: List[bytes] = []

    def _drain(stream, bucket: List[bytes]) -> None:
        try:
            while True:
                data = stream.read(65536)
                if not data:
                    break
                bucket.append(data)
        except Exception:
            pass
        finally:
            try:
                stream.close()
            except Exception:
                pass

    t_out = threading.Thread(target=_drain, args=(proc.stdout, stdout_chunks), daemon=True)
    t_err = threading.Thread(target=_drain, args=(proc.stderr, stderr_chunks), daemon=True)
    t_out.start()
    t_err.start()

    deadline = time.monotonic() + timeout_sec
    try:
        while proc.poll() is None:
            if cancel_event is not None and cancel_event.is_set():
                try:
                    proc.kill()
                except Exception:
                    pass
                proc.wait(timeout=5)
                raise CancelledError("解码子进程已响应取消中断")
            if time.monotonic() > deadline:
                try:
                    proc.kill()
                except Exception:
                    pass
                proc.wait(timeout=5)
                raise SidecarError(
                    "FFMPEG_TIMEOUT",
                    f"音频解码超时（>{int(timeout_sec)}s）",
                    HTTPStatus.GATEWAY_TIMEOUT,
                )
            time.sleep(0.025)
    finally:
        t_out.join(timeout=2.0)
        t_err.join(timeout=2.0)

    return proc.returncode or 0, b"".join(stdout_chunks), b"".join(stderr_chunks)


@dataclass
class AudioProbeInfo:
    channels: int
    duration_ms: int


class AudioProbeCache:
    """按 (路径, mtime, 文件大小) 缓存音频声道数与总时长，避免整轨预转录重复调用 ffprobe。"""

    def __init__(self, max_items: int = PROBE_CACHE_MAX_ITEMS):
        self._max_items = max_items
        self._lock = threading.Lock()
        self._store: "OrderedDict[Tuple[str, int, int], AudioProbeInfo]" = OrderedDict()

    def get(self, key: Tuple[str, int, int]) -> Optional[AudioProbeInfo]:
        with self._lock:
            val = self._store.get(key)
            if val is not None:
                self._store.move_to_end(key)
            return val

    def set(self, key: Tuple[str, int, int], info: AudioProbeInfo) -> None:
        with self._lock:
            self._store[key] = info
            self._store.move_to_end(key)
            while len(self._store) > self._max_items:
                self._store.popitem(last=False)


_PROBE_CACHE = AudioProbeCache()
_DURATION_RE = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")
_AUDIO_STREAM_RE = re.compile(r"Stream\s+#\d+:\d+.*?Audio:([^\r\n]+)")


def probe_audio_info(
    ffmpeg_path: str,
    audio_path: str,
    cancel_event: Optional[threading.Event] = None,
) -> AudioProbeInfo:
    """探测音频声道数与总时长（毫秒），优先使用同目录 ffprobe，缺失时回退至 ffmpeg stderr 解析。"""
    if not audio_path or not os.path.isfile(audio_path):
        raise SidecarError("AUDIO_NOT_FOUND", f"音频文件不存在：{audio_path}", HTTPStatus.NOT_FOUND)

    st = os.stat(audio_path)
    cache_key = (os.path.abspath(audio_path), getattr(st, "st_mtime_ns", int(st.st_mtime)), st.st_size)
    cached = _PROBE_CACHE.get(cache_key)
    if cached is not None:
        return cached

    ffprobe_name = "ffprobe.exe" if os.name == "nt" else "ffprobe"
    ffprobe_path = os.path.join(os.path.dirname(os.path.abspath(ffmpeg_path)), ffprobe_name)

    channels = 2
    duration_ms = 0

    if os.path.isfile(ffprobe_path):
        cmd = [
            ffprobe_path,
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=channels,duration:format=duration",
            "-of",
            "json",
            audio_path,
        ]
        rc, out, _ = _run_cancellable_process(cmd, cancel_event, timeout_sec=30.0)
        if rc == 0 and out:
            try:
                parsed = json.loads(out.decode("utf-8", errors="replace"))
                streams = parsed.get("streams") or []
                if streams:
                    ch = streams[0].get("channels")
                    if isinstance(ch, int) and ch >= 1:
                        channels = ch
                    s_dur = streams[0].get("duration")
                    if s_dur is not None:
                        duration_ms = max(0, int(round(float(s_dur) * 1000.0)))
                fmt = parsed.get("format") or {}
                f_dur = fmt.get("duration")
                if duration_ms <= 0 and f_dur is not None:
                    duration_ms = max(0, int(round(float(f_dur) * 1000.0)))
            except Exception as exc:
                log_stderr(f"解析 ffprobe JSON 失败，回退默认值：{exc}")
    else:
        cmd = [
            ffmpeg_path,
            "-hide_banner",
            "-nostdin",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
            audio_path,
        ]
        _, _, err = _run_cancellable_process(cmd, cancel_event, timeout_sec=30.0)
        text = err.decode("utf-8", errors="replace")
        m_dur = _DURATION_RE.search(text)
        if m_dur:
            hh, mm, ss = int(m_dur.group(1)), int(m_dur.group(2)), float(m_dur.group(3))
            duration_ms = max(0, int(round((hh * 3600 + mm * 60 + ss) * 1000.0)))
        m_audio = _AUDIO_STREAM_RE.search(text)
        if m_audio:
            desc = m_audio.group(1).lower()
            if "mono" in desc or "1 channels" in desc:
                channels = 1
            elif "stereo" in desc or "2 channels" in desc:
                channels = 2

    info = AudioProbeInfo(channels=channels, duration_ms=duration_ms)
    _PROBE_CACHE.set(cache_key, info)
    return info


def decode_audio_pcm_f32(
    ffmpeg_path: str,
    audio_path: str,
    *,
    start_sec: float = 0.0,
    duration_sec: Optional[float] = None,
    channel_extract: str = "mono",
    cancel_event: Optional[threading.Event] = None,
) -> Any:
    """
    通过 ffmpeg 管道将音频精确切片解码为 16kHz 单声道 float32 PCM（-1.0 ~ 1.0）。
    channel_extract:
      - 'mono': 常规混音为单声道
      - 'left': pan=mono|c0=c0 仅提取左声道
      - 'right': pan=mono|c0=c1 仅提取右声道
    优先返回可写连续的 numpy.ndarray(dtype=float32)；若测试无 numpy 环境则回退 array('f')。
    """
    if not ffmpeg_path or not os.path.isfile(ffmpeg_path):
        raise SidecarError("FFMPEG_NOT_FOUND", f"未找到内置 FFmpeg：{ffmpeg_path}", HTTPStatus.SERVICE_UNAVAILABLE)
    if not audio_path or not os.path.isfile(audio_path):
        raise SidecarError("AUDIO_NOT_FOUND", f"音频文件不存在：{audio_path}", HTTPStatus.NOT_FOUND)

    start_val = max(0.0, float(start_sec or 0.0))
    cmd: List[str] = [
        ffmpeg_path,
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        "-protocol_whitelist",
        "file,pipe",
    ]

    # 精确切片策略：>3 秒时采用快速粗定位 + 尾部 2 秒帧级精修，兼顾 1 小时大文件速度与毫秒精度
    if start_val > 3.0:
        coarse = max(0.0, start_val - 2.0)
        fine = start_val - coarse
        cmd.extend(["-ss", f"{coarse:.6f}", "-i", audio_path, "-ss", f"{fine:.6f}"])
    elif start_val > 0.0:
        cmd.extend(["-i", audio_path, "-ss", f"{start_val:.6f}"])
    else:
        cmd.extend(["-i", audio_path])

    if duration_sec is not None and float(duration_sec) > 0.0:
        cmd.extend(["-t", f"{float(duration_sec):.6f}"])

    cmd.extend(["-vn", "-sn", "-dn"])

    if channel_extract == "left":
        cmd.extend(["-af", "pan=mono|c0=c0"])
    elif channel_extract == "right":
        cmd.extend(["-af", "pan=mono|c0=c1"])

    cmd.extend(["-ar", str(SAMPLE_RATE), "-ac", "1", "-f", "f32le", "pipe:1"])

    rc, raw, err = _run_cancellable_process(cmd, cancel_event, timeout_sec=120.0)
    if rc != 0:
        err_msg = err.decode("utf-8", errors="replace").strip() or f"exit code {rc}"
        raise SidecarError("FFMPEG_DECODE_FAILED", f"FFmpeg 解码失败：{err_msg}", HTTPStatus.UNPROCESSABLE_ENTITY)

    usable_len = len(raw) - (len(raw) % 4)
    if usable_len <= 0:
        raw_view = b""
    else:
        raw_view = raw[:usable_len]

    try:
        import numpy as np  # type: ignore

        if not raw_view:
            return np.zeros(0, dtype=np.float32)
        return np.frombuffer(raw_view, dtype="<f4").copy()
    except ImportError:
        arr = array.array("f")
        if raw_view:
            arr.frombytes(raw_view)
        return arr


# -----------------------------
# WhisperBackend 抽象层与具体实现
# -----------------------------

class WhisperBackend(abc.ABC):
    """
    语音推理后端抽象基类。
    当前默认实现为 FasterWhisperBackend (CTranslate2 4.x)；
    同时预留 WhisperCppVulkanBackend 扩展槽位以支持未来非 NVIDIA 显卡加速。
    """

    backend_name: str = "abstract"

    @abc.abstractmethod
    def load(self, model_dir: str, model_id: str, device: str, compute_type: str) -> Dict[str, Any]:
        """加载或切换常驻模型；相同参数直接复用不重复加载。"""

    @abc.abstractmethod
    def unload(self) -> None:
        """卸载模型并释放显存/内存。"""

    @abc.abstractmethod
    def is_loaded(self) -> bool:
        """返回模型是否已驻留就绪。"""

    @abc.abstractmethod
    def get_state(self) -> Dict[str, Any]:
        """返回当前后端、设备、量化类型与模型状态快照。"""

    @abc.abstractmethod
    def transcribe_pcm(
        self,
        audio_pcm: Any,
        options: TranscribeOptions,
        cancel_event: threading.Event,
    ) -> Tuple[List[RawSegment], bool]:
        """
        对单路 16kHz float32 PCM 执行 VAD + 转录。
        返回 (segments, cancelled)。
        """


def _validate_local_model_dir(model_dir: str) -> str:
    if not model_dir or not os.path.isdir(model_dir):
        raise SidecarError("MODEL_NOT_FOUND", f"模型目录不存在：{model_dir}", HTTPStatus.BAD_REQUEST)
    norm_dir = os.path.abspath(model_dir)
    model_bin = os.path.join(norm_dir, "model.bin")
    config_json = os.path.join(norm_dir, "config.json")
    if not os.path.isfile(model_bin) or os.path.getsize(model_bin) <= 0:
        raise SidecarError("MODEL_INCOMPLETE", f"模型权重文件缺失或为空：{model_bin}", HTTPStatus.BAD_REQUEST)
    if not os.path.isfile(config_json) or os.path.getsize(config_json) <= 0:
        raise SidecarError("MODEL_INCOMPLETE", f"模型配置文件缺失或为空：{config_json}", HTTPStatus.BAD_REQUEST)
    return norm_dir


def _normalize_device_and_compute(device: str, compute_type: str, cuda_available: bool) -> Tuple[str, str]:
    req_device = (device or "auto").strip().lower()
    if req_device not in ("auto", "cuda", "cpu"):
        req_device = "auto"
    resolved_device = "cuda" if (req_device == "cuda" or (req_device == "auto" and cuda_available)) else "cpu"

    req_compute = (compute_type or "").strip().lower()
    if resolved_device == "cpu":
        if req_compute in ("", "auto", "float16", "int8_float16"):
            resolved_compute = "int8"
        elif req_compute in ("int8", "float32", "int8_float32"):
            resolved_compute = req_compute
        else:
            resolved_compute = "int8"
    else:
        if req_compute in ("", "auto"):
            resolved_compute = "float16"
        elif req_compute in ("float16", "int8", "int8_float16", "float32"):
            resolved_compute = req_compute
        else:
            resolved_compute = "float16"
    return resolved_device, resolved_compute


def _try_release_cuda_cache() -> None:
    """尽最大努力归还 GPU 缓存，兼容无 torch 的轻量便携运行时。"""
    gc.collect()
    try:
        import torch  # type: ignore

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            torch.cuda.ipc_collect()
    except Exception:
        pass
    gc.collect()


class FasterWhisperBackend(WhisperBackend):
    """基于 faster-whisper + CTranslate2 4.x 的本地推理后端。"""

    backend_name = "faster-whisper"

    def __init__(self) -> None:
        self._model: Any = None
        self._model_dir: Optional[str] = None
        self._model_id: Optional[str] = None
        self._device: str = "auto"
        self._compute_type: str = "float16"
        self._requested_key: Optional[Tuple[str, str, str, str]] = None

    def _detect_cuda(self) -> bool:
        bootstrap_portable_cuda_dlls()
        try:
            import ctranslate2  # type: ignore

            return int(ctranslate2.get_cuda_device_count()) > 0
        except Exception:
            return False

    def is_loaded(self) -> bool:
        return self._model is not None

    def get_state(self) -> Dict[str, Any]:
        return {
            "backend": self.backend_name,
            "device": self._device,
            "computeType": self._compute_type,
            "modelDir": self._model_dir,
            "modelId": self._model_id,
            "modelLoaded": self._model is not None,
        }

    def load(self, model_dir: str, model_id: str, device: str, compute_type: str) -> Dict[str, Any]:
        bootstrap_portable_cuda_dlls()
        norm_dir = _validate_local_model_dir(model_dir)
        norm_id = (model_id or os.path.basename(norm_dir)).strip()
        cuda_available = self._detect_cuda()
        resolved_device, resolved_compute = _normalize_device_and_compute(device, compute_type, cuda_available)

        req_key = (norm_dir.lower(), norm_id, (device or "auto").lower(), (compute_type or "").lower())
        res_key = (norm_dir.lower(), norm_id, resolved_device, resolved_compute)

        if self._model is not None and (
            self._requested_key == req_key
            or (
                (self._model_dir or "").lower() == norm_dir.lower()
                and self._model_id == norm_id
                and self._device == resolved_device
                and self._compute_type == resolved_compute
            )
        ):
            state = self.get_state()
            state["reused"] = True
            return state

        self.unload()

        try:
            from faster_whisper import WhisperModel  # type: ignore
        except ImportError as exc:
            raise SidecarError(
                "RUNTIME_MISSING",
                f"便携运行时缺少 faster-whisper 依赖：{exc}",
                HTTPStatus.SERVICE_UNAVAILABLE,
            ) from exc

        try:
            log_stderr(
                f"加载模型 modelId={norm_id} device={resolved_device} computeType={resolved_compute} dir={norm_dir}"
            )
            model = WhisperModel(
                norm_dir,
                device=resolved_device,
                compute_type=resolved_compute,
                local_files_only=True,
            )
        except Exception as exc:
            self.unload()
            if is_cuda_oom_error(exc):
                raise CudaOomError(f"加载模型显存不足（CUDA OOM）：{exc}") from exc
            raise SidecarError(
                "MODEL_LOAD_FAILED",
                f"加载模型失败：{exc}",
                HTTPStatus.INTERNAL_SERVER_ERROR,
            ) from exc

        self._model = model
        self._model_dir = norm_dir
        self._model_id = norm_id
        self._device = resolved_device
        self._compute_type = resolved_compute
        self._requested_key = req_key
        _ = res_key
        state = self.get_state()
        state["reused"] = False
        return state

    def unload(self) -> None:
        if self._model is not None:
            model_ref = self._model
            self._model = None
            del model_ref
        self._requested_key = None
        _try_release_cuda_cache()

    def transcribe_pcm(
        self,
        audio_pcm: Any,
        options: TranscribeOptions,
        cancel_event: threading.Event,
    ) -> Tuple[List[RawSegment], bool]:
        if self._model is None:
            raise SidecarError("MODEL_NOT_LOADED", "模型尚未加载，请先调用 POST /load。", HTTPStatus.CONFLICT)

        kwargs = build_transcribe_kwargs(
            options,
            model_id=self._model_id,
            model_dir=self._model_dir,
        )

        if cancel_event.is_set():
            return [], True

        results: List[RawSegment] = []
        cancelled = False
        try:
            if is_timestamp_free_model(self._model_id, self._model_dir):
                from faster_whisper.vad import VadOptions, get_speech_timestamps  # type: ignore

                vad_cfg = kwargs.get("vad_parameters") or {}
                vad_opts = VadOptions(
                    threshold=float(vad_cfg.get("threshold", DEFAULT_VAD_THRESHOLD)),
                    min_silence_duration_ms=int(
                        vad_cfg.get("min_silence_duration_ms", DEFAULT_VAD_MIN_SILENCE_MS)
                    ),
                    speech_pad_ms=int(vad_cfg.get("speech_pad_ms", DEFAULT_VAD_SPEECH_PAD_MS)),
                    max_speech_duration_s=12.0,
                )
                speech_chunks = get_speech_timestamps(audio_pcm, vad_opts, sampling_rate=SAMPLE_RATE)
                chunk_kwargs = {
                    k: v for k, v in kwargs.items() if k not in ("vad_filter", "vad_parameters")
                }
                chunk_kwargs["vad_filter"] = False
                chunk_kwargs["without_timestamps"] = True
                assert_transcribe_kwargs_safe(
                    chunk_kwargs,
                    model_id=self._model_id,
                    model_dir=self._model_dir,
                    forbid_initial_prompt=options.forbid_initial_prompt,
                )

                for chunk in speech_chunks:
                    if cancel_event.is_set():
                        cancelled = True
                        break
                    start_sample = max(0, int(chunk["start"]))
                    end_sample = min(len(audio_pcm), int(chunk["end"]))
                    if end_sample - start_sample < 160:
                        continue
                    sub_pcm = audio_pcm[start_sample:end_sample]
                    seg_iter, _info = self._model.transcribe(sub_pcm, **chunk_kwargs)
                    parts: List[str] = []
                    logprobs: List[float] = []
                    nospeech: List[float] = []
                    for seg in seg_iter:
                        if cancel_event.is_set():
                            cancelled = True
                            break
                        piece = (getattr(seg, "text", "") or "").strip()
                        if piece:
                            parts.append(piece)
                            logprobs.append(float(getattr(seg, "avg_logprob", -0.3)))
                            nospeech.append(float(getattr(seg, "no_speech_prob", 0.05)))
                    if cancelled:
                        break
                    combined = "".join(parts).strip()
                    if not combined:
                        continue
                    results.append(
                        RawSegment(
                            start=start_sample / float(SAMPLE_RATE),
                            end=max(
                                (start_sample + 1) / float(SAMPLE_RATE),
                                end_sample / float(SAMPLE_RATE),
                            ),
                            text=combined,
                            avg_logprob=(sum(logprobs) / len(logprobs)) if logprobs else -0.3,
                            no_speech_prob=(sum(nospeech) / len(nospeech)) if nospeech else 0.05,
                        )
                    )
                return results, cancelled

            segments_iter, _info = self._model.transcribe(audio_pcm, **kwargs)
            for seg in segments_iter:
                if cancel_event.is_set():
                    cancelled = True
                    break
                text = (getattr(seg, "text", "") or "").strip()
                if not text:
                    continue
                results.append(
                    RawSegment(
                        start=max(0.0, float(getattr(seg, "start", 0.0))),
                        end=max(0.0, float(getattr(seg, "end", 0.0))),
                        text=text,
                        avg_logprob=float(getattr(seg, "avg_logprob", -0.3)),
                        no_speech_prob=float(getattr(seg, "no_speech_prob", 0.05)),
                    )
                )
        except Exception as exc:
            if is_cuda_oom_error(exc):
                raise CudaOomError(f"转录过程显存不足（CUDA OOM）：{exc}") from exc
            raise SidecarError(
                "TRANSCRIBE_FAILED",
                f"模型推理失败：{exc}",
                HTTPStatus.INTERNAL_SERVER_ERROR,
            ) from exc

        return results, cancelled


class WhisperCppVulkanBackend(WhisperBackend):
    """
    预留扩展槽位：whisper.cpp + Vulkan + Aratako/anime-whisper-ggml 后端。
    用于未来支持 AMD / Intel 核显与跨显卡本地硬件加速，当前尚未启用。
    """

    backend_name = "whisper.cpp-vulkan"
    supported_formats = ("ggml", "gguf")
    recommended_model_repo = "Aratako/anime-whisper-ggml"

    def load(self, model_dir: str, model_id: str, device: str, compute_type: str) -> Dict[str, Any]:
        raise SidecarError(
            "BACKEND_NOT_IMPLEMENTED",
            "whisper.cpp Vulkan 后端为预留扩展接口，当前版本请使用 faster-whisper 后端。",
            HTTPStatus.NOT_IMPLEMENTED,
        )

    def unload(self) -> None:
        return None

    def is_loaded(self) -> bool:
        return False

    def get_state(self) -> Dict[str, Any]:
        return {
            "backend": self.backend_name,
            "device": "vulkan",
            "computeType": "q5_k_m",
            "modelDir": None,
            "modelId": None,
            "modelLoaded": False,
        }

    def transcribe_pcm(
        self,
        audio_pcm: Any,
        options: TranscribeOptions,
        cancel_event: threading.Event,
    ) -> Tuple[List[RawSegment], bool]:
        raise SidecarError(
            "BACKEND_NOT_IMPLEMENTED",
            "whisper.cpp Vulkan 后端尚未启用。",
            HTTPStatus.NOT_IMPLEMENTED,
        )


class MockWhisperBackend(WhisperBackend):
    """
    无 GPU / 无模型权重环境下的协议与管线验证模拟后端。
    仅在显式指定 --backend mock 或环境变量 ONKYOU_ASR_BACKEND=mock 时启用，
    严格复用相同的 build_transcribe_kwargs 与 forbidInitialPrompt 安全保护链路。
    """

    backend_name = "mock"

    def __init__(self) -> None:
        self._loaded: bool = False
        self._model_dir: Optional[str] = None
        self._model_id: Optional[str] = None
        self._device: str = "cpu"
        self._compute_type: str = "int8"
        self._requested_key: Optional[Tuple[str, str, str, str]] = None
        self.transcribe_calls: List[Dict[str, Any]] = []

    def is_loaded(self) -> bool:
        return self._loaded

    def get_state(self) -> Dict[str, Any]:
        return {
            "backend": self.backend_name,
            "device": self._device,
            "computeType": self._compute_type,
            "modelDir": self._model_dir,
            "modelId": self._model_id,
            "modelLoaded": self._loaded,
            "mockCallCount": len(self.transcribe_calls),
        }

    def load(self, model_dir: str, model_id: str, device: str, compute_type: str) -> Dict[str, Any]:
        norm_dir = os.path.abspath(model_dir) if model_dir else ""
        norm_id = (model_id or "anime-whisper-ct2-fp16").strip()
        req_device = (device or "auto").strip().lower()
        req_compute = (compute_type or "float16").strip().lower()

        if "oom" in norm_id.lower() and req_compute == "float16":
            raise CudaOomError("模拟 CUDA out of memory（float16 显存不足，请降级为 int8）")

        resolved_device = "cuda" if req_device == "cuda" else "cpu"
        resolved_compute = req_compute or "int8"
        req_key = (norm_dir.lower(), norm_id, req_device, req_compute)

        if self._loaded and self._requested_key == req_key:
            state = self.get_state()
            state["reused"] = True
            return state

        self._loaded = True
        self._model_dir = norm_dir or None
        self._model_id = norm_id
        self._device = resolved_device
        self._compute_type = resolved_compute
        self._requested_key = req_key
        state = self.get_state()
        state["reused"] = False
        return state

    def unload(self) -> None:
        self._loaded = False
        self._requested_key = None
        gc.collect()

    def transcribe_pcm(
        self,
        audio_pcm: Any,
        options: TranscribeOptions,
        cancel_event: threading.Event,
    ) -> Tuple[List[RawSegment], bool]:
        if not self._loaded:
            raise SidecarError("MODEL_NOT_LOADED", "模型尚未加载，请先调用 POST /load。", HTTPStatus.CONFLICT)

        # 严格走真实参数构建与 forbidInitialPrompt 断言路径
        kwargs = build_transcribe_kwargs(
            options,
            model_id=self._model_id,
            model_dir=self._model_dir,
        )

        n_samples = len(audio_pcm)
        self.transcribe_calls.append(
            {
                "channel": options.channel_label,
                "samples": n_samples,
                "kwargs": kwargs,
            }
        )

        # 支持通过 mockDelayMs 模拟慢速段级迭代以验证 /cancel 协作中断
        delay_ms = clamp_int(options.mock_delay_ms, 0, 0, 10000)
        steps = max(1, delay_ms // 20) if delay_ms > 0 else 1
        for _ in range(steps):
            if cancel_event.is_set():
                return [], True
            if delay_ms > 0:
                time.sleep(0.02)

        if cancel_event.is_set():
            return [], True

        dur_sec = max(0.2, n_samples / float(SAMPLE_RATE))
        mid = min(dur_sec, 1.2)
        second_end = min(dur_sec, 2.4)

        if options.channel_label == "left":
            segs = [
                RawSegment(start=0.10, end=mid, text="こんにちは、聞こえる？", avg_logprob=-0.22, no_speech_prob=0.04),
                RawSegment(start=mid + 0.1, end=max(mid + 0.4, second_end), text="左耳にささやくよ", avg_logprob=-0.25, no_speech_prob=0.05),
            ]
        elif options.channel_label == "right":
            segs = [
                # 第一句与左声道重合且文本几乎一致，应被合并为 both
                RawSegment(start=0.15, end=mid + 0.05, text="こんにちは聞こえる", avg_logprob=-0.31, no_speech_prob=0.07),
                # 第二句与左声道并发但内容不同，应保留为 right
                RawSegment(start=mid + 0.12, end=max(mid + 0.42, second_end), text="右耳の台詞だよ", avg_logprob=-0.24, no_speech_prob=0.05),
            ]
        else:
            segs = [
                RawSegment(start=0.10, end=mid, text="単一チャンネルのテスト音声", avg_logprob=-0.20, no_speech_prob=0.03),
            ]

        emitted: List[RawSegment] = []
        for seg in segs:
            if cancel_event.is_set():
                return emitted, True
            if seg.start < dur_sec:
                emitted.append(
                    RawSegment(
                        start=seg.start,
                        end=min(seg.end, dur_sec),
                        text=seg.text,
                        avg_logprob=seg.avg_logprob,
                        no_speech_prob=seg.no_speech_prob,
                    )
                )
        return emitted, False


def create_backend(name: str) -> WhisperBackend:
    normalized = (name or "faster-whisper").strip().lower()
    if normalized == "faster-whisper":
        return FasterWhisperBackend()
    if normalized == "mock":
        return MockWhisperBackend()
    if normalized in ("whisper.cpp", "whisper.cpp-vulkan", "vulkan"):
        return WhisperCppVulkanBackend()
    raise ValueError(f"未知推理后端：{name}")


# -----------------------------
# 服务状态与并发任务控制
# -----------------------------

class AsrServerState:
    """管理推理后端、并发鉴权、任务取消标志与生命周期。"""

    def __init__(
        self,
        *,
        token: str,
        ffmpeg_path: str,
        backend: WhisperBackend,
        default_device: str = "auto",
        default_compute_type: str = "float16",
    ) -> None:
        self.token = token
        self.ffmpeg_path = ffmpeg_path
        self.backend = backend
        self.default_device = default_device
        self.default_compute_type = default_compute_type

        self._state_lock = threading.RLock()
        self._model_lock = threading.Lock()
        self._busy = False
        self._current_task_id: Optional[str] = None
        self._active_cancels: Dict[str, threading.Event] = {}
        self._pre_cancelled: "OrderedDict[str, float]" = OrderedDict()
        self._shutting_down = False
        self._shutdown_callback: Optional[Callable[[], None]] = None

    def set_shutdown_callback(self, callback: Callable[[], None]) -> None:
        self._shutdown_callback = callback

    def verify_bearer(self, auth_header: Optional[str]) -> bool:
        if not auth_header or not isinstance(auth_header, str):
            return False
        parts = auth_header.strip().split(" ", 1)
        if len(parts) != 2 or parts[0].lower() != "bearer":
            return False
        return hmac.compare_digest(parts[1].strip(), self.token)

    def health(self) -> Dict[str, Any]:
        with self._state_lock:
            bstate = self.backend.get_state()
            return {
                "ok": True,
                "pid": os.getpid(),
                "backend": bstate.get("backend", self.backend.backend_name),
                "device": bstate.get("device") or self.default_device,
                "computeType": bstate.get("computeType") or self.default_compute_type,
                "modelDir": bstate.get("modelDir"),
                "modelId": bstate.get("modelId"),
                "modelLoaded": bool(bstate.get("modelLoaded")),
                "busy": self._busy,
                "currentTaskId": self._current_task_id,
            }

    def load_model(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        model_dir = payload.get("modelDir") or payload.get("model_dir") or ""
        model_id = payload.get("modelId") or payload.get("model_id") or ""
        device = payload.get("device") or self.default_device
        compute_type = payload.get("computeType") or payload.get("compute_type") or self.default_compute_type

        with self._model_lock:
            result = self.backend.load(model_dir, model_id, device, compute_type)
            return {"ok": True, **result}

    def unload_model(self) -> Dict[str, Any]:
        # 卸载前先通知在途任务中止，尽快释放推理锁
        self.cancel_task(None)
        with self._model_lock:
            self.backend.unload()
            return {"ok": True, "modelLoaded": False}

    def cancel_task(self, task_id: Optional[str]) -> Dict[str, Any]:
        with self._state_lock:
            if task_id:
                tid = str(task_id)
                ev = self._active_cancels.get(tid)
                if ev is not None:
                    ev.set()
                self._pre_cancelled[tid] = time.monotonic()
                while len(self._pre_cancelled) > 128:
                    self._pre_cancelled.popitem(last=False)
                return {"ok": True, "taskId": tid, "cancelled": True}
            # 未指定 taskId 时取消全部在途任务
            for ev in self._active_cancels.values():
                ev.set()
            return {"ok": True, "taskId": self._current_task_id, "cancelled": True}

    def _register_task_cancel_event(self, task_id: str) -> threading.Event:
        with self._state_lock:
            ev = threading.Event()
            if task_id in self._pre_cancelled or self._shutting_down:
                ev.set()
                self._pre_cancelled.pop(task_id, None)
            self._active_cancels[task_id] = ev
            return ev

    def _cleanup_task_cancel_event(self, task_id: str) -> None:
        with self._state_lock:
            self._active_cancels.pop(task_id, None)
            if self._current_task_id == task_id:
                self._current_task_id = None
                self._busy = False

    def transcribe(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        started = time.monotonic()
        task_id = str(payload.get("taskId") or f"task-{int(time.time() * 1000)}")
        audio_path = str(payload.get("audioPath") or "").strip()
        start_sec = clamp_float(payload.get("startSec"), 0.0, 0.0, 86400.0 * 7)
        raw_dur = payload.get("durationSec")
        duration_sec: Optional[float] = None
        if raw_dur is not None:
            parsed_dur = clamp_float(raw_dur, 0.0, 0.0, 86400.0)
            if parsed_dur > 0.0:
                duration_sec = parsed_dur

        channel_mode = str(payload.get("channelMode") or DEFAULT_CHANNEL_MODE).strip().lower()
        if channel_mode not in VALID_CHANNEL_MODES:
            channel_mode = DEFAULT_CHANNEL_MODE

        options = TranscribeOptions(
            vad_threshold=clamp_float(payload.get("vadThreshold"), DEFAULT_VAD_THRESHOLD, 0.05, 0.95),
            vad_min_silence_ms=clamp_int(
                payload.get("vadMinSilenceMs"), DEFAULT_VAD_MIN_SILENCE_MS, 50, 10000
            ),
            vad_speech_pad_ms=clamp_int(
                payload.get("vadSpeechPadMs"), DEFAULT_VAD_SPEECH_PAD_MS, 0, 3000
            ),
            no_speech_threshold=clamp_float(
                payload.get("noSpeechThreshold"), DEFAULT_NO_SPEECH_THRESHOLD, 0.05, 0.99
            ),
            log_prob_threshold=clamp_float(
                payload.get("logProbThreshold"), DEFAULT_LOG_PROB_THRESHOLD, -5.0, 0.0
            ),
            language=payload.get("language"),
            beam_size=clamp_int(payload.get("beamSize"), DEFAULT_BEAM_SIZE, 1, 8),
            initial_prompt=payload.get("initialPrompt")
            if "initialPrompt" in payload
            else payload.get("initial_prompt"),
            forbid_initial_prompt=payload.get("forbidInitialPrompt"),
            audio_path=audio_path,
            start_sec=start_sec,
            duration_sec=duration_sec,
            mock_delay_ms=clamp_int(payload.get("mockDelayMs"), 0, 0, 10000),
        )

        # 前置校验参数（含 forbidInitialPrompt 保护）与音频路径
        bstate = self.backend.get_state()
        build_transcribe_kwargs(
            options,
            model_id=bstate.get("modelId"),
            model_dir=bstate.get("modelDir"),
        )
        if not audio_path or not os.path.isfile(audio_path):
            raise SidecarError("AUDIO_NOT_FOUND", f"音频文件不存在：{audio_path}", HTTPStatus.NOT_FOUND)

        cancel_event = self._register_task_cancel_event(task_id)
        try:
            if cancel_event.is_set():
                return {
                    "ok": True,
                    "taskId": task_id,
                    "cancelled": True,
                    "segments": [],
                    "elapsedMs": int(round((time.monotonic() - started) * 1000)),
                    "audioDurationMs": 0,
                }

            with self._model_lock:
                if cancel_event.is_set():
                    return {
                        "ok": True,
                        "taskId": task_id,
                        "cancelled": True,
                        "segments": [],
                        "elapsedMs": int(round((time.monotonic() - started) * 1000)),
                        "audioDurationMs": 0,
                    }

                if not self.backend.is_loaded():
                    raise SidecarError("MODEL_NOT_LOADED", "模型尚未加载，请先调用 POST /load。", HTTPStatus.CONFLICT)

                # 加载状态可能已变更，持锁后再次执行 forbidInitialPrompt 断言
                bstate = self.backend.get_state()
                build_transcribe_kwargs(
                    options,
                    model_id=bstate.get("modelId"),
                    model_dir=bstate.get("modelDir"),
                )

                with self._state_lock:
                    self._busy = True
                    self._current_task_id = task_id

                probe = probe_audio_info(self.ffmpeg_path, audio_path, cancel_event)
                audio_duration_ms = probe.duration_ms
                if audio_duration_ms > 0 and start_sec * 1000.0 >= audio_duration_ms:
                    return {
                        "ok": True,
                        "taskId": task_id,
                        "cancelled": False,
                        "segments": [],
                        "elapsedMs": int(round((time.monotonic() - started) * 1000)),
                        "audioDurationMs": audio_duration_ms,
                    }

                effective_mode = channel_mode
                # 单声道音频在 dual-merge 下自动走单路，避免重复解码与双倍计算
                if effective_mode == "dual-merge" and probe.channels <= 1:
                    effective_mode = "mono"

                base_ms = int(round(start_sec * 1000.0))
                cancelled = False
                output_segments: List[OutputSegment] = []

                def _run_channel(extract: str, out_channel: str) -> Tuple[List[OutputSegment], bool]:
                    pcm = decode_audio_pcm_f32(
                        self.ffmpeg_path,
                        audio_path,
                        start_sec=start_sec,
                        duration_sec=duration_sec,
                        channel_extract=extract,
                        cancel_event=cancel_event,
                    )
                    if cancel_event.is_set():
                        return [], True
                    if len(pcm) < 160:
                        return [], False
                    ch_options = TranscribeOptions(**{**options.__dict__, "channel_label": out_channel})
                    raw_segs, was_cancelled = self.backend.transcribe_pcm(pcm, ch_options, cancel_event)
                    converted: List[OutputSegment] = []
                    for seg in raw_segs:
                        abs_start = max(0, base_ms + int(round(seg.start * 1000.0)))
                        abs_end = max(abs_start + 1, base_ms + int(round(seg.end * 1000.0)))
                        if audio_duration_ms > 0:
                            abs_start = min(abs_start, audio_duration_ms)
                            abs_end = min(max(abs_start + 1, abs_end), max(abs_start + 1, audio_duration_ms))
                        converted.append(
                            OutputSegment(
                                start_ms=abs_start,
                                end_ms=abs_end,
                                text=seg.text.strip(),
                                channel=out_channel,
                                avg_logprob=seg.avg_logprob,
                                no_speech_prob=seg.no_speech_prob,
                            )
                        )
                    return converted, was_cancelled

                if effective_mode == "dual-merge":
                    left_segs, left_cancelled = _run_channel("left", "left")
                    if left_cancelled or cancel_event.is_set():
                        cancelled = True
                        output_segments = left_segs
                    else:
                        right_segs, right_cancelled = _run_channel("right", "right")
                        cancelled = right_cancelled or cancel_event.is_set()
                        output_segments = merge_binaural_segments(left_segs, right_segs)
                elif effective_mode == "left":
                    output_segments, cancelled = _run_channel("left", "left")
                elif effective_mode == "right":
                    output_segments, cancelled = _run_channel("right", "right")
                else:
                    output_segments, cancelled = _run_channel("mono", "mono")

                return {
                    "ok": True,
                    "taskId": task_id,
                    "cancelled": bool(cancelled),
                    "segments": [seg.to_dict() for seg in output_segments],
                    "elapsedMs": int(round((time.monotonic() - started) * 1000)),
                    "audioDurationMs": audio_duration_ms,
                }
        except CancelledError:
            return {
                "ok": True,
                "taskId": task_id,
                "cancelled": True,
                "segments": [],
                "elapsedMs": int(round((time.monotonic() - started) * 1000)),
                "audioDurationMs": 0,
            }
        finally:
            self._cleanup_task_cancel_event(task_id)

    def request_shutdown(self, *, trigger_callback: bool = True) -> Dict[str, Any]:
        with self._state_lock:
            self._shutting_down = True
        self.cancel_task(None)
        if trigger_callback:
            self.trigger_shutdown_callback()
        return {"ok": True, "shuttingDown": True}

    def trigger_shutdown_callback(self) -> None:
        cb = self._shutdown_callback
        if cb is not None:
            threading.Thread(target=cb, name="onkyou-asr-shutdown", daemon=True).start()


# -----------------------------
# 本地 HTTP 服务（仅 127.0.0.1）
# -----------------------------

class AsrHttpServer(ThreadingHTTPServer):
    allow_reuse_address = False
    daemon_threads = True

    def __init__(self, server_address: Tuple[str, int], state: AsrServerState):
        self.state = state
        super().__init__(server_address, AsrRequestHandler)


class AsrRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        # 禁止向 stderr 输出冗长访问日志，避免高并发轮询刷屏
        return

    def _send_json(self, status: int, payload: Dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(int(status))
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)
        self.wfile.flush()

    def _require_auth(self) -> bool:
        state: AsrServerState = self.server.state  # type: ignore[attr-defined]
        if not state.verify_bearer(self.headers.get("Authorization")):
            self._send_json(
                HTTPStatus.UNAUTHORIZED,
                {"ok": False, "code": "UNAUTHORIZED", "error": "鉴权失败，缺少或无效的 Bearer Token。"},
            )
            return False
        return True

    def _read_json_body(self) -> Dict[str, Any]:
        raw_len = self.headers.get("Content-Length")
        if not raw_len:
            return {}
        try:
            length = int(raw_len)
        except ValueError as exc:
            raise SidecarError("INVALID_BODY", "Content-Length 头无效。", HTTPStatus.BAD_REQUEST) from exc
        if length < 0:
            raise SidecarError("INVALID_BODY", "Content-Length 不能为负数。", HTTPStatus.BAD_REQUEST)
        if length > MAX_REQUEST_BODY_BYTES:
            raise SidecarError(
                "PAYLOAD_TOO_LARGE",
                "请求体超过 1 MiB 上限。",
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
            )
        if length == 0:
            return {}
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except Exception as exc:
            raise SidecarError("INVALID_JSON", f"JSON 请求体解析失败：{exc}", HTTPStatus.BAD_REQUEST) from exc
        if not isinstance(parsed, dict):
            raise SidecarError("INVALID_JSON", "请求体必须为 JSON 对象。", HTTPStatus.BAD_REQUEST)
        return parsed

    def _route_path(self) -> str:
        return self.path.split("?", 1)[0]

    def do_GET(self) -> None:
        if not self._require_auth():
            return
        state: AsrServerState = self.server.state  # type: ignore[attr-defined]
        route = self._route_path()
        if route == "/health":
            self._send_json(HTTPStatus.OK, state.health())
            return
        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "code": "NOT_FOUND", "error": f"未知接口：{route}"})

    def do_POST(self) -> None:
        if not self._require_auth():
            return
        state: AsrServerState = self.server.state  # type: ignore[attr-defined]
        route = self._route_path()
        try:
            if route == "/load":
                body = self._read_json_body()
                self._send_json(HTTPStatus.OK, state.load_model(body))
                return
            if route == "/unload":
                _ = self._read_json_body()
                self._send_json(HTTPStatus.OK, state.unload_model())
                return
            if route == "/transcribe":
                body = self._read_json_body()
                self._send_json(HTTPStatus.OK, state.transcribe(body))
                return
            if route == "/cancel":
                body = self._read_json_body()
                self._send_json(HTTPStatus.OK, state.cancel_task(body.get("taskId")))
                return
            if route == "/shutdown":
                _ = self._read_json_body()
                payload = state.request_shutdown(trigger_callback=False)
                self._send_json(HTTPStatus.OK, payload)
                state.trigger_shutdown_callback()
                return
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "code": "NOT_FOUND", "error": f"未知接口：{route}"})
        except SidecarError as exc:
            self._send_json(exc.status, {"ok": False, "code": exc.code, "error": exc.message})
        except Exception as exc:
            if is_cuda_oom_error(exc):
                self._send_json(
                    HTTPStatus.SERVICE_UNAVAILABLE,
                    {"ok": False, "code": "CUDA_OOM", "error": f"显存不足：{exc}"},
                )
            else:
                log_stderr(f"未捕获异常 [{route}]: {exc}")
                self._send_json(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"ok": False, "code": "INTERNAL_ERROR", "error": str(exc)},
                )


def _start_stdin_eof_watchdog(
    on_eof: Callable[[], None],
    stop_event: Optional[threading.Event] = None,
) -> threading.Thread:
    """
    后台守护线程监听 sys.stdin EOF。
    一旦父进程崩溃或关闭管道，立即回调释放显存并终止进程，杜绝孤儿进程占显存。

    Windows 实现说明：
    严禁在后台线程对匿名管道句柄执行阻塞式 ReadFile / sys.stdin.read(1)，
    否则会持有内核 FileObject 同步锁，导致工作线程调用 subprocess.Popen(ffmpeg/ffprobe) 时死锁。
    此处改用 Win32 PeekNamedPipe 非阻塞轮询（100ms 间隔），既能毫秒级检测父进程断管/崩溃，
    又彻底避免与子进程句柄复制产生锁冲突。
    """

    def _watch_windows_pipe() -> bool:
        try:
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            STD_INPUT_HANDLE = -10
            FILE_TYPE_PIPE = 3
            INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
            ERROR_BROKEN_PIPE = 109
            ERROR_PIPE_NOT_CONNECTED = 233
            ERROR_INVALID_HANDLE = 6

            kernel32.GetStdHandle.argtypes = [ctypes.c_int32]
            kernel32.GetStdHandle.restype = ctypes.c_void_p
            kernel32.GetFileType.argtypes = [ctypes.c_void_p]
            kernel32.GetFileType.restype = ctypes.c_uint32
            kernel32.PeekNamedPipe.argtypes = [
                ctypes.c_void_p,
                ctypes.c_void_p,
                ctypes.c_uint32,
                ctypes.POINTER(ctypes.c_uint32),
                ctypes.POINTER(ctypes.c_uint32),
                ctypes.POINTER(ctypes.c_uint32),
            ]
            kernel32.PeekNamedPipe.restype = ctypes.c_int
            kernel32.ReadFile.argtypes = [
                ctypes.c_void_p,
                ctypes.c_void_p,
                ctypes.c_uint32,
                ctypes.POINTER(ctypes.c_uint32),
                ctypes.c_void_p,
            ]
            kernel32.ReadFile.restype = ctypes.c_int

            h_stdin = kernel32.GetStdHandle(STD_INPUT_HANDLE)
            if not h_stdin or h_stdin == INVALID_HANDLE_VALUE:
                return False
            file_type = kernel32.GetFileType(h_stdin)
            if file_type != FILE_TYPE_PIPE:
                return False

            avail = ctypes.c_uint32(0)
            read_buf = ctypes.create_string_buffer(4096)
            bytes_read = ctypes.c_uint32(0)

            while stop_event is None or not stop_event.is_set():
                avail.value = 0
                ok = kernel32.PeekNamedPipe(h_stdin, None, 0, None, ctypes.byref(avail), None)
                if not ok:
                    err = ctypes.get_last_error()
                    if err in (ERROR_BROKEN_PIPE, ERROR_PIPE_NOT_CONNECTED, ERROR_INVALID_HANDLE):
                        return True
                    # 其余非致命错误短暂退避后再探测
                    time.sleep(0.1)
                    continue
                if avail.value > 0:
                    to_read = min(avail.value, 4096)
                    bytes_read.value = 0
                    read_ok = kernel32.ReadFile(
                        h_stdin, read_buf, to_read, ctypes.byref(bytes_read), None
                    )
                    if not read_ok or bytes_read.value == 0:
                        return True
                time.sleep(0.1)
            return False
        except Exception as exc:
            log_stderr(f"Windows stdin 管道监控初始化异常：{exc}")
            return False

    def _watch() -> None:
        eof_detected = False
        if os.name == "nt":
            eof_detected = _watch_windows_pipe()
        else:
            try:
                fd = sys.stdin.fileno()
                while stop_event is None or not stop_event.is_set():
                    readable, _, _ = select.select([fd], [], [], 0.2)
                    if readable:
                        data = os.read(fd, 1024)
                        if not data:
                            eof_detected = True
                            break
            except Exception:
                eof_detected = True
        if eof_detected and (stop_event is None or not stop_event.is_set()):
            log_stderr("检测到父进程 stdin EOF，触发安全卸载与退出")
            on_eof()

    thread = threading.Thread(target=_watch, name="onkyou-stdin-watchdog", daemon=True)
    thread.start()
    return thread


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="音境 OnKyou 本地实时字幕推理 Sidecar 服务")
    parser.add_argument("--port", type=int, default=0, help="监听端口（0 表示由系统分配空闲端口）")
    parser.add_argument("--token", type=str, required=True, help="HTTP Bearer 鉴权令牌（十六进制随机串）")
    parser.add_argument("--ffmpeg", type=str, required=True, help="内置 ffmpeg.exe 绝对路径")
    parser.add_argument(
        "--device",
        type=str,
        default="auto",
        choices=("auto", "cuda", "cpu"),
        help="推理设备（auto | cuda | cpu）",
    )
    parser.add_argument(
        "--compute-type",
        type=str,
        default="float16",
        choices=("float16", "int8", "int8_float16", "float32"),
        help="计算精度（float16 | int8 | int8_float16）",
    )
    parser.add_argument("--model-dir", type=str, default="", help="启动时可选预加载的模型目录")
    parser.add_argument("--model-id", type=str, default="", help="启动时可选预加载的模型 ID")
    parser.add_argument(
        "--backend",
        type=str,
        default=os.environ.get("ONKYOU_ASR_BACKEND", "faster-whisper"),
        choices=("faster-whisper", "mock", "whisper.cpp-vulkan"),
        help="推理后端类型（默认 faster-whisper）",
    )
    parser.add_argument(
        "--no-stdin-watch",
        action="store_true",
        help="仅用于手动命令行调试：禁用 stdin EOF 自动退出守护",
    )
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    if not args.token.strip():
        log_stderr("启动失败：--token 不能为空")
        return 2

    bootstrap_portable_cuda_dlls()
    backend = create_backend(args.backend)
    state = AsrServerState(
        token=args.token.strip(),
        ffmpeg_path=os.path.abspath(args.ffmpeg),
        backend=backend,
        default_device=args.device,
        default_compute_type=args.compute_type,
    )

    if args.model_dir:
        try:
            state.load_model(
                {
                    "modelDir": args.model_dir,
                    "modelId": args.model_id,
                    "device": args.device,
                    "computeType": args.compute_type,
                }
            )
        except Exception as exc:
            log_stderr(f"启动预加载模型失败（服务仍将启动以便上层重试/降级）：{exc}")

    server = AsrHttpServer(("127.0.0.1", int(args.port)), state)
    actual_port = int(server.server_address[1])
    shutdown_once = threading.Event()

    def _graceful_stop() -> None:
        if shutdown_once.is_set():
            return
        shutdown_once.set()

        # 若底层推理库阻塞导致优雅退出超过 5 秒，启动硬兜底防止残留显存占用
        def _force_exit_guard() -> None:
            time.sleep(5.0)
            os._exit(0)

        threading.Thread(target=_force_exit_guard, daemon=True).start()
        try:
            state.cancel_task(None)
        except Exception:
            pass
        try:
            server.shutdown()
        except Exception:
            pass
        try:
            state.unload_model()
        except Exception:
            pass

    state.set_shutdown_callback(_graceful_stop)

    if not args.no_stdin_watch:
        _start_stdin_eof_watchdog(_graceful_stop, stop_event=shutdown_once)

    bstate = backend.get_state()
    ready_payload = {
        "ready": True,
        "port": actual_port,
        "pid": os.getpid(),
        "device": bstate.get("device") or args.device,
        "computeType": bstate.get("computeType") or args.compute_type,
        "modelLoaded": bool(bstate.get("modelLoaded")),
    }
    sys.stdout.write(json.dumps(ready_payload, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()

    try:
        server.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        _graceful_stop()
    finally:
        try:
            server.server_close()
        except Exception:
            pass
        try:
            backend.unload()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
