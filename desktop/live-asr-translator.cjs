'use strict';

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { plainPath } = require('./storage.cjs');
const { getLiveAsrTranslateModel } = require('./live-asr-manifest.cjs');
const { InferenceLifecycle, waitForChildExit } = require('./live-asr-lifecycle.cjs');

const SAKURA_SYSTEM_PROMPT = '你是一个轻小说翻译模型，可以流畅通顺地以日本轻小说的风格将日文翻译成简体中文，并联系上下文正确使用人称代词，不擅自添加原文中没有的代词。';
const HYMT_SYSTEM_PROMPT = '你是一个专业的音声与台词翻译助手。请结合上下文将给定台词自然准确地翻译为简体中文，忠实保留语气与称呼，仅输出译文本身，不要添加任何解释或额外说明。';

const DEFAULT_START_TIMEOUT_MS = 90_000;
const DEFAULT_CHAT_TIMEOUT_MS = 60_000;
const DEFAULT_CTX_SIZE = 2048;
const MAX_CONSECUTIVE_CRASHES = 4;
const CRASH_WINDOW_MS = 2 * 60 * 1000;
const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 16_000;

function sanitizeErrorMessage(raw, secrets = []) {
  let text = String(raw || '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
  text = text.replace(/Bearer\s+[A-Za-z0-9_.\-+/=]+/gi, 'Bearer ***');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      text = text.split(secret).join('***');
    }
  }
  return text.length > 320 ? `${text.slice(0, 319)}…` : text;
}

function getSamplingParams(promptStyle) {
  if (promptStyle === 'sakura') {
    return {
      temperature: 0.1,
      top_p: 0.3,
      frequency_penalty: 0.15,
      max_tokens: 1024,
    };
  }
  return {
    temperature: 0.15,
    top_p: 0.4,
    frequency_penalty: 0.05,
    max_tokens: 1024,
  };
}

function buildTranslationMessages({ items, context = [], promptStyle = 'sakura' }) {
  const cleanItems = (Array.isArray(items) ? items : [])
    .map(item => ({ id: item.id, text: String(item.text || '').replace(/\r\n?/g, ' ').replace(/\n+/g, ' ').trim() }))
    .filter(item => item.text);

  const cleanContext = (Array.isArray(context) ? context : [])
    .slice(-3)
    .map(c => ({
      text: String(c.text || '').replace(/\s+/g, ' ').trim(),
      translatedText: typeof c.translatedText === 'string' ? c.translatedText.replace(/\s+/g, ' ').trim() : '',
    }))
    .filter(c => c.text);

  const systemPrompt = promptStyle === 'sakura' ? SAKURA_SYSTEM_PROMPT : HYMT_SYSTEM_PROMPT;
  const contextBlock = cleanContext.length
    ? `参考上文（无需翻译，仅用于保持人称与语气连贯）：\n${cleanContext.map(c => (c.translatedText ? `${c.text} => ${c.translatedText}` : c.text)).join('\n')}\n\n`
    : '';

  let userContent;
  if (cleanItems.length <= 1) {
    const line = cleanItems[0]?.text || '';
    userContent = promptStyle === 'sakura'
      ? `${contextBlock}将下面的日文文本翻译成中文，只输出译文：\n${line}`
      : `${contextBlock}请将以下台词翻译为简体中文，只输出译文：\n${line}`;
  } else {
    const numbered = cleanItems.map((item, idx) => `[${idx + 1}] ${item.text}`).join('\n');
    userContent = promptStyle === 'sakura'
      ? `${contextBlock}将下面带编号的 ${cleanItems.length} 句日文逐行翻译成简体中文。严格保留 [1] 到 [${cleanItems.length}] 的编号前缀，每句一行，不合并、不遗漏、不输出解释：\n${numbered}`
      : `${contextBlock}请将下面带编号的 ${cleanItems.length} 句台词逐行翻译为简体中文。严格保留 [1] 到 [${cleanItems.length}] 的编号前缀，每句一行，不合并、不遗漏、不输出解释：\n${numbered}`;
  }

  return {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
    sampling: getSamplingParams(promptStyle),
  };
}

