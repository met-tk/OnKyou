'use strict';

const path = require('node:path');

const SUBTITLE = new Set(['.lrc', '.vtt', '.srt', '.ass', '.ssa']);
const AUDIO_EXT_RE = /\.(?:mp3|wav|flac|m4a|ogg|opus|aac|wma|mp4|m4v|mkv|webm|mov|avi|ts|mts|m2t|m2ts)$/i;
const LANG_SUFFIX_RE = /(?:[._\-\s]+|\s*[\[(【（]\s*)(?:zh(?:[-_](?:cn|tw|hk|hans|hant))?|chs|cht|sc|tc|cn|tw|ja|jp|jpn|en|eng|ko|kor|中文|简体|繁体|繁體|日文|日语|日本語|中字|双语|雙語|双语字幕|字幕|歌词|歌詞)(?:\s*[\])】）])?$/i;
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const LIVE_EXPORT_RE = /\.onkyou\.(?:original|translated|bilingual)\.srt$/i;

function isSubtitleExtension(extension) {
  return typeof extension === 'string' && SUBTITLE.has(extension.toLowerCase());
}

function scoreDecodedText(text) {
  let score = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0xfffd) score -= 100;
    else if ((code >= 0x00 && code <= 0x08) || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f) || code === 0x7f) score -= 10;
    else if (code >= 0x3040 && code <= 0x30ff) score += 4;
    else if ('，。！？、「」『』（）…—～；：'.includes(text[i])) score += 3;
    else if (code >= 0x4e00 && code <= 0x9fff) score += 1;
  }
  return score;
}

function decodeTextBuffer(buffer) {
  if (!buffer || buffer.length === 0) return '';
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    const sliced = buffer.subarray(3);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(sliced); }
    catch { return new TextDecoder('utf-8').decode(sliced); }
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buffer.subarray(2));
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buffer.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch { /* 尝试常见的中日文单/双字节编码 */ }

  let gbFatal = null;
  let sjisFatal = null;
  try { gbFatal = new TextDecoder('gb18030', { fatal: true }).decode(buffer); } catch { /* ignore */ }
  try { sjisFatal = new TextDecoder('shift_jis', { fatal: true }).decode(buffer); } catch { /* ignore */ }
  if (gbFatal !== null && sjisFatal === null) return gbFatal;
  if (sjisFatal !== null && gbFatal === null) return sjisFatal;

  const gb = gbFatal ?? new TextDecoder('gb18030').decode(buffer);
  const sjis = sjisFatal ?? new TextDecoder('shift_jis').decode(buffer);
  const gbScore = scoreDecodedText(gb);
  const sjisScore = scoreDecodedText(sjis);
  if (gbScore > sjisScore) return gb;
  if (sjisScore > gbScore) return sjis;
  return /[\u3040-\u30ff]/.test(sjis) ? sjis : gb;
}

function fractionToMs(fraction) {
  if (!fraction) return 0;
  if (fraction.length === 1) return Number(fraction) * 100;
  if (fraction.length === 2) return Number(fraction) * 10;
  return Number(fraction.slice(0, 3));
}

function parseClockTimestamp(token) {
  const match = /^(?:(\d+):)?(\d{1,3}):(\d{2})(?:[.,:](\d{1,3}))?$/.exec(token.trim());
  if (!match) return null;
  const hours = match[1] !== undefined ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const ms = fractionToMs(match[4]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds) || !Number.isFinite(ms)) return null;
  return ((hours * 3600) + (minutes * 60) + seconds) * 1000 + ms;
}

function pushMergedCue(cues, seenLines, startMs, endMs, text, matchWindowMs = 0) {
  const last = cues.at(-1);
  const sameSlot = last && (matchWindowMs > 0
    ? Math.abs(startMs - last.startMs) <= matchWindowMs
    : last.startMs === startMs && last.endMs === endMs);
  if (sameSlot) {
    let seen = seenLines.get(last);
    if (!seen) {
      seen = new Set(last.text.split('\n'));
      seenLines.set(last, seen);
    }
    const parts = text.split('\n');
    const additions = [];
    for (const part of parts) {
      if (part && !seen.has(part)) {
        seen.add(part);
        additions.push(part);
      }
    }
    if (additions.length) last.text = `${last.text}\n${additions.join('\n')}`;
    return;
  }
  const cue = { startMs, endMs, text };
  seenLines.set(cue, new Set(text.split('\n')));
  cues.push(cue);
}

