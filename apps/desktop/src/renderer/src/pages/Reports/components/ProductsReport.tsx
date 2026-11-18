import { Boxes, Package, PackageX, Trophy } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useInventory } from '../../../inventory/InventoryStore.js';
import { formatGhc } from '../../../lib/format.js';
import { lowSales, productSales, topByQuantity, topByRevenue, type ProductSalesRow, type SaleFact } from '../utils/reports.js';
import { lowSalesColumns, productSalesColumns } from '../utils/reportTables.js';
import type { ReportBodyProps } from './reportBody.js';
import { Figures } from './Figures.js';
import { ReportTable } from './ReportTable.js';
import { edition } from '../../../edition/edition.js';

function RankList({ title, rows, metric }: { title: string; rows: ProductSalesRow[]; metric: 'quantity' | 'revenue' }) {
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
                  <span className="rank-bar" aria-hidden="true"><span style={{ width: `${top === 0 ? 0 : (value / top) * 100}%` }} /></span>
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

/** Product performance from completed sale lines, at the prices charged. Names and SKUs are as sold. */
export function ProductsReport({ facts, rangeText, now, slug, onExported }: ReportBodyProps & { facts: SaleFact[] }) {
  const store = useInventory();
  const rows = productSales(facts);
  const low = lowSales(rows, store.products, store.batches, now);
  const best = rows[0];
  const activeSold = rows.filter((row) => store.getProduct(row.productId)?.status === 'active').length;
  const activeCount = store.products.filter((product) => product.status === 'active').length;

  return (
    <>
      <Figures
        label="Product figures"
        figures={[
          { key: 'sold', icon: Package, label: 'Products sold', value: String(rows.length), note: rangeText },
          { key: 'units', icon: Boxes, label: 'Units sold', value: rows.reduce((total, row) => total + row.quantity, 0).toLocaleString('en-GH'), note: 'All products' },
          { key: 'top', icon: Trophy, tone: 'accent' as const, text: true, label: 'Top product by revenue', value: best ? best.name : '—', note: best ? `${formatGhc(best.revenue)} · ${best.share.toFixed(1)}% of sales` : 'No sales' },
          { key: 'unsold', icon: PackageX, label: 'Active products not sold', value: String(activeCount - activeSold), note: `of ${activeCount} active products` },
        ]}
      />
      <div className="rank-grid">
        <RankList title="Best sellers by quantity" rows={topByQuantity(rows, 5)} metric="quantity" />
        <RankList title="Best sellers by revenue" rows={topByRevenue(rows, 5)} metric="revenue" />
      </div>
      <ReportTable
        id="product-sales"
        title="Product sales contribution"
        description="Every product sold in the period, by revenue. Share is of the revenue in this report."
        columns={productSalesColumns}
        rows={rows}
        rowKey={(row) => row.productId}
        fileName={`${edition.filePrefix}-product-sales-${slug}`}
        emptyText="No products sold in this period."
        pageSize={10}
        widths={{ sku: '112px', quantity: '120px', transactions: '80px', revenue: '120px', share: '200px' }}
        onExported={onExported}
      />
      <ReportTable
        id="low-sales"
        title="Products with low sales"
        description="The 10 active products with sellable stock that sold least in the period, including any that did not sell. Products with nothing to sell are left out."
        columns={lowSalesColumns}
        rows={low}
        rowKey={(row) => row.productId}
        fileName={`${edition.filePrefix}-low-sales-${slug}`}
        emptyText="No active products with sellable stock."
        widths={{ sku: '112px', quantity: '120px', revenue: '120px', available: '140px' }}
        onExported={onExported}
      />
    </>
  );
}
