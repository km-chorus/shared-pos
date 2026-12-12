import { useEffect, useMemo, useState } from 'react';
import { useIsOwner } from '../../auth/AuthProvider.js';
import { Download, LayoutGrid, List, Plus, RefreshCw } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import type { ProductListResult } from '@pos/shared-types';
import { InlineNotice } from '../../components/ui/InlineNotice.js';
import { Pagination } from '../../components/ui/Pagination.js';
import { plural } from '../../lib/format.js';
import { ProductFilters, type ProductTab } from './components/ProductFilters.js';
import { ProductTable } from './components/ProductTable.js';
import { ProductGrid } from './components/ProductGrid.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import { CATALOGUE_LIMIT, productFromDto, productsApi } from '../../api/productsApi.js';
import { summarizeStock } from '../../inventory/stock.js';
import { downloadCsv, productsToCsv } from './utils/productCsv.js';
import {
  buildListItems,
  DEFAULT_PRODUCT_QUERY,
  filterProducts,
  sortProducts,
  type ProductListItem,
  type ProductQuery,
  type ProductSortKey,
  type ProductView,
} from './utils/productQuery.js';
import { paginate } from '../../lib/pagination.js';
import './products.css';
import { edition } from '../../edition/edition.js';

const VIEWS: ProductView[] = ['all', 'reorder', 'expiring'];
const SORT_KEYS: ProductSortKey[] = ['name', 'sku', 'sellingPrice', 'available'];
/** Editions with product photos show a photo grid (more cards per page); the others a table. */
const PHOTOS = edition.features.productImages;
const PAGE_SIZE = PHOTOS ? 24 : 12;
type ListView = 'grid' | 'table';
const VIEW_KEY = `${edition.storagePrefix}.products.view`;
function savedView(): ListView {
  if (!PHOTOS) return 'table';
  try { return localStorage.getItem(VIEW_KEY) === 'table' ? 'table' : 'grid'; } catch { return 'grid'; }
}
/** Wait this long after the last key press before searching the database. */
const SEARCH_DELAY_MS = 250;

/** The list state lives in the URL, so returning from a product keeps the same search, tab and page. */
function readQuery(params: URLSearchParams): ProductQuery {
  const status = params.get('status');
  const view = params.get('view');
  const sort = params.get('sort');
  return {
    search: params.get('q') ?? '',
    status: status === 'active' || status === 'inactive' ? status : 'all',
    type: params.get('type') ?? '',
    view: VIEWS.includes(view as ProductView) ? (view as ProductView) : 'all',
    sortKey: SORT_KEYS.includes(sort as ProductSortKey) ? (sort as ProductSortKey) : DEFAULT_PRODUCT_QUERY.sortKey,
    sortDirection: params.get('dir') === 'desc' ? 'desc' : 'asc',
    page: Math.max(1, Number(params.get('page')) || 1),
    pageSize: PAGE_SIZE,
  };
}

function writeQuery(query: ProductQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.search) params.set('q', query.search);
  if (query.status !== 'all') params.set('status', query.status);
  if (query.type) params.set('type', query.type);
  if (query.view !== 'all') params.set('view', query.view);
  if (query.sortKey !== DEFAULT_PRODUCT_QUERY.sortKey) params.set('sort', query.sortKey);
  if (query.sortDirection !== 'asc') params.set('dir', query.sortDirection);
  if (query.page !== 1) params.set('page', String(query.page));
  return params;
}

/**
 * Stock-based views (low stock, expiring) and sorting by stock need batch quantities, which are still
 * session-only (Inventory milestone). They are worked out here from the loaded catalogue; everything else
 * (search, status, type, sorting by name, SKU or price, and paging) is done by the database.
 */
const needsStock = (query: ProductQuery) => query.view !== 'all' || query.sortKey === 'available';

type ServerState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; result: ProductListResult };

