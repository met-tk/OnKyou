export const MAX_RECENT_SEARCHES = 50;
export const MAX_SEARCH_TERM_LENGTH = 120;

export function sanitizeRecentSearches(value: unknown, limit = MAX_RECENT_SEARCHES): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, MAX_SEARCH_TERM_LENGTH);
    if (!trimmed) continue;
    const key = trimmed.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
    if (result.length >= limit) break;
  }
  return result;
}

export function pushRecentSearch(list: readonly string[], rawTerm: string, limit = MAX_RECENT_SEARCHES): string[] {
  const trimmed = rawTerm.trim().slice(0, MAX_SEARCH_TERM_LENGTH);
  if (!trimmed) return [...list];
  const key = trimmed.toLocaleLowerCase();
  const next = [trimmed, ...list.filter(item => item.trim().toLocaleLowerCase() !== key)];
  return sanitizeRecentSearches(next, limit);
}

export function removeRecentSearch(list: readonly string[], term: string): string[] {
  const key = term.trim().toLocaleLowerCase();
  return list.filter(item => item.trim().toLocaleLowerCase() !== key);
}

export function filterRecentSearches(list: readonly string[], query: string): string[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...list];
  return list.filter(item => item.toLocaleLowerCase().includes(needle));
}
