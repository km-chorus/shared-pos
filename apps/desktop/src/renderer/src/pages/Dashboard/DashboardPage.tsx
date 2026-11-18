import { useState } from 'react';
import { useInventory } from '../../inventory/InventoryStore.js';
import { useSettings } from '../../settings/SettingsStore.js';
import { summarizeStock } from '../../inventory/stock.js';
import { summarizeSales } from '../Sales/utils/salesQuery.js';
import { AttentionList } from './components/AttentionList.js';
import { DashboardHeader } from './components/DashboardHeader.js';
import { InventoryCard } from './components/InventoryCard.js';
import { RecentTransactions } from './components/RecentTransactions.js';
import { SalesTodayCard } from './components/SalesTodayCard.js';
import './dashboard.css';
import {
  calculateDashboardKpis,
  getAttentionItems,
  getExpiryRunway,
  getLowStock,
  resolveDateRange,
} from './utils/dashboardMetrics.js';

const monthFormatter = new Intl.DateTimeFormat('en-GH', { month: 'long' });

/**
 * Layout on a 12-column grid, two rows, read left to right and top to bottom:
 *
 *   ┌ Today's sales (8) ──────────────┐ ┌ Inventory (4) ─┐   summary: the numbers
 *   └─────────────────────────────────┘ └────────────────┘
 *   ┌ Recent transactions (8) ────────┐ ┌ Needs attention (4) ┐   detail: the records behind them
 *   └─────────────────────────────────┘ └─────────────────────┘
 *
 * Left column is money, right column is stock. Cards in a row share their height,
 * and both lists use the same 56px row so their rows line up across the page.
 */
export function DashboardPage() {
  const [now] = useState(() => new Date());

  const inventory = useInventory();
  // Sales come from the shared store: the demonstration history plus every sale completed at the point of sale.
  const data = { sales: inventory.sales };
  const today = calculateDashboardKpis(data.sales, resolveDateRange('today', now));
  const month = calculateDashboardKpis(data.sales, resolveDateRange('thisMonth', now));
  // Stock figures come from the shared inventory, so receipts and adjustments show here at once.
  const loadingStock = inventory.status === 'loading';
  const lowStock = getLowStock(inventory.products, inventory.batches, inventory.now);
  const expiry = getExpiryRunway(inventory.products, inventory.batches, inventory.now);
  // Low-stock items join the attention list only while low-stock alerts are on (Settings, Inventory preferences).
  const { settings } = useSettings();
  const attention = getAttentionItems(expiry, settings.inventory.lowStockAlerts ? lowStock : []);
  // Today's takings split by method, using Sales history's own summary (completed sales only).
  const todayRange = resolveDateRange('today', now);
  const todaySplit = summarizeSales(data.sales.filter((sale) => {
    const at = new Date(sale.soldAt).getTime();
    return at >= todayRange.start.getTime() && at <= todayRange.end.getTime();
  })).byMethod;
  const todayByMethod = { cash: todaySplit.Cash.amount, momo: todaySplit['Mobile Money'].amount };
  // Products with anything sellable now: expired and empty batches do not count.
  const inStock = inventory.products.filter((product) => summarizeStock(product, inventory.batches, inventory.now).available > 0).length;
  const completedSales = data.sales
    .filter((sale) => sale.status === 'Completed' && new Date(sale.soldAt) <= now)
    .sort((left, right) => right.soldAt.localeCompare(left.soldAt));

  return (
    <div className="dashboard">
      <DashboardHeader now={now} />

      <div className="dash-grid">
        <SalesTodayCard
          todayRevenue={today.revenue}
          todayTransactions={today.transactions}
          todayByMethod={todayByMethod}
          monthLabel={monthFormatter.format(now)}
          monthRevenue={month.revenue}
          monthTransactions={month.transactions}
          lastSale={completedSales[0]}
          asOf={now}
        />
        <InventoryCard
          loading={loadingStock}
          totalProducts={inventory.products.length}
          inStock={inStock}
          lowStock={lowStock.length}
          expiringSoon={expiry.filter((item) => item.state !== 'expired').length}
          expired={expiry.filter((item) => item.state === 'expired').length}
        />
        <RecentTransactions sales={completedSales} total={completedSales.length} />
        <AttentionList items={attention} loading={loadingStock} />
      </div>
    </div>
  );
}
