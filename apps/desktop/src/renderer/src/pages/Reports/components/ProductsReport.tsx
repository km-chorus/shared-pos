import { Boxes, Package, PackageX, Trophy } from 'lucide-react';
import { Link } from 'react-router-dom';
import { formatGhc } from '../../../lib/format.js';
import { loadAllPages, productRows, reportParams, reportsApi, slowRows } from '../../../api/reportsApi.js';
import type { ProductSalesRow } from '../utils/reports.js';
import { lowSalesColumns } from '../utils/reportTables.js';
import { productPerformanceColumns } from '../utils/serverTables.js';
import { ReportStatus, useReport } from '../utils/useReport.js';
import type { ReportBodyProps } from './reportBody.js';
import { Figures } from './Figures.js';
import { ReportTable } from './ReportTable.js';
import { edition } from '../../../edition/edition.js';

function RankList({ title, rows, metric }: { title: string; rows: ProductSalesRow[]; metric: 'quantity' | 'money' }) {
  const top = rows[0] ? (metric === 'quantity' ? rows[0].quantity : rows[0].revenue) : 0;
  return (
    <section className="card rank-card" aria-label={title}>
      <h2 className="card-title">{title}</h2>
      {rows.length === 0 ? <p className="report-empty">No sales in this period.</p> : (
        <ol className="rank-list">
          {rows.map((row, index) => {
            const value = metric === 'quantity' ? row.quantity : row.revenue;
            return (
              <li key={row.productId}>
                <span className="rank-number num">{index + 1}</span>
                <span className="rank-main">
                  <Link className="rank-name" to={`/products/${row.productId}`} title={row.name}>{row.name}</Link>
                  <span className="rank-bar" aria-hidden="true"><span style={{ width: `${top <= 0 ? 0 : Math.max(0, (value / top) * 100)}%` }} /></span>
                </span>
                <span className="rank-value num">{metric === 'quantity' ? `${row.quantity} units` : formatGhc(row.revenue)}</span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/**
 * Product performance from completed sale lines, at the prices charged and the cost of the batches sold.
 * Names and SKUs are as sold; products deactivated since still appear (marked inactive).
 */
export function ProductsReport({ query, rangeText, slug, onExported }: ReportBodyProps) {
  const params = reportParams(query, { method: true });
  const key = JSON.stringify(params);
  const performance = useReport(() => reportsApi.performance({ ...params, limit: 10 }), key);
  const all = useReport(() => loadAllPages((page) => reportsApi.products({ ...params, sort: 'revenue', page, pageSize: 100 })), key);

  if (!performance.data || !all.data) {
    return <ReportStatus loading={performance.loading || all.loading} error={performance.error ?? all.error} retry={() => { performance.retry(); all.retry(); }} what="product performance report" />;
  }
  const report = performance.data;
  const best = report.topByRevenue[0];
  const byProfit = report.topByProfit.slice(0, 5).map((row) => ({ ...productRows([row])[0]!, revenue: Number(row.grossProfit) }));

  return (
    <>
      <Figures
        label="Product figures"
        figures={[
          { key: 'sold', icon: Package, label: 'Products sold', value: String(all.data.first.meta.total), note: rangeText },
          { key: 'units', icon: Boxes, label: 'Units sold', value: all.data.first.totals.units.toLocaleString('en-GH'), note: 'All products' },
          { key: 'top', icon: Trophy, tone: 'accent' as const, text: true, label: 'Top product by net sales', value: best ? best.name : '—', note: best ? `${formatGhc(Number(best.netSales))} · ${best.share.toFixed(1)}% of sales` : 'No sales' },
          { key: 'unsold', icon: PackageX, label: 'Products with stock not sold', value: String(report.noSales.total), note: 'Active, with sellable stock' },
        ]}
      />
      <div className="rank-grid">
        <RankList title="Best sellers by quantity" rows={productRows(report.topByQuantity.slice(0, 5))} metric="quantity" />
        <RankList title="Best sellers by net sales" rows={productRows(report.topByRevenue.slice(0, 5))} metric="money" />
        <RankList title="Highest gross profit" rows={byProfit} metric="money" />
      </div>
      <ReportTable
        id="product-sales"
        title="Product sales and profit"
        description={all.data.truncated ? `The top ${all.data.items.length.toLocaleString('en-GH')} products by net sales.` : 'Every product sold in the period, by net sales. Profit uses the cost of the batches each unit came from.'}
        columns={productPerformanceColumns}
        rows={all.data.items}
        rowKey={(row) => row.productId}
        fileName={`${edition.filePrefix}-product-sales-${slug}`}
        emptyText="No products sold in this period."
        pageSize={10}
        widths={{ sku: '104px', quantity: '104px', transactions: '72px', margin: '84px', share: '96px' }}
        onExported={onExported}
      />
      <ReportTable
        id="low-sales"
        title="Slow-moving and unsold products"
        description="Active products with sellable stock: first those with no sale in the period (largest stock value first), then those that sold least."
        columns={lowSalesColumns}
        rows={slowRows(report.slowMoving, report.noSales.items)}
        rowKey={(row) => row.productId}
        fileName={`${edition.filePrefix}-slow-moving-${slug}`}
        emptyText="No active products with sellable stock."
        widths={{ sku: '112px', quantity: '120px', revenue: '120px', available: '140px' }}
        onExported={onExported}
      />
    </>
  );
}
