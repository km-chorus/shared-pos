import { Banknote, ReceiptText, Smartphone } from 'lucide-react';
import { formatGhc, plural } from '../../../lib/format.js';
import { paymentRows, reportParams, reportsApi } from '../../../api/reportsApi.js';
import { dailyPaymentColumns, paymentMethodColumns } from '../utils/reportTables.js';
import { ReportStatus, useReport } from '../utils/useReport.js';
import type { ReportBodyProps } from './reportBody.js';
import { Figures } from './Figures.js';
import { ReportTable } from './ReportTable.js';
import { edition } from '../../../edition/edition.js';

/** Completed sales by payment method, from the confirmed payments. The store accepts Cash and Mobile Money (MoMo) only. */
export function PaymentsReport({ query, rangeText, slug, onExported }: ReportBodyProps) {
  const params = reportParams(query);
  const report = useReport(() => reportsApi.payments(params), JSON.stringify(params));
  if (!report.data) return <ReportStatus loading={report.loading} error={report.error} retry={report.retry} what="payment report" />;
  const { methods, days } = paymentRows(report.data);
  const [cash, momo] = methods as [typeof methods[number], typeof methods[number]];

  return (
    <>
      <Figures
        label="Payment figures"
        figures={[
          { key: 'cash', icon: Banknote, label: 'Total cash sales', value: formatGhc(cash.amount), note: `${plural(cash.transactions, 'transaction', 'transactions')} · ${cash.share.toFixed(1)}%` },
          { key: 'momo', icon: Smartphone, label: 'Total MoMo sales', value: formatGhc(momo.amount), note: `${plural(momo.transactions, 'transaction', 'transactions')} · ${momo.share.toFixed(1)}%` },
          { key: 'total', icon: ReceiptText, tone: 'accent' as const, label: 'All payments collected', value: formatGhc(Number(report.data.totals.amount)), note: `${plural(report.data.totals.transactions, 'transaction', 'transactions')} · ${rangeText}` },
        ]}
      />
      <ReportTable
        id="payment-methods"
        title="Payment method contribution"
        description="Completed sales by how the customer paid."
        columns={paymentMethodColumns}
        rows={methods}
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
        rows={[...days].reverse()}
        rowKey={(row) => row.day}
        fileName={`${edition.filePrefix}-daily-payments-${slug}`}
        emptyText="No days in this period."
        pageSize={15}
        onExported={onExported}
      />
    </>
  );
}
