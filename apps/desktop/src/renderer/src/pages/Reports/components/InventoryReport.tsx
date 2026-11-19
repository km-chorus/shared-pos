import { ArrowDownToLine, Boxes, Coins, Package, PackageMinus, PackageX } from 'lucide-react';
import { formatGhc, plural, toIsoDate } from '../../../lib/format.js';
import { loadAllPages, reportParams, reportsApi } from '../../../api/reportsApi.js';
import { inventoryRowColumns, movementRowColumns } from '../utils/serverTables.js';
import { ReportStatus, useReport } from '../utils/useReport.js';
import type { ReportBodyProps } from './reportBody.js';
import { Figures } from './Figures.js';
import { ReportTable } from './ReportTable.js';
import { edition } from '../../../edition/edition.js';

/**
 * Inventory now and stock movements for the period, from the service. Value uses each batch's own recorded
 * cost (sellable stock only); expired, quarantined and recalled stock is held but not valued as sellable.
 * Inventory value is what stock cost; it is never mixed with sales revenue.
 */
export function InventoryReport({ query, rangeText, now, slug, onExported }: ReportBodyProps) {
  const filters = { ...(query.productId !== 'all' ? { productId: query.productId } : {}), ...(query.stock !== 'all' ? { stock: query.stock } : {}) };
  const stock = useReport(() => loadAllPages((page) => reportsApi.inventory({ ...filters, page, pageSize: 100 })), JSON.stringify(filters));
  const movementParams = reportParams(query, { product: true });
  const movements = useReport(() => loadAllPages((page) => reportsApi.movements({ ...movementParams, page, pageSize: 100 })), JSON.stringify(movementParams));

  if (!stock.data) return <ReportStatus loading={stock.loading} error={stock.error} retry={stock.retry} what="inventory report" />;
  const { summary, valuationMethod } = stock.data.first;
  const moved = movements.data?.first.totals;

  return (
    <>
      <Figures
        label="Inventory figures"
        figures={[
          { key: 'products', icon: Package, label: 'Products', value: String(summary.products), note: 'Active, and inactive ones holding stock' },
          { key: 'units', icon: Boxes, label: 'Sellable units', value: summary.available.toLocaleString('en-GH'), note: summary.onHand > summary.available ? `${(summary.onHand - summary.available).toLocaleString('en-GH')} more held, not sellable` : 'All stock on hand' },
          { key: 'value', icon: Coins, tone: 'accent' as const, label: 'Inventory value', value: formatGhc(Number(summary.value)), note: Number(summary.expiredValue) > 0 ? `At batch cost · expired ${formatGhc(Number(summary.expiredValue))} not included` : 'At batch cost' },
          { key: 'low', icon: PackageMinus, label: 'Low-stock products', value: String(summary.lowStock), note: 'At or below reorder level', ...(summary.lowStock > 0 ? { tone: 'warning' as const } : {}) },
          { key: 'out', icon: PackageX, label: 'Out-of-stock products', value: String(summary.outOfStock), note: 'Nothing sellable', ...(summary.outOfStock > 0 ? { tone: 'danger' as const } : {}) },
        ]}
      />
      <p className="report-table-note report-method" title={valuationMethod}>Valuation: {valuationMethod}</p>
      <ReportTable
        id="stock-on-hand"
        title="Stock on hand"
        description="Sellable units and their value at the cost of the batch they came from. Expired, quarantined and recalled units are held but not sellable."
        columns={inventoryRowColumns}
        rows={stock.data.items}
        rowKey={(row) => row.productId}
        fileName={`${edition.filePrefix}-stock-on-hand-${toIsoDate(now)}`}
        emptyText="No products match these filters."
        pageSize={10}
        widths={{ sku: '104px', available: '104px', expired: '120px', restricted: '128px', reorder: '96px', value: '116px', status: '108px' }}
        onExported={onExported}
      />
      {moved && (
        <Figures
          label="Stock movements"
          figures={[
            { key: 'received', icon: ArrowDownToLine, label: 'Units received', value: moved.received.toLocaleString('en-GH'), note: `${formatGhc(Number(moved.receivedValue))} at delivery cost` },
            { key: 'sold', icon: Package, label: 'Units sold', value: moved.sold.toLocaleString('en-GH'), note: rangeText },
            { key: 'adjusted', icon: PackageMinus, label: 'Adjustments', value: `+${moved.adjustedIn} / −${moved.adjustedOut}`, note: plural(moved.movements, 'movement', 'movements') },
          ]}
        />
      )}
      {movements.data ? (
        <ReportTable
          id="stock-movements"
          title="Stock movements by product"
          description={`Received, adjusted and sold, ${rangeText.toLowerCase()}${query.productId === 'all' ? '' : ', for the selected product'}.`}
          columns={movementRowColumns}
          rows={movements.data.items}
          rowKey={(row) => row.productId}
          fileName={`${edition.filePrefix}-stock-movements-${slug}`}
          emptyText="No stock movements in this period."
          pageSize={10}
          widths={{ sku: '104px', received: '96px', adjustedIn: '104px', adjustedOut: '116px', sold: '80px', net: '96px' }}
          onExported={onExported}
        />
      ) : <ReportStatus loading={movements.loading} error={movements.error} retry={movements.retry} what="stock movements" />}
    </>
  );
}
