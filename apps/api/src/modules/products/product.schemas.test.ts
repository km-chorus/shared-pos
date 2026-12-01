import { describe, expect, it } from 'vitest';
import { isoDate, money, positiveMoney, quantity } from '../../validation/common.js';
import { editableProductFields, productInputSchema, productListQuerySchema } from './product.schemas.js';

const paths = (result: { success: boolean; error?: { issues: { path: (string | number)[] }[] } }) => (result.error?.issues ?? []).map((issue) => issue.path.join('.'));

describe('common validators', () => {
  it('normalises money to two decimals and refuses fractions of a pesewa or negatives', () => {
    expect(money().parse('12.5')).toBe('12.50');
    expect(money().parse(3)).toBe('3.00');
    expect(money().parse('1,250.00')).toBe('1250.00');
    for (const bad of ['-1', '1.005', 'abc', '', '1e3', '12345678901']) expect(money().safeParse(bad).success).toBe(false);
    expect(positiveMoney().safeParse('0').success).toBe(false);
  });

  it('accepts whole quantities only', () => {
    expect(quantity().parse('4')).toBe(4);
    for (const bad of [0, -1, 1.5, 'x', 200_000]) expect(quantity().safeParse(bad).success).toBe(false);
  });

  it('accepts real calendar dates only', () => {
    expect(isoDate().safeParse('2028-02-29').success).toBe(true);
    for (const bad of ['2027-02-29', '2026-13-01', '17/11/2026', '2026-1-1']) expect(isoDate().safeParse(bad).success).toBe(false);
  });
});

describe('product input: Drug Store', () => {
  const schema = productInputSchema('drug-store');
  const base = {
    name: 'Paracetamol 500mg', sku: 'para 500', costPrice: '8.00', sellingPrice: '12.50', unit: 'Pack', reorderLevel: 20,
    trackBatches: true, trackExpiry: true, genericName: 'Paracetamol', dosageForm: 'Tablet', dosageStrength: '500mg',
  };

  it('accepts a medicine and normalises the SKU', () => {
    const parsed = schema.parse(base);
    expect(parsed.sku).toBe('PARA-500');
    expect(parsed.prescriptionClass).toBe('not-applicable');
  });

  it('rejects agro fields, and expiry tracking without batches', () => {
    expect(paths(schema.safeParse({ ...base, productType: 'Herbicide' }))).toContain('');
    expect(paths(schema.safeParse({ ...base, trackBatches: false }))).toContain('trackBatches');
  });

  it('rejects a lowest allowed price above the selling price', () => {
    expect(paths(schema.safeParse({ ...base, minimumSellingPrice: '13.00' }))).toContain('minimumSellingPrice');
  });
});

describe('product input: Agro-Chemicals', () => {
  const schema = productInputSchema('agro-chemicals');
  const base = { name: 'Glyphosate 480 SL', sku: 'GLY-480-1L', costPrice: '60', sellingPrice: '85', unit: 'Bottle', reorderLevel: 10, trackBatches: true, trackExpiry: true, packaging: { amount: 1, unit: 'L' } };

  it('requires active ingredient, concentration and formulation for crop protection', () => {
    expect(paths(schema.safeParse({ ...base, productType: 'Herbicide' }))).toEqual(expect.arrayContaining(['activeIngredient', 'concentration', 'formulation']));
    const parsed = schema.parse({ ...base, productType: 'Herbicide', activeIngredient: 'Glyphosate', concentration: '480 g/L', formulation: 'SL' });
    expect(parsed.packaging).toEqual({ amount: '1.000', unit: 'L' });
    expect(paths(schema.safeParse({ ...base, productType: 'Insecticide', activeIngredient: 'Lambda', concentration: '2.5%', formulation: 'Granular' }))).toContain('formulation');
  });

  it('requires a nutrient grade for fertilizer and stores unused fields as null', () => {
    const fertilizer = { ...base, unit: 'Bag', packaging: { amount: 50, unit: 'kg' }, productType: 'Fertilizer' };
    expect(paths(schema.safeParse(fertilizer))).toContain('nutrientGrade');
    const parsed = schema.parse({ ...fertilizer, nutrientGrade: 'NPK 15-15-15', formulation: 'Granular', activeIngredient: 'Glyphosate' });
    expect(parsed.activeIngredient).toBeNull();
    expect(parsed.formulation).toBe('Granular');
  });

  it('requires the crop for seed and rejects Drug Store fields', () => {
    const seed = { ...base, unit: 'Packet', packaging: { amount: 500, unit: 'g' }, productType: 'Seed' };
    expect(paths(schema.safeParse(seed))).toContain('application');
    expect(schema.safeParse({ ...seed, application: 'Maize - Obatanpa' }).success).toBe(true);
    expect(schema.safeParse({ ...seed, application: 'Maize', dosageForm: 'Tablet' }).success).toBe(false);
  });

  it('requires the package size except for other inputs, and checks its parts', () => {
    expect(paths(schema.safeParse({ ...base, productType: 'Seed', application: 'Maize', packaging: null }))).toContain('packaging');
    expect(schema.safeParse({ ...base, productType: 'Other', unit: 'Piece', trackBatches: false, trackExpiry: false, packaging: null }).success).toBe(true);
    expect(paths(schema.safeParse({ ...base, productType: 'Other', unit: 'Piece', packaging: { amount: 0, unit: 'L' } }))).toContain('packaging.amount');
    expect(paths(schema.safeParse({ ...base, productType: 'Other', unit: 'Piece', packaging: { amount: 1, unit: 'gallon' } }))).toContain('packaging.unit');
  });

  it('requires a product type and an Agro unit', () => {
    expect(paths(schema.safeParse(base))).toContain('productType');
    expect(paths(schema.safeParse({ ...base, productType: 'Other', unit: 'Strip' }))).toContain('unit');
  });
});

