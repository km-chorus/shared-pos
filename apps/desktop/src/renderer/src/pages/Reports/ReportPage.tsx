import { useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { InlineNotice } from '../../components/ui/InlineNotice.js';
import { LoadingState } from '../../components/ui/LoadingState.js';
import { toIsoDate } from '../../lib/format.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import { ExpiryReport } from './components/ExpiryReport.js';
import { InventoryReport } from './components/InventoryReport.js';
import { PaymentsReport } from './components/PaymentsReport.js';
import { ProductsReport } from './components/ProductsReport.js';
import { ReportFilters } from './components/ReportFilters.js';
import { SalesReport } from './components/SalesReport.js';
import type { ReportBodyProps } from './components/reportBody.js';
import { saleFacts } from './utils/reports.js';
import { rangeLabel, rangeSlug, readReportQuery, reportById, reportRange, REPORTS, writeReportQuery, type ReportQuery } from './utils/reportQuery.js';
import '../Stock/stock.css';
import '../Sales/sales.css';
import './reports.css';

/** One report, with the categories as tabs. Filters live in the URL and carry across reports that use them. */
export function ReportPage() {
  const { reportId } = useParams();
  const report = reportById(reportId);
  const store = useInventory();
  const [params, setParams] = useSearchParams();
  const [now] = useState(() => new Date());
  const [exported, setExported] = useState<string | null>(null);

  if (!report) return <Navigate to="/reports" replace />;
  if (store.status === 'loading') return <LoadingState label="Loading report" />;

  const query = readReportQuery(params);
  const update = (patch: Partial<ReportQuery>) => {
    setExported(null);
    setParams(writeReportQuery({ ...query, ...patch }), { replace: true });
  };
  const range = reportRange(query, now);
  const body: ReportBodyProps = {
    query,
    range,
    rangeText: rangeLabel(query, range),
    now,
    slug: rangeSlug(range, toIsoDate(now)),
    onExported: setExported,
  };
  // Sales reports read completed sales with the filters that apply to them.
  const facts = (method: boolean, product: boolean) => saleFacts(store.sales, {
    range,
    method: method ? query.method : 'all',
    productId: product ? query.productId : 'all',
  });
  const search = params.toString() ? `?${params.toString()}` : '';

  return (
    <div className="stock-page report-page">
      <Link className="back-link" to="/reports"><ChevronLeft size={16} aria-hidden="true" />Reports</Link>
      <header className="page-head">
        <div>
          <h1>{report.title}</h1>
          <p className="page-sub">{report.summary}</p>
        </div>
      </header>

      <nav className="report-tabs" aria-label="Reports">
        {REPORTS.map((item) => {
          const Icon = item.icon;
          return (
            <Link key={item.id} className={`report-tab${item.id === report.id ? ' is-active' : ''}`} aria-current={item.id === report.id ? 'page' : undefined} to={`/reports/${item.id}${search}`}>
              <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
              {item.tab}
            </Link>
          );
        })}
      </nav>

      <ReportFilters kinds={report.filters} query={query} range={range} products={store.products} onChange={update} />
      {exported && <InlineNotice tone="success" message={exported} onDismiss={() => setExported(null)} />}

      {report.id === 'sales' && <SalesReport {...body} facts={facts(true, true)} />}
      {report.id === 'products' && <ProductsReport {...body} facts={facts(true, false)} />}
      {report.id === 'inventory' && <InventoryReport {...body} />}
      {report.id === 'expiry' && <ExpiryReport {...body} />}
      {report.id === 'payments' && <PaymentsReport {...body} facts={facts(false, false)} />}
    </div>
  );
}
