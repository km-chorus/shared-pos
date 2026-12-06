import { ArrowDown, ArrowUp, Eye, SlidersHorizontal } from 'lucide-react';
import { useIsOwner } from '../../../auth/AuthProvider.js';
import { Link } from 'react-router-dom';
import { formatDateTime, formatGhc } from '../../../lib/format.js';
import { unitLabel } from '../../../inventory/stock.js';
import type { InventoryRow, InventorySortKey, SortDirection } from '../utils/inventoryQuery.js';
import { StockStatusBadge } from './StockStatusBadge.js';
import { agroSummary } from '../../../inventory/packaging.js';

interface InventoryTableProps {
  rows: InventoryRow[];
  loading: boolean;
  sortKey: InventorySortKey;
  sortDirection: SortDirection;
  emptyReason: 'none' | 'no-match' | null;
  onSort: (key: InventorySortKey) => void;
  onClear: () => void;
}

const ALL_COLUMNS: Array<{ key: string; label: string; sortKey?: InventorySortKey; className: string }> = [
  { key: 'name', label: 'Product', sortKey: 'name', className: 'col-product' },
  { key: 'sku', label: 'SKU', sortKey: 'sku', className: 'col-sku' },
  { key: 'barcode', label: 'Barcode', className: 'col-barcode' },
  { key: 'qty', label: 'Quantity', sortKey: 'onHand', className: 'col-qty is-end' },
  { key: 'reorder', label: 'Reorder at', sortKey: 'reorderLevel', className: 'col-reorder is-end' },
  { key: 'value', label: 'Stock value', sortKey: 'value', className: 'col-value is-end' },
  { key: 'status', label: 'Status', sortKey: 'status', className: 'col-status' },
  { key: 'updated', label: 'Last update', sortKey: 'lastUpdate', className: 'col-updated' },
  { key: 'actions', label: 'Actions', className: 'col-actions' },
];

export function InventoryTable(props: InventoryTableProps) {
  // Stock value (at cost) and adjusting stock are the owner's.
  const isOwner = useIsOwner();
  const COLUMNS = isOwner ? ALL_COLUMNS : ALL_COLUMNS.filter((column) => column.key !== 'value');
  return (
    <div className="table-scroll">
      <table className="stock-table inventory-table" aria-busy={props.loading}>
        <caption className="visually-hidden">Stock levels for every product</caption>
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
                    <p className="table-empty-title">No products to show stock for yet</p>
                    <Link className="button button-primary" to="/products/new">Add product</Link>
                  </>
                ) : (
                  <>
                    <p className="table-empty-title">No products match</p>
                    <button className="button" type="button" onClick={props.onClear}>Clear search and filter</button>
                  </>
                )}
              </td>
            </tr>
          )}

          {!props.loading && props.rows.map(({ product, stock, status, lastUpdate }) => (
            <tr key={product.id} className={product.status === 'inactive' ? 'is-inactive' : undefined}>
              <td className="col-product">
                <Link className="row-title is-wrap" to={`/products/${product.id}`} title={product.name}>{product.name}</Link>
                {agroSummary(product) && <span className="cell-sub">{agroSummary(product)}</span>}
                {product.status === 'inactive' && <span className="cell-sub">Inactive</span>}
              </td>
              <td className="col-sku num code-text">{product.sku}</td>
              <td className="col-barcode num code-text is-muted">{product.barcode ?? '—'}</td>
              <td className="col-qty is-end">
                <span className="num qty-figure">{stock.onHand}</span> <span className="unit-word">{unitLabel(stock.onHand, product.unit)}</span>
                {stock.expiredQuantity > 0 && <span className="cell-sub text-danger num">{stock.expiredQuantity} expired</span>}
              </td>
              <td className="col-reorder is-end num">{product.reorderLevel}</td>
              {isOwner && <td className="col-value is-end num">{formatGhc(stock.value)}</td>}
              <td className="col-status"><StockStatusBadge status={status} /></td>
              <td className="col-updated is-muted num">{lastUpdate ? formatDateTime(lastUpdate) : '—'}</td>
              <td className="col-actions">
                <div className="row-actions">
                  <Link className="icon-button" to={`/products/${product.id}`} aria-label={`View ${product.name}`} title="View product">
                    <Eye size={15} strokeWidth={1.75} />
                  </Link>
                  {isOwner && (
                    <Link className="icon-button" to={`/stock/adjust?product=${product.id}`} aria-label={`Adjust stock of ${product.name}`} title="Adjust stock">
                      <SlidersHorizontal size={15} strokeWidth={1.75} />
                    </Link>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
