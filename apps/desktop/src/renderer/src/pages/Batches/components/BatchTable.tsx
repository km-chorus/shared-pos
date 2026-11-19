import { ArrowDown, ArrowUp, Eye, SlidersHorizontal } from 'lucide-react';
import { Link } from 'react-router-dom';
import { formatCalendarDate, formatGhc } from '../../../lib/format.js';
import { unitLabel } from '../../../inventory/stock.js';
import type { BatchRow, BatchSortKey, SortDirection } from '../../../inventory/batches.js';
import { describeDaysToExpiry, ExpiryStatusBadge } from './ExpiryStatusBadge.js';
import { nameWithPackaging } from '../../../inventory/packaging.js';
import { StatusBadge } from '../../../components/ui/StatusBadge.js';
import { unavailableText } from '../../../api/batchesApi.js';
import type { Product } from '../../../inventory/types.js';

interface BatchTableProps {
  rows: BatchRow[];
  loading: boolean;
  sortKey: BatchSortKey;
  sortDirection: SortDirection;
  emptyReason: 'none' | 'no-match' | null;
  onSort: (key: BatchSortKey) => void;
  onClear: () => void;
}

const COLUMNS: Array<{ key: string; label: string; sortKey?: BatchSortKey; className: string }> = [
  { key: 'product', label: 'Product', sortKey: 'product', className: 'col-product' },
  { key: 'sku', label: 'SKU', sortKey: 'sku', className: 'col-sku' },
  { key: 'batch', label: 'Batch', sortKey: 'batchNumber', className: 'col-batch' },
  { key: 'qty', label: 'Remaining', sortKey: 'quantity', className: 'col-qty is-end' },
  { key: 'cost', label: 'Cost / unit', sortKey: 'unitCost', className: 'col-cost is-end' },
  { key: 'mfg', label: 'Manufactured', sortKey: 'manufactureDate', className: 'col-mfg' },
  { key: 'expiry', label: 'Expiry date', sortKey: 'expiryDate', className: 'col-expiry' },
  { key: 'status', label: 'Status', sortKey: 'status', className: 'col-status' },
  { key: 'received', label: 'Received', sortKey: 'receivedAt', className: 'col-received' },
  { key: 'actions', label: 'Actions', className: 'col-actions' },
];

const receivedDay = (iso: string) => {
  const date = new Date(iso);
  return formatCalendarDate(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`);
};

export function BatchTable(props: BatchTableProps) {
  return (
    <div className="table-scroll">
      <table className="stock-table batch-list-table" aria-busy={props.loading}>
        <caption className="visually-hidden">Product batches with remaining quantity and expiry</caption>
        <colgroup>{COLUMNS.map((column) => <col key={column.key} className={column.className} />)}</colgroup>
        <thead>
          <tr>
            {COLUMNS.map((column) => {
              const active = column.sortKey === props.sortKey;
              return (
                <th key={column.key} scope="col" className={column.className}
                  aria-sort={column.sortKey ? (active ? (props.sortDirection === 'asc' ? 'ascending' : 'descending') : 'none') : undefined}>
                  {column.sortKey ? (
                    <button type="button" className={`sort-button${active ? ' is-active' : ''}`} onClick={() => props.onSort(column.sortKey!)}>
                      {column.label}
                      {active && (props.sortDirection === 'asc' ? <ArrowUp size={13} aria-hidden="true" /> : <ArrowDown size={13} aria-hidden="true" />)}
                    </button>
                  ) : column.key === 'actions' ? <span className="visually-hidden">{column.label}</span> : column.label}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {props.loading && Array.from({ length: 8 }, (_, index) => (
            <tr key={index} aria-hidden="true" className="skeleton-row">
              {COLUMNS.map((column) => <td key={column.key} className={column.className}><span className="skeleton" /></td>)}
            </tr>
          ))}

          {!props.loading && props.emptyReason && (
            <tr>
              <td colSpan={COLUMNS.length} className="table-empty">
                {props.emptyReason === 'none' ? (
                  <>
                    <p className="table-empty-title">No batches yet</p>
                    <p className="is-muted">Batches are created when stock is received.</p>
                    <Link className="button button-primary" to="/stock/receive">Receive stock</Link>
                  </>
                ) : (
                  <>
                    <p className="table-empty-title">No batches match</p>
                    <button className="button" type="button" onClick={props.onClear}>Clear search and filters</button>
                  </>
                )}
              </td>
            </tr>
          )}

          {!props.loading && props.rows.map(({ batch, product, status, daysToExpiry, available, productName, productSku, unit: rowUnit, unavailable }) => {
            const name = product ? nameWithPackaging(product) : productName ?? 'Unknown product';
            const unit = (product?.unit ?? rowUnit) as Product['unit'] | undefined;
            const held = batch.status === 'quarantined' || batch.status === 'recalled';
            const label = batch.batchNumber ?? 'Untracked stock';
            return (
              <tr key={batch.id} className={batch.quantity <= 0 ? 'is-inactive' : undefined}>
                <td className="col-product">
                  <Link className="row-title is-wrap" to={`/batches/${batch.id}`} title={name}>{name}</Link>
                </td>
                <td className="col-sku num code-text is-muted">{product?.sku ?? productSku ?? '—'}</td>
                <td className="col-batch num code-text">{batch.batchNumber ?? <span className="is-muted">—</span>}</td>
                <td className="col-qty is-end">
                  <span className="num qty-figure">{batch.quantity}</span>
                  {unit && <> <span className="unit-word">{unitLabel(batch.quantity, unit)}</span></>}
                  {batch.quantity <= 0
                    ? <span className="cell-sub">Used up</span>
                    : !available && <span className="cell-sub text-danger">Not for sale{unavailable && unavailable !== 'expired' ? `: ${unavailableText(unavailable)?.toLowerCase()}` : ''}</span>}
                </td>
                <td className="col-cost is-end num">{formatGhc(batch.unitCost)}</td>
                <td className="col-mfg num is-muted">{batch.manufactureDate ? formatCalendarDate(batch.manufactureDate) : '—'}</td>
                <td className="col-expiry">
                  <span className="num">{batch.expiryDate ? formatCalendarDate(batch.expiryDate) : '—'}</span>
                  {daysToExpiry !== null && status !== 'active' && (
                    <span className={`cell-sub num${status === 'expired' ? ' text-danger' : ' text-warning'}`}>{describeDaysToExpiry(daysToExpiry)}</span>
                  )}
                </td>
                <td className="col-status">
                  {held ? <StatusBadge tone="danger">{batch.status === 'recalled' ? 'Recalled' : 'Quarantined'}</StatusBadge> : <ExpiryStatusBadge status={status} />}
                </td>
                <td className="col-received num is-muted">{receivedDay(batch.receivedAt)}</td>
                <td className="col-actions">
                  <div className="row-actions">
                    <Link className="icon-button" to={`/batches/${batch.id}`} aria-label={`View batch ${label} of ${name}`} title="View batch">
                      <Eye size={15} strokeWidth={1.75} />
                    </Link>
                    {batch.quantity > 0 && (
                      <Link className="icon-button" to={`/stock/adjust?product=${batch.productId}${batch.batchNumber ? `&batch=${batch.id}` : ''}`} aria-label={`Adjust batch ${label} of ${name}`} title="Adjust stock">
                        <SlidersHorizontal size={15} strokeWidth={1.75} />
                      </Link>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
