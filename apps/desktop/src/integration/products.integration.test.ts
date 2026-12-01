import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EDITION_PROFILES } from '../renderer/src/edition/edition.js';
import { formErrorsFromFailure, formToBody, loadCatalogue, productsApi } from '../renderer/src/api/productsApi.js';
import { EMPTY_PRODUCT_FORM, type ProductFormValues } from '../renderer/src/pages/Products/utils/productValidation.js';
import { desktop, usable } from './harness.js';

/**
 * Products along the whole desktop path except Electron itself (see harness.ts). Runs when TEST_DATABASE_URL
 * and TEST_AGRO_DATABASE_URL point at migrated throwaway databases whose names contain "test".
 */
const drugForm = (overrides: Partial<ProductFormValues> = {}): ProductFormValues => ({
  ...EMPTY_PRODUCT_FORM, name: 'Paracetamol 500mg Tablets', sku: 'PCM-500-T', barcode: '6001234500017', genericName: 'Paracetamol', dosageForm: 'Tablet',
  dosageStrength: '500mg', prescriptionClass: 'otc', purchaseCost: '8.00', sellingPrice: '12.50', unit: 'Pack', reorderLevel: '20', minimumStockLevel: '5', ...overrides,
});

describe.skipIf(!usable(process.env.TEST_DATABASE_URL))('Drug Store: renderer → bridge → API → SQLite', () => {
  let app: Awaited<ReturnType<typeof desktop>>;
  beforeAll(async () => { app = await desktop(process.env.TEST_DATABASE_URL!, 'drug_store', 4396); });
  afterAll(async () => { await app.close(); });
  const profile = EDITION_PROFILES['drug-store'];

  it('creates, lists, edits, searches and deactivates products from the database', async () => {
    const created = await productsApi.create(formToBody(drugForm(), profile, { status: true }));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    await productsApi.create(formToBody(drugForm({ name: 'Amoxicillin 250mg', sku: 'AMX-250', barcode: '', prescriptionClass: 'prescription-only', sellingPrice: '25.00' }), profile, { status: true }));

    const catalogue = await loadCatalogue();
    expect(catalogue.ok && catalogue.data.products.map((product) => product.name)).toEqual(['Amoxicillin 250mg', 'Paracetamol 500mg Tablets']);
    expect(catalogue.ok && catalogue.data.products[1]!.sellingPrice).toBe(12.5);

    const edited = await productsApi.update(created.data.id, { ...formToBody(drugForm({ sellingPrice: '13.00' }), profile, { status: false }), expectedUpdatedAt: created.data.updatedAt });
    expect(edited.ok && edited.data.sellingPrice).toBe('13.00');

    const searched = await productsApi.list({ search: '6001234500017' });
    expect(searched.ok && searched.data.items.map((item) => item.sku)).toEqual(['PCM-500-T']);
    const filtered = await productsApi.list({ classification: 'prescription-only' });
    expect(filtered.ok && filtered.data.items.map((item) => item.sku)).toEqual(['AMX-250']);

    const off = await productsApi.setStatus(created.data.id, 'inactive');
    expect(off.ok && off.data.status).toBe('inactive');
    const inactive = await productsApi.list({ status: 'inactive' });
    expect(inactive.ok && inactive.data.counts).toEqual({ all: 2, active: 1, inactive: 1 });
  });

  it('shows the service’s duplicate-SKU message on the form field', async () => {
    const duplicate = await productsApi.create(formToBody(drugForm({ barcode: '' }), profile, { status: true }));
    expect(duplicate.ok).toBe(false);
    if (duplicate.ok) return;
    expect(formErrorsFromFailure(duplicate.failure, ['sku'])).toEqual({ sku: 'This SKU is already used by another product.' });
  });

  it('refuses product calls once signed out', async () => {
    await app.invoke('auth:logout');
    const result = await productsApi.list({});
    expect(result.ok).toBe(false);
    expect(!result.ok && result.failure.code).toBe('UNAUTHENTICATED');
  });
});

describe.skipIf(!usable(process.env.TEST_AGRO_DATABASE_URL))('Agro-Chemicals: renderer → bridge → API → SQLite', () => {
  let app: Awaited<ReturnType<typeof desktop>>;
  beforeAll(async () => { app = await desktop(process.env.TEST_AGRO_DATABASE_URL!, 'agro_chemicals', 4395); });
  afterAll(async () => { await app.close(); });
  const profile = EDITION_PROFILES['agro-chemicals'];
  const herbicide: ProductFormValues = {
    ...EMPTY_PRODUCT_FORM, name: 'Weedkill 480 SL', sku: 'WKL-480-1L', unit: 'Bottle', purchaseCost: '60', sellingPrice: '85.00', reorderLevel: '10',
    productType: 'Herbicide', activeIngredient: 'Glyphosate', concentration: '480 g/L', formulation: 'SL', packagingPreset: '1 L',
  };

  it('creates and edits agricultural products, and filters by type', async () => {
    const created = await productsApi.create(formToBody(herbicide, profile, { status: true }));
    expect(created.ok && created.data).toMatchObject({ productType: 'Herbicide', packaging: { amount: '1', unit: 'L' }, prescriptionClass: null });
    if (!created.ok) return;
    const fertilizer = await productsApi.create(formToBody({ ...herbicide, name: 'NPK 15-15-15', sku: 'NPK-50', unit: 'Bag', productType: 'Fertilizer', strength: 'NPK 15-15-15', formulation: 'Granular', packagingPreset: '50 kg' }, profile, { status: true }));
    expect(fertilizer.ok && fertilizer.data.activeIngredient).toBeNull();

    const edited = await productsApi.update(created.data.id, { ...formToBody({ ...herbicide, concentration: '360 g/L' }, profile, { status: false }), expectedUpdatedAt: created.data.updatedAt });
    expect(edited.ok && edited.data.concentration).toBe('360 g/L');

    const fertilizers = await productsApi.list({ productType: 'Fertilizer' });
    expect(fertilizers.ok && fertilizers.data.items.map((item) => item.sku)).toEqual(['NPK-50']);
  });

  it('shows a missing type-specific field on the form', async () => {
    const result = await productsApi.create(formToBody({ ...herbicide, sku: 'WKL-2', activeIngredient: '' }, profile, { status: true }));
    expect(!result.ok && formErrorsFromFailure(result.failure, ['activeIngredient'])).toEqual({ activeIngredient: 'Enter the active ingredient, as printed on the label.' });
  });
});
