import { ArrowDown, ArrowUp, Eye, ReceiptText } from 'lucide-react';
import { useIsOwner } from '../../../auth/AuthProvider.js';
import { Link, useLocation } from 'react-router-dom';
import { formatDateTime, formatGhc } from '../../../lib/format.js';
import { paymentMethodLabel, type SaleRecord } from '../../../inventory/types.js';
import { totalQuantity, type SalesSortKey, type SortDirection } from '../utils/salesQuery.js';
import { SaleStatusBadge } from './SaleStatusBadge.js';
import { LineThumb } from '../../../components/ui/LineThumb.js';
import { useInventory } from '../../../inventory/InventoryStore.js';

interface SalesTableProps {
  rows: SaleRecord[];
  loading: boolean;
  sortKey: SalesSortKey;
  sortDirection: SortDirection;
  emptyReason: 'none' | 'no-match' | null;
  onSort: (key: SalesSortKey) => void;
  onClear: () => void;
  onViewReceipt: (sale: SaleRecord) => void;
}

const ALL_COLUMNS: Array<{ key: string; label: string; sortKey?: SalesSortKey; className: string }> = [
  { key: 'receipt', label: 'Sale reference', sortKey: 'receipt', className: 'col-ref' },
  { key: 'when', label: 'Date & time', sortKey: 'soldAt', className: 'col-when' },
  { key: 'items', label: 'Items sold', sortKey: 'items', className: 'col-items' },
  { key: 'qty', label: 'Qty', sortKey: 'quantity', className: 'col-qty is-end' },
  { key: 'subtotal', label: 'Subtotal', sortKey: 'subtotal', className: 'col-money is-end' },
  { key: 'discount', label: 'Discount', sortKey: 'discount', className: 'col-discount is-end' },
  { key: 'total', label: 'Total', sortKey: 'total', className: 'col-money is-end' },
  { key: 'method', label: 'Payment', sortKey: 'method', className: 'col-method' },
  { key: 'cashier', label: 'Served by', className: 'col-cashier' },
  { key: 'status', label: 'Status', sortKey: 'status', className: 'col-status' },
  { key: 'actions', label: 'Actions', className: 'col-actions' },
];

/** Read-only list of sales. There is no edit or delete: records are permanent. */
export function SalesTable(props: SalesTableProps) {
  const location = useLocation();
  // The owner sees who served each sale; an attendant's list holds only their own.
  const isOwner = useIsOwner();
  const COLUMNS = isOwner ? ALL_COLUMNS : ALL_COLUMNS.filter((column) => column.key !== 'cashier');
  // Details pages link back to this exact view (range, filters, page).
  const from = { from: `${location.pathname}${location.search}` };
  const store = useInventory();
  return (
    <div className="table-scroll">
      <table className="stock-table sales-table" aria-busy={props.loading}>
        <caption className="visually-hidden">Sales, read-only</caption>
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
                  ) : <span className="visually-hidden">{column.label}</span>}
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
                    <p className="table-empty-title">No sales in this period</p>
                    <Link className="button button-primary" to="/pos">Open point of sale</Link>
                  </>
                ) : (
                  <>
                    <p className="table-empty-title">No sales match these filters</p>
                    <button className="button" type="button" onClick={props.onClear}>Clear search and filters</button>
                  </>
                )}
              </td>
            </tr>
          )}

          {!props.loading && props.rows.map((sale) => (
            <tr key={sale.id} className={sale.status !== 'Completed' ? 'is-inactive' : undefined}>
              <td className="col-ref"><Link className="row-title num" to={`/sales/${sale.id}`} state={from}>{sale.receiptNumber}</Link></td>
              <td className="col-when num is-muted">{formatDateTime(sale.soldAt)}</td>
              <td className="col-items">
                {/* The first product truncates; the "+N" count always stays visible. Hover lists every item. */}
                <span className="items-cell" title={sale.lines.map((line) => `${line.productName} × ${line.quantity}`).join('\n')}>
                  {sale.lines[0] && <LineThumb product={store.getProduct(sale.lines[0].productId)} name={sale.lines[0].productName} />}
                  <span className="truncate">{sale.lines[0]?.productName ?? 'No items'}</span>
                  {sale.lines.length > 1 && <span className="items-more num" aria-label={`and ${sale.lines.length - 1} more`}>+{sale.lines.length - 1}</span>}
                </span>
              </td>
              <td className="col-qty is-end num">{totalQuantity(sale)}</td>
              <td className="col-money is-end num">{formatGhc(sale.subtotal)}</td>
              <td className="col-discount is-end num is-muted">{sale.discount > 0 ? `−${formatGhc(sale.discount)}` : '—'}</td>
              <td className="col-money is-end num"><strong>{formatGhc(sale.totalAmount)}</strong></td>
              <td className="col-method"><span className="method-tag">{paymentMethodLabel(sale.paymentMethod, sale.paymentNote)}</span></td>
              {isOwner && <td className="col-cashier">{sale.cashier}</td>}
              <td className="col-status"><SaleStatusBadge status={sale.status} /></td>
              <td className="col-actions">
                <div className="row-actions">
                  <Link className="icon-button" to={`/sales/${sale.id}`} state={from} aria-label={`View sale ${sale.receiptNumber}`} title="View sale">
                    <Eye size={15} strokeWidth={1.75} />
                  </Link>
                  <button className="icon-button" type="button" onClick={() => props.onViewReceipt(sale)} aria-label={`View receipt ${sale.receiptNumber}`} title="View receipt">
                    <ReceiptText size={15} strokeWidth={1.75} />
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
