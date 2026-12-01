import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EDITION_PROFILES } from '../renderer/src/edition/edition.js';
import { formToBody, loadCatalogue, productsApi } from '../renderer/src/api/productsApi.js';
import { inventoryApi, loadStock } from '../renderer/src/api/inventoryApi.js';
import { summarizeStock, unitLabel } from '../renderer/src/inventory/stock.js';
import { EMPTY_PRODUCT_FORM, type ProductFormValues } from '../renderer/src/pages/Products/utils/productValidation.js';
import { desktop, usable } from './harness.js';

/**
 * Stock along the whole desktop path except Electron itself (see harness.ts): the renderer's inventory
 * module receives and adjusts through main's bridge and the real API, and the screens' own stock summary
 * is computed from what the service returns.
 */
const today = new Date().toISOString().slice(0, 10);

describe.skipIf(!usable(process.env.TEST_DATABASE_URL))('Drug Store stock: renderer → bridge → API → SQLite', () => {
  let app: Awaited<ReturnType<typeof desktop>>;
  beforeAll(async () => { app = await desktop(process.env.TEST_DATABASE_URL!, 'drug_store', 4394); });
  afterAll(async () => { await app.close(); });
  const profile = EDITION_PROFILES['drug-store'];

  it('receives, adjusts, flags low stock and shows the history', async () => {
    const form: ProductFormValues = { ...EMPTY_PRODUCT_FORM, name: 'Amoxicillin 250mg', sku: 'AMX-250', purchaseCost: '15.00', sellingPrice: '25.00', unit: 'Pack', reorderLevel: '10', trackBatches: true, trackExpiry: true };
    const created = await productsApi.create(formToBody(form, profile, { status: true }));
    if (!created.ok) throw new Error(created.failure.message);
    const productId = created.data.id;

    const received = await inventoryApi.receive({ receivedDate: today, supplierName: 'Kama Pharma', purchaseReference: 'INV-12', notes: null, lines: [{ productId, quantity: 30, unitCost: 14.5, batchNumber: 'AMX-01', manufactureDate: null, expiryDate: '2028-05-31' }] });
    expect(received.ok && received.data.reference).toBe('GRN-0001');
    if (!received.ok) return;
    const batchId = received.data.batches[0]!.id;

    const adjusted = await inventoryApi.adjust({ productId, batchId, type: 'damaged', direction: 'decrease', quantity: 22, reason: 'Water damage in store room', date: today });
    expect(adjusted.ok && adjusted.data.movement).toMatchObject({ previousStock: 30, newStock: 8, type: 'STOCK_ADJUSTMENT_DECREASE' });

    const refused = await inventoryApi.adjust({ productId, batchId, type: 'lost', direction: 'decrease', quantity: 9, reason: 'Count', date: today });
    expect(!refused.ok && refused.failure.code).toBe('INSUFFICIENT_STOCK');

    // The screens' own summary, from what the service returned: 8 left with reorder level 10 → low stock.
    const [catalogue, stock] = await Promise.all([loadCatalogue(), loadStock()]);
    if (!catalogue.ok || !stock.ok) throw new Error('load failed');
    const product = catalogue.data.products.find((item) => item.id === productId)!;
    expect(summarizeStock(product, stock.data.batches, new Date())).toMatchObject({ onHand: 8, available: 8, lowStock: true, outOfStock: false });
    expect(stock.data.receipts).toEqual([expect.objectContaining({ reference: 'GRN-0001', supplierName: 'Kama Pharma', purchaseReference: 'INV-12' })]);
    expect(stock.data.movements.map((movement) => movement.newStock)).toEqual([30, 8]);

    const low = await inventoryApi.overview({ stock: 'low' });
    expect(low.ok && low.data.items.map((item) => item.sku)).toEqual(['AMX-250']);
    const history = await inventoryApi.movements({ search: 'kama' });
    expect(history.ok && history.data.items.map((item) => item.reference)).toEqual(['GRN-0001']);
  });
});

describe.skipIf(!usable(process.env.TEST_AGRO_DATABASE_URL))('Agro-Chemicals stock: renderer → bridge → API → SQLite', () => {
  let app: Awaited<ReturnType<typeof desktop>>;
  beforeAll(async () => { app = await desktop(process.env.TEST_AGRO_DATABASE_URL!, 'agro_chemicals', 4393); });
  afterAll(async () => { await app.close(); });
  const profile = EDITION_PROFILES['agro-chemicals'];

  it('counts stock in packages (bottles, bags) and receives products without batches', async () => {
    const herbicide = await productsApi.create(formToBody({ ...EMPTY_PRODUCT_FORM, name: 'Weedkill 480 SL', sku: 'WKL-1L', unit: 'Bottle', purchaseCost: '60', sellingPrice: '85', reorderLevel: '6', productType: 'Herbicide', activeIngredient: 'Glyphosate', concentration: '480 g/L', formulation: 'SL', packagingPreset: '1 L', trackBatches: true, trackExpiry: true }, profile, { status: true }));
    const fertilizer = await productsApi.create(formToBody({ ...EMPTY_PRODUCT_FORM, name: 'NPK 15-15-15', sku: 'NPK-50', unit: 'Bag', purchaseCost: '420', sellingPrice: '480', reorderLevel: '5', productType: 'Fertilizer', strength: 'NPK 15-15-15', packagingPreset: '50 kg', trackBatches: false, trackExpiry: false }, profile, { status: true }));
    if (!herbicide.ok || !fertilizer.ok) throw new Error('create failed');

    const received = await inventoryApi.receive({ receivedDate: today, supplierName: null, purchaseReference: null, notes: 'Two cartons and a pallet', lines: [
      { productId: herbicide.data.id, quantity: 12, unitCost: 60, batchNumber: 'WK-2611', manufactureDate: null, expiryDate: '2028-11-30' },
      { productId: fertilizer.data.id, quantity: 20, unitCost: 415.5, batchNumber: null, manufactureDate: null, expiryDate: null },
    ] });
    expect(received.ok && received.data.movements.map((movement) => movement.unitCost)).toEqual(['60.00', '415.50']);

    const stock = await loadStock();
    if (!stock.ok) throw new Error('load failed');
    const bags = stock.data.batches.find((batch) => batch.productId === fertilizer.data.id)!;
    expect(bags).toMatchObject({ batchNumber: null, quantity: 20 });
    // 12 bottles of 1 L and 20 bags of 50 kg: stock is whole packages, labelled in the product's unit.
    expect(`${12} ${unitLabel(12, 'Bottle')}`).toBe('12 bottles');
    expect(`${20} ${unitLabel(20, 'Bag')}`).toBe('20 bags');

    const corrected = await inventoryApi.adjust({ productId: fertilizer.data.id, batchId: null, type: 'correction', direction: 'increase', quantity: 1, reason: 'One bag found behind the pallet', date: today });
    expect(corrected.ok && corrected.data.movement).toMatchObject({ previousStock: 20, newStock: 21 });
    const overview = await inventoryApi.overview({});
    expect(overview.ok && overview.data.summary).toMatchObject({ activeProducts: 2, withStock: 2, lowStock: 0, outOfStock: 0 });
  });
});
