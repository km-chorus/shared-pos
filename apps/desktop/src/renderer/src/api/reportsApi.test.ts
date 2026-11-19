import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PaymentsReportDto, SaleTransactionRowDto } from '@pos/shared-types';
import { change, paymentRows, periodRows, reportParams, slowRows } from './reportsApi.js';
import { tableToCsv } from '../pages/Reports/utils/reportTables.js';
import { inventoryRowColumns, transactionRowColumns } from '../pages/Reports/utils/serverTables.js';

const query = { preset: 'last30' as const, from: '', to: '', method: 'all' as const, productId: 'all', stock: 'all' as const, expiry: 'all' as const };

describe('report filters and adapters', () => {
  it('sends the filters only; the service resolves the dates', () => {
    expect(reportParams(query)).toEqual({ range: 'last30' });
    expect(reportParams({ ...query, preset: 'custom', from: '2026-11-01', to: '2026-11-15', method: 'Mobile Money', productId: 'p1' }, { method: true, product: true }))
      .toEqual({ range: 'custom', from: '2026-11-01', to: '2026-11-15', method: 'momo', productId: 'p1' });
    expect(reportParams({ ...query, method: 'Cash', productId: 'p1' })).toEqual({ range: 'last30' });
  });

  it('turns the service’s periods and payments into the chart and table rows', () => {
    const figures = { transactions: 2, units: 5, grossSales: '50.00', discounts: '0.00', netSales: '50.00', collected: '50.00', outstanding: '0.00', cogs: '20.00', grossProfit: '30.00', margin: 60, averageSale: '25.00' };
    expect(periodRows([{ period: '2026-11', ...figures }, { period: '2026-11-18', ...figures }]).map((row) => [row.day, row.revenue, row.cogs, row.grossProfit])).toEqual([['2026-11-01', 50, 20, 30], ['2026-11-18', 50, 20, 30]]);
    const payments: PaymentsReportDto = {
      range: { preset: 'today', from: '2026-11-18', to: '2026-11-18', today: '2026-11-18', timeZone: 'Africa/Accra' },
      methods: [{ method: 'cash', transactions: 3, amount: '90.00', share: 75 }, { method: 'momo', transactions: 1, amount: '30.00', share: 25 }],
      totals: { transactions: 4, amount: '120.00' },
      days: [{ day: '2026-11-18', cash: '90.00', momo: '30.00', cashTransactions: 3, momoTransactions: 1 }],
    };
    expect(paymentRows(payments).methods).toEqual([
      { method: 'Cash', transactions: 3, amount: 90, share: 75, average: 30 },
      { method: 'Mobile Money', transactions: 1, amount: 30, share: 25, average: 30 },
    ]);
    expect(slowRows([], [{ productId: 'p', name: 'Unsold', sku: 'U', available: 4 }])).toEqual([{ productId: 'p', name: 'Unsold', sku: 'U', quantity: 0, revenue: 0, available: 4 }]);
    expect([change(120, 100), change(80, 100), change(5, 0)]).toEqual([20, -20, null]);
  });

  it('exports exactly the service’s figures as CSV, amounts in GHS', () => {
    const row: SaleTransactionRowDto = { id: 's1', receiptNumber: 'DS-000001', soldAt: '2026-11-18T09:00:00.000Z', method: 'cash', units: 4, grossSales: '40.00', discounts: '0.00', netSales: '40.00', cogs: '24.00', grossProfit: '16.00' };
    const csv = tableToCsv(transactionRowColumns, [row]).split(/\r?\n/);
    expect(csv[0]).toBe('Sale reference,Date and time,Units,Payment,Gross sales (GHS),Discount (GHS),Net sales (GHS),Cost of goods sold (GHS),Gross profit (GHS)');
    expect(csv[1]).toMatch(/^DS-000001,.+,4,Cash,40\.00,0\.00,40\.00,24\.00,16\.00$/);
    const stock = tableToCsv(inventoryRowColumns, [{ productId: 'p', name: 'Old Syrup', sku: 'OLD', unit: 'Bottle', status: 'inactive', reorderLevel: 2, onHand: 3, available: 1, expired: 2, restricted: 0, value: '4.50', expiredValue: '9.00', stockStatus: 'low-stock' }]).split(/\r?\n/);
    expect(stock[1]).toBe('Old Syrup (inactive),OLD,1,2,0,2,4.50,Low stock');
  });
});

describe('dashboard and reports (static)', () => {
  const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');
  it('take every figure from the report service instead of working it out from loaded sales', () => {
    const dashboard = read('pages/Dashboard/DashboardPage.tsx');
    expect(dashboard).toMatch(/reportsApi\.dashboard\(\)/);
    expect(dashboard).not.toMatch(/calculateDashboardKpis|summarizeSales|summarizeStock|getLowStock\(|getExpiryRunway\(/);
    for (const file of ['SalesReport', 'ProductsReport', 'PaymentsReport', 'InventoryReport', 'ExpiryReport']) {
      const source = read(`pages/Reports/components/${file}.tsx`);
      expect(source, file).toMatch(/reportsApi\./);
      expect(source, file).not.toMatch(/\b(saleFacts|summarizeSalesReport|productSales|paymentReport|inventoryReport|expiryReport|movementSummary|dailySales)\(/);
      expect(source, file).not.toMatch(/store\.(sales|batches|movements)/);
    }
    expect(read('pages/Reports/ReportPage.tsx')).not.toMatch(/saleFacts/);
  });
});
