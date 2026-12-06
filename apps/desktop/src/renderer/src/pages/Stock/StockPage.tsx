import { useMemo } from 'react';
import { useIsOwner } from '../../auth/AuthProvider.js';
import { PackagePlus, Search, SlidersHorizontal } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { InlineNotice } from '../../components/ui/InlineNotice.js';
import { Pagination } from '../../components/ui/Pagination.js';
import { paginate } from '../../lib/pagination.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import { STOCK_STATUS_LABELS, type StockStatus } from '../../inventory/stock.js';
import { InventoryTable } from './components/InventoryTable.js';
import { MovementHistory } from './components/MovementHistory.js';
import { StockSummary } from './components/StockSummary.js';
import { buildInventoryRows, filterInventory, sortInventory, summarizeInventory, type InventorySortKey } from './utils/inventoryQuery.js';
import './stock.css';

const STATUSES: StockStatus[] = ['in-stock', 'low-stock', 'out-of-stock'];
const SORT_KEYS: InventorySortKey[] = ['name', 'sku', 'onHand', 'reorderLevel', 'value', 'status', 'lastUpdate'];
const PAGE_SIZES = [10, 25, 50] as const;

/** Search, filter, sort, page and tab live in the URL so links from the dashboard land on the right view. */
function readParams(params: URLSearchParams) {
  const status = params.get('status') as StockStatus | null;
  const sort = params.get('sort') as InventorySortKey | null;
  const size = Number(params.get('size'));
  return {
    tab: params.get('tab') === 'movements' ? 'movements' as const : 'inventory' as const,
    search: params.get('q') ?? '',
    status: status && STATUSES.includes(status) ? status : 'all' as const,
    sortKey: sort && SORT_KEYS.includes(sort) ? sort : 'name' as const,
    sortDirection: params.get('dir') === 'desc' ? 'desc' as const : 'asc' as const,
    page: Math.max(1, Number(params.get('page')) || 1),
    pageSize: (PAGE_SIZES as readonly number[]).includes(size) ? size : PAGE_SIZES[0],
  };
}
type StockQuery = ReturnType<typeof readParams>;

function writeParams(query: StockQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.tab !== 'inventory') params.set('tab', query.tab);
  if (query.search) params.set('q', query.search);
  if (query.status !== 'all') params.set('status', query.status);
  if (query.sortKey !== 'name') params.set('sort', query.sortKey);
  if (query.sortDirection !== 'asc') params.set('dir', query.sortDirection);
  if (query.page !== 1) params.set('page', String(query.page));
  if (query.pageSize !== PAGE_SIZES[0]) params.set('size', String(query.pageSize));
  return params;
}

export function StockPage() {
  const isOwner = useIsOwner();
  const store = useInventory();
  const [params, setParams] = useSearchParams();
  const query = readParams(params);
  const update = (patch: Partial<StockQuery>) => setParams(writeParams({ ...query, ...patch }), { replace: true });
  const loading = store.status === 'loading';

  const rows = useMemo(() => buildInventoryRows(store.products, store.batches, store.movements, store.now), [store.products, store.batches, store.movements, store.now]);
  const summary = useMemo(() => summarizeInventory(rows), [rows]);
  const visible = useMemo(() => sortInventory(filterInventory(rows, query.search, query.status), query.sortKey, query.sortDirection), [rows, query.search, query.status, query.sortKey, query.sortDirection]);
  const page = paginate(visible, query.page, query.pageSize);

  const sort = (key: InventorySortKey) => update({ sortKey: key, sortDirection: query.sortKey === key && query.sortDirection === 'asc' ? 'desc' : 'asc', page: 1 });
  const clear = () => update({ search: '', status: 'all', page: 1 });

  return (
    <div className="stock-page">
      <header className="page-head">
        <div>
          <h1>Stock management</h1>
          <p className="page-sub">Receive deliveries, record adjustments and track every stock movement.</p>
        </div>
        {isOwner && <div className="page-head-actions">
          <Link className="button" to="/stock/adjust">
            <SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
            Stock adjustment
          </Link>
          <Link className="button button-primary" to="/stock/receive">
            <PackagePlus size={16} strokeWidth={1.75} aria-hidden="true" />
            Receive stock
          </Link>
        </div>}
      </header>

      {store.notice && <InlineNotice key={store.notice.id} tone={store.notice.tone} message={store.notice.message} onDismiss={store.dismissNotice} />}

      <StockSummary summary={loading ? null : summary} activeStatus={query.status} onSelectStatus={(status) => update({ status, tab: 'inventory', page: 1 })} />

      <section className="card stock-card-main">
        <div className="tabs-row" role="tablist" aria-label="Stock views">
          <button type="button" role="tab" id="tab-inventory" aria-controls="panel-inventory" aria-selected={query.tab === 'inventory'} className={`tab${query.tab === 'inventory' ? ' is-active' : ''}`} onClick={() => update({ tab: 'inventory' })}>
            Inventory
          </button>
          {isOwner && <button type="button" role="tab" id="tab-movements" aria-controls="panel-movements" aria-selected={query.tab === 'movements'} className={`tab${query.tab === 'movements' ? ' is-active' : ''}`} onClick={() => update({ tab: 'movements' })}>
            Movement history
            <span className="tab-count num">{loading ? '—' : store.movements.length}</span>
          </button>}
        </div>

        {query.tab === 'inventory' || !isOwner ? (
          <div role="tabpanel" id="panel-inventory" aria-labelledby="tab-inventory">
            <div className="list-bar">
              <label className="filter-search">
                <Search size={15} aria-hidden="true" />
                <span className="visually-hidden">Search stock</span>
                <input type="search" value={query.search} onChange={(event) => update({ search: event.target.value, page: 1 })} placeholder="Search name, SKU or barcode" autoComplete="off" />
              </label>
              <label className="filter-field">
                <span>Status</span>
                <select value={query.status} onChange={(event) => update({ status: event.target.value as StockStatus | 'all', page: 1 })}>
                  <option value="all">All statuses</option>
                  {STATUSES.map((status) => <option key={status} value={status}>{STOCK_STATUS_LABELS[status]}</option>)}
                </select>
              </label>
            </div>
            <InventoryTable
              rows={page.rows}
              loading={loading}
              sortKey={query.sortKey}
              sortDirection={query.sortDirection}
              emptyReason={loading ? null : rows.length === 0 ? 'none' : visible.length === 0 ? 'no-match' : null}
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
                itemLabel="products"
                onPageChange={(next) => update({ page: next })}
                onPageSizeChange={(size) => update({ pageSize: size, page: 1 })}
              />
            )}
          </div>
        ) : isOwner && (
          <div role="tabpanel" id="panel-movements" aria-labelledby="tab-movements">
            <MovementHistory products={store.products} loading={loading} refreshKey={store.movements.length} />
          </div>
        )}
      </section>
    </div>
  );
}
