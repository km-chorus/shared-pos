import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { formatGhc } from '../../lib/format.js';
import { reportsApi } from '../../api/reportsApi.js';
import type { ApiResult } from '../../api/productsApi.js';
import type { ExpiryReportDto, InventoryReportDto, PaymentsReportDto, ProductPerformanceDto, SalesReportDto } from '@pos/shared-types';
import { REPORTS, type ReportId } from './utils/reportQuery.js';
import { ReportStatus, useReport } from './utils/useReport.js';
import '../Stock/stock.css';
import './reports.css';

interface Headlines { sales: SalesReportDto; performance: ProductPerformanceDto; inventory: InventoryReportDto; expiry: ExpiryReportDto; payments: PaymentsReportDto }

/** Everything the catalogue's headline figures need, loaded together from the report service. */
async function loadHeadlines(): Promise<ApiResult<Headlines>> {
  const [sales, performance, inventory, expiry, payments] = await Promise.all([
    reportsApi.sales({ range: 'last30' }), reportsApi.performance({ range: 'last30', limit: 1 }), reportsApi.inventory({ page: 1, pageSize: 1 }),
    reportsApi.expiry(), reportsApi.payments({ range: 'last30' }),
  ]);
  if (!sales.ok) return sales;
  if (!performance.ok) return performance;
  if (!inventory.ok) return inventory;
  if (!expiry.ok) return expiry;
  if (!payments.ok) return payments;
  return { ok: true, data: { sales: sales.data, performance: performance.data, inventory: inventory.data, expiry: expiry.data, payments: payments.data } };
}

/** The five report categories, each with one headline figure from the report service. */
export function ReportsPage() {
  const headlines = useReport(loadHeadlines, 'headlines');
  const data = headlines.data;
  const firstBand = data?.expiry.bands[1] ?? data?.expiry.bands[0];
  const headline: Record<ReportId, { value: string; note: string }> | null = data ? {
    sales: { value: formatGhc(Number(data.sales.summary.netSales)), note: `Net sales, last 30 days · ${data.sales.summary.transactions} sales · ${formatGhc(Number(data.sales.summary.grossProfit))} gross profit` },
    products: { value: data.performance.topByRevenue[0]?.name ?? '—', note: data.performance.topByRevenue[0] ? `Top product by net sales, last 30 days · ${formatGhc(Number(data.performance.topByRevenue[0].netSales))}` : 'No sales in the last 30 days' },
    inventory: { value: formatGhc(Number(data.inventory.summary.value)), note: `Stock value at batch cost · ${data.inventory.summary.lowStock} low, ${data.inventory.summary.outOfStock} out of stock` },
    expiry: { value: `${data.expiry.expired.length} expired`, note: firstBand ? `${data.expiry.bands.filter((band) => band.withinDays <= firstBand.withinDays).reduce((count, band) => count + band.items.length, 0)} more batches expire within ${firstBand.withinDays} days` : '' },
    payments: { value: `${data.payments.methods[0]!.share.toFixed(0)}% Cash · ${data.payments.methods[1]!.share.toFixed(0)}% MoMo`, note: 'Share of payments, last 30 days' },
  } : null;

  return (
    <div className="stock-page reports-page">
      <header className="page-head">
        <div>
          <h1>Reports</h1>
          <p className="page-sub">Sales, products, stock, expiry and payments, worked out from the store’s own records.</p>
        </div>
      </header>
      <ReportStatus loading={headlines.loading && !data} error={headlines.error} retry={headlines.retry} what="report figures" />
      <div className="report-catalogue">
        {REPORTS.map((report) => {
          const Icon = report.icon;
          return (
            <Link key={report.id} className="card report-entry" to={`/reports/${report.id}`}>
              <span className="report-entry-icon" aria-hidden="true"><Icon size={20} strokeWidth={1.75} /></span>
              <span className="report-entry-title">{report.title}</span>
              <span className="report-entry-summary">{report.summary}</span>
              <span className="report-entry-figure num" title={headline?.[report.id].value}>{headline ? headline[report.id].value : '—'}</span>
              <span className="report-entry-note">{headline ? headline[report.id].note : 'Loading…'}</span>
              <span className="report-entry-open">Open report <ArrowRight size={15} aria-hidden="true" /></span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
