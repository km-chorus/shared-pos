import { expiryAlertBands, type ExpiryAlertBand } from '../../../inventory/batches.js';
import { STOCK_STATUS_LABELS, type StockStatus } from '../../../inventory/stock.js';
import { PAYMENT_METHODS, type PaymentMethod, type Product } from '../../../inventory/types.js';
import { DATE_PRESETS, type DatePreset, type DateRange } from '../../../lib/dateRange.js';
import { expiryWindows } from '../../../lib/stockRules.js';
import { REPORT_PRESETS, type ReportFilterKind, type ReportQuery } from '../utils/reportQuery.js';

interface ReportFiltersProps {
  kinds: ReportFilterKind[];
  query: ReportQuery;
  range: DateRange;
  products: Product[];
  onChange: (patch: Partial<ReportQuery>) => void;
}

/** The filters that apply to the open report, in one row above it. */
export function ReportFilters({ kinds, query, range, products, onChange }: ReportFiltersProps) {
  const filtered = query.method !== 'all' || query.productId !== 'all' || query.stock !== 'all' || query.expiry !== 'all';
  return (
    <div className="report-filters" role="group" aria-label="Report filters">
      {kinds.includes('date') && (
        <>
          <label className="filter-field">
            <span>Period</span>
            <select value={query.preset} onChange={(event) => onChange({ preset: event.target.value as DatePreset, ...(event.target.value === 'custom' ? { from: range.from, to: range.to } : {}) })}>
              {REPORT_PRESETS.map((preset) => <option key={preset} value={preset}>{DATE_PRESETS[preset]}</option>)}
            </select>
          </label>
          {query.preset === 'custom' && (
            <>
              <label className="filter-field">
                <span>From</span>
                <input type="date" value={query.from} max={query.to || undefined} onChange={(event) => onChange({ from: event.target.value })} />
              </label>
              <label className="filter-field">
                <span>To</span>
                <input type="date" value={query.to} min={query.from || undefined} onChange={(event) => onChange({ to: event.target.value })} />
              </label>
            </>
          )}
        </>
      )}
      {kinds.includes('method') && (
        <label className="filter-field">
          <span>Payment</span>
          <select value={query.method} onChange={(event) => onChange({ method: event.target.value as PaymentMethod | 'all' })}>
            <option value="all">Cash and MoMo</option>
            {PAYMENT_METHODS.map((method) => <option key={method} value={method}>{method === 'Mobile Money' ? 'Mobile Money (MoMo)' : method}</option>)}
          </select>
        </label>
      )}
      {kinds.includes('product') && (
        <label className="filter-field">
          <span>Product</span>
          <select className="report-product-select" value={query.productId} onChange={(event) => onChange({ productId: event.target.value })}>
            <option value="all">All products</option>
            {[...products].sort((left, right) => left.name.localeCompare(right.name)).map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
          </select>
        </label>
      )}
      {kinds.includes('stock') && (
        <label className="filter-field">
          <span>Stock status</span>
          <select value={query.stock} onChange={(event) => onChange({ stock: event.target.value as StockStatus | 'all' })}>
            <option value="all">All</option>
            {(Object.keys(STOCK_STATUS_LABELS) as StockStatus[]).map((status) => <option key={status} value={status}>{STOCK_STATUS_LABELS[status]}</option>)}
          </select>
        </label>
      )}
      {kinds.includes('expiry') && (
        <label className="filter-field">
          <span>Expiry</span>
          <select value={query.expiry} onChange={(event) => onChange({ expiry: event.target.value as ExpiryAlertBand | 'all' })}>
            <option value="all">Expired and within {expiryWindows().third} days</option>
            {expiryAlertBands().map((band) => <option key={band.band} value={band.band}>{band.band === 'expired' ? 'Expired' : `${band.title} (${band.range.toLowerCase()})`}</option>)}
          </select>
        </label>
      )}
      {filtered && (
        <button className="button button-quiet" type="button" onClick={() => onChange({ method: 'all', productId: 'all', stock: 'all', expiry: 'all' })}>Clear filters</button>
      )}
    </div>
  );
}
