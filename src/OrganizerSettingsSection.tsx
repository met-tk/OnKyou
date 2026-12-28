import { useEffect, useMemo, useState } from 'react';
import { FolderOpen, Trash2 } from 'lucide-react';
import type { LibraryAPI, OrganizerMode, OrganizerSettings, ScraperLocale, TagOrderRule } from './types';
import { defaultOrganizer } from './defaults';
import SelectMenu from './SelectMenu';

const localeOptions: { value: ScraperLocale; label: string }[] = [
  { value: 'ja_jp', label: '日文 (ja_jp)' },
  { value: 'zh_cn', label: '简体中文 (zh_cn)' },
  { value: 'zh_tw', label: '繁体中文 (zh_tw)' },
  { value: 'en_us', label: 'English (en_us)' },
  { value: 'ko_kr', label: '韩文 (ko_kr)' },
];

const modeOptions: { value: OrganizerMode; label: string }[] = [
  { value: 'RENAME', label: '原地重命名' },
  { value: 'MOVE', label: '移动至目标根目录' },
  { value: 'LINK', label: '创建目录联接（保留原文件）' },
];

const intervalOptions = [
  { value: '0', label: '不等待 (0 ms)' },
  { value: '350', label: '较快 (350 ms)' },
  { value: '500', label: '默认 (500 ms)' },
  { value: '1000', label: '稳妥 (1000 ms)' },
  { value: '3000', label: '温和 (3000 ms)' },
];

const RESERVED_MAP: Record<string, string> = {
  '\\': '＼', '/': '／', ':': '：', '*': '＊', '?': '？', '"': '＂', '<': '＜', '>': '＞', '|': '｜',
};