function stripModelMetaWrappers(rawText) {
  return String(rawText || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```[a-z]*\r?\n?/i, '')
    .replace(/\r?\n?```$/i, '')
    .trim();
}

function parseNumberedTranslations(rawText, expectedCount) {
  const cleaned = stripModelMetaWrappers(rawText);
  if (!cleaned || expectedCount <= 0) {
    return { ok: false, lines: [], reason: '空译文响应' };
  }

  const rawLines = cleaned.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (expectedCount === 1) {
    const single = rawLines.join(' ').replace(/^\s*(?:\[1\]|1[.、:：)\]])\s*/, '').trim();
    if (!single) return { ok: false, lines: [], reason: '单句译文为空' };
    return { ok: true, lines: [single], reason: '' };
  }

  const indexed = new Map();
  const lineRe = /^\s*(?:\[(\d+)\]|(\d+)[.、:：)\]])\s*(.+)$/;
  for (const line of rawLines) {
    const match = lineRe.exec(line);
    if (!match) continue;
    const num = Number(match[1] || match[2]);
    const text = (match[3] || '').trim();
    if (!Number.isInteger(num) || num < 1 || num > expectedCount || !text) continue;
    if (indexed.has(num)) {
      return { ok: false, lines: [], reason: `编号 [${num}] 重复` };
    }
    indexed.set(num, text);
  }

  if (indexed.size === expectedCount) {
    const ordered = [];
    for (let i = 1; i <= expectedCount; i++) {
      ordered.push(indexed.get(i));
    }
    return { ok: true, lines: ordered, reason: '' };
  }

  // 若模型未带编号但输出了精确相同行数且不含编号标记，谨慎比对行数。
  if (indexed.size === 0 && rawLines.length === expectedCount) {
    return { ok: true, lines: rawLines, reason: '' };
  }

  return { ok: false, lines: [], reason: `期望 ${expectedCount} 行译文，实际解析到 ${indexed.size} 行` };
}

async function translateBatchWithFallback({ completeChat, items, context = [], promptStyle = 'sakura', signal }) {
  const validItems = (Array.isArray(items) ? items : []).filter(item => item && item.id && String(item.text || '').trim());
  if (!validItems.length) return [];

  if (signal?.aborted) {
    const err = new Error('翻译任务已取消。');
    err.code = 'ABORT_ERR';
    throw err;
  }

  // 1. 先尝试批量编号翻译
  const batchReq = buildTranslationMessages({ items: validItems, context, promptStyle });
  const batchRaw = await completeChat({ ...batchReq, signal });
  const parsed = parseNumberedTranslations(batchRaw, validItems.length);
  if (parsed.ok) {
    return validItems.map((item, idx) => ({
      id: item.id,
      translatedText: parsed.lines[idx],
    }));
  }

  // 2. 编号错配或行数不一致时自动降级单句逐条翻译，确保绝不串句
  const results = [];
  const rollingContext = Array.isArray(context) ? context.slice(-3) : [];
  for (const item of validItems) {
    if (signal?.aborted) {
      const err = new Error('翻译任务已取消。');
      err.code = 'ABORT_ERR';
      throw err;
    }
    const singleReq = buildTranslationMessages({ items: [item], context: rollingContext, promptStyle });
    const singleRaw = await completeChat({ ...singleReq, signal });
    const singleParsed = parseNumberedTranslations(singleRaw, 1);
    if (singleParsed.ok && singleParsed.lines[0]) {
      const translatedText = singleParsed.lines[0];
      results.push({ id: item.id, translatedText });
      rollingContext.push({ text: item.text, translatedText });
      if (rollingContext.length > 3) rollingContext.shift();
    }
  }
  return results;
}

function reserveLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      server.close(err => {
        if (err) reject(err);
        else if (!port) reject(new Error('无法分配本地随机端口。'));
        else resolve(port);
      });
    });
  });
}

