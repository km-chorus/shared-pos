import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { DashboardSummaryDto } from '@pos/shared-types';
import { reportsApi } from '../../api/reportsApi.js';
import { backupApi } from '../../api/backupApi.js';
import { salesApi, saleFromDto } from '../../api/salesApi.js';
import type { ApiResult } from '../../api/productsApi.js';
import type { SaleRecord } from '../../inventory/types.js';
import { useSettings } from '../../settings/SettingsStore.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import { expiryWindows } from '../../lib/stockRules.js';
import { useReport } from '../Reports/utils/useReport.js';
import { AttentionList } from './components/AttentionList.js';
import { DashboardHeader } from './components/DashboardHeader.js';
import { InventoryCard } from './components/InventoryCard.js';
import { RecentTransactions } from './components/RecentTransactions.js';
import { SalesTodayCard } from './components/SalesTodayCard.js';
import './dashboard.css';
import { backupAttention, getAttentionItems, type ExpiryItem, type LowStockItem } from './utils/dashboardMetrics.js';

const monthFormatter = new Intl.DateTimeFormat('en-GH', { month: 'long' });

/** The dashboard's figures and the latest sales, together. */
async function loadDashboard(): Promise<ApiResult<{ summary: DashboardSummaryDto; recent: SaleRecord[]; total: number }>> {
  const [summary, recent] = await Promise.all([reportsApi.dashboard(), salesApi.list({ pageSize: 5, status: 'completed' })]);
  if (!summary.ok) return summary;
  if (!recent.ok) return recent;
  return { ok: true, data: { summary: summary.data, recent: recent.data.items.map(saleFromDto), total: recent.data.meta.total } };
}

/** The service's attention lists in the shapes the attention list ranks. */
export function attentionInputs(summary: DashboardSummaryDto): { expiry: ExpiryItem[]; lowStock: LowStockItem[] } {
  const critical = expiryWindows().first;
  return {
    expiry: summary.expiring.map((batch) => ({
      id: batch.batchId, productName: batch.productName, batchNumber: batch.batchNumber ?? '—', quantity: batch.quantity, expiryDate: batch.expiryDate, daysRemaining: batch.daysRemaining,
      state: batch.daysRemaining < 0 ? 'expired' : batch.daysRemaining <= critical ? 'critical' : 'approaching',
    })),
    lowStock: summary.lowStock.map((product) => ({ id: product.productId, name: product.name, code: product.sku, available: product.available, reorderLevel: product.reorderLevel, critical: product.available === 0 })),
  };
}

/**
 * Layout on a 12-column grid, two rows, read left to right and top to bottom:
 *
 *   ┌ Today's sales (8) ──────────────┐ ┌ Inventory (4) ─┐   summary: the numbers
 *   └─────────────────────────────────┘ └────────────────┘
 *   ┌ Recent transactions (8) ────────┐ ┌ Needs attention (4) ┐   detail: the records behind them
 *   └─────────────────────────────────┘ └─────────────────────┘
 *
 * Every figure comes from the dashboard service, for the business date: sales as charged, profit at the
 * cost of the batches sold, stock and expiry from the database. Nothing is worked out in the page.
 */
export function DashboardPage() {
  const [now] = useState(() => new Date());
  const { settings } = useSettings();
  const inventory = useInventory();
  // Reloads when stock or sales change in this window (a sale at the till, a delivery, an adjustment).
  const dashboard = useReport(loadDashboard, `${inventory.sales.length}|${inventory.movements.length}`);
  const data = dashboard.data;
  const summary = data?.summary;
  const attention = summary ? (() => {
    const inputs = attentionInputs(summary);
    // Low-stock items join the attention list only while low-stock alerts are on (Settings, Inventory preferences).
    return getAttentionItems(inputs.expiry, settings.inventory.lowStockAlerts ? inputs.lowStock : []);
  })() : [];
  // Backups are checked on their own: if their status cannot be read, the dashboard still shows everything else.
  const [backupStatus, setBackupStatus] = useState<Parameters<typeof backupAttention>[0]>(null);
  useEffect(() => {
    let cancelled = false;
    void backupApi.status().then((result) => { if (!cancelled && result.ok) setBackupStatus(result.data); });
    return () => { cancelled = true; };
  }, []);
  const backupItem = backupAttention(backupStatus, now);
  const money = (value: string | undefined) => Number(value ?? 0);

  return (
    <div className="dashboard">
      <DashboardHeader now={now} />
      {dashboard.error && (
        <div className="list-error" role="alert">
          <p>The dashboard figures could not be loaded. {dashboard.error}</p>
          <button className="button" type="button" onClick={dashboard.retry}><RefreshCw size={15} aria-hidden="true" />Try again</button>
        </div>
      )}

      <div className="dash-grid">
        <SalesTodayCard
          loading={!summary}
          todayRevenue={money(summary?.sales.today.netSales)}
          todayTransactions={summary?.sales.today.transactions ?? 0}
          todayProfit={money(summary?.sales.today.grossProfit)}
          todayByMethod={{ cash: money(summary?.todayByMethod.cash), momo: money(summary?.todayByMethod.momo) }}
          weekRevenue={money(summary?.sales.thisWeek.netSales)}
          month={{ label: monthFormatter.format(now), revenue: money(summary?.sales.thisMonth.netSales) }}
          outstanding={money(summary?.outstanding)}
        />
        <InventoryCard
          loading={!summary}
          totalProducts={summary?.inventory.totalProducts ?? 0}
          inStock={summary?.inventory.inStock ?? 0}
          lowStock={summary?.inventory.lowStock ?? 0}
          expiringSoon={summary?.inventory.expiringBatches ?? 0}
          expired={summary?.inventory.expiredBatches ?? 0}
        />
        <RecentTransactions sales={data?.recent ?? []} />
        <AttentionList items={backupItem ? [backupItem, ...attention] : attention} loading={!summary} />
      </div>
    </div>
  );
}
