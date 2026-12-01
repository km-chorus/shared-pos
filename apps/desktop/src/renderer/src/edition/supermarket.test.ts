import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formToBody } from '../api/productsApi.js';
import { SUPERMARKET_UNITS_OF_MEASURE } from '../inventory/types.js';
import { formatQuantity } from '../inventory/stock.js';
import { EMPTY_PRODUCT_FORM, validateProductForm, type ProductFormValues } from '../pages/Products/utils/productValidation.js';
import { EDITION_PROFILES, EDITIONS, resolveEdition } from './edition.js';

const MART = EDITION_PROFILES.supermarket;

describe('Supermarket edition (MartStock)', () => {
  it('is selected by the page URL like the other editions', () => {
    expect(EDITIONS).toEqual(['drug-store', 'agro-chemicals', 'supermarket']);
    expect(resolveEdition('?edition=supermarket')).toBe('supermarket');
  });

  it('has its own name, storage, units and defaults', () => {
    expect([MART.appName, MART.editionLabel, MART.filePrefix, MART.storagePrefix]).toEqual(['MartStock', 'Supermarket', 'martstock', 'martstock']);
    const prefixes = Object.values(EDITION_PROFILES).map((profile) => profile.storagePrefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    expect(MART.units).toEqual(SUPERMARKET_UNITS_OF_MEASURE);
    expect(MART.defaultUnit).toBe('Piece');
    expect(MART.defaultTrackBatches).toBe(false);
    expect(EDITION_PROFILES['drug-store'].defaultTrackBatches).toBe(true);
    expect(MART.features).toEqual({ medicineFields: false, agroFields: false, productImages: true });
  });

  it('uses the same unit list as the API, with plurals for every unit', () => {
    const api = readFileSync(join(__dirname, '../../../../../api/src/modules/products/product.schemas.ts'), 'utf8');
    const list = /SUPERMARKET_UNITS = \[([^\]]+)\]/.exec(api)?.[1] ?? '';
    expect(list.split(',').map((item) => item.trim().replace(/'/g, ''))).toEqual([...SUPERMARKET_UNITS_OF_MEASURE]);
    for (const unit of SUPERMARKET_UNITS_OF_MEASURE) expect(formatQuantity(2, unit)).not.toMatch(/undefined/);
    expect(formatQuantity(3, 'Loaf')).toBe('3 loaves');
  });

  it('sends only the shared product fields: no medicine or agricultural fields', () => {
    const form: ProductFormValues = {
      ...EMPTY_PRODUCT_FORM, name: 'Milo 400g', sku: 'milo 400', unit: 'Tin', purchaseCost: '38', sellingPrice: '45.00', reorderLevel: '12', trackBatches: false, trackExpiry: false,
      // Left over in the form state; never sent by this edition.
      genericName: 'not a medicine', productType: 'Seed', activeIngredient: 'x',
    };
    expect(validateProductForm(form, [], null, MART).errors).toEqual({});
    const body = formToBody(form, MART, { status: true });
    expect(body).toMatchObject({ name: 'Milo 400g', sku: 'MILO-400', unit: 'Tin', costPrice: '38', sellingPrice: '45.00', trackBatches: false, trackExpiry: false });
    for (const field of ['genericName', 'prescriptionClass', 'unitsPerPack', 'productType', 'activeIngredient', 'packaging']) expect(body).not.toHaveProperty(field);
  });

  it('refuses another edition\'s unit', () => {
    const errors = validateProductForm({ ...EMPTY_PRODUCT_FORM, name: 'X', sku: 'X-1', unit: 'Vial', purchaseCost: '1', sellingPrice: '2', reorderLevel: '1', trackBatches: false, trackExpiry: false }, [], null, MART).errors;
    expect(errors.unit).toBeDefined();
  });
});

describe('MartStock product photos', () => {
  it('turns the stored file names into pos-image: addresses, and no photo into null', async () => {
    const { productFromDto, photoUrl } = await import('../api/productsApi.js');
    const sha = 'a'.repeat(64);
    const dto = {
      id: 'p1', name: 'Milo 400g', sku: 'MILO-400', barcode: null, brand: null, manufacturer: null, description: null, costPrice: '38.00', sellingPrice: '45.00',
      wholesalePrice: null, minimumSellingPrice: null, taxSetting: 'not-configured', unit: 'Tin', reorderLevel: 6, minimumStockLevel: 0, trackBatches: false, trackExpiry: false,
      status: 'active' as const, packaging: null, genericName: null, dosageForm: null, dosageStrength: null, packSize: null, unitsPerPack: null, prescriptionClass: null,
      productType: null, activeIngredient: null, concentration: null, formulation: null, nutrientGrade: null, application: null,
      image: { fileName: `${sha}.jpg`, thumbFileName: `${sha}-thumb.jpg`, mimeType: 'image/jpeg', width: 800, height: 600, updatedAt: '2026-11-19T10:00:00.000Z' },
      createdAt: '2026-11-19T10:00:00.000Z', updatedAt: '2026-11-19T10:00:00.000Z',
    };
    expect(productFromDto(dto)).toMatchObject({ imageUrl: `pos-image://img/${sha}.jpg`, thumbUrl: `pos-image://img/${sha}-thumb.jpg` });
    expect(productFromDto({ ...dto, image: null })).toMatchObject({ imageUrl: null, thumbUrl: null });
    expect(photoUrl('../x')).toBe('pos-image://img/..%2Fx');
  });

  it('shows initials when a product has no photo', async () => {
    const { initials } = await import('../components/ui/ProductPhoto.js');
    expect(initials('Coca-Cola 330ml Can')).toBe('CC');
    expect(initials('bread')).toBe('B');
    expect(initials('  ')).toBe('·');
  });

  it('describes stock on a product card in shop words', async () => {
    const { stockLabel } = await import('../pages/Products/components/ProductGrid.js');
    const product = { status: 'active', unit: 'Can' } as never;
    const stock = (available: number, lowStock = false) => ({ available, lowStock, outOfStock: available === 0 }) as never;
    expect(stockLabel({ product, stock: stock(42) })).toEqual({ tone: 'ok', text: '42 cans in stock' });
    expect(stockLabel({ product, stock: stock(3, true) })).toEqual({ tone: 'warning', text: 'Only 3 cans left' });
    expect(stockLabel({ product, stock: stock(0, true) })).toEqual({ tone: 'danger', text: 'Out of stock' });
    expect(stockLabel({ product: { status: 'inactive', unit: 'Can' } as never, stock: stock(5) })).toEqual({ tone: 'muted', text: 'Inactive' });
  });

  it('only the Supermarket edition shows photos', () => {
    expect(EDITION_PROFILES.supermarket.features.productImages).toBe(true);
    expect(EDITION_PROFILES['drug-store'].features.productImages).toBe(false);
    expect(EDITION_PROFILES['agro-chemicals'].features.productImages).toBe(false);
  });
});
