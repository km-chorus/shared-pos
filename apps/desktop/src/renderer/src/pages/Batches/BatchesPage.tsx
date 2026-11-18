import { useMemo } from 'react';
import { PackagePlus, Search } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { InlineNotice } from '../../components/ui/InlineNotice.js';
import { Pagination } from '../../components/ui/Pagination.js';
import { paginate } from '../../lib/pagination.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import {
  buildBatchRows,
  EXPIRY_ALERT_BAND_IDS,
  EXPIRY_STATUS_LABELS,
  EXPIRY_STATUSES,
  expiryAlerts,
  filterBatches,
  sortBatches,
  summarizeBatches,
  type BatchDateField,
  type BatchSortKey,
  type ExpiryStatus,
} from '../../inventory/batches.js';
import { BatchSummary } from './components/BatchSummary.js';
import { BatchTable } from './components/BatchTable.js';
import { ExpiryAlerts } from './components/ExpiryAlerts.js';
import '../Stock/stock.css';
import './batches.css';

const SORT_KEYS: BatchSortKey[] = ['product', 'sku', 'batchNumber', 'quantity', 'unitCost', 'manufactureDate', 'expiryDate', 'status', 'receivedAt'];
const PAGE_SIZES = [10, 25, 50] as const;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Every view setting lives in the URL, so dashboard links and the back button land on the same view. */
function readParams(params: URLSearchParams) {
  const status = params.get('status') as ExpiryStatus | null;
  const sort = params.get('sort') as BatchSortKey | null;
  const size = Number(params.get('size'));
  const date = (key: string) => {
    const value = params.get(key) ?? '';
    return ISO_DATE.test(value) ? value : '';
  };
  return {
    tab: params.get('tab') === 'alerts' ? 'alerts' as const : 'batches' as const,
    search: params.get('q') ?? '',
    status: status && EXPIRY_STATUSES.includes(status) ? status : 'all' as const,
    productId: params.get('product') ?? '',
    dateField: (params.get('date') === 'received' ? 'received' : 'expiry') as BatchDateField,
    from: date('from'),
    to: date('to'),
    includeEmpty: params.get('empty') === '1',
    sortKey: sort && SORT_KEYS.includes(sort) ? sort : 'expiryDate' as const,
    sortDirection: params.get('dir') === 'desc' ? 'desc' as const : 'asc' as const,
    page: Math.max(1, Number(params.get('page')) || 1),
    pageSize: (PAGE_SIZES as readonly number[]).includes(size) ? size : PAGE_SIZES[0],
  };
}
type BatchQuery = ReturnType<typeof readParams>;

function writeParams(query: BatchQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.tab !== 'batches') params.set('tab', query.tab);
  if (query.search) params.set('q', query.search);
  if (query.status !== 'all') params.set('status', query.status);
  if (query.productId) params.set('product', query.productId);
  if (query.dateField !== 'expiry') params.set('date', query.dateField);
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.includeEmpty) params.set('empty', '1');
  if (query.sortKey !== 'expiryDate') params.set('sort', query.sortKey);
  if (query.sortDirection !== 'asc') params.set('dir', query.sortDirection);
  if (query.page !== 1) params.set('page', String(query.page));
  if (query.pageSize !== PAGE_SIZES[0]) params.set('size', String(query.pageSize));
  return params;
}