function hasAssDrawing(text) {
  const blocks = text.match(/\{\\[^{}]*\}/g);
  return Boolean(blocks && blocks.some(tag => /\\p[1-9](?![a-z])/i.test(tag)));
}

function parseLrc(normalized) {
  const lines = normalized.split('\n');
  let offsetMs = 0;
  for (const line of lines) {
    const offsetMatch = /^\[\s*offset\s*:\s*([+-]?\d+)\s*\]$/i.exec(line.trim());
    if (offsetMatch) offsetMs = Number(offsetMatch[1]) || 0;
  }
  const timeTagRe = /\[(?:(\d+):)?(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  const inlineKaraokeRe = /<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g;
  const rawItems = [];
  let order = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    timeTagRe.lastIndex = 0;
    const timestamps = [];
    let match;
    while ((match = timeTagRe.exec(trimmed)) !== null) {
      const hours = match[1] !== undefined ? Number(match[1]) : 0;
      const minutes = Number(match[2]);
      const seconds = Number(match[3]);
      const ms = fractionToMs(match[4]);
      const rawMs = ((hours * 3600) + (minutes * 60) + seconds) * 1000 + ms;
      timestamps.push(Math.max(0, rawMs - offsetMs));
    }
    if (!timestamps.length) continue;
    timeTagRe.lastIndex = 0;
    const text = trimmed.replace(timeTagRe, '').replace(inlineKaraokeRe, '').trim();
    for (const startMs of timestamps) {
      rawItems.push({ startMs, text, order: order++ });
    }
  }

  rawItems.sort((a, b) => a.startMs - b.startMs || a.order - b.order);
  const cues = [];
  const seenLines = new WeakMap();
  for (const item of rawItems) {
    const last = cues.at(-1);
    if (!item.text) {
      if (last && last.endMs === null && item.startMs > last.startMs) last.endMs = item.startMs;
      continue;
    }
    pushMergedCue(cues, seenLines, item.startMs, null, item.text, 5);
  }
  return cues;
}

function cleanCueMarkup(text) {
  return text
    .replace(/\{[^{}]*\}/g, '')
    .replace(/<[^<>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n');
}

function parseSrtOrVtt(normalized) {
  const blocks = normalized.replace(/[ \t]+\n/g, '\n').split(/\n{2,}/);
  const rawItems = [];
  let order = 0;

  for (const block of blocks) {
    const lines = block.split('\n').map(line => line.trimEnd());
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines.at(-1).trim()) lines.pop();
    if (!lines.length) continue;

    const head = lines[0].trim();
    if (/^(?:WEBVTT(?:\s|$)|NOTE(?:\s|$)|STYLE(?:\s|$)|REGION(?:\s|$))/i.test(head)) continue;

    const arrowIndex = lines.findIndex(line => line.includes('-->'));
    if (arrowIndex < 0) continue;

    const timingMatch = /^(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/.exec(lines[arrowIndex].trim());
    if (!timingMatch) continue;
    const startMs = parseClockTimestamp(timingMatch[1]);
    const endMs = parseClockTimestamp(timingMatch[2]);
    if (startMs === null || endMs === null || endMs < startMs) continue;

    const text = cleanCueMarkup(lines.slice(arrowIndex + 1).join('\n'));
    if (!text) continue;
    rawItems.push({ startMs, endMs, text, order: order++ });
  }

  rawItems.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.order - b.order);
  const cues = [];
  const seenLines = new WeakMap();
  for (const item of rawItems) {
    pushMergedCue(cues, seenLines, item.startMs, item.endMs, item.text);
  }
  return cues;
}

function splitAssFields(body, fieldCount) {
  const fields = [];
  let cursor = 0;
  for (let i = 0; i < fieldCount - 1; i++) {
    const comma = body.indexOf(',', cursor);
    if (comma < 0) {
      fields.push(body.slice(cursor));
      return fields;
    }
    fields.push(body.slice(cursor, comma));
    cursor = comma + 1;
  }
  fields.push(body.slice(cursor));
  return fields;
}

function parseAss(normalized) {
  const lines = normalized.split('\n');
  let section = '';
  let formatFields = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
  const rawItems = [];
  let order = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;
    if (/^\[[^\]]+\]$/.test(line)) {
      section = line.toLowerCase();
      continue;
    }
    if (section && section !== '[events]') continue;
    if (/^Format:/i.test(line)) {
      const parsed = line.slice(7).split(',').map(part => part.trim().toLowerCase()).filter(Boolean);
      if (parsed.includes('start') && parsed.includes('end') && parsed.includes('text')) formatFields = parsed;
      continue;
    }
    if (!/^Dialogue:/i.test(line)) continue;

    const startIndex = formatFields.indexOf('start');
    const endIndex = formatFields.indexOf('end');
    const textIndex = formatFields.indexOf('text');
    if (startIndex < 0 || endIndex < 0 || textIndex < 0) continue;

    const fields = splitAssFields(line.slice(9).trimStart(), formatFields.length);
    if (fields.length <= Math.max(startIndex, endIndex, textIndex)) continue;

    const startMs = parseClockTimestamp(fields[startIndex]);
    const endMs = parseClockTimestamp(fields[endIndex]);
    if (startMs === null || endMs === null || endMs < startMs) continue;

    const rawText = fields[textIndex];
    if (hasAssDrawing(rawText)) continue;
    const text = rawText
      .replace(/\\N|\\n/g, '\n')
      .replace(/\\h/g, ' ')
      .replace(/\{[^{}]*\}/g, '')
      .split('\n')
      .map(part => part.trim())
      .filter(Boolean)
      .join('\n');
    if (!text) continue;
    rawItems.push({ startMs, endMs, text, order: order++ });
  }

  rawItems.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.order - b.order);
  const cues = [];
  const seenLines = new WeakMap();
  for (const item of rawItems) {
    pushMergedCue(cues, seenLines, item.startMs, item.endMs, item.text);
  }
  return cues;
}

