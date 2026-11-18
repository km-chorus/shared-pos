import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationProps {
  page: number;
  pageCount: number;
  total: number;
  firstIndex: number;
  lastIndex: number;
  pageSize?: number;
  pageSizeOptions?: readonly number[];
  itemLabel: string;
  onPageChange: (page: number) => void;
  /** Omit to hide the rows-per-page control. */
  onPageSizeChange?: (size: number) => void;
}

/** Page numbers to show: always the first and last, the current page and its neighbours, with gaps between. */
function visiblePages(page: number, pageCount: number): Array<number | 'gap'> {
  const pages = new Set([1, pageCount, page - 1, page, page + 1].filter((value) => value >= 1 && value <= pageCount));
  const sorted = [...pages].sort((a, b) => a - b);
  const result: Array<number | 'gap'> = [];
  sorted.forEach((value, index) => {
    if (index > 0 && value - sorted[index - 1]! > 1) result.push('gap');
    result.push(value);
  });
  return result;
}

export function Pagination(props: PaginationProps) {
  const { page, pageCount } = props;
  return (
    <nav className="pagination" aria-label={`${props.itemLabel} pages`}>
      <p className="pagination-range num" aria-live="polite">
        {props.total === 0 ? `No ${props.itemLabel}` : `${props.firstIndex}–${props.lastIndex} of ${props.total}`}
      </p>
      <div className="pagination-controls">
        {props.onPageSizeChange && props.pageSizeOptions && (
          <label className="pagination-size">
            <span>Rows per page</span>
            <select value={props.pageSize} onChange={(event) => props.onPageSizeChange?.(Number(event.target.value))}>
              {props.pageSizeOptions.map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>
        )}
        <div className="pagination-pages">
          <button className="icon-button" type="button" onClick={() => props.onPageChange(page - 1)} disabled={page <= 1} aria-label="Previous page">
            <ChevronLeft size={16} />
          </button>
          {visiblePages(page, pageCount).map((value, index) => value === 'gap'
            ? <span key={`gap-${index}`} className="pagination-gap" aria-hidden="true">…</span>
            : (
              <button
                key={value}
                type="button"
                className={`pagination-page num${value === page ? ' is-current' : ''}`}
                aria-current={value === page ? 'page' : undefined}
                aria-label={`Page ${value}`}
                onClick={() => props.onPageChange(value)}
              >
                {value}
              </button>
            ))}
          <button className="icon-button" type="button" onClick={() => props.onPageChange(page + 1)} disabled={page >= pageCount} aria-label="Next page">
            <ChevronRight size={16} />
          </button>
        </div>
      </div>
    </nav>
  );
}
