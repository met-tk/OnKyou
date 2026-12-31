export type OrganizePreviewStatus = 'ready' | 'unchanged' | 'conflict' | 'skip';

export interface OrganizePreviewStatusItem {
  status: OrganizePreviewStatus;
}

const STATUS_PRIORITY: Record<OrganizePreviewStatus, number> = {
  ready: 0,
  conflict: 1,
  skip: 2,
  unchanged: 3,
};

export interface OrganizePreviewViewOptions {
  hideUnchanged?: boolean;
  limit?: number;
}

export interface OrganizePreviewView<T extends OrganizePreviewStatusItem> {
  visibleItems: T[];
  displayedItems: T[];
  hiddenUnchangedCount: number;
  truncatedCount: number;
}

export function buildOrganizePreviewView<T extends OrganizePreviewStatusItem>(
  items: readonly T[],
  options: OrganizePreviewViewOptions = {},
): OrganizePreviewView<T> {
  const hideUnchanged = options.hideUnchanged ?? true;
  const limit = options.limit ?? 120;
  let hiddenUnchangedCount = 0;
  const filtered: T[] = [];
  for (const item of items) {
    if (hideUnchanged && item.status === 'unchanged') {
      hiddenUnchangedCount++;
      continue;
    }
    filtered.push(item);
  }
  const visibleItems = filtered
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const diff = (STATUS_PRIORITY[a.item.status] ?? 99) - (STATUS_PRIORITY[b.item.status] ?? 99);
      return diff !== 0 ? diff : a.index - b.index;
    })
    .map(entry => entry.item);
  const displayedItems = limit >= 0 ? visibleItems.slice(0, limit) : visibleItems;
  const truncatedCount = Math.max(0, visibleItems.length - displayedItems.length);
  return {
    visibleItems,
    displayedItems,
    hiddenUnchangedCount,
    truncatedCount,
  };
}
