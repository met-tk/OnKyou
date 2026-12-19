export type CopyFieldKind = 'tag' | 'cv' | 'circle';

export function cleanCopyValue(kind: CopyFieldKind, raw: string): string {
  let value = String(raw ?? '').trim();
  value = value.replace(/^[#＃]+\s*/, '');
  if (kind === 'cv') {
    value = value.replace(/^(?:cv|ｃｖ)\s*[.:：・]?\s*/i, '');
  } else if (kind === 'circle') {
    value = value.replace(/^(?:社团|サークル)\s*[.:：]?\s*/i, '');
  }
  return value.trim();
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback for restricted WebViews.
  }
  let textarea: HTMLTextAreaElement | null = null;
  try {
    textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea?.remove();
  }
}
