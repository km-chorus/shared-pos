import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Pagination } from '../../../components/ui/Pagination.js';
import { formatDateTime } from '../../../lib/format.js';
import { ADJUSTMENT_TYPES, MOVEMENT_TYPES, type MovementType, type Product, type StockMovement } from '../../../inventory/types.js';
import { inventoryApi, movementFromDto, type MovementParams } from '../../../api/inventoryApi.js';
import type { MovementFilter } from '../utils/inventoryQuery.js';

interface MovementHistoryProps {
  products: Product[];
  /** The store's loading state; the history waits for the catalogue so product names resolve. */
  loading: boolean;
  /** Changes whenever stock changes in this session, so the history reloads. */
  refreshKey: number;
}

const PAGE_SIZES = [15, 30, 50] as const;
const EMPTY_FILTER: MovementFilter = { search: '', type: 'all', from: '', to: '' };
const SEARCH_DELAY_MS = 250;

/** The screen's movement types as API filters: receipts and sales by type, adjustments by their category. */
function typeFilter(type: MovementType | 'all'): Pick<MovementParams, 'type' | 'adjustmentType'> {
  switch (type) {
    case 'all': return {};
    case 'received': return { type: 'STOCK_RECEIVED' };
    case 'sold': return { type: 'SALE' };
    case 'adjustment': return { adjustmentType: 'lost,correction' };
    default: return { adjustmentType: type };
  }
}

interface Row {
  movement: StockMovement;
  product: { id: string; name: string; sku: string };
  batchNumber: string | null;
}

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; rows: Row[]; total: number; pageCount: number };

/**
 * The stock ledger, newest first, read from the service a page at a time. Read-only: entries can be
 * searched and filtered, never edited or deleted (a correction is a new adjustment).
 */
