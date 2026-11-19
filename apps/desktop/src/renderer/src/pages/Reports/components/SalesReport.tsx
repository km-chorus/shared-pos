import { BadgePercent, Calculator, Coins, HandCoins, Package, ReceiptText, TrendingUp, Wallet } from 'lucide-react';
import { formatGhc, plural } from '../../../lib/format.js';
import { change, loadAllPages, periodRows, reportParams, reportsApi } from '../../../api/reportsApi.js';
import { dailySalesColumns } from '../utils/reportTables.js';
import { transactionRowColumns } from '../utils/serverTables.js';
import { ReportStatus, useReport } from '../utils/useReport.js';
import type { ReportBodyProps } from './reportBody.js';
import { Figures } from './Figures.js';
import { ReportTable } from './ReportTable.js';
import { SalesChart } from './SalesChart.js';
import { edition } from '../../../edition/edition.js';

const GROUP_WORD = { day: 'day', week: 'week (Monday to Sunday)', month: 'month' } as const;

/** "+12.5% on the previous 30 days", or nothing when there is nothing to compare with. */
function comparison(now: string, before: string, period: string): string {
  const percent = change(Number(now), Number(before));
  return percent === null ? `Nothing in the previous ${period}` : `${percent >= 0 ? '+' : ''}${percent.toFixed(1)}% on the previous ${period}`;
}

/**
 * Sales report, worked out by the service from the completed sales as they were charged. Cost of goods sold
 * uses the cost of the batch each unit came from; gross profit is net sales less that cost.
 */
export function SalesReport({ query, rangeText, slug, onExported }: ReportBodyProps) {
  const params = reportParams(query, { method: true, product: true });
  const key = JSON.stringify(params);
  const report = useReport(() => reportsApi.sales(params), key);
  const transactions = useReport(() => loadAllPages((page) => reportsApi.transactions({ ...params, page, pageSize: 100 })), key);
  // The previous period, for comparison (only without a method or product filter, which it doesn't apply).
  const filtered = query.method !== 'all' || query.productId !== 'all';
  const financial = useReport(() => (filtered ? Promise.resolve({ ok: true as const, data: null }) : reportsApi.financial(reportParams(query))), `${key}|financial`);

  if (!report.data) return <ReportStatus loading={report.loading} error={report.error} retry={report.retry} what="sales report" />;
  const { summary, groupBy } = report.data;
  const periods = periodRows(report.data.periods);
  const before = financial.data;
  const periodWord = rangeText.toLowerCase().startsWith('last') ? rangeText.toLowerCase().replace(/^last /, '') : 'period';

  return (
    <>
      <ReportStatus loading={false} error={report.error} retry={report.retry} what="latest figures" />
      <Figures
        label="Sales figures"
        figures={[
          { key: 'revenue', icon: TrendingUp, tone: 'accent' as const, label: 'Net sales', value: formatGhc(Number(summary.netSales)), note: before ? comparison(before.current.netSales, before.previous.netSales, periodWord) : rangeText },
          { key: 'transactions', icon: ReceiptText, label: 'Transactions', value: String(summary.transactions), note: 'Completed sales' },
          { key: 'average', icon: Calculator, label: 'Average sale', value: summary.averageSale === null ? '—' : formatGhc(Number(summary.averageSale)), note: 'Net sales ÷ transactions' },
          { key: 'units', icon: Package, label: 'Units sold', value: summary.units.toLocaleString('en-GH'), note: 'Across all items' },
        ]}
      />
      <Figures
        label="Cost, profit and payments"
        className="report-profit"
        figures={[
          { key: 'gross', icon: Wallet, label: 'Gross sales', value: formatGhc(Number(summary.grossSales)), note: `Discounts ${formatGhc(Number(summary.discounts))}` },
          { key: 'cogs', icon: Coins, label: 'Cost of goods sold', value: formatGhc(Number(summary.cogs)), note: 'At the cost of each batch sold' },
          { key: 'profit', icon: HandCoins, label: 'Gross profit', value: formatGhc(Number(summary.grossProfit)), note: summary.margin === null ? 'Net sales − cost of goods sold' : `${summary.margin.toFixed(1)}% margin` },
          { key: 'collected', icon: BadgePercent, label: 'Amount collected', value: formatGhc(Number(summary.collected)), note: `Outstanding ${formatGhc(Number(summary.outstanding))}` },
        ]}
      />

      <section className="card report-chart-card" aria-labelledby="sales-chart-title">
        <div className="report-table-head">
          <div>
            <h2 className="card-title" id="sales-chart-title">Sales over time</h2>
            <p className="report-table-note">Net sales per {GROUP_WORD[groupBy]}, {rangeText.toLowerCase()}. Hover a bar for details.</p>
          </div>
        </div>
        {summary.transactions === 0 ? <p className="report-empty">No completed sales in this period.</p> : <SalesChart days={periods} />}
      </section>

      <ReportTable
        id="period-sales"
        title={`Sales by ${groupBy}`}
        description={`One row per ${GROUP_WORD[groupBy]}, quiet ones included, newest first.`}
        columns={dailySalesColumns}
        rows={[...periods].reverse()}
        rowKey={(row) => row.day}
        fileName={`${edition.filePrefix}-sales-by-${groupBy}-${slug}`}
        emptyText="No periods in this range."
        pageSize={15}
        onExported={onExported}
      />
      {transactions.data ? (
        <ReportTable
          id="sale-transactions"
          title="Sales transactions"
          description={transactions.data.truncated
            ? `The newest ${transactions.data.items.length.toLocaleString('en-GH')} of ${plural(transactions.data.first.meta.total, 'sale', 'sales')}. Choose a shorter range to see every one.`
            : 'Every completed sale in the period, newest first.'}
          columns={transactionRowColumns}
          rows={transactions.data.items}
          rowKey={(row) => row.id}
          fileName={`${edition.filePrefix}-sales-transactions-${slug}`}
          emptyText="No completed sales match these filters."
          pageSize={10}
          widths={{ receipt: '112px', soldAt: '142px', units: '64px', method: '116px' }}
          onExported={onExported}
        />
      ) : <ReportStatus loading={transactions.loading} error={transactions.error} retry={transactions.retry} what="sales transactions" />}
    </>
  );
}
