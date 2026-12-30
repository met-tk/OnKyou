export interface SearchableWork {
  title?: string | null;
  tags?: readonly string[] | null;
  trackNames?: readonly string[] | null;
  rjId?: string | null;
  circle?: string | null;
  cvs?: readonly string[] | null;
  seriesName?: string | null;
}

export const SEARCH_WEIGHTS = {
  tagExact: 100,
  tagPartial: 60,
  titleExact: 50,
  titlePartial: 30,
  trackExact: 20,
  trackPartial: 10,
  fallback: 4,
} as const;

export function tokenizeSearchQuery(rawQuery: string): string[] {
  const tokens = rawQuery
    .trim()
    .toLocaleLowerCase()
    .split(/[\s\u3000]+/)
    .filter(Boolean);
  return [...new Set(tokens)];
}

function scoreSingleToken(token: string, work: SearchableWork): number {
  const tags = work.tags ?? [];
  for (const tag of tags) {
    if (tag.toLocaleLowerCase() === token) return SEARCH_WEIGHTS.tagExact;
  }
  for (const tag of tags) {
    if (tag.toLocaleLowerCase().includes(token)) return SEARCH_WEIGHTS.tagPartial;
  }

  const title = (work.title ?? '').toLocaleLowerCase();
  if (title === token) return SEARCH_WEIGHTS.titleExact;
  if (title.includes(token)) return SEARCH_WEIGHTS.titlePartial;

  const tracks = work.trackNames ?? [];
  for (const track of tracks) {
    if (track.toLocaleLowerCase() === token) return SEARCH_WEIGHTS.trackExact;
  }
  for (const track of tracks) {
    if (track.toLocaleLowerCase().includes(token)) return SEARCH_WEIGHTS.trackPartial;
  }

  const fallbackFields = [
    work.rjId ?? '',
    work.circle ?? '',
    work.seriesName ?? '',
    ...(work.cvs ?? []),
  ];
  for (const field of fallbackFields) {
    if (field.toLocaleLowerCase().includes(token)) return SEARCH_WEIGHTS.fallback;
  }

  return 0;
}

export function scoreWorkSearch(work: SearchableWork, tokens: readonly string[]): number {
  if (!tokens.length) return 0;
  let total = 0;
  for (const token of tokens) {
    const score = scoreSingleToken(token, work);
    if (score === 0) return 0;
    total += score;
  }
  return total;
}

export interface FacetCount {
  value: string;
  count: number;
}

export interface SearchFacetCatalog {
  tags: FacetCount[];
  cvs: FacetCount[];
}

export interface StructuredSearchFilter {
  tags: string[];
  cvs: string[];
}

export const EMPTY_STRUCTURED_FILTER: StructuredSearchFilter = {
  tags: [],
  cvs: [],
};

function aggregateFacetList(works: readonly SearchableWork[], field: 'tags' | 'cvs'): FacetCount[] {
  const counts = new Map<string, { value: string; count: number; variants: Map<string, number> }>();
  for (const work of works) {
    const rawValues = work[field];
    if (!rawValues?.length) continue;
    const seenInWork = new Set<string>();
    for (const raw of rawValues) {
      const value = raw.trim();
      if (!value) continue;
      const key = value.toLocaleLowerCase();
      if (seenInWork.has(key)) continue;
      seenInWork.add(key);
      let entry = counts.get(key);
      if (!entry) {
        entry = { value, count: 0, variants: new Map<string, number>() };
        counts.set(key, entry);
      }
      entry.count += 1;
      const nextVariantCount = (entry.variants.get(value) ?? 0) + 1;
      entry.variants.set(value, nextVariantCount);
      if (value !== entry.value && nextVariantCount > (entry.variants.get(entry.value) ?? 0)) {
        entry.value = value;
      }
    }
  }
  return [...counts.values()]
    .map(({ value, count }) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'zh-CN', { numeric: true }));
}

export function collectSearchFacets(works: readonly SearchableWork[]): SearchFacetCatalog {
  return {
    tags: aggregateFacetList(works, 'tags'),
    cvs: aggregateFacetList(works, 'cvs'),
  };
}

export function filterFacetItems(
  items: readonly FacetCount[],
  rawQuery: string,
  selected?: readonly string[],
): FacetCount[] {
  const needle = rawQuery.trim().toLocaleLowerCase();
  if (!needle) return [...items];
  const selectedKeys = new Set((selected ?? []).map(item => item.trim().toLocaleLowerCase()).filter(Boolean));
  return items.filter(item => {
    const key = item.value.toLocaleLowerCase();
    return key.includes(needle) || selectedKeys.has(key);
  });
}

export function toggleFacetValue(list: readonly string[], rawValue: string): string[] {
  const trimmed = rawValue.trim();
  if (!trimmed) return [...list];
  const key = trimmed.toLocaleLowerCase();
  if (list.some(item => item.trim().toLocaleLowerCase() === key)) {
    return list.filter(item => item.trim().toLocaleLowerCase() !== key);
  }
  return [...list, trimmed];
}

export function hasFacetValue(list: readonly string[], rawValue: string): boolean {
  const key = rawValue.trim().toLocaleLowerCase();
  if (!key) return false;
  return list.some(item => item.trim().toLocaleLowerCase() === key);
}

export function hasStructuredFilter(filter: StructuredSearchFilter | null | undefined): boolean {
  return normalizedFacetSet(filter?.tags).size > 0 || normalizedFacetSet(filter?.cvs).size > 0;
}

function normalizedFacetSet(values: readonly string[] | null | undefined): Set<string> {
  const result = new Set<string>();
  if (!values) return result;
  for (const item of values) {
    const key = item.trim().toLocaleLowerCase();
    if (key) result.add(key);
  }
  return result;
}

function sameNormalizedSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

export function sameStructuredFilter(
  a: StructuredSearchFilter | null | undefined,
  b: StructuredSearchFilter | null | undefined,
): boolean {
  return (
    sameNormalizedSet(normalizedFacetSet(a?.tags), normalizedFacetSet(b?.tags))
    && sameNormalizedSet(normalizedFacetSet(a?.cvs), normalizedFacetSet(b?.cvs))
  );
}

export function matchesStructuredFilter(
  work: SearchableWork,
  filter: StructuredSearchFilter | null | undefined,
): boolean {
  if (!hasStructuredFilter(filter)) return true;
  const requiredTags = normalizedFacetSet(filter?.tags);
  const requiredCvs = normalizedFacetSet(filter?.cvs);
  if (requiredTags.size > 0) {
    const workTags = normalizedFacetSet(work.tags);
    for (const tag of requiredTags) {
      if (!workTags.has(tag)) return false;
    }
  }
  if (requiredCvs.size > 0) {
    const workCvs = normalizedFacetSet(work.cvs);
    for (const cv of requiredCvs) {
      if (!workCvs.has(cv)) return false;
    }
  }
  return true;
}
