import { useState } from 'react';
import { Search } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { ExportMenu } from '../../components/ui/ExportMenu.js';
import { InlineNotice } from '../../components/ui/InlineNotice.js';
import { Pagination } from '../../components/ui/Pagination.js';
import { PrintableReceipt, ReceiptDialog, usePaperWidth } from '../../components/receipt/ReceiptPrint.js';
import { downloadCsv } from '../../lib/csv.js';
import { formatCalendarDate, toIsoDate } from '../../lib/format.js';
import { paginate } from '../../lib/pagination.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import {
  isRecordedPaymentMethod,
  PAYMENT_METHODS,
  paymentMethodLabel,
  RETIRED_PAYMENT_METHODS,
  SALE_STATUSES,
  type RecordedPaymentMethod,
  type SaleRecord,
  type SaleStatus,
} from '../../inventory/types.js';
import { SalesSummary } from './components/SalesSummary.js';
import { SalesTable } from './components/SalesTable.js';
import {
  DATE_PRESETS,
  filterSales,
  inDateRange,
  resolveDateRange,
  salesForExport,
  salesToCsv,
  sortSales,
  summarizeSales,
  type DatePreset,
  type ExportScope,
  type SalesSortKey,
} from './utils/salesQuery.js';
import '../Stock/stock.css';
import './sales.css';
import { edition } from '../../edition/edition.js';

const SORT_KEYS: SalesSortKey[] = ['receipt', 'soldAt', 'items', 'quantity', 'subtotal', 'discount', 'total', 'method', 'status'];
const PAGE_SIZES = [10, 25, 50, 100] as const;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_PRESET: DatePreset = 'last30';

/** Every view setting lives in the URL, so returning from a sale's details restores the same view. */
function readParams(params: URLSearchParams) {
  const preset = params.get('range') as DatePreset | null;
  const method = params.get('method');
  const status = params.get('status') as SaleStatus | null;
  const sort = params.get('sort') as SalesSortKey | null;
  const size = Number(params.get('size'));
  const date = (key: string) => {
    const value = params.get(key) ?? '';
    return ISO_DATE.test(value) ? value : '';
  };
  return {
    preset: preset && preset in DATE_PRESETS ? preset : DEFAULT_PRESET,
    from: date('from'),
    to: date('to'),
    search: params.get('q') ?? '',
    method: isRecordedPaymentMethod(method) ? method : 'all' as const,
    status: status && (SALE_STATUSES as readonly string[]).includes(status) ? status : 'all' as const,
    sortKey: sort && SORT_KEYS.includes(sort) ? sort : 'soldAt' as const,
    sortDirection: params.get('dir') === 'asc' ? 'asc' as const : 'desc' as const,
    page: Math.max(1, Number(params.get('page')) || 1),
    pageSize: (PAGE_SIZES as readonly number[]).includes(size) ? size : PAGE_SIZES[0],
  };
}
type SalesQuery = ReturnType<typeof readParams>;

function writeParams(query: SalesQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.preset !== DEFAULT_PRESET) params.set('range', query.preset);
  if (query.preset === 'custom' && query.from) params.set('from', query.from);
  if (query.preset === 'custom' && query.to) params.set('to', query.to);
  if (query.search) params.set('q', query.search);
  if (query.method !== 'all') params.set('method', query.method);
  if (query.status !== 'all') params.set('status', query.status);
  if (query.sortKey !== 'soldAt') params.set('sort', query.sortKey);
  if (query.sortDirection !== 'desc') params.set('dir', query.sortDirection);
  if (query.page !== 1) params.set('page', String(query.page));
  if (query.pageSize !== PAGE_SIZES[0]) params.set('size', String(query.pageSize));
  return params;
}

