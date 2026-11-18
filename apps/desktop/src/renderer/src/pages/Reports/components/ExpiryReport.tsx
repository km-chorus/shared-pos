import { CalendarClock, CalendarX2 } from 'lucide-react';
import { useInventory } from '../../../inventory/InventoryStore.js';
import { expiryAlertBands } from '../../../inventory/batches.js';
import { expiryWindows } from '../../../lib/stockRules.js';
import { formatGhc, plural, toIsoDate } from '../../../lib/format.js';
import { expiryBandCounts, expiryReport } from '../utils/reports.js';
import { expiryColumns } from '../utils/reportTables.js';
import type { ReportBodyProps } from './reportBody.js';
import { Figures } from './Figures.js';
import { ReportTable } from './ReportTable.js';
import { edition } from '../../../edition/edition.js';

/**
 * Expiry, worked out from today's date with Batch & Expiry's own bands. Only batches still holding stock
 * are listed. Bands do not overlap: each batch is in its nearest band.
 */
export function ExpiryReport({ query, now, onExported }: ReportBodyProps) {
  const store = useInventory();
  const all = expiryReport(store.products, store.batches, now).filter((row) => query.productId === 'all' || row.productId === query.productId);
  const counts = expiryBandCounts(all);
  const bands = expiryAlertBands();
  const rows = query.expiry === 'all' ? all : all.filter((row) => row.band === query.expiry);

  return (
    <>
      <Figures
        label="Expiry figures"
        figures={bands.map((band) => ({
          key: band.band,
          icon: band.band === 'expired' ? CalendarX2 : CalendarClock,
          label: band.band === 'expired' ? 'Expired batches' : band.title,
          value: String(counts[band.band].batches),
          note: `${band.band === 'expired' ? 'Not sellable' : band.range} · ${plural(counts[band.band].units, 'unit', 'units')} · ${formatGhc(counts[band.band].value)}`,
          ...(counts[band.band].batches > 0 ? { tone: band.tone === 'danger' ? 'danger' as const : 'warning' as const } : {}),
        }))}
      />
      <ReportTable
        id="expiry"
        title={query.expiry === 'all' ? `Batches expired or expiring within ${expiryWindows().third} days` : bands.find((band) => band.band === query.expiry)!.title}
        description="Earliest expiry first. Status is worked out from today’s date. Value is the remaining quantity at the batch’s recorded cost."
        columns={expiryColumns}
        rows={rows}
        rowKey={(row) => row.batchId}
        fileName={`${edition.filePrefix}-expiry-${query.expiry}-${toIsoDate(now)}`}
        emptyText="No batches in this window."
        widths={{ sku: '100px', batch: '116px', quantity: '150px', expiry: '116px', band: '104px', status: '190px', value: '112px' }}
        onExported={onExported}
      />
    </>
  );
}