function httpLoopbackRequest({ port, token, method, pathname, body = null, timeoutMs = DEFAULT_CHAT_TIMEOUT_MS, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('翻译请求已取消。');
      err.code = 'ABORT_ERR';
      reject(err);
      return;
    }
    const payload = body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const headers = {
      Connection: 'close',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (payload) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = payload.length;
    }

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: pathname,
        method,
        headers,
      },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          cleanup();
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed = null;
          try {
            parsed = text ? JSON.parse(text) : {};
          } catch {
            parsed = { error: text || `HTTP ${res.statusCode}` };
          }
          resolve({ status: res.statusCode || 0, data: parsed });
        });
      }
    );

    const onAbort = () => {
      const err = new Error('翻译请求已取消。');
      err.code = 'ABORT_ERR';
      req.destroy(err);
    };
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`本地翻译引擎请求超时（${pathname}）。`));
    });
    req.on('error', err => {
      cleanup();
      reject(err);
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function isOomStderr(text) {
  return /out\s*of\s*memory|cudaMalloc|failed\s+to\s+allocate|CUDA\s+error|insufficient\s+memory|VRAM|OOM/i.test(String(text || ''));
}

class LocalLlamaTranslator {
  constructor({
    getExecutablePath,
    startTimeoutMs = DEFAULT_START_TIMEOUT_MS,
    chatTimeoutMs = DEFAULT_CHAT_TIMEOUT_MS,
    ctxSize = DEFAULT_CTX_SIZE,
    onUnexpectedExit = () => {},
  }) {
    this.getExecutablePath = getExecutablePath;
    this.startTimeoutMs = startTimeoutMs;
    this.chatTimeoutMs = chatTimeoutMs;
    this.ctxSize = ctxSize;
    this.onUnexpectedExit = onUnexpectedExit;

    this.child = null;
    this.port = 0;
    this.token = '';
    this.pid = null;
    this.loadedModelId = null;
    this.loadedModelPath = null;
    this.activeNgl = null;
    this.stopping = false;
    this.stderrTail = '';
    this.startPromise = null;
  }

  isRunning() {
    return Boolean(this.child && !this.child.killed && this.child.exitCode === null && this.port > 0);
  }

  async _spawnAndWait({ executablePath, modelPath, modelId, ngl }) {
    plainPath(executablePath);
    plainPath(modelPath);
    if (!fs.existsSync(executablePath)) {
      throw new Error('本地翻译运行时未部署（缺少 llama-server.exe）。');
    }
    if (!fs.existsSync(modelPath)) {
      throw new Error('所选本地翻译模型文件不存在。');
    }

    const port = await reserveLoopbackPort();
    const token = crypto.randomBytes(24).toString('hex');
    const args = [
      '--host', '127.0.0.1',
      '--port', String(port),
      '--api-key', token,
      '-m', modelPath,
      '-ngl', String(ngl),
      '-c', String(this.ctxSize),
      '--no-webui',
    ];

    this.stopping = false;
    this.stderrTail = '';

    const child = spawn(executablePath, args, {
      cwd: path.dirname(executablePath),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.port = port;
    this.token = token;
    this.pid = child.pid || null;

    let exitedEarly = null;
    const onData = chunk => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-4096);
    };
    child.stderr.on('data', onData);
    child.stdout.on('data', onData);
    child.once('exit', (code, signal) => {
      exitedEarly = { code, signal };
    });
    child.once('error', err => {
      exitedEarly = { code: 'SPAWN_ERROR', signal: err.message };
    });

    const deadline = Date.now() + this.startTimeoutMs;
    try {
      while (Date.now() < deadline) {
        if (this.stopping) {
          throw new Error('本地翻译引擎启动已取消。');
        }
        if (exitedEarly) {
          const oom = isOomStderr(this.stderrTail);
          const err = new Error(oom
            ? `本地翻译引擎显存不足（-ngl ${ngl}）。`
            : `本地翻译引擎启动失败（退出码 ${exitedEarly.code ?? exitedEarly.signal ?? 'unknown'}）。`);
          err.code = oom ? 'CUDA_OOM' : 'START_FAILED';
          throw err;
        }
        try {
          const res = await httpLoopbackRequest({
            port,
            token,
            method: 'GET',
            pathname: '/health',
            timeoutMs: 2500,
          });
          if (res.status === 200 && (!res.data?.status || res.data.status === 'ok')) {
            this.loadedModelId = modelId;
            this.loadedModelPath = modelPath;
            this.activeNgl = ngl;

            child.once('exit', (code, signal) => {
              if (this.child !== child) return;
              const wasStopping = this.stopping;
              this.child = null;
              this.port = 0;
              this.token = '';
              this.pid = null;
              this.loadedModelId = null;
              this.loadedModelPath = null;
              this.activeNgl = null;
              if (!wasStopping) {
                this.onUnexpectedExit({ code, signal, stderr: this.stderrTail });
              }
            });
            return { port, pid: this.pid, ngl, modelId };
          }
        } catch {
          // 仍在加载模型或监听端口，短暂等待后继续轮询
        }
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      throw new Error('本地翻译引擎启动超时。');
    } catch (error) {
      await this._terminateChild(child);
      if (this.child === child) {
        this.child = null;
        this.port = 0;
        this.token = '';
        this.pid = null;
      }
      throw error;
    }
  }

  async _terminateChild(child) {
    if (!child) return;
    try {
      if (child.exitCode === null && !child.killed) {
        child.kill();
      }
    } catch { /* ignore */ }
    await waitForChildExit(child);
  }

  async ensureLoaded({ modelId, modelPath, device = 'auto' }) {
    if (this.isRunning() && this.loadedModelId === modelId && this.loadedModelPath === modelPath) {
      return { port: this.port, ngl: this.activeNgl, modelId, fallbackNotice: '' };
    }
    if (this.startPromise) return this.startPromise;

    this.startPromise = (async () => {
      if (this.isRunning()) {
        await this.unload();
      }
      const executablePath = await this.getExecutablePath();
      if (!executablePath) {
        throw new Error('便携翻译运行时尚未部署，请先在偏好设置中下载或导入。');
      }

      const nglLadder = device === 'cpu' ? [0] : [99, 24, 0];
      let lastError = null;
      let fallbackNotice = '';

      for (let i = 0; i < nglLadder.length; i++) {
        const ngl = nglLadder[i];
        try {
          const started = await this._spawnAndWait({ executablePath, modelPath, modelId, ngl });
          if (i > 0) {
            fallbackNotice = ngl === 0
              ? '本地翻译模型显存不足，已自动降级为 CPU 推理模式。'
              : `本地翻译模型显存不足，已自动降低 GPU 卸载层数（-ngl ${ngl}）并加载成功。`;
          }
          return { ...started, fallbackNotice };
        } catch (error) {
          lastError = error;
          const canRetry = error?.code === 'CUDA_OOM' && i + 1 < nglLadder.length;
          if (!canRetry) throw error;
        }
      }
      throw lastError || new Error('无法启动本地翻译引擎。');
    })();

    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  async completeChat({ messages, sampling, signal }) {
    if (!this.isRunning()) {
      throw new Error('本地翻译引擎尚未就绪。');
    }
    const res = await httpLoopbackRequest({
      port: this.port,
      token: this.token,
      method: 'POST',
      pathname: '/v1/chat/completions',
      body: {
        model: this.loadedModelId || 'local',
        messages,
        temperature: sampling?.temperature ?? 0.1,
        top_p: sampling?.top_p ?? 0.3,
        frequency_penalty: sampling?.frequency_penalty ?? 0.15,
        max_tokens: sampling?.max_tokens ?? 1024,
        stream: false,
      },
      timeoutMs: this.chatTimeoutMs,
      signal,
    });
    if (res.status !== 200) {
      const detail = res.data?.error?.message || res.data?.error || `HTTP ${res.status}`;
      throw new Error(`本地翻译请求失败：${sanitizeErrorMessage(detail, [this.token])}`);
    }
    const content = res.data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('本地翻译引擎返回了空内容。');
    }
    return content;
  }

  async unload() {
    this.stopping = true;
    const child = this.child;
    await this._terminateChild(child);
    if (this.child !== child) return { ok: true };
    this.child = null;
    this.port = 0;
    this.token = '';
    this.pid = null;
    this.loadedModelId = null;
    this.loadedModelPath = null;
    this.activeNgl = null;
    return { ok: true };
  }

  async shutdown() {
    return this.unload();
  }
}

class OpenAiCompatTranslator {
  constructor({ fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_CHAT_TIMEOUT_MS } = {}) {
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  resolveEndpoint(baseUrl) {
    if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
      throw new Error('请先配置 OpenAI 兼容翻译接口的 Base URL。');
    }
    const parsed = new URL(baseUrl.trim());
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error('翻译 API 地址仅支持不带凭据的 HTTP/HTTPS URL。');
    }
    const normalized = parsed.href.replace(/\/+$/, '');
    if (/\/chat\/completions$/i.test(normalized)) {
      return normalized;
    }
    return `${normalized}/chat/completions`;
  }

  async completeChat({ baseUrl, apiKey = '', model, messages, sampling, signal }) {
    if (typeof this.fetchImpl !== 'function') {
      throw new Error('当前运行环境不支持网络请求。');
    }
    const endpoint = this.resolveEndpoint(baseUrl);
    if (typeof model !== 'string' || !model.trim()) {
      throw new Error('请先配置 OpenAI 兼容翻译接口的模型名称。');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), this.timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    const onParentAbort = () => controller.abort(new Error('aborted'));
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        const err = new Error('翻译请求已取消。');
        err.code = 'ABORT_ERR';
        throw err;
      }
      signal.addEventListener('abort', onParentAbort, { once: true });
    }

    try {
      const headers = {
        'Content-Type': 'application/json; charset=utf-8',
      };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: model.trim(),
          messages,
          temperature: sampling?.temperature ?? 0.15,
          top_p: sampling?.top_p ?? 0.4,
          max_tokens: sampling?.max_tokens ?? 1024,
          stream: false,
        }),
        signal: controller.signal,
      });

      const text = typeof response.text === 'function' ? await response.text() : '';
      let data = null;
      try { data = text ? JSON.parse(text) : {}; } catch { data = null; }

      if (!response.ok) {
        const msg = data?.error?.message || data?.error || `HTTP ${response.status}`;
        throw new Error(`翻译 API 请求失败（HTTP ${response.status}）：${sanitizeErrorMessage(msg, [apiKey])}`);
      }
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        throw new Error('翻译 API 返回了空内容。');
      }
      return content;
    } catch (error) {
      if (signal?.aborted) {
        const abortErr = new Error('翻译请求已取消。');
        abortErr.code = 'ABORT_ERR';
        throw abortErr;
      }
      const safeMsg = sanitizeErrorMessage(error?.message || '翻译请求异常', [apiKey]);
      throw new Error(safeMsg);
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onParentAbort);
    }
  }
}

