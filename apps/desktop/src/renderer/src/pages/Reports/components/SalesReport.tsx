import { Calculator, Coins, HandCoins, Info, Package, Percent, ReceiptText, TrendingUp } from 'lucide-react';
import { formatGhc, plural } from '../../../lib/format.js';
import { dailySales, summarizeSalesReport, type SaleFact } from '../utils/reports.js';
import { dailySalesColumns, transactionColumns } from '../utils/reportTables.js';
import type { ReportBodyProps } from './reportBody.js';
import { Figures } from './Figures.js';
import { ReportTable } from './ReportTable.js';
import { SalesChart } from './SalesChart.js';
import { edition } from '../../../edition/edition.js';

/**
 * Sales report. Revenue counts every completed sale in the period. Cost of goods sold and gross profit
 * come only from sales whose batch allocations were recorded, at each batch's cost; other sales are named,
 * never given an estimated cost.
 */
export function SalesReport({ facts, range, rangeText, now, slug, onExported }: ReportBodyProps & { facts: SaleFact[] }) {
  const summary = summarizeSalesReport(facts);
  const days = dailySales(facts, range, now);
  const { costed, uncosted } = summary;
  const noCost = costed.transactions === 0;
  const partial = !noCost && uncosted.transactions > 0;
  const costNote = noCost ? 'No batch costs recorded' : partial ? `From ${costed.transactions} of ${summary.transactions} sales` : 'Recorded batch costs';

  return (
    <>
      <Figures
        label="Sales figures"
        figures={[
          { key: 'revenue', icon: TrendingUp, tone: 'accent' as const, label: 'Total sales revenue', value: formatGhc(summary.revenue), note: rangeText },
          { key: 'transactions', icon: ReceiptText, label: 'Transactions', value: String(summary.transactions), note: 'Completed sales' },
          { key: 'average', icon: Calculator, label: 'Average transaction', value: formatGhc(summary.average), note: 'Revenue ÷ transactions' },
          { key: 'units', icon: Package, label: 'Units sold', value: summary.units.toLocaleString('en-GH'), note: 'Across all items' },
        ]}
      />
      <Figures
        label="Cost and profit"
        className="report-profit"
        figures={[
          { key: 'cogs', icon: Coins, label: 'Cost of goods sold', value: noCost ? 'Not available' : formatGhc(costed.cogs), note: costNote, ...(noCost ? { tone: 'muted' as const } : {}) },
          { key: 'profit', icon: HandCoins, label: 'Gross profit', value: noCost ? 'Not available' : formatGhc(costed.grossProfit), note: noCost ? 'Needs recorded batch costs' : partial ? `On ${formatGhc(costed.revenue)} of revenue` : 'Revenue − cost of goods sold', ...(noCost ? { tone: 'muted' as const } : {}) },
          { key: 'margin', icon: Percent, label: 'Gross profit margin', value: costed.margin === null ? 'Not available' : `${costed.margin.toFixed(1)}%`, note: costed.margin === null ? 'Needs recorded batch costs' : 'Gross profit ÷ revenue', ...(costed.margin === null ? { tone: 'muted' as const } : {}) },
        ]}
      />
      {uncosted.transactions > 0 && (
        <p className="report-callout" role="note">
          <Info size={16} aria-hidden="true" />
          <span>
            <strong>{plural(uncosted.transactions, 'sale', 'sales')} ({formatGhc(uncosted.revenue)}) {uncosted.transactions === 1 ? 'has' : 'have'} no recorded batch costs.</strong>{' '}
            They did not record which batches were sold (the demonstration sales predate stock tracking), so their true cost is unknown.
            They are included in revenue, and left out of cost of goods sold, gross profit and margin{noCost ? '' : ', which cover only the sales that recorded their batches'}.
            Sales made at the point of sale always record their batches.
          </span>
        </p>
      )}

      <section className="card report-chart-card" aria-labelledby="sales-chart-title">
        <div className="report-table-head">
          <div>
            <h2 className="card-title" id="sales-chart-title">Sales over time</h2>
            <p className="report-table-note">Revenue per day, {rangeText.toLowerCase()}. Hover a day for details.</p>
          </div>
        </div>
        {facts.length === 0 ? <p className="report-empty">No completed sales in this period.</p> : <SalesChart days={days} />}
      </section>

      <ReportTable
        id="daily-sales"
        title="Daily sales summary"
        description="One row per day, quiet days included. Cost and profit show only for days where every sale recorded its batches."
        columns={dailySalesColumns}
        rows={[...days].reverse()}
        rowKey={(row) => row.day}
        fileName={`${edition.filePrefix}-daily-sales-${slug}`}
        emptyText="No days in this period."
        pageSize={15}
        onExported={onExported}
      />
      <ReportTable
        id="sale-transactions"
        title="Sales transactions"
        description="Every completed sale in the period, newest first."
        columns={transactionColumns}
        rows={[...facts].sort((left, right) => right.sale.soldAt.localeCompare(left.sale.soldAt))}
        rowKey={(fact) => fact.sale.id}
        fileName={`${edition.filePrefix}-sales-transactions-${slug}`}
        emptyText="No completed sales match these filters."
        pageSize={10}
        widths={{ receipt: '112px', soldAt: '142px', units: '64px', method: '116px', revenue: '104px', cogs: '128px', profit: '108px' }}
        onExported={onExported}
      />
    </>
  );
}