function previewSanitize(value: string, fullWidth: boolean) {
  return value
    .replace(/[\\/*?:"<>|]/g, ch => (fullWidth ? RESERVED_MAP[ch] || '' : ''))
    .replace(/ {2,}/g, ' ')
    .trim();
}

function previewDate(pattern: string) {
  return (pattern || '%y%m%d').replace(/%Y/g, '2026').replace(/%y/g, '26').replace(/%m/g, '11').replace(/%d/g, '08');
}

function formatTagRulesText(list: TagOrderRule[]): string {
  return (list || [])
    .map(item => (Array.isArray(item) ? `${item[0]}=${item[1]}` : item))
    .join('\n');
}

function parseTagRulesText(text: string): TagOrderRule[] {
  return text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const idx = line.indexOf('=');
      if (idx > 0 && idx < line.length - 1) {
        return [line.slice(0, idx).trim(), line.slice(idx + 1).trim()];
      }
      return line;
    });
}

function computeTemplatePreview(cfg: OrganizerSettings): string {
  const sampleTitle = cfg.excludeSquareBrackets ? '夜雨耳语' : '【双耳声】夜雨耳语';
  const tagsPool = ['バイノーラル', '癒し', '耳かき', '寝落ち', 'ASMR'];
  const ordered: string[] = [];
  const used = new Set<string>();
  for (const rule of cfg.tagsOrderedList || []) {
    const key = Array.isArray(rule) ? rule[0] : rule;
    const val = Array.isArray(rule) ? rule[1] : rule;
    if (tagsPool.includes(key) && !used.has(key)) {
      ordered.push(val);
      used.add(key);
    }
  }
  for (const tag of tagsPool) {
    if (!used.has(tag)) ordered.push(tag);
  }
  const tagsStr = ordered.slice(0, Math.max(0, cfg.tagsMaxNumber)).join(cfg.delimiter);
  const ageStr = `${cfg.ageCatLeft}${cfg.ageCatMapGen}${cfg.ageCatRight}`;
  const seriesStr = `${cfg.seriesNameLeft}深夜馆${cfg.seriesNameRight}`;
  const cvStr = `${cfg.cvListLeft}${['声优甲', '声优乙'].join(cfg.delimiter)}${cfg.cvListRight}`;
  const map: Record<string, string> = {
    rjcode: 'RJ298293',
    work_name: previewSanitize(sampleTitle, cfg.illegalCharToFullWidth),
    maker_id: 'RG12345',
    maker_name: previewSanitize('音境社团', cfg.illegalCharToFullWidth),
    series_name: previewSanitize(seriesStr, cfg.illegalCharToFullWidth),
    release_date: previewSanitize(previewDate(cfg.releaseDateFormat), cfg.illegalCharToFullWidth),
    cv_list_str: previewSanitize(cvStr, cfg.illegalCharToFullWidth),
    tags_list_str: previewSanitize(tagsStr, cfg.illegalCharToFullWidth),
    age_cat: previewSanitize(ageStr, cfg.illegalCharToFullWidth),
  };
  const tokenRe = /(rjcode|work_name|maker_id|maker_name|series_name|release_date|cv_list_str|tags_list_str|age_cat)/g;
  if (cfg.mode === 'RENAME') {
    return previewSanitize(cfg.template.replace(tokenRe, k => map[k] ?? ''), cfg.illegalCharToFullWidth);
  }
  return cfg.moveTemplate
    .split('/')
    .map(seg => previewSanitize(seg.replace(tokenRe, k => map[k] ?? ''), cfg.illegalCharToFullWidth))
    .filter(Boolean)
    .join('/');
}

interface Props {
  api: LibraryAPI | null;
  value?: OrganizerSettings;
  onSave: (next: OrganizerSettings) => Promise<void>;
  notify: (message: string) => void;
}

export default function OrganizerSettingsSection({ api, value, onSave, notify }: Props) {
  const merged = useMemo(() => ({ ...defaultOrganizer, ...(value || {}) }), [value]);
  const [draft, setDraft] = useState<OrganizerSettings>(merged);
  const [tagText, setTagText] = useState(() => formatTagRulesText(merged.tagsOrderedList));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraft(merged);
    setTagText(formatTagRulesText(merged.tagsOrderedList));
  }, [merged]);

  const commit = async (next: OrganizerSettings) => {
    setBusy(true);
    try {
      await onSave(next);
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
      setDraft(merged);
      setTagText(formatTagRulesText(merged.tagsOrderedList));
    } finally {
      setBusy(false);
    }
  };

  const patchImmediate = (patch: Partial<OrganizerSettings>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    void commit(next);
  };

  const pickRoot = async () => {
    if (!api?.pickMoveRoot) return;
    try {
      const picked = await api.pickMoveRoot();
      if (picked) patchImmediate({ moveRoot: picked });
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    }
  };

  const clearCache = async () => {
    if (!api?.clearMetadataCache) return;
    setBusy(true);
    try {
      await api.clearMetadataCache();
      notify('已清空本地 DLsite 元数据缓存');
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const clearFingerprintCache = async () => {
    if (!api?.clearFingerprintCache) return;
    setBusy(true);
    try {
      await api.clearFingerprintCache();
      notify('已清理作品移动指纹缓存');
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const previewText = useMemo(() => computeTemplatePreview(draft), [draft]);

  return (
    <>
      <h2>资料匹配与文件夹整理</h2>

      <div className="setting-row">
        <div>
          <h3>DLsite 资料语言</h3>
          <p>支持 RJ / BJ / VJ 编号与翻译作品回溯原版社团及系列信息。</p>
        </div>
        <SelectMenu
          label="DLsite 资料语言"
          value={draft.scraperLocale}
          options={localeOptions}
          onChange={locale => patchImmediate({ scraperLocale: locale as ScraperLocale })}
          disabled={busy}
        />
      </div>

      <div className="setting-row">
        <div>
          <h3>批量抓取请求间隔</h3>
          <p>连续请求 DLsite 时的等待间隔；命中本地缓存时不等待。</p>
        </div>
        <div className="organizer-inline-actions">
          <SelectMenu
            label="请求间隔"
            value={String(draft.scraperSleepIntervalMs)}
            options={intervalOptions}
            onChange={ms => patchImmediate({ scraperSleepIntervalMs: Number(ms) })}
            disabled={busy}
          />
          {api?.clearMetadataCache && (
            <button type="button" className="icon-button" title="清除元数据缓存" aria-label="清除元数据缓存" disabled={busy} onClick={() => void clearCache()}>
              <Trash2 size={16} />
            </button>
          )}
        </div>
      </div>

      {api?.clearFingerprintCache && (
        <div className="setting-row">
          <div>
            <h3>作品移动指纹缓存</h3>
            <p>缓存作品内容指纹，用于移动本地文件夹后自动识别并同步自建播放列表与已匹配资料；清理不会影响当前音声库。</p>
          </div>
          <button type="button" className="icon-button" title="清理指纹缓存" aria-label="清理指纹缓存" disabled={busy} onClick={() => void clearFingerprintCache()}>
            <Trash2 size={16} />
          </button>
        </div>
      )}

      <div className="setting-row">
        <div>
          <h3>匹配资料时自动整理文件夹</h3>
          <p>关闭时仅更新库内信息；开启后会在匹配成功时按下方规则重命名、移动或创建联接。</p>
        </div>
        <button
          type="button"
          role="switch"
          className={`toggle-switch ${draft.autoRenameOnMatch ? 'is-on' : ''}`}
          aria-checked={draft.autoRenameOnMatch}
          aria-label="匹配资料时自动整理文件夹"
          disabled={busy}
          onClick={() => patchImmediate({ autoRenameOnMatch: !draft.autoRenameOnMatch })}
        >
          <span className="toggle-thumb" />
        </button>
      </div>

      <div className="setting-row">
        <div>
          <h3>匹配资料时自动设置文件夹图标</h3>
          <p>将作品封面转换为正方形透明图标并写入 Windows desktop.ini。</p>
        </div>
        <button
          type="button"
          role="switch"
          className={`toggle-switch ${draft.autoFolderIconOnMatch ? 'is-on' : ''}`}
          aria-checked={draft.autoFolderIconOnMatch}
          aria-label="匹配资料时自动设置文件夹图标"
          disabled={busy}
          onClick={() => patchImmediate({ autoFolderIconOnMatch: !draft.autoFolderIconOnMatch })}
        >
          <span className="toggle-thumb" />
        </button>
      </div>

      <div className="setting-row">
        <div>
          <h3>文件夹整理模式</h3>
          <p>移动或创建联接时保留源盘外层级并按目标模板分目录归档。</p>
        </div>
        <SelectMenu
          label="文件夹整理模式"
          value={draft.mode}
          options={modeOptions}
          onChange={mode => patchImmediate({ mode: mode as OrganizerMode })}
          disabled={busy}
        />
      </div>

      {draft.mode !== 'RENAME' && (
        <div className="setting-row">
          <div className="organizer-grow">
            <h3>整理目标根目录</h3>
            <p>{draft.moveRoot || '尚未指定目标根目录'}</p>
          </div>
          <button type="button" className="button" onClick={() => void pickRoot()} disabled={busy || !api?.pickMoveRoot}>
            <FolderOpen size={15} />选择目录
          </button>
        </div>
      )}

      <div className="setting-row organizer-column-row">
        <div className="organizer-field-head">
          <h3>{draft.mode === 'RENAME' ? '命名模板' : '目标路径模板'}</h3>
          <p>可用字段：rjcode, work_name, maker_id, maker_name, series_name, release_date, cv_list_str, tags_list_str, age_cat</p>
        </div>
        <input
          className="organizer-input"
          aria-label={draft.mode === 'RENAME' ? '命名模板' : '目标路径模板'}
          value={draft.mode === 'RENAME' ? draft.template : draft.moveTemplate}
          onChange={e => setDraft(prev => prev.mode === 'RENAME' ? { ...prev, template: e.target.value } : { ...prev, moveTemplate: e.target.value })}
          onBlur={() => void commit(draft)}
          disabled={busy}
        />
        <div className="organizer-preview">
          <span>预览</span>
          <code>{previewText}</code>
        </div>
      </div>

      <div className="setting-row">
        <div>
          <h3>手动整理时写入文件夹图标</h3>
          <p>执行单条或批量整理时同时生成 @folder-icon 图标与 desktop.ini。</p>
        </div>
        <button
          type="button"
          role="switch"
          className={`toggle-switch ${draft.makeFolderIcon ? 'is-on' : ''}`}
          aria-checked={draft.makeFolderIcon}
          aria-label="手动整理时写入文件夹图标"
          disabled={busy}
          onClick={() => patchImmediate({ makeFolderIcon: !draft.makeFolderIcon })}
        >
          <span className="toggle-thumb" />
        </button>
      </div>

      <div className="setting-row">
        <div>
          <h3>移除作品标题中的【】内容</h3>
          <p>整理命名时自动剔除作品名内的全角方括号前缀或后缀标记。</p>
        </div>
        <button
          type="button"
          role="switch"
          className={`toggle-switch ${draft.excludeSquareBrackets ? 'is-on' : ''}`}
          aria-checked={draft.excludeSquareBrackets}
          aria-label="移除作品标题中的【】内容"
          disabled={busy}
          onClick={() => patchImmediate({ excludeSquareBrackets: !draft.excludeSquareBrackets })}
        >
          <span className="toggle-thumb" />
        </button>
      </div>

      <div className="setting-row">
        <div>
          <h3>非法字符转为全角符号</h3>
          <p>开启时把 \ / : * ? &quot; &lt; &gt; | 转为全角；关闭时直接删除。</p>
        </div>
        <button
          type="button"
          role="switch"
          className={`toggle-switch ${draft.illegalCharToFullWidth ? 'is-on' : ''}`}
          aria-checked={draft.illegalCharToFullWidth}
          aria-label="非法字符转为全角符号"
          disabled={busy}
          onClick={() => patchImmediate({ illegalCharToFullWidth: !draft.illegalCharToFullWidth })}
        >
          <span className="toggle-thumb" />
        </button>
      </div>

      <details className="organizer-advanced">
        <summary>高级命名与图标规则</summary>
        <div className="organizer-grid">
          <label>
            <span>日期格式</span>
            <input value={draft.releaseDateFormat} onChange={e => setDraft(prev => ({ ...prev, releaseDateFormat: e.target.value }))} onBlur={() => void commit(draft)} />
          </label>
          <label>
            <span>列表分隔符</span>
            <input value={draft.delimiter} onChange={e => setDraft(prev => ({ ...prev, delimiter: e.target.value }))} onBlur={() => void commit(draft)} />
          </label>
          <label>
            <span>CV 左括符</span>
            <input value={draft.cvListLeft} onChange={e => setDraft(prev => ({ ...prev, cvListLeft: e.target.value }))} onBlur={() => void commit(draft)} />
          </label>
          <label>
            <span>CV 右括符</span>
            <input value={draft.cvListRight} onChange={e => setDraft(prev => ({ ...prev, cvListRight: e.target.value }))} onBlur={() => void commit(draft)} />
          </label>
          <label>
            <span>系列左括符</span>
            <input value={draft.seriesNameLeft} onChange={e => setDraft(prev => ({ ...prev, seriesNameLeft: e.target.value }))} onBlur={() => void commit(draft)} />
          </label>
          <label>
            <span>系列右括符</span>
            <input value={draft.seriesNameRight} onChange={e => setDraft(prev => ({ ...prev, seriesNameRight: e.target.value }))} onBlur={() => void commit(draft)} />
          </label>
          <label>
            <span>全年龄映射</span>
            <input value={draft.ageCatMapGen} onChange={e => setDraft(prev => ({ ...prev, ageCatMapGen: e.target.value }))} onBlur={() => void commit(draft)} />
          </label>
          <label>
            <span>R15 映射</span>
            <input value={draft.ageCatMapR15} onChange={e => setDraft(prev => ({ ...prev, ageCatMapR15: e.target.value }))} onBlur={() => void commit(draft)} />
          </label>
          <label>
            <span>R18 映射</span>
            <input value={draft.ageCatMapR18} onChange={e => setDraft(prev => ({ ...prev, ageCatMapR18: e.target.value }))} onBlur={() => void commit(draft)} />
          </label>
          <label>
            <span>标签最大数量 (0-50)</span>
            <input
              type="number"
              min={0}
              max={50}
              value={draft.tagsMaxNumber}
              onChange={e => setDraft(prev => ({ ...prev, tagsMaxNumber: Number(e.target.value) }))}
              onBlur={() => void commit(draft)}
            />
          </label>
        </div>

        <div className="organizer-toggles-inline">
          <label className="organizer-check">
            <input type="checkbox" checked={draft.ageCatIgnoreR18} onChange={e => patchImmediate({ ageCatIgnoreR18: e.target.checked })} />
            <span>R18 作品省略年龄标签</span>
          </label>
          <label className="organizer-check">
            <input type="checkbox" checked={!draft.removeJpgFile} onChange={e => patchImmediate({ removeJpgFile: !e.target.checked })} />
            <span>同时在目录内保留 cover.jpg</span>
          </label>
        </div>

        <label className="organizer-tags-box">
          <span>优先标签与别名映射（每行一项，支持 原标签=替换名）</span>
          <textarea
            rows={4}
            value={tagText}
            onChange={e => setTagText(e.target.value)}
            onBlur={() => patchImmediate({ tagsOrderedList: parseTagRulesText(tagText) })}
            placeholder={'バイノーラル=环绕音\n癒し\nASMR'}
          />
        </label>
      </details>
    </>
  );
}
