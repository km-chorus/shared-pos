import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EDITION_PROFILES } from '../renderer/src/edition/edition.js';
import { formToBody, loadCatalogue, productsApi } from '../renderer/src/api/productsApi.js';
import { inventoryApi, loadStock } from '../renderer/src/api/inventoryApi.js';
import { loadSales, salesApi, saleFromDto } from '../renderer/src/api/salesApi.js';
import { checkPayment, priceCart } from '../renderer/src/inventory/sales.js';
import { EMPTY_PRODUCT_FORM, type ProductFormValues } from '../renderer/src/pages/Products/utils/productValidation.js';
import { desktop, usable } from './harness.js';

/**
 * A checkout along the whole desktop path except Electron itself: the POS's own cart pricing and payment
 * rules, main's bridge, the real API (one transaction) and SQLite; then Sales History's loading.
 */
const iso = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!usable(process.env.TEST_DATABASE_URL))('Drug Store checkout: POS → bridge → API → SQLite', () => {
  let app: Awaited<ReturnType<typeof desktop>>;
  beforeAll(async () => { app = await desktop(process.env.TEST_DATABASE_URL!, 'drug_store', 4390); });
  afterAll(async () => { await app.close(); });

  it('records the sale the cart showed, deducts FEFO stock, and loads it back for Sales History', async () => {
    const form: ProductFormValues = { ...EMPTY_PRODUCT_FORM, name: 'Metformin 500mg', sku: 'MET-500', purchaseCost: '6.00', sellingPrice: '11.00', unit: 'Pack', reorderLevel: '2', trackBatches: true, trackExpiry: true };
    const created = await productsApi.create(formToBody(form, EDITION_PROFILES['drug-store'], { status: true }));
    if (!created.ok) throw new Error(created.failure.message);
    const productId = created.data.id;
    await inventoryApi.receive({ receivedDate: iso(0), supplierName: null, purchaseReference: null, notes: null, lines: [
      { productId, quantity: 2, unitCost: 5, batchNumber: 'MET-A', manufactureDate: null, expiryDate: iso(30) },
      { productId, quantity: 6, unitCost: 6, batchNumber: 'MET-B', manufactureDate: null, expiryDate: iso(500) },
    ] });

    const [catalogue, stock] = await Promise.all([loadCatalogue(), loadStock()]);
    if (!catalogue.ok || !stock.ok) throw new Error('load failed');
    const cart = [{ productId, quantity: 3 }];
    const priced = priceCart(cart, catalogue.data.products, stock.data.batches, new Date());
    expect(priced.total).toBe(33);
    const payment = { method: 'Cash' as const, amountReceived: '50', confirmed: false, reference: '' };
    expect(checkPayment(priced.total, payment).change).toBe(17);

    const saleId = randomUUID();
    const result = await salesApi.complete(cart, payment, saleId, priced.total);
    if (!result.ok) throw new Error(result.failure.message);
    const sale = saleFromDto(result.data.sale);
    expect(sale).toMatchObject({ receiptNumber: 'DS-000001', totalAmount: 33, amountReceived: 50, changeGiven: 17, paymentMethod: 'Cash', status: 'Completed' });
    expect(sale.lines[0]!.allocations.map((allocation) => [allocation.batchNumber, allocation.quantity])).toEqual([['MET-A', 2], ['MET-B', 1]]);
    expect(sale.lines[0]!.unitCost).toBe(5.33);

    // Sent again (a double click or a retry): the same sale comes back, nothing is recorded twice.
    const again = await salesApi.complete(cart, payment, saleId, priced.total);
    expect(again.ok && again.data).toMatchObject({ replayed: true, sale: { receiptNumber: 'DS-000001' } });

    const history = await loadSales();
    expect(history.ok && history.data.sales.map((item) => item.receiptNumber)).toEqual(['DS-000001']);
    const after = await loadStock();
    expect(after.ok && after.data.batches.filter((batch) => batch.productId === productId).map((batch) => batch.quantity).sort()).toEqual([0, 5]);
  });
});
