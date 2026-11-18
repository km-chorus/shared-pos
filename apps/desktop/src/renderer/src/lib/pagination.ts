/** Splits a list into pages for tables. */
export interface Page<T> {
  rows: T[];
  page: number;
  pageCount: number;
  total: number;
  firstIndex: number;
  lastIndex: number;
}

/** Clamps the requested page into range so a filter that shrinks the list never shows an empty page. */
export function paginate<T>(items: T[], page: number, pageSize: number): Page<T> {
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(Math.max(1, page), pageCount);
  const start = (current - 1) * pageSize;
  const rows = items.slice(start, start + pageSize);
  return {
    rows,
    page: current,
    pageCount,
    total: items.length,
    firstIndex: items.length === 0 ? 0 : start + 1,
    lastIndex: start + rows.length,
  };
}