class LiveAsrTranslatorManager {
  constructor({
    getExecutablePath,
    backend = null,
    fetchImpl = globalThis.fetch,
    idleUnloadUnitMs = 60_000,
    maxConsecutiveCrashes = MAX_CONSECUTIVE_CRASHES,
    logError = () => {},
    onStateChange = () => {},
  } = {}) {
    this.logError = logError;
    this.onStateChange = onStateChange;
    this.idleUnloadUnitMs = idleUnloadUnitMs;
    this.maxConsecutiveCrashes = maxConsecutiveCrashes;

    this.injectedBackend = Boolean(backend);
    this.localBackend = backend || new LocalLlamaTranslator({
      getExecutablePath,
      onUnexpectedExit: info => this._handleUnexpectedCrash(info),
    });
    this.remoteBackend = new OpenAiCompatTranslator({ fetchImpl });

    this.translatorState = 'stopped';
    this.loadedTranslateModelId = null;
    this.activeNgl = null;
    this.fallbackNotice = '';
    this.lastError = '';
    this.busy = false;
    this.idleTimer = null;
    this.idleUnloadMinutes = 10;
    this.lifecycle = new InferenceLifecycle();

    this.consecutiveCrashes = 0;
    this.crashTimestamps = [];
    this.cooldownUntil = 0;
    this.circuitOpen = false;
  }