export function ProductListPage() {
  const isOwner = useIsOwner();
  const store = useInventory();
  const [params, setParams] = useSearchParams();
  const query = readQuery(params);
  const clientSide = needsStock(query);

  const update = (patch: Partial<ProductQuery>) => setParams(writeQuery({ ...query, ...patch }), { replace: true });
  const clearFilters = () => update({ search: '', status: 'all', type: '', view: 'all', page: 1 });

  // The search box updates the URL at once; the database is asked only once typing pauses.
  const [search, setSearch] = useState(query.search);
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query.search), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query.search]);

  const [server, setServer] = useState<ServerState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const { mergeProducts } = store;
  const serverKey = JSON.stringify({ search, status: query.status, type: query.type, sort: query.sortKey, direction: query.sortDirection, page: query.page });
  useEffect(() => {
    if (clientSide) return undefined;
    let cancelled = false;
    setServer((current) => (current.status === 'ready' ? current : { status: 'loading' }));
    void productsApi.list({
      ...(search.trim() ? { search: search.trim() } : {}),
      status: query.status,
      ...(query.type && edition.features.agroFields ? { productType: query.type } : {}),
      ...(query.type && edition.features.medicineFields ? { classification: query.type } : {}),
      sort: query.sortKey === 'available' ? 'name' : query.sortKey,
      direction: query.sortDirection,
      page: query.page,
      pageSize: PAGE_SIZE,
    }).then((result) => {
      if (cancelled) return;
      if (!result.ok) { setServer({ status: 'error', message: result.failure.message }); return; }
      setServer({ status: 'ready', result: result.data });
      mergeProducts(result.data.items.map(productFromDto));
    });
    return () => { cancelled = true; };
    // serverKey captures every input of the request.
  }, [serverKey, clientSide, attempt, mergeProducts]); // eslint-disable-line react-hooks/exhaustive-deps

  // Stock views, from the catalogue and the session's batches.
  const items = useMemo(() => buildListItems(store.products, store.batches, store.now), [store.products, store.batches, store.now]);
  const clientRows = useMemo(() => {
    if (!clientSide) return null;
    const filtered = filterProducts(items, { search: query.search, status: query.status, view: query.view, type: query.type });
    return sortProducts(filtered, query.sortKey, query.sortDirection);
  }, [clientSide, items, query.search, query.status, query.view, query.type, query.sortKey, query.sortDirection]);
  const clientPage = clientRows ? paginate(clientRows, query.page, PAGE_SIZE) : null;

  const serverRows: ProductListItem[] = useMemo(() => (server.status === 'ready'
    ? server.result.items.map((dto) => {
      const product = productFromDto(dto);
      return { product, stock: summarizeStock(product, store.batches, store.now) };
    })
    : []), [server, store.batches, store.now]);

  const counts: Record<ProductTab, number> = useMemo(() => ({
    all: server.status === 'ready' ? server.result.counts.all : items.length,
    reorder: items.filter((item) => item.stock.lowStock).length,
    expiring: items.filter((item) => item.stock.expiringQuantity > 0 || item.stock.expiredQuantity > 0).length,
    inactive: server.status === 'ready' ? server.result.counts.inactive : items.filter((item) => item.product.status === 'inactive').length,
  }), [items, server]);

  const loading = clientSide ? store.status === 'loading' : server.status === 'loading';
  const failed = clientSide ? (store.status === 'error' ? store.loadError : null) : (server.status === 'error' ? server.message : null);
  const rows = clientSide ? clientPage!.rows : serverRows;
  const total = clientSide ? clientPage!.total : server.status === 'ready' ? server.result.meta.total : 0;
  const pageCount = clientSide ? clientPage!.pageCount : server.status === 'ready' ? server.result.meta.totalPages : 1;
  const catalogueEmpty = server.status === 'ready' ? server.result.counts.all === 0 : items.length === 0;
  const firstIndex = total === 0 ? 0 : (query.page - 1) * PAGE_SIZE + 1;
  const lastIndex = Math.min(query.page * PAGE_SIZE, total);

  const toggleSort = (key: ProductSortKey) => {
    const direction = query.sortKey === key && query.sortDirection === 'asc' ? 'desc' : 'asc';
    update({ sortKey: key, sortDirection: direction, page: 1 });
  };

  const exportCsv = () => {
    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    // The export covers every product matching the filters, not just this page.
    const all = sortProducts(filterProducts(items, { search: query.search, status: query.status, view: query.view, type: query.type }), query.sortKey, query.sortDirection);
    downloadCsv(productsToCsv(all), `${edition.filePrefix}-products-${date}.csv`);
    store.showNotice('info', `Exported ${plural(all.length, 'product', 'products')}.`);
  };

  const [view, setView] = useState<ListView>(savedView);
  const chooseView = (next: ListView) => {
    setView(next);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* the choice is a convenience only */ }
  };

  const retry = () => (clientSide ? store.reload() : setAttempt((value) => value + 1));

  return (
    <div className="products-page">
      <header className="page-head">
        <h1>Products</h1>
        <div className="page-head-actions">
          {PHOTOS && (
            <div className="view-switch" role="group" aria-label="Show products as">
              <button type="button" className={`icon-button${view === 'grid' ? ' is-active' : ''}`} aria-pressed={view === 'grid'} title="Photo grid" onClick={() => chooseView('grid')}>
                <LayoutGrid size={16} strokeWidth={1.75} aria-hidden="true" /><span className="visually-hidden">Photo grid</span>
              </button>
              <button type="button" className={`icon-button${view === 'table' ? ' is-active' : ''}`} aria-pressed={view === 'table'} title="List" onClick={() => chooseView('table')}>
                <List size={16} strokeWidth={1.75} aria-hidden="true" /><span className="visually-hidden">List</span>
              </button>
            </div>
          )}
          <button className="button" type="button" onClick={exportCsv} disabled={loading || store.status !== 'ready' || total === 0}>
            <Download size={16} strokeWidth={1.75} aria-hidden="true" />
            Export
          </button>
          {isOwner && (
            <Link className="button button-primary" to="/products/new">
              <Plus size={16} strokeWidth={2} aria-hidden="true" />
              Add product
            </Link>
          )}
        </div>
      </header>

      {store.notice && <InlineNotice key={store.notice.id} tone={store.notice.tone} message={store.notice.message} onDismiss={store.dismissNotice} />}
      {store.catalogueTruncated && <InlineNotice tone="warning" message={`Low stock and Expiring show only the first ${CATALOGUE_LIMIT.toLocaleString('en-GH')} products. Search to find the others.`} />}

      <section className="card product-list-card" aria-label="Product list">
        <ProductFilters query={query} counts={counts} onChange={update} />
        {failed ? (
          <div className="list-error" role="alert">
            <p>Products could not be loaded. {failed}</p>
            <button className="button" type="button" onClick={retry}>
              <RefreshCw size={15} strokeWidth={1.75} aria-hidden="true" />
              Try again
            </button>
          </div>
        ) : view === 'grid' ? (
          <ProductGrid
            rows={rows}
            loading={loading}
            skeletonCards={12}
            emptyReason={loading ? null : catalogueEmpty ? 'none' : rows.length === 0 ? 'no-match' : null}
            onClearFilters={clearFilters}
          />
        ) : (
          <ProductTable
            rows={rows}
            loading={loading}
            skeletonRows={8}
            sortKey={query.sortKey}
            sortDirection={query.sortDirection}
            emptyReason={loading ? null : catalogueEmpty ? 'none' : rows.length === 0 ? 'no-match' : null}
            onSort={toggleSort}
            onClearFilters={clearFilters}
          />
        )}
        {!loading && !failed && pageCount > 1 && (
          <Pagination
            page={query.page}
            pageCount={pageCount}
            total={total}
            firstIndex={firstIndex}
            lastIndex={lastIndex}
            itemLabel="products"
            onPageChange={(next) => update({ page: next })}
          />
        )}
      </section>
    </div>
  );
}
