import { useState, type ReactNode } from 'react';
import { Download } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Pagination } from '../../../components/ui/Pagination.js';
import { downloadCsv } from '../../../lib/csv.js';
import { paginate } from '../../../lib/pagination.js';
import { displayValue, tableToCsv, type ReportColumn } from '../utils/reportTables.js';

interface ReportTableProps<T> {
  id: string;
  title: string;
  description?: ReactNode;
  columns: Array<ReportColumn<T>>;
  rows: T[];
  rowKey: (row: T) => string;
  /** File name without extension; the export holds exactly these rows and columns. */
  fileName: string;
  emptyText: string;
  /** Long tables page; the export always holds every row. */
  pageSize?: number;
  /** Column widths by column key, for fixed layouts. */
  widths?: Record<string, string>;
  onExported?: (message: string) => void;
}

const END_KINDS = new Set(['money', 'int', 'percent']);

/** A report table with its own CSV export. Values on screen and in the file come from the same column definitions. */
export function ReportTable<T>({ id, title, description, columns, rows, rowKey, fileName, emptyText, pageSize, widths, onExported }: ReportTableProps<T>) {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(pageSize ?? rows.length);
  const paged = pageSize ? paginate(rows, page, size) : null;
  const visible = paged ? paged.rows : rows;

  const exportCsv = () => {
    downloadCsv(tableToCsv(columns, rows), `${fileName}.csv`);
    onExported?.(`Exported ${rows.length} ${rows.length === 1 ? 'row' : 'rows'} of “${title}” to CSV.`);
  };

  return (
    <section className="card stock-card-main report-table-card" aria-labelledby={`${id}-title`}>
      <div className="report-table-head">
        <div>
          <h2 className="card-title" id={`${id}-title`}>{title}</h2>
          {description && <p className="report-table-note">{description}</p>}
        </div>
        <button className="button button-small" type="button" onClick={exportCsv} disabled={rows.length === 0}>
          <Download size={15} strokeWidth={1.75} aria-hidden="true" />
          Export CSV
        </button>
      </div>
      <div className="table-scroll">
        <table className="stock-table report-table">
          {widths && <colgroup>{columns.map((column) => <col key={column.key} style={widths[column.key] ? { width: widths[column.key] } : undefined} />)}</colgroup>}
          <thead>
            <tr>
              {columns.map((column) => <th key={column.key} scope="col" className={END_KINDS.has(column.kind) ? 'is-end' : undefined}>{column.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={columns.length} className="table-empty"><p className="table-empty-title">{emptyText}</p></td></tr>
            )}
            {visible.map((row) => (
              <tr key={rowKey(row)}>
                {columns.map((column) => {
                  const text = displayValue(column, row);
                  const missing = column.value(row) === null;
                  const href = column.link?.(row) ?? null;
                  return (
                    <td key={column.key} className={[END_KINDS.has(column.kind) ? 'is-end' : '', column.kind === 'text' ? '' : 'num', missing ? 'is-muted' : '', column.kind === 'code' ? 'code-text' : ''].filter(Boolean).join(' ') || undefined}>
                      {column.kind === 'percent' && !missing ? (
                        <span className="share-cell">
                          <span className="share-bar" aria-hidden="true"><span style={{ width: `${Math.min(Number(column.value(row)), 100)}%` }} /></span>
                          <span>{text}</span>
                        </span>
                      ) : href ? (
                        <Link className="report-link" to={href}>{text}</Link>
                      ) : column.kind === 'text' ? <span className="truncate" title={text}>{text}</span> : text}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {paged && rows.length > (pageSize ?? 0) && (
        <Pagination
          page={paged.page}
          pageCount={paged.pageCount}
          total={paged.total}
          firstIndex={paged.firstIndex}
          lastIndex={paged.lastIndex}
          pageSize={size}
          pageSizeOptions={[pageSize!, pageSize! * 2, pageSize! * 5]}
          itemLabel="rows"
          onPageChange={setPage}
          onPageSizeChange={(next) => { setSize(next); setPage(1); }}
        />
      )}
    </section>
  );
}