  getState() {
    return {
      translatorState: this.translatorState,
      loadedTranslateModelId: this.loadedTranslateModelId,
      activeNgl: this.activeNgl,
      fallbackNotice: this.fallbackNotice,
      error: this.lastError,
      busy: this.busy,
      circuitOpen: this.circuitOpen,
    };
  }

  setIdleUnloadMinutes(minutes) {
    const safe = Number.isFinite(minutes) ? Math.max(0, Math.min(120, Math.round(minutes))) : 10;
    if (safe === this.idleUnloadMinutes) return;
    this.idleUnloadMinutes = safe;
    this._refreshIdleTimer();
  }

  resetCircuit() {
    this.consecutiveCrashes = 0;
    this.crashTimestamps = [];
    this.cooldownUntil = 0;
    this.circuitOpen = false;
    if (this.translatorState === 'circuit-open' || this.translatorState === 'error') {
      this.translatorState = 'stopped';
      this.lastError = '';
    }
  }

  _emit(extra = {}) {
    try {
      this.onStateChange({ ...this.getState(), ...extra });
    } catch { /* ignore */ }
  }

  _clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  _refreshIdleTimer() {
    this._clearIdleTimer();
    if (this.idleUnloadMinutes <= 0 || this.busy || !this.loadedTranslateModelId) return;
    const delayMs = this.idleUnloadMinutes * this.idleUnloadUnitMs;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.busy || !this.loadedTranslateModelId) return;
      this.releaseIfIdle().catch(err => this.logError('live-asr translator idle unload', err));
    }, delayMs);
    if (typeof this.idleTimer.unref === 'function') this.idleTimer.unref();
  }

  _handleUnexpectedCrash({ code, signal, stderr } = {}) {
    const now = Date.now();
    this._clearIdleTimer();
    this.busy = false;
    this.loadedTranslateModelId = null;
    this.activeNgl = null;
    this.crashTimestamps = this.crashTimestamps.filter(ts => now - ts <= CRASH_WINDOW_MS);
    this.crashTimestamps.push(now);
    this.consecutiveCrashes += 1;

    if (this.consecutiveCrashes >= this.maxConsecutiveCrashes || this.crashTimestamps.length >= this.maxConsecutiveCrashes) {
      this.circuitOpen = true;
      this.translatorState = 'circuit-open';
      this.lastError = '本地翻译引擎连续异常退出，已触发熔断保护。请检查显存占用或切换轻量模型。';
    } else {
      const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * (2 ** (this.consecutiveCrashes - 1)));
      this.cooldownUntil = now + delay;
      this.translatorState = 'error';
      const detail = stderr ? ` (${sanitizeErrorMessage(stderr).slice(-100)})` : '';
      this.lastError = `本地翻译引擎异常退出（${code ?? signal ?? 'crash'}），将在 ${Math.ceil(delay / 1000)} 秒后允许重试。${detail}`;
    }
    this._emit({ event: 'translator-crash' });
  }

  translateBatch(options) {
    return this.lifecycle.run(() => this._translateBatch(options));
  }

  async _translateBatch({ items, context = [], settings, modelPath = '', signal }) {
    const provider = settings?.translateProvider === 'openai-compat' ? 'openai-compat' : 'local';

    if (provider === 'openai-compat') {
      this.busy = true;
      this.translatorState = 'busy';
      this.lastError = '';
      this._emit();
      try {
        const res = await translateBatchWithFallback({
          items,
          context,
          promptStyle: 'hy-mt',
          signal,
          completeChat: ({ messages, sampling, signal: reqSignal }) => this.remoteBackend.completeChat({
            baseUrl: settings.translateApiBaseUrl,
            apiKey: settings.translateApiKey,
            model: settings.translateApiModel,
            messages,
            sampling,
            signal: reqSignal,
          }),
        });
        this.translatorState = 'ready';
        return res;
      } catch (error) {
        if (error?.code !== 'ABORT_ERR') {
          this.translatorState = 'error';
          this.lastError = sanitizeErrorMessage(error?.message || '远程翻译请求失败。', [settings?.translateApiKey]);
        } else {
          this.translatorState = 'ready';
        }
        throw error;
      } finally {
        this.busy = false;
        this._emit();
      }
    }

    // 本地 llama.cpp 引擎
    if (this.circuitOpen) {
      const err = new Error(this.lastError || '本地翻译引擎已熔断，请重置或切换模型。');
      err.code = 'CIRCUIT_OPEN';
      throw err;
    }
    const waitMs = this.cooldownUntil - Date.now();
    if (waitMs > 0) {
      await new Promise(resolve => setTimeout(resolve, waitMs));
    }

    // 等待旧进程退出或崩溃退避时，当前批次可能已被跳播取消。
    if (signal?.aborted) {
      const err = new Error('翻译任务已取消。');
      err.code = 'ABORT_ERR';
      throw err;
    }
    const modelSpec = getLiveAsrTranslateModel(settings?.translateModelId);
    if (!modelSpec) {
      throw new Error(`未知的本地翻译模型：${String(settings?.translateModelId || '')}`);
    }

    this._clearIdleTimer();
    const needsLoad = !this.localBackend.isRunning?.() || this.loadedTranslateModelId !== modelSpec.id;
    if (needsLoad) {
      this.translatorState = 'loading';
      this.lastError = '';
      this._emit();
      try {
        const loaded = await this.localBackend.ensureLoaded({
          modelId: modelSpec.id,
          modelPath,
          device: settings?.device || 'auto',
        });
        this.loadedTranslateModelId = modelSpec.id;
        this.activeNgl = loaded?.ngl ?? null;
        this.fallbackNotice = loaded?.fallbackNotice || '';
        this.consecutiveCrashes = 0;
        this.crashTimestamps = [];
        this.cooldownUntil = 0;
        this.circuitOpen = false;
      } catch (error) {
        this.translatorState = 'error';
        this.lastError = sanitizeErrorMessage(error?.message || '本地翻译模型加载失败。');
        this._emit({ event: 'translator-error' });
        throw error;
      }
    }

    this.busy = true;
    this.translatorState = 'busy';
    this.lastError = '';
    this._emit();

    try {
      const res = await translateBatchWithFallback({
        items,
        context,
        promptStyle: modelSpec.promptStyle || 'sakura',
        signal,
        completeChat: req => this.localBackend.completeChat(req),
      });
      this.consecutiveCrashes = 0;
      this.crashTimestamps = [];
      this.cooldownUntil = 0;
      this.circuitOpen = false;
      this.translatorState = 'ready';
      return res;
    } catch (error) {
      if (error?.code !== 'ABORT_ERR') {
        this.lastError = sanitizeErrorMessage(error?.message || '本地翻译推理失败。');
        this.translatorState = 'error';
        if (this.localBackend.isRunning && !this.localBackend.isRunning()) {
          this._handleUnexpectedCrash({ code: 'EXITED', stderr: this.lastError });
        }
      } else {
        this.translatorState = this.loadedTranslateModelId ? 'ready' : 'stopped';
      }
      throw error;
    } finally {
      this.busy = false;
      this._refreshIdleTimer();
      this._emit();
    }
  }

  unload() {
    return this.lifecycle.release(() => this._unload());
  }

  releaseIfIdle() {
    return this.lifecycle.release(async () => {
      if (this.busy || !(this.loadedTranslateModelId || this.localBackend.isRunning?.())) return false;
      return Boolean(await this._unload());
    }, { onlyIfIdle: true });
  }

  async _unload({ shutdown = false } = {}) {
    this._clearIdleTimer();
    try {
      if ((shutdown || !this.localBackend.unload) && typeof this.localBackend.shutdown === 'function') {
        await this.localBackend.shutdown();
      } else if (typeof this.localBackend.unload === 'function') {
        await this.localBackend.unload();
      }
    } catch (error) {
      this.logError('live-asr translator unload', error);
      this._refreshIdleTimer();
      return false;
    }
    if (shutdown) this.busy = false;
    this.loadedTranslateModelId = null;
    this.activeNgl = null;
    this.fallbackNotice = '';
    if (this.translatorState !== 'circuit-open') {
      this.translatorState = 'stopped';
    }
    this._emit({ event: shutdown ? 'translator-shutdown' : 'translator-unloaded' });
    return this.getState();
  }

  shutdown() {
    return this.lifecycle.release(() => this._unload({ shutdown: true }));
  }
}

module.exports = {
  SAKURA_SYSTEM_PROMPT,
  HYMT_SYSTEM_PROMPT,
  sanitizeErrorMessage,
  buildTranslationMessages,
  parseNumberedTranslations,
  translateBatchWithFallback,
  LocalLlamaTranslator,
  OpenAiCompatTranslator,
  LiveAsrTranslatorManager,
};
