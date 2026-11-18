import { Banknote, ReceiptText, Smartphone } from 'lucide-react';
import { formatGhc, plural } from '../../../lib/format.js';
import { dailyPayments, paymentReport, type SaleFact } from '../utils/reports.js';
import { dailyPaymentColumns, paymentMethodColumns } from '../utils/reportTables.js';
import type { ReportBodyProps } from './reportBody.js';
import { Figures } from './Figures.js';
import { ReportTable } from './ReportTable.js';
import { edition } from '../../../edition/edition.js';

/** Completed sales by payment method. The store accepts Cash and Mobile Money (MoMo) only. */
export function PaymentsReport({ facts, range, rangeText, now, slug, onExported }: ReportBodyProps & { facts: SaleFact[] }) {
  const report = paymentReport(facts);
  const [cash, momo] = report.rows as [typeof report.rows[number], typeof report.rows[number]];
  const days = dailyPayments(facts, range, now).reverse();

  return (
    <>
      <Figures
        label="Payment figures"
        figures={[
          { key: 'cash', icon: Banknote, label: 'Total cash sales', value: formatGhc(cash.amount), note: `${plural(cash.transactions, 'transaction', 'transactions')} · ${cash.share.toFixed(1)}%` },
          { key: 'momo', icon: Smartphone, label: 'Total MoMo sales', value: formatGhc(momo.amount), note: `${plural(momo.transactions, 'transaction', 'transactions')} · ${momo.share.toFixed(1)}%` },
          { key: 'total', icon: ReceiptText, tone: 'accent' as const, label: 'All sales', value: formatGhc(report.revenue), note: `${plural(report.transactions, 'transaction', 'transactions')} · ${rangeText}` },
        ]}
      />
      <ReportTable
        id="payment-methods"
        title="Payment method contribution"
        description="Completed sales by how the customer paid."
        columns={paymentMethodColumns}
        rows={report.rows}
        rowKey={(row) => row.method}
        fileName={`${edition.filePrefix}-payment-methods-${slug}`}
        emptyText="No sales in this period."
        widths={{ transactions: '130px', amount: '140px', average: '140px', share: '240px' }}
        onExported={onExported}
      />
      <ReportTable
        id="daily-payments"
        title="Daily Cash and MoMo sales"
        description="One row per day, newest first, quiet days included."
        columns={dailyPaymentColumns}
        rows={days}
        rowKey={(row) => row.day}
        fileName={`${edition.filePrefix}-daily-payments-${slug}`}
        emptyText="No days in this period."
        pageSize={15}
        onExported={onExported}
      />
    </>
  );
}