describe('shared product rules', () => {
  const schema = productInputSchema('drug-store');
  const base = { name: 'Amoxicillin 250mg', sku: 'AMX-250', costPrice: '10', sellingPrice: '15', unit: 'Pack', reorderLevel: 5, trackBatches: true, trackExpiry: true };

  it('keeps the barcode optional and checks its format', () => {
    expect(schema.parse(base).barcode).toBeNull();
    expect(schema.parse({ ...base, barcode: '' }).barcode).toBeNull();
    expect(schema.parse({ ...base, barcode: '6001234567890' }).barcode).toBe('6001234567890');
    expect(paths(schema.safeParse({ ...base, barcode: '12AB' }))).toContain('barcode');
  });

  it('refuses ids, timestamps and unknown fields (no mass assignment)', () => {
    for (const extra of [{ id: 'x' }, { createdAt: '2026-01-01' }, { updatedAt: '2026-01-01' }, { edition: 'agro-chemicals' }, { stock: 10 }]) {
      expect(schema.safeParse({ ...base, ...extra }).success).toBe(false);
    }
  });

  it('keeps minimum stock at or below the reorder level', () => {
    expect(paths(schema.safeParse({ ...base, minimumStockLevel: 6 }))).toContain('minimumStockLevel');
  });

  it('turns blank optional prices into null and checks the rest as money', () => {
    const parsed = schema.parse({ ...base, wholesalePrice: '', minimumSellingPrice: '12.5' });
    expect(parsed.wholesalePrice).toBeNull();
    expect(parsed.minimumSellingPrice).toBe('12.50');
    expect(paths(schema.safeParse({ ...base, costPrice: '1.005' }))).toContain('costPrice');
    expect(paths(schema.safeParse({ ...base, sellingPrice: '0' }))).toContain('sellingPrice');
  });
});

describe('product input: Supermarket (MartStock)', () => {
  const schema = productInputSchema('supermarket');
  const base = { name: 'Milo Chocolate Drink 400g', sku: 'milo 400', barcode: '6001068321007', brand: 'Nestlé', costPrice: '38.00', sellingPrice: '45.00', unit: 'Tin', reorderLevel: 12, trackBatches: false, trackExpiry: false };

  it('accepts a shop product with the shared fields and a Supermarket unit', () => {
    const result = schema.safeParse(base);
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ sku: 'MILO-400', brand: 'Nestlé', unit: 'Tin', status: 'active' });
  });

  it('refuses Drug Store and Agro-Chemicals fields as unknown', () => {
    for (const extra of [{ genericName: 'x' }, { prescriptionClass: 'otc' }, { productType: 'Seed' }, { packaging: { amount: '1', unit: 'L' } }]) {
      expect(schema.safeParse({ ...base, ...extra }).success).toBe(false);
    }
  });

  it('accepts only its own units', () => {
    expect(paths(schema.safeParse({ ...base, unit: 'Vial' }))).toContain('unit');
    expect(paths(schema.safeParse({ ...base, unit: 'Jerrycan' }))).toContain('unit');
    for (const unit of ['Piece', 'Can', 'Carton', 'Loaf', 'Dozen']) expect(schema.safeParse({ ...base, unit }).success).toBe(true);
  });

  it('keeps the shared rules (expiry needs batches, minimum stock under the reorder level)', () => {
    expect(paths(schema.safeParse({ ...base, trackExpiry: true }))).toContain('trackBatches');
    expect(paths(schema.safeParse({ ...base, minimumStockLevel: 20 }))).toContain('minimumStockLevel');
  });

  it('lets only its own fields be edited, and has no type or classification filter', () => {
    const editable = editableProductFields('supermarket');
    expect(editable.has('brand')).toBe(true);
    for (const field of ['genericName', 'prescriptionClass', 'productType', 'packaging', 'status']) expect(editable.has(field)).toBe(false);
    const query = productListQuerySchema('supermarket');
    expect(query.safeParse({ productType: 'Seed' }).success).toBe(false);
    expect(query.safeParse({ classification: 'otc' }).success).toBe(false);
    expect(query.safeParse({ search: 'milo' }).success).toBe(true);
  });

  it('every edition has its own schema (no edition falls through to another)', () => {
    expect(productInputSchema('supermarket')).not.toBe(productInputSchema('drug-store'));
    expect(productInputSchema('supermarket')).not.toBe(productInputSchema('agro-chemicals'));
  });
});
