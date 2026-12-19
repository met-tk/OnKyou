// Both clients receive the same public progress fields from their native updater.
export function isUpdating(phase?: string) {
  return phase === 'downloading' || phase === 'verifying' || phase === 'extracting' || phase === 'installing';
}

export function updateError(message: string) {
  if (/fetch failed|failed to fetch|failed to connect|unable to resolve host|unknownhostexception|networkerror|enotfound|econnreset|connection reset|sslhandshake|sslprotocol|software caused connection abort|unexpected end of stream|socketexception|connectexception|broken pipe|eofexception/i.test(message)) {
    return '无法连接 GitHub，请检查网络或代理后重试。';
  }
  if (/timed? ?out|timeout/i.test(message)) return '连接 GitHub 超时，请检查网络或代理后重试。';
  return message || '更新失败，请稍后重试。';
}

export function formatUpdateSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function releaseNotes(notes: string, version: string) {
  // Keep the notes as plain text. Only the native-validated release link is actionable.
  const lines = notes.split(/\r?\n/).map(line => line
    .replace(/!?\[([^\]]*)\]\(https?:\/\/[^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*|`([^`]+)`/g, '$1$2')
    .trim()).filter(Boolean);
  return lines.length ? lines : [`GitHub 已发布音境 v${version}。`];
}