function parseSubtitle(rawText, extension) {
  const ext = String(extension || '').toLowerCase();
  const format = ext.replace(/^\./, '');
  const normalized = String(rawText || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

  let cues = [];
  if (ext === '.lrc') cues = parseLrc(normalized);
  else if (ext === '.vtt' || ext === '.srt') cues = parseSrtOrVtt(normalized);
  else if (ext === '.ass' || ext === '.ssa') cues = parseAss(normalized);

  if (cues.length > 0) return { format, timed: true, cues };

  const plainLines = normalized
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(text => ({ startMs: -1, endMs: null, text }));
  return { format, timed: false, cues: plainLines };
}

function stripSubtitleStem(fileName) {
  let stem = fileName.replace(/\.(?:lrc|vtt|srt|ass|ssa)$/i, '');
  if (AUDIO_EXT_RE.test(stem)) stem = stem.replace(AUDIO_EXT_RE, '');
  return stem;
}

function stripLanguageSuffix(stem) {
  let current = stem.trim();
  for (let i = 0; i < 3; i++) {
    const next = current.replace(LANG_SUFFIX_RE, '').trim();
    if (!next || next === current) break;
    current = next;
  }
  return current;
}

function normalizeStem(stem) {
  return stem
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_\-・·.,!?！？。、「」『』【】\[\]()（）~～:：'"]+/g, '');
}

function extractTrackNumber(stem) {
  const match = /^(?:track|tr|disc|cd|part|no\.?)?\s*0*(\d{1,4})(?=$|[^0-9])/i.exec(stem.trim());
  return match ? String(Number(match[1])) : null;
}

function sharedPrefixDepth(parentA, parentB) {
  if (!parentA || !parentB) return 0;
  const partsA = parentA.split('/');
  const partsB = parentB.split('/');
  const limit = Math.min(partsA.length, partsB.length);
  let depth = 0;
  for (let i = 0; i < limit; i++) {
    if (partsA[i].toLowerCase() !== partsB[i].toLowerCase()) break;
    depth++;
  }
  return depth;
}

function matchSubtitles(entries, trackPath) {
  const subtitles = (Array.isArray(entries) ? entries : []).filter(entry => entry.type === 'text' && isSubtitleExtension(entry.extension));
  if (!subtitles.length) return [];

  const trackParent = trackPath.includes('/') ? trackPath.slice(0, trackPath.lastIndexOf('/')) : '';
  const trackBase = path.posix.basename(trackPath);
  const trackStem = trackBase.replace(/\.[^.]+$/, '');
  const trackNorm = normalizeStem(stripLanguageSuffix(trackStem));
  const trackNumber = extractTrackNumber(trackStem);

  const scored = subtitles.filter(sub => {
    if (!LIVE_EXPORT_RE.test(sub.name)) return true;
    const source = sub.name.replace(LIVE_EXPORT_RE, '');
    return sub.parent === trackParent && (source.toLowerCase() === trackBase.toLowerCase()
      || (trackBase.length > 220 && source.startsWith(trackBase.slice(0, 200) + '~')));
  }).map(sub => {
    const subStem = stripSubtitleStem(sub.name);
    const subCleanStem = stripLanguageSuffix(subStem);
    const subNorm = normalizeStem(subCleanStem);
    const subNumber = extractTrackNumber(subCleanStem);
    const sameDir = sub.parent === trackParent;
    const prefixDepth = sharedPrefixDepth(sub.parent, trackParent);

    let score = 0;
    if (subStem.toLowerCase() === trackStem.toLowerCase()) {
      score = 100 + (sameDir ? 20 : prefixDepth * 5);
    } else if (subCleanStem.toLowerCase() === trackStem.toLowerCase()) {
      score = 90 + (sameDir ? 20 : prefixDepth * 5);
    } else if (trackNorm && subNorm === trackNorm) {
      score = 80 + (sameDir ? 15 : prefixDepth * 5);
    } else if (trackNorm && subNorm && Math.min(trackNorm.length, subNorm.length) >= 4 && (subNorm.startsWith(trackNorm) || trackNorm.startsWith(subNorm))) {
      score = 60 + (sameDir ? 10 : prefixDepth * 5);
    } else if (trackNumber && subNumber && trackNumber === subNumber) {
      score = 40 + (sameDir ? 10 : prefixDepth * 5);
    }

    // A generated file can contain discontinuous progress. Keep it selectable
    // without treating it as an external subtitle that preempts live playback.
    if (LIVE_EXPORT_RE.test(sub.name)) score = 0;
    if (score > 0) {
      const hint = `${sub.parent}/${sub.name}`.toLowerCase();
      if (/(?:^|[._\-\s/\[【（])(chs|sc|zh[-_]?cn|简体|简中|中文|中字)(?=$|[._\-\s/\]】）])/i.test(hint)) score += 2;
      else if (/(?:^|[._\-\s/\[【（])(cht|tc|zh[-_]?tw|繁体|繁體)(?=$|[._\-\s/\]】）])/i.test(hint)) score += 1;
    }

    const format = sub.extension.toLowerCase().replace(/^\./, '');
    const label = sub.parent && sub.parent !== trackParent ? `${sub.parent} / ${sub.name}` : sub.name;
    return {
      path: sub.path,
      name: sub.name,
      parent: sub.parent,
      extension: sub.extension,
      format,
      label,
      matched: score > 0,
      score,
    };
  });

  scored.sort((a, b) => Number(b.matched) - Number(a.matched) || b.score - a.score || collator.compare(a.path, b.path));
  return scored;
}

module.exports = {
  SUBTITLE,
  isSubtitleExtension,
  decodeTextBuffer,
  parseSubtitle,
  matchSubtitles,
};