export function SalesHistoryPage() {
  const store = useInventory();
  const [params, setParams] = useSearchParams();
  const query = readParams(params);
  const update = (patch: Partial<SalesQuery>) => setParams(writeParams({ ...query, ...patch }), { replace: true });
  const loading = store.status === 'loading';
  const [receiptSale, setReceiptSale] = useState<SaleRecord | null>(null);
  const [paper, setPaper] = usePaperWidth();
  const [exported, setExported] = useState<string | null>(null);
  // "Today" and the presets follow the real clock, so a page left open past midnight stays right.
  const [now] = useState(() => new Date());

  const range = resolveDateRange(query.preset, { from: query.from, to: query.to }, now);
  const rangeLabel = query.preset === 'custom'
    ? range.from && range.to ? `${formatCalendarDate(range.from)} – ${formatCalendarDate(range.to)}`
      : range.from ? `From ${formatCalendarDate(range.from)}` : range.to ? `Up to ${formatCalendarDate(range.to)}` : 'All time'
    : DATE_PRESETS[query.preset];

  const inRange = store.sales.filter((sale) => inDateRange(sale, range));
  // Cash and Mobile Money always; a retired method only if some record actually carries it, so it can still be found.
  const methodOptions: RecordedPaymentMethod[] = [
    ...PAYMENT_METHODS,
    ...RETIRED_PAYMENT_METHODS.filter((method) => store.sales.some((sale) => sale.paymentMethod === method)),
  ];
  const summary = summarizeSales(inRange);
  const visible = sortSales(filterSales(store.sales, { search: query.search, range, method: query.method, status: query.status }), query.sortKey, query.sortDirection);
  const page = paginate(visible, query.page, query.pageSize);

  const filtered = query.search !== '' || query.method !== 'all' || query.status !== 'all';
  const clear = () => update({ search: '', method: 'all', status: 'all', page: 1 });
  const sort = (key: SalesSortKey) => update({
    sortKey: key,
    // Dates and amounts start newest/largest first; text columns start A–Z.
    sortDirection: query.sortKey === key ? (query.sortDirection === 'asc' ? 'desc' : 'asc') : ['receipt', 'items', 'method', 'status'].includes(key) ? 'asc' : 'desc',
    page: 1,
  });

  const exportSales = (scope: ExportScope) => {
    const records = salesForExport(scope, store.sales, range, visible);
    const suffix = scope === 'all' ? 'all' : range.from || range.to ? `${range.from || 'start'}-to-${range.to || toIsoDate(now)}` : 'all-dates';
    downloadCsv(salesToCsv(records), `${edition.filePrefix}-sales-${suffix}${scope === 'filtered' && filtered ? '-filtered' : ''}.csv`);
    setExported(`Exported ${records.length} ${records.length === 1 ? 'sale' : 'sales'} to CSV.`);
  };

  return (
    <div className="stock-page sales-page">
      <header className="page-head sales-head">
        <div>
          <h1>Sales history</h1>
          <p className="page-sub">Every completed sale, with its items, batches and receipt. Records cannot be edited or deleted.</p>
        </div>
        <div className="page-head-actions sales-range">
          <label className="filter-field">
            <span className="visually-hidden">Date range</span>
            <select value={query.preset} onChange={(event) => update({ preset: event.target.value as DatePreset, page: 1, ...(event.target.value === 'custom' ? { from: range.from, to: range.to } : {}) })}>
              {Object.entries(DATE_PRESETS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {query.preset === 'custom' && (
            <>
              <label className="filter-field">
                <span>From</span>
                <input type="date" value={query.from} max={query.to || undefined} onChange={(event) => update({ from: event.target.value, page: 1 })} />
              </label>
              <label className="filter-field">
                <span>To</span>
                <input type="date" value={query.to} min={query.from || undefined} onChange={(event) => update({ to: event.target.value, page: 1 })} />
              </label>
            </>
          )}
          <ExportMenu
            counts={{ filtered: visible.length, range: inRange.length, all: store.sales.length }}
            rangeLabel={rangeLabel}
            disabled={loading || store.sales.length === 0}
            noun="sales"
            singular="sale"
            allLabel="All sales records"
            ignoredFilters="search, payment and status filters"
            onExport={exportSales}
          />
        </div>
      </header>

      {exported && <InlineNotice tone="success" message={exported} onDismiss={() => setExported(null)} />}

      <SalesSummary summary={loading ? null : summary} rangeLabel={rangeLabel} />

      <section className="card stock-card-main">
        <div className="list-bar">
          <label className="filter-search">
            <Search size={15} aria-hidden="true" />
            <span className="visually-hidden">Search sales</span>
            <input type="search" value={query.search} onChange={(event) => update({ search: event.target.value, page: 1 })} placeholder="Sale reference or product" autoComplete="off" />
          </label>
          <div className="filter-group">
            <label className="filter-field">
              <span>Payment</span>
              <select value={query.method} onChange={(event) => update({ method: event.target.value as RecordedPaymentMethod | 'all', page: 1 })}>
                <option value="all">All methods</option>
                {methodOptions.map((method) => <option key={method} value={method}>{paymentMethodLabel(method)}</option>)}
              </select>
            </label>
            <label className="filter-field">
              <span>Status</span>
              <select value={query.status} onChange={(event) => update({ status: event.target.value as SaleStatus | 'all', page: 1 })}>
                <option value="all">All statuses</option>
                {SALE_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
              </select>
            </label>
            {filtered && <button className="button button-quiet" type="button" onClick={clear}>Clear</button>}
          </div>
        </div>
        <SalesTable
          rows={page.rows}
          loading={loading}
          sortKey={query.sortKey}
          sortDirection={query.sortDirection}
          emptyReason={loading ? null : inRange.length === 0 && !filtered ? 'none' : visible.length === 0 ? 'no-match' : null}
          onSort={sort}
          onClear={clear}
          onViewReceipt={setReceiptSale}
        />
        {!loading && visible.length > 0 && (
          <Pagination
            page={page.page}
            pageCount={page.pageCount}
            total={page.total}
            firstIndex={page.firstIndex}
            lastIndex={page.lastIndex}
            pageSize={query.pageSize}
            pageSizeOptions={PAGE_SIZES}
            itemLabel="sales"
            onPageChange={(next) => update({ page: next })}
            onPageSizeChange={(size) => update({ pageSize: size, page: 1 })}
          />
        )}
      </section>

      {receiptSale && (
        <>
          <ReceiptDialog sale={receiptSale} open paper={paper} onPaperChange={setPaper} onClose={() => setReceiptSale(null)} />
          <PrintableReceipt sale={receiptSale} paper={paper} />
        </>
      )}
    </div>
  );
}
