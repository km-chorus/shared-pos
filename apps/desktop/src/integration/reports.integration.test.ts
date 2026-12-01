import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EDITION_PROFILES } from '../renderer/src/edition/edition.js';
import { formToBody, productsApi } from '../renderer/src/api/productsApi.js';
import { inventoryApi } from '../renderer/src/api/inventoryApi.js';
import { salesApi } from '../renderer/src/api/salesApi.js';
import { loadAllPages, periodRows, reportParams, reportsApi } from '../renderer/src/api/reportsApi.js';
import { tableToCsv } from '../renderer/src/pages/Reports/utils/reportTables.js';
import { transactionRowColumns } from '../renderer/src/pages/Reports/utils/serverTables.js';
import { EMPTY_PRODUCT_FORM, type ProductFormValues } from '../renderer/src/pages/Products/utils/productValidation.js';
import { desktop, usable } from './harness.js';

/** Reports along the whole desktop path except Electron itself: report page filters, bridge, API, SQLite. */
const today = new Date().toISOString().slice(0, 10);
const query = { preset: 'today' as const, from: '', to: '', method: 'all' as const, productId: 'all', stock: 'all' as const, expiry: 'all' as const };

describe.skipIf(!usable(process.env.TEST_DATABASE_URL))('Drug Store reports: renderer → bridge → API → SQLite', () => {
  let app: Awaited<ReturnType<typeof desktop>>;
  beforeAll(async () => { app = await desktop(process.env.TEST_DATABASE_URL!, 'drug_store', 4389); });
  afterAll(async () => { await app.close(); });

  it('shows a sale made at the till in the dashboard and the sales report, and exports it', async () => {
    const form: ProductFormValues = { ...EMPTY_PRODUCT_FORM, name: 'Ibuprofen 400mg', sku: 'IBU-400', purchaseCost: '3.00', sellingPrice: '6.50', unit: 'Pack', reorderLevel: '10', trackBatches: true, trackExpiry: true };
    const created = await productsApi.create(formToBody(form, EDITION_PROFILES['drug-store'], { status: true }));
    if (!created.ok) throw new Error(created.failure.message);
    await inventoryApi.receive({ receivedDate: today, supplierName: null, purchaseReference: null, notes: null, lines: [{ productId: created.data.id, quantity: 12, unitCost: 3.2, batchNumber: 'IBU-1', manufactureDate: null, expiryDate: '2029-01-31' }] });
    const sale = await salesApi.complete([{ productId: created.data.id, quantity: 4 }], { method: 'Cash', amountReceived: '30', confirmed: false, reference: '' }, randomUUID(), 26);
    expect(sale.ok).toBe(true);

    const dashboard = await reportsApi.dashboard();
    if (!dashboard.ok) throw new Error(dashboard.failure.message);
    expect(dashboard.data.sales.today).toEqual({ netSales: '26.00', transactions: 1, grossProfit: '13.20', units: 4 });
    expect(dashboard.data.inventory).toMatchObject({ totalProducts: 1, lowStock: 1, value: '25.60' }); // 8 left ≤ reorder 10

    const report = await reportsApi.sales(reportParams(query, { method: true, product: true }));
    if (!report.ok) throw new Error(report.failure.message);
    expect(report.data.summary).toMatchObject({ netSales: '26.00', cogs: '12.80', grossProfit: '13.20', margin: 50.8 });
    expect(periodRows(report.data.periods)).toEqual([{ day: report.data.range.today, transactions: 1, units: 4, revenue: 26, cogs: 12.8, grossProfit: 13.2 }]);

    const rows = await loadAllPages((page) => reportsApi.transactions({ ...reportParams(query), page, pageSize: 100 }));
    if (!rows.ok) throw new Error(rows.failure.message);
    const csv = tableToCsv(transactionRowColumns, rows.data.items).split(/\r?\n/);
    expect(csv).toHaveLength(2);
    expect(csv[1]).toMatch(/^DS-000001,.+,4,Cash,26\.00,0\.00,26\.00,12\.80,13\.20$/);
  });
});