export function MovementHistory({ products, loading: storeLoading, refreshKey }: MovementHistoryProps) {
  const [filter, setFilter] = useState<MovementFilter>(EMPTY_FILTER);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZES[0]);
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const productById = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);

  // The search box filters once typing pauses.
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(filter.search.trim()), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [filter.search]);

  useEffect(() => {
    let cancelled = false;
    setState((current) => (current.status === 'ready' ? current : { status: 'loading' }));
    void inventoryApi.movements({
      ...(search ? { search } : {}),
      ...typeFilter(filter.type),
      ...(filter.from ? { from: filter.from } : {}),
      ...(filter.to ? { to: filter.to } : {}),
      direction: 'desc',
      page,
      pageSize,
    }).then((result) => {
      if (cancelled) return;
      if (!result.ok) { setState({ status: 'error', message: result.failure.message }); return; }
      setState({
        status: 'ready',
        rows: result.data.items.map((dto) => ({ movement: movementFromDto(dto), product: dto.product, batchNumber: dto.batch?.batchNumber ?? null })),
        total: result.data.meta.total,
        pageCount: result.data.meta.totalPages,
      });
    });
    return () => { cancelled = true; };
  }, [search, filter.type, filter.from, filter.to, page, pageSize, refreshKey, attempt]);

  const update = (patch: Partial<MovementFilter>) => {
    setFilter((value) => ({ ...value, ...patch }));
    setPage(1);
  };
  const filtered = filter.search !== '' || filter.type !== 'all' || filter.from !== '' || filter.to !== '';
  const loading = storeLoading || state.status === 'loading';
  const rows = state.status === 'ready' ? state.rows : [];
  const total = state.status === 'ready' ? state.total : 0;

  return (
    <>
      <div className="list-bar">
        <label className="filter-search">
          <Search size={15} aria-hidden="true" />
          <span className="visually-hidden">Search movements</span>
          <input type="search" value={filter.search} onChange={(event) => update({ search: event.target.value })} placeholder="Product, SKU, batch, reference or supplier" autoComplete="off" />
        </label>
        <div className="filter-group">
          <label className="filter-field">
            <span>Type</span>
            <select value={filter.type} onChange={(event) => update({ type: event.target.value as MovementType | 'all' })}>
              <option value="all">All movements</option>
              {Object.entries(MOVEMENT_TYPES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="filter-field">
            <span>From</span>
            <input type="date" value={filter.from} max={filter.to || undefined} onChange={(event) => update({ from: event.target.value })} />
          </label>
          <label className="filter-field">
            <span>To</span>
            <input type="date" value={filter.to} min={filter.from || undefined} onChange={(event) => update({ to: event.target.value })} />
          </label>
          {filtered && <button className="button button-quiet" type="button" onClick={() => update(EMPTY_FILTER)}>Clear</button>}
        </div>
      </div>

      {state.status === 'error' ? (
        <div className="list-error" role="alert">
          <p>The movement history could not be loaded. {state.message}</p>
          <button className="button" type="button" onClick={() => setAttempt((value) => value + 1)}>
            <RefreshCw size={15} strokeWidth={1.75} aria-hidden="true" />
            Try again
          </button>
        </div>
      ) : (
        <div className="table-scroll">
          <table className="stock-table movement-table" aria-busy={loading}>
            <caption className="visually-hidden">Stock movement history, newest first. Read-only.</caption>
            <colgroup>
              <col className="col-when" /><col className="col-product" /><col className="col-sku" /><col className="col-type" />
              <col className="col-in" /><col className="col-out" /><col className="col-prev" /><col className="col-new" />
              <col className="col-ref" /><col className="col-notes" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Date and time</th>
                <th scope="col">Product</th>
                <th scope="col">SKU</th>
                <th scope="col">Movement</th>
                <th scope="col" className="is-end">In</th>
                <th scope="col" className="is-end">Out</th>
                <th scope="col" className="is-end">Before</th>
                <th scope="col" className="is-end">After</th>
                <th scope="col">Reference</th>
                <th scope="col">Notes</th>
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 8 }, (_, index) => (
                <tr key={index} aria-hidden="true" className="skeleton-row">{Array.from({ length: 10 }, (__, cell) => <td key={cell}><span className="skeleton" /></td>)}</tr>
              ))}
              {!loading && rows.length === 0 && (
                <tr>
                  <td colSpan={10} className="table-empty">
                    <p className="table-empty-title">{filtered ? 'No movements match these filters' : 'No stock movements yet'}</p>
                    {filtered && <button className="button" type="button" onClick={() => update(EMPTY_FILTER)}>Clear filters</button>}
                  </td>
                </tr>
              )}
              {!loading && rows.map(({ movement, product, batchNumber }) => (
                <tr key={movement.id}>
                  <td className="num is-muted">{formatDateTime(movement.at)}</td>
                  <td>
                    {productById.has(product.id) ? <Link className="row-title" to={`/products/${product.id}`}>{product.name}</Link> : <span>{product.name}</span>}
                    {batchNumber && <span className="cell-sub num">Batch {batchNumber}</span>}
                  </td>
                  <td className="num code-text is-muted">{product.sku}</td>
                  <td>
                    <span className={`movement-type is-${movement.type}`}>{MOVEMENT_TYPES[movement.type]}</span>
                    {movement.type === 'adjustment' && movement.adjustmentType && <span className="cell-sub">{ADJUSTMENT_TYPES[movement.adjustmentType]}</span>}
                  </td>
                  <td className="is-end num qty-in">{movement.quantityIn > 0 ? `+${movement.quantityIn}` : ''}</td>
                  <td className="is-end num qty-out">{movement.quantityOut > 0 ? `−${movement.quantityOut}` : ''}</td>
                  <td className="is-end num is-muted">{movement.previousStock}</td>
                  <td className="is-end num">{movement.newStock}</td>
                  <td className="num code-text">{movement.reference}</td>
                  <td><span className="truncate is-muted" title={movement.notes ?? undefined}>{movement.notes ?? '—'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!loading && state.status === 'ready' && total > 0 && (
        <Pagination
          page={page}
          pageCount={state.pageCount}
          total={total}
          firstIndex={(page - 1) * pageSize + 1}
          lastIndex={Math.min(page * pageSize, total)}
          pageSize={pageSize}
          pageSizeOptions={PAGE_SIZES}
          itemLabel="movements"
          onPageChange={setPage}
          onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
        />
      )}
    </>
  );
}
