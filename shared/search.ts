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
