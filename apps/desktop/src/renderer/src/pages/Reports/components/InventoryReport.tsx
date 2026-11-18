import { Boxes, Coins, Info, Package, PackageMinus, PackageX } from 'lucide-react';
import { useInventory } from '../../../inventory/InventoryStore.js';
import { formatGhc, plural, toIsoDate } from '../../../lib/format.js';
import { filterInventoryRows, inventoryReport, movementSummary } from '../utils/reports.js';
import { inventoryColumns, movementColumns } from '../utils/reportTables.js';
import type { ReportBodyProps } from './reportBody.js';
import { Figures } from './Figures.js';
import { ReportTable } from './ReportTable.js';
import { edition } from '../../../edition/edition.js';

/**
 * Inventory now, from Stock management's own figures: sellable units and value leave out expired and empty
 * batches, and value uses each batch's recorded cost. The movement summary covers the selected period.
 * Inventory value is what stock cost; it is never mixed with sales revenue.
 */
export function InventoryReport({ query, range, rangeText, now, slug, onExported }: ReportBodyProps) {
  const store = useInventory();
  const report = inventoryReport(store.products, store.batches, store.movements, now);
  const rows = filterInventoryRows(report.rows, { productId: query.productId, stockStatus: query.stock })
    .sort((left, right) => left.product.name.localeCompare(right.product.name));
  const movements = movementSummary(store.movements, range, query.productId);
  const posSales = store.sales.filter((sale) => sale.lines.some((line) => line.allocations.length > 0)).length;
  const untracked = store.sales.length - posSales;
  const { summary } = report;

  return (
    <>
      <Figures
        label="Inventory figures"
        figures={[
          { key: 'products', icon: Package, label: 'Total products', value: String(summary.totalProducts), note: `${report.activeProducts} active` },
          { key: 'units', icon: Boxes, label: 'Units in stock', value: summary.totalUnits.toLocaleString('en-GH'), note: report.expiredUnits > 0 ? `Sellable; ${report.expiredUnits} expired excluded` : 'Sellable units' },
          { key: 'value', icon: Coins, tone: 'accent' as const, label: 'Inventory value', value: formatGhc(summary.totalValue), note: 'At batch purchase cost' },
          { key: 'low', icon: PackageMinus, label: 'Low-stock products', value: String(summary.lowStock), note: 'At or below reorder level', ...(summary.lowStock > 0 ? { tone: 'warning' as const } : {}) },
          { key: 'out', icon: PackageX, label: 'Out-of-stock products', value: String(summary.outOfStock), note: 'Nothing sellable', ...(summary.outOfStock > 0 ? { tone: 'danger' as const } : {}) },
        ]}
      />
      <ReportTable
        id="stock-on-hand"
        title="Stock on hand"
        description="Sellable units and their value at the cost of the batch they came from. Expired units are held but not sellable, so they are not valued."
        columns={inventoryColumns}
        rows={rows}
        rowKey={(row) => row.product.id}
        fileName={`${edition.filePrefix}-stock-on-hand-${toIsoDate(now)}`}
        emptyText="No products match these filters."
        pageSize={10}
        widths={{ sku: '112px', available: '120px', expired: '140px', reorder: '112px', value: '124px', status: '120px' }}
        onExported={onExported}
      />
      <ReportTable
        id="stock-movements"
        title="Stock movement summary"
        description={`Entries in the stock ledger, ${rangeText.toLowerCase()}${query.productId === 'all' ? '' : ', for the selected product'}.`}
        columns={movementColumns}
        rows={movements}
        rowKey={(row) => row.type}
        fileName={`${edition.filePrefix}-stock-movements-${slug}`}
        emptyText="No stock movements."
        widths={{ entries: '110px', in: '110px', out: '110px', net: '120px' }}
        onExported={onExported}
      />
      {untracked > 0 && (
        <p className="report-callout" role="note">
          <Info size={16} aria-hidden="true" />
          <span>“Sale” counts only sales that took stock from batches. {plural(untracked, 'demonstration sale', 'demonstration sales')} predate stock tracking and did not move stock, so they appear in sales reports but not here.</span>
        </p>
      )}
    </>
  );
}