export function BatchesPage() {
  const store = useInventory();
  const [params, setParams] = useSearchParams();
  const query = readParams(params);
  const update = (patch: Partial<BatchQuery>) => setParams(writeParams({ ...query, ...patch }), { replace: true });
  const loading = store.status === 'loading';

  const rows = useMemo(() => buildBatchRows(store.batches, store.products, store.now), [store.batches, store.products, store.now]);
  const overview = useMemo(() => summarizeBatches(rows), [rows]);
  const alerts = useMemo(() => expiryAlerts(rows), [rows]);
  const alertCount = EXPIRY_ALERT_BAND_IDS.reduce((count, band) => count + alerts[band].length, 0);
  // Only products that have ever had a batch are worth filtering by.
  const productOptions = useMemo(() => {
    const ids = new Set(store.batches.map((batch) => batch.productId));
    return store.products.filter((product) => ids.has(product.id)).sort((left, right) => left.name.localeCompare(right.name));
  }, [store.batches, store.products]);

  const filter = { search: query.search, status: query.status, productId: query.productId, dateField: query.dateField, from: query.from, to: query.to, includeEmpty: query.includeEmpty };
  const visible = sortBatches(filterBatches(rows, filter), query.sortKey, query.sortDirection);
  const page = paginate(visible, query.page, query.pageSize);

  const sort = (key: BatchSortKey) => update({ sortKey: key, sortDirection: query.sortKey === key && query.sortDirection === 'asc' ? 'desc' : 'asc', page: 1 });
  const clear = () => update({ search: '', status: 'all', productId: '', from: '', to: '', includeEmpty: false, page: 1 });
  const filtered = query.search !== '' || query.status !== 'all' || query.productId !== '' || query.from !== '' || query.to !== '' || query.includeEmpty;
  const hasAnyBatch = rows.length > 0;
  const emptyReason = loading ? null : !hasAnyBatch ? 'none' : visible.length === 0 ? 'no-match' : null;

  return (
    <div className="stock-page batches-page">
      <header className="page-head">
        <div>
          <h1>Batch and expiry</h1>
          <p className="page-sub">Every batch kept separately, with what remains and when it expires.</p>
        </div>
        <div className="page-head-actions">
          <Link className="button" to="/stock/receive">
            <PackagePlus size={16} strokeWidth={1.75} aria-hidden="true" />
            Receive stock
          </Link>
        </div>
      </header>

      {store.notice && <InlineNotice key={store.notice.id} tone={store.notice.tone} message={store.notice.message} onDismiss={store.dismissNotice} />}

      <BatchSummary overview={loading ? null : overview} activeStatus={query.status} onSelectStatus={(status) => update({ status, tab: 'batches', page: 1 })} />

      <section className="card stock-card-main">
        <div className="tabs-row" role="tablist" aria-label="Batch views">
          <button type="button" role="tab" id="tab-batches" aria-controls="panel-batches" aria-selected={query.tab === 'batches'} className={`tab${query.tab === 'batches' ? ' is-active' : ''}`} onClick={() => update({ tab: 'batches' })}>
            Batches
          </button>
          <button type="button" role="tab" id="tab-alerts" aria-controls="panel-alerts" aria-selected={query.tab === 'alerts'} className={`tab${query.tab === 'alerts' ? ' is-active' : ''}`} onClick={() => update({ tab: 'alerts' })}>
            Expiry alerts
            <span className={`tab-count num${!loading && alertCount > 0 ? ' is-alert' : ''}`}>{loading ? '—' : alertCount}</span>
          </button>
        </div>

        {query.tab === 'batches' ? (
          <div role="tabpanel" id="panel-batches" aria-labelledby="tab-batches">
            <div className="list-bar batch-filters">
              <label className="filter-search">
                <Search size={15} aria-hidden="true" />
                <span className="visually-hidden">Search batches</span>
                <input type="search" value={query.search} onChange={(event) => update({ search: event.target.value, page: 1 })} placeholder="Product, SKU or batch number" autoComplete="off" />
              </label>
              <div className="filter-group">
                <label className="filter-field">
                  <span>Status</span>
                  <select value={query.status} onChange={(event) => update({ status: event.target.value as ExpiryStatus | 'all', page: 1 })}>
                    <option value="all">All statuses</option>
                    {EXPIRY_STATUSES.map((status) => <option key={status} value={status}>{EXPIRY_STATUS_LABELS[status]}</option>)}
                  </select>
                </label>
                <label className="filter-field">
                  <span>Product</span>
                  <select className="product-select" value={query.productId} onChange={(event) => update({ productId: event.target.value, page: 1 })}>
                    <option value="">All products</option>
                    {productOptions.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
                  </select>
                </label>
              </div>
              <div className="filter-group">
                <label className="filter-field">
                  <span className="visually-hidden">Date to filter by</span>
                  <select value={query.dateField} onChange={(event) => update({ dateField: event.target.value as BatchDateField, page: 1 })}>
                    <option value="expiry">Expiry date</option>
                    <option value="received">Date received</option>
                  </select>
                </label>
                <label className="filter-field">
                  <span>From</span>
                  <input type="date" value={query.from} max={query.to || undefined} onChange={(event) => update({ from: event.target.value, page: 1 })} />
                </label>
                <label className="filter-field">
                  <span>To</span>
                  <input type="date" value={query.to} min={query.from || undefined} onChange={(event) => update({ to: event.target.value, page: 1 })} />
                </label>
                <label className="filter-check">
                  <input type="checkbox" checked={query.includeEmpty} onChange={(event) => update({ includeEmpty: event.target.checked, page: 1 })} />
                  Show used-up batches
                </label>
                {filtered && <button className="button button-quiet" type="button" onClick={clear}>Clear</button>}
              </div>
            </div>
            <BatchTable
              rows={page.rows}
              loading={loading}
              sortKey={query.sortKey}
              sortDirection={query.sortDirection}
              emptyReason={emptyReason}
              onSort={sort}
              onClear={clear}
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
                itemLabel="batches"
                onPageChange={(next) => update({ page: next })}
                onPageSizeChange={(size) => update({ pageSize: size, page: 1 })}
              />
            )}
          </div>
        ) : (
          <div role="tabpanel" id="panel-alerts" aria-labelledby="tab-alerts">
            <ExpiryAlerts groups={loading ? null : alerts} />
          </div>
        )}
      </section>
    </div>
  );
}
