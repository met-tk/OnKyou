export type WorkSortMode = 'playlist' | 'added' | 'title' | 'recent' | 'rj-asc' | 'rj-desc' | 'release-desc' | 'release-asc';

export interface ParsedWorkCode {
  prefix: string;
  number: bigint;
}

const WORK_CODE_PATTERN = /^(RJ|BJ|VJ)(\d{6,10})$/i;

export function parseWorkCode(raw?: string | null): ParsedWorkCode | null {
  if (typeof raw !== 'string') return null;
  const match = WORK_CODE_PATTERN.exec(raw.trim());
  if (!match) return null;
  return {
    prefix: match[1].toUpperCase(),
    number: BigInt(match[2]),
  };
}

export function compareWorkCode(
  a?: { rjId?: string | null; title?: string | null } | null,
  b?: { rjId?: string | null; title?: string | null } | null,
  direction: 'asc' | 'desc' = 'asc',
): number {
  const codeA = parseWorkCode(a?.rjId);
  const codeB = parseWorkCode(b?.rjId);
  // 无编号作品统一固定排在末尾，不随升降序跑到最前。
  if (!codeA && !codeB) {
    return (a?.title ?? '').localeCompare(b?.title ?? '', 'zh-CN', { numeric: true });
  }
  if (!codeA) return 1;
  if (!codeB) return -1;

  const sign = direction === 'desc' ? -1 : 1;
  if (codeA.prefix !== codeB.prefix) {
    return codeA.prefix.localeCompare(codeB.prefix, 'en') * sign;
  }
  if (codeA.number !== codeB.number) {
    return (codeA.number < codeB.number ? -1 : 1) * sign;
  }
  return (a?.title ?? '').localeCompare(b?.title ?? '', 'zh-CN', { numeric: true });
}

const RELEASE_DATE_PATTERN = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|[\sT])/;

export function parseReleaseDate(raw?: string | null): number | null {
  if (typeof raw !== 'string') return null;
  const match = RELEASE_DATE_PATTERN.exec(raw.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return year * 10000 + month * 100 + day;
}

export function compareReleaseDate(
  a?: { releaseDate?: string | null; title?: string | null } | null,
  b?: { releaseDate?: string | null; title?: string | null } | null,
  direction: 'asc' | 'desc' = 'desc',
): number {
  const dateA = parseReleaseDate(a?.releaseDate);
  const dateB = parseReleaseDate(b?.releaseDate);
  // 无发售日期或非法日期的作品统一固定排在末尾，不随升降序跑到最前。
  if (dateA === null && dateB === null) {
    return (a?.title ?? '').localeCompare(b?.title ?? '', 'zh-CN', { numeric: true });
  }
  if (dateA === null) return 1;
  if (dateB === null) return -1;

  if (dateA !== dateB) {
    return (dateA - dateB) * (direction === 'desc' ? -1 : 1);
  }
  return (a?.title ?? '').localeCompare(b?.title ?? '', 'zh-CN', { numeric: true });
}
