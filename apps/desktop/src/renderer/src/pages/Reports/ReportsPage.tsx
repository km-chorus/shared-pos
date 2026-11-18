import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { LoadingState } from '../../components/ui/LoadingState.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import { resolveDateRange } from '../../lib/dateRange.js';
import { formatGhc } from '../../lib/format.js';
import { expiryBandCounts, expiryReport, inventoryReport, paymentReport, productSales, saleFacts, summarizeSalesReport } from './utils/reports.js';
import { REPORTS, type ReportId } from './utils/reportQuery.js';
import '../Stock/stock.css';
import './reports.css';
import { expiryWindows } from '../../lib/stockRules.js';

/** The five report categories, each with one headline figure from the shared records. */
export function ReportsPage() {
  const store = useInventory();
  const [now] = useState(() => new Date());
  if (store.status === 'loading') return <LoadingState label="Loading reports" />;

  const last30 = saleFacts(store.sales, { range: resolveDateRange('last30', { from: '', to: '' }, now), method: 'all', productId: 'all' });
  const sales = summarizeSalesReport(last30);
  const top = productSales(last30)[0];
  const inventory = inventoryReport(store.products, store.batches, store.movements, now).summary;
  const expiry = expiryBandCounts(expiryReport(store.products, store.batches, now));
  const payments = paymentReport(last30).rows;

  const headline: Record<ReportId, { value: string; note: string }> = {
    sales: { value: formatGhc(sales.revenue), note: `Revenue, last 30 days · ${sales.transactions} sales` },
    products: { value: top?.name ?? '—', note: top ? `Top product by revenue, last 30 days · ${formatGhc(top.revenue)}` : 'No sales in the last 30 days' },
    inventory: { value: formatGhc(inventory.totalValue), note: `Stock value at batch cost · ${inventory.lowStock} low, ${inventory.outOfStock} out of stock` },
    expiry: { value: `${expiry.expired.batches} expired`, note: `${expiry['within-30'].batches} more batches expire within ${expiryWindows().first} days` },
    payments: { value: `${payments[0]!.share.toFixed(0)}% Cash · ${payments[1]!.share.toFixed(0)}% MoMo`, note: 'Share of sales, last 30 days' },
  };

  return (
    <div className="stock-page reports-page">
      <header className="page-head">
        <div>
          <h1>Reports</h1>
          <p className="page-sub">Sales, products, stock, expiry and payments, worked out from the store’s own records.</p>
        </div>
      </header>
      <div className="report-catalogue">
        {REPORTS.map((report) => {
          const Icon = report.icon;
          return (
            <Link key={report.id} className="card report-entry" to={`/reports/${report.id}`}>
              <span className="report-entry-icon" aria-hidden="true"><Icon size={20} strokeWidth={1.75} /></span>
              <span className="report-entry-title">{report.title}</span>
              <span className="report-entry-summary">{report.summary}</span>
              <span className="report-entry-figure num" title={headline[report.id].value}>{headline[report.id].value}</span>
              <span className="report-entry-note">{headline[report.id].note}</span>
              <span className="report-entry-open">Open report <ArrowRight size={15} aria-hidden="true" /></span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
