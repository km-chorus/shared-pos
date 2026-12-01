import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProductDto } from '@pos/shared-types';
import { EDITION_PROFILES } from '../edition/edition.js';
import { EMPTY_PRODUCT_FORM, type ProductFormValues } from '../pages/Products/utils/productValidation.js';
import { formErrorsFromFailure, formToBody, productFromDto } from './productsApi.js';

const drugForm: ProductFormValues = {
  ...EMPTY_PRODUCT_FORM,
  name: ' Paracetamol 500mg ', sku: 'pcm 500', barcode: '', genericName: 'Paracetamol', dosageForm: 'Tablet', dosageStrength: '500mg',
  unitsPerPack: '100', prescriptionClass: 'otc', purchaseCost: '1,008.5', sellingPrice: '12.50', wholesalePrice: '', reorderLevel: '20', minimumStockLevel: '5',
  // Agro values left over in the form state are never sent by the Drug Store edition.
  productType: 'Herbicide', activeIngredient: 'Glyphosate',
};

const agroForm: ProductFormValues = {
  ...EMPTY_PRODUCT_FORM,
  name: 'Weedkill 480 SL', sku: 'WKL-480-1L', unit: 'Bottle', purchaseCost: '60', sellingPrice: '85.00', reorderLevel: '10',
  productType: 'Fertilizer', brand: 'Yara', strength: 'NPK 15-15-15', formulation: 'Granular', activeIngredient: 'left over from herbicide',
  packagingPreset: 'other', packagingAmount: '2.5', packagingUnit: 'kg', genericName: 'not a medicine',
};

describe('form to API body', () => {
  it('sends Drug Store fields only, with money as typed text', () => {
    const body = formToBody(drugForm, EDITION_PROFILES['drug-store'], { status: true });
    expect(body).toMatchObject({ name: 'Paracetamol 500mg', sku: 'PCM-500', barcode: null, costPrice: '1008.5', sellingPrice: '12.50', wholesalePrice: null, unitsPerPack: 100, prescriptionClass: 'otc', status: 'active' });
    expect(typeof body.costPrice).toBe('string');
    expect(body).not.toHaveProperty('productType');
    expect(body).not.toHaveProperty('activeIngredient');
  });

  it('sends Agro fields only, drops fields the type does not use, and maps the package size', () => {
    const body = formToBody(agroForm, EDITION_PROFILES['agro-chemicals'], { status: false });
    expect(body).toMatchObject({ productType: 'Fertilizer', brand: 'Yara', nutrientGrade: 'NPK 15-15-15', formulation: 'Granular', activeIngredient: null, packaging: { amount: '2.5', unit: 'kg' } });
    expect(body).not.toHaveProperty('genericName');
    expect(body).not.toHaveProperty('status');
  });

  it('maps preset package sizes', () => {
    const body = formToBody({ ...agroForm, packagingPreset: '50 kg' }, EDITION_PROFILES['agro-chemicals'], { status: false });
    expect(body.packaging).toEqual({ amount: '50', unit: 'kg' });
  });
});

describe('API product to screen product', () => {
  const dto: ProductDto = {
    id: 'p1', name: 'Weedkill 480 SL', sku: 'WKL-480-1L', barcode: null, brand: 'Weedkill', manufacturer: null, description: null,
    costPrice: '60.00', sellingPrice: '85.00', wholesalePrice: null, minimumSellingPrice: '80.00', taxSetting: 'not-configured', unit: 'Bottle',
    reorderLevel: 10, minimumStockLevel: 0, trackBatches: true, trackExpiry: true, status: 'inactive', packaging: { amount: '1', unit: 'L' },
    genericName: null, dosageForm: null, dosageStrength: null, packSize: null, unitsPerPack: null, prescriptionClass: null,
    productType: 'Herbicide', activeIngredient: 'Glyphosate', concentration: '480 g/L', formulation: 'SL', nutrientGrade: null, application: null, image: null,
    createdAt: '2026-11-18T10:00:00.000Z', updatedAt: '2026-11-18T11:00:00.000Z',
  };

  it('builds the agricultural details and numbers for display', () => {
    const product = productFromDto(dto);
    expect(product).toMatchObject({ purchaseCost: 60, sellingPrice: 85, minimumSellingPrice: 80, status: 'inactive', prescriptionClass: 'not-applicable' });
    expect(product.agro).toEqual({ productType: 'Herbicide', brand: 'Weedkill', activeIngredient: 'Glyphosate', concentration: '480 g/L', formulation: 'SL', strength: null, packaging: { amount: 1, unit: 'L' }, application: null });
  });

  it('leaves agro details empty for Drug Store products', () => {
    expect(productFromDto({ ...dto, productType: null, packaging: null, prescriptionClass: 'otc' }).agro).toBeNull();
  });
});

describe('service errors on the form', () => {
  it('maps API paths onto the form fields', () => {
    const errors = formErrorsFromFailure({
      success: false, code: 'VALIDATION_ERROR', message: 'x',
      errors: [
        { path: 'body.sku', message: 'This SKU is already used by another product.' },
        { path: 'body.costPrice', message: 'Cost price cannot be negative.' },
        { path: 'body.nutrientGrade', message: 'Enter the nutrient grade.' },
        { path: 'body.packaging.amount', message: 'Enter a package size.' },
        { path: 'body.role', message: 'ignored' },
      ],
    }, ['sku', 'purchaseCost', 'strength', 'packagingAmount']);
    expect(errors).toEqual({ sku: 'This SKU is already used by another product.', purchaseCost: 'Cost price cannot be negative.', strength: 'Enter the nutrient grade.', packagingAmount: 'Enter a package size.' });
  });
});

describe('live data source', () => {
  it('loads products from the API, not from the demonstration data', () => {
    const store = readFileSync(join(__dirname, '../inventory/InventoryStore.tsx'), 'utf8');
    expect(store).toMatch(/loadCatalogue\(\)/);
    expect(store).toMatch(/productsApi\.(create|update|setStatus)/);
    expect(store).not.toMatch(/editionData|mockData|agroMockData|salesMockData|createEditionData/);
  });

  it('keeps tokens out of the renderer’s product code', () => {
    for (const file of ['productsApi.ts', 'session.ts']) {
      const source = readFileSync(join(__dirname, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(source).not.toMatch(/\btoken\b|localStorage|sessionStorage/i);
    }
  });
});
