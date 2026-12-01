import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EDITION_PROFILES } from '../renderer/src/edition/edition.js';
import { formToBody, productsApi } from '../renderer/src/api/productsApi.js';
import { inventoryApi } from '../renderer/src/api/inventoryApi.js';
import { batchesApi, listParamsFor, overviewFromSummary, rowFromDetail } from '../renderer/src/api/batchesApi.js';
import { EMPTY_PRODUCT_FORM, type ProductFormValues } from '../renderer/src/pages/Products/utils/productValidation.js';
import { desktop, usable } from './harness.js';

/**
 * Batch and expiry along the whole desktop path except Electron itself (see harness.ts): the renderer's
 * batch module, main's bridge, the real API and SQLite. Dates are relative to today, as the screens see them.
 */
const iso = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const today = iso(0);
const view = { search: '', status: 'all' as const, productId: '', dateField: 'expiry' as const, from: '', to: '', includeEmpty: false, sortKey: 'expiryDate' as const, sortDirection: 'asc' as const, page: 1, pageSize: 10 };

describe.skipIf(!usable(process.env.TEST_DATABASE_URL))('Drug Store batches: renderer → bridge → API → SQLite', () => {
  let app: Awaited<ReturnType<typeof desktop>>;
  beforeAll(async () => { app = await desktop(process.env.TEST_DATABASE_URL!, 'drug_store', 4392); });
  afterAll(async () => { await app.close(); });

  it('lists batches with the service’s expiry figures, edits and adjusts one, and keeps its history', async () => {
    const form: ProductFormValues = { ...EMPTY_PRODUCT_FORM, name: 'Ciprofloxacin 500mg', sku: 'CIP-500', purchaseCost: '10.00', sellingPrice: '18.00', unit: 'Pack', reorderLevel: '2', trackBatches: true, trackExpiry: true };
    const created = await productsApi.create(formToBody(form, EDITION_PROFILES['drug-store'], { status: true }));
    if (!created.ok) throw new Error(created.failure.message);
    const productId = created.data.id;
    const received = await inventoryApi.receive({ receivedDate: today, supplierName: 'Kama Pharma', purchaseReference: null, notes: null, lines: [
      { productId, quantity: 5, unitCost: 9, batchNumber: 'CIP-SOON', manufactureDate: null, expiryDate: iso(20) },
      { productId, quantity: 8, unitCost: 10, batchNumber: 'CIP-LATE', manufactureDate: null, expiryDate: iso(400) },
    ] });
    expect(received.ok).toBe(true);

    const list = await batchesApi.list(listParamsFor(view));
    if (!list.ok) throw new Error(list.failure.message);
    const rows = list.data.items.map((item) => rowFromDetail(item, undefined));
    expect(rows.map((row) => [row.batch.batchNumber, row.status, row.daysToExpiry, row.productName, row.batch.supplierName])).toEqual([
      ['CIP-SOON', 'expiring-soon', 20, 'Ciprofloxacin 500mg', 'Kama Pharma'],
      ['CIP-LATE', 'active', 400, 'Ciprofloxacin 500mg', 'Kama Pharma'],
    ]);
    const filtered = await batchesApi.list(listParamsFor({ ...view, status: 'expiring-soon' }));
    expect(filtered.ok && filtered.data.items.map((item) => item.batchNumber)).toEqual(['CIP-SOON']);

    const summary = await batchesApi.summary();
    if (!summary.ok) throw new Error(summary.failure.message);
    expect(overviewFromSummary(summary.data)).toMatchObject({ active: 1, expiringSoon: 1, expired: 0, totalUnits: 13 });
    const report = await batchesApi.expiry();
    expect(report.ok && report.data.bands.find((band) => band.withinDays === 30)?.items.map((item) => item.batchNumber)).toEqual(['CIP-SOON']);

    const plan = await batchesApi.allocate(productId, 7);
    expect(plan.ok && plan.data.allocations.map((item) => [item.batchNumber, item.quantity])).toEqual([['CIP-SOON', 5], ['CIP-LATE', 2]]);

    const soon = rows[0]!.batch;
    const held = await batchesApi.update(soon.id, { version: soon.version!, reason: 'Packaging damaged, supplier checking', status: 'quarantined', sellingPrice: '17.50' });
    expect(held.ok && held.data.batch).toMatchObject({ status: 'quarantined', sellingPrice: '17.50', sellable: false });
    const stale = await batchesApi.update(soon.id, { version: soon.version!, reason: 'Again', status: 'active' });
    expect(!stale.ok && stale.failure.code).toBe('BATCH_CHANGED');

    const adjusted = await batchesApi.adjust(soon.id, { adjustmentType: 'damaged', direction: 'decrease', quantity: 2, reason: 'Crushed packs', date: today });
    expect(adjusted.ok).toBe(true);
    const history = await batchesApi.movements(soon.id);
    expect(history.ok && history.data.items.map((entry) => entry.balance)).toEqual([5, 3]);
    expect(history.ok && history.data.totals.reconciles).toBe(true);

    const details = await batchesApi.get(rows[1]!.batch.id);
    expect(details.ok && details.data.fefoPosition).toBe(1);
  });

  it('keeps the warning periods in the service', async () => {
    const saved = await batchesApi.saveSettings([7, 30, 60, 120]);
    expect(saved.ok && saved.data.warningDays).toEqual([7, 30, 60, 120]);
    const refused = await batchesApi.saveSettings([30, 30]);
    expect(refused.ok).toBe(false);
  });
});

describe.skipIf(!usable(process.env.TEST_AGRO_DATABASE_URL))('Agro-Chemicals batches: renderer → bridge → API → SQLite', () => {
  let app: Awaited<ReturnType<typeof desktop>>;
  beforeAll(async () => { app = await desktop(process.env.TEST_AGRO_DATABASE_URL!, 'agro_chemicals', 4391); });
  afterAll(async () => { await app.close(); });

  it('shows fertilizer batches without expiry dates as "no expiry", never expired', async () => {
    const profile = EDITION_PROFILES['agro-chemicals'];
    const form: ProductFormValues = {
      ...EMPTY_PRODUCT_FORM, name: 'NPK 15-15-15', sku: 'NPK-15-50', purchaseCost: '300.00', sellingPrice: '380.00', unit: 'Bag', reorderLevel: '2',
      trackBatches: true, trackExpiry: false, productType: 'Fertilizer', strength: 'NPK 15-15-15', packagingPreset: '50 kg',
    };
    const created = await productsApi.create(formToBody(form, profile, { status: true }));
    if (!created.ok) throw new Error(created.failure.message);
    const received = await inventoryApi.receive({ receivedDate: today, supplierName: null, purchaseReference: null, notes: null, lines: [{ productId: created.data.id, quantity: 4, unitCost: 300, batchNumber: 'NPK-A', manufactureDate: null, expiryDate: null }] });
    expect(received.ok, received.ok ? '' : received.failure.message).toBe(true);
    const list = await batchesApi.list(listParamsFor({ ...view, status: 'no-expiry' }));
    if (!list.ok) throw new Error(list.failure.message);
    expect(list.data.items).toHaveLength(1);
    expect(rowFromDetail(list.data.items[0]!, undefined)).toMatchObject({ status: 'no-expiry', daysToExpiry: null, available: true, unit: 'Bag' });
    expect(list.data.items[0]!.product).toMatchObject({ productType: 'Fertilizer', packagingUnit: 'kg' });
  });
});
