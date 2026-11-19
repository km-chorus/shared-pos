import { CalendarClock, CalendarX2 } from 'lucide-react';
import { expiryWindows } from '../../../lib/stockRules.js';
import { formatGhc, plural, toIsoDate } from '../../../lib/format.js';
import { reportsApi } from '../../../api/reportsApi.js';
import { expiryRowColumns } from '../utils/serverTables.js';
import { ReportStatus, useReport } from '../utils/useReport.js';
import type { ReportBodyProps } from './reportBody.js';
import { Figures } from './Figures.js';
import { ReportTable } from './ReportTable.js';
import { edition } from '../../../edition/edition.js';

/**
 * Expired and expiring stock from the batch service, worked out for the business date with the warning
 * periods in Settings (7, 30, 60 and 90 days by default). Bands do not overlap: each batch is in its nearest.
 */
export function ExpiryReport({ query, now, onExported }: ReportBodyProps) {
  const report = useReport(() => reportsApi.expiry(), 'expiry');
  if (!report.data) return <ReportStatus loading={report.loading} error={report.error} retry={report.retry} what="expiry report" />;
  const forProduct = <T extends { productId: string }>(rows: T[]) => rows.filter((row) => query.productId === 'all' || row.productId === query.productId);
  const expired = forProduct(report.data.expired);
  const bands = report.data.bands.map((band) => ({ ...band, items: forProduct(band.items) }));
  const all = [...expired, ...bands.flatMap((band) => band.items)];
  // The filter's windows are Settings' first, second and third warnings.
  const { first, second, third } = expiryWindows();
  const window = { expired: [-Infinity, -1], 'within-30': [0, first], 'within-60': [first + 1, second], 'within-90': [second + 1, third] }[query.expiry === 'all' ? 'expired' : query.expiry];
  const rows = query.expiry === 'all' ? all : all.filter((row) => (row.expiry.daysRemaining ?? 0) >= window![0]! && (row.expiry.daysRemaining ?? 0) <= window![1]!);
  const sum = (items: typeof all) => ({ units: items.reduce((total, item) => total + item.quantityRemaining, 0), value: items.reduce((total, item) => total + Number(item.value), 0) });

  return (
    <>
      <Figures
        label="Expiry figures"
        figures={[
          { key: 'expired', icon: CalendarX2, label: 'Expired batches', value: String(expired.length), note: `Not sellable · ${plural(sum(expired).units, 'unit', 'units')} · ${formatGhc(sum(expired).value)}`, ...(expired.length > 0 ? { tone: 'danger' as const } : {}) },
          ...bands.map((band, index) => ({
            key: `within-${band.withinDays}`, icon: CalendarClock, label: `Expiring within ${band.withinDays} days`, value: String(band.items.length),
            note: `${band.fromDays === 0 ? 'Today' : band.fromDays} to ${band.withinDays} days · ${plural(sum(band.items).units, 'unit', 'units')} · ${formatGhc(sum(band.items).value)}`,
            ...(band.items.length > 0 ? { tone: index === 0 ? 'danger' as const : 'warning' as const } : {}),
          })),
        ]}
      />
      <ReportTable
        id="expiry"
        title={`Batches expired or expiring within ${Math.max(...report.data.warningDays)} days`}
        description={`Earliest expiry first, for ${report.data.today}. Value is the remaining quantity at the batch’s recorded cost.`}
        columns={expiryRowColumns}
        rows={rows}
        rowKey={(row) => row.id}
        fileName={`${edition.filePrefix}-expiry-${query.expiry}-${toIsoDate(now)}`}
        emptyText="No batches in this window."
        widths={{ sku: '100px', batch: '116px', quantity: '150px', expiry: '116px', status: '190px', value: '112px' }}
        onExported={onExported}
      />
    </>
  );
}
