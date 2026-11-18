import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Receipt } from '../components/receipt/Receipt.js';
import { navigationSectionsFor } from '../config/navigation.js';
import { createAgroMockData, AGRO_SALE_PATTERNS } from '../inventory/agroMockData.js';
import { expiryStatus, isAvailableForSale } from '../inventory/batches.js';
import { createProductMockData } from '../inventory/mockData.js';
import { agroSummary, formatPackaging, formatPackagingLong, nameWithPackaging, packageDescription, soldItemName } from '../inventory/packaging.js';
import { applySale, checkPayment, nextReceiptNumber, type PaymentInput } from '../inventory/sales.js';
import { createSampleSales } from '../inventory/salesMockData.js';
import { onHandFor, summarizeStock } from '../inventory/stock.js';
import { AGRO_UNITS_OF_MEASURE, PAYMENT_METHODS } from '../inventory/types.js';
import { agroFieldPlan } from '../pages/Products/utils/agroProductFields.js';
import { EMPTY_PRODUCT_FORM, formToProduct, productToForm, validateProductForm, type ProductFormValues } from '../pages/Products/utils/productValidation.js';
import { DEFAULT_SETTINGS, receiptProfile } from '../settings/settings.js';
import { EDITION, EDITION_PROFILES, resolveEdition } from './edition.js';
import { createEditionData } from './editionData.js';

const now = new Date(2026, 10, 15, 14, 0, 0);
const agro = createAgroMockData(now);
const AGRO = EDITION_PROFILES['agro-chemicals'];
const DRUG = EDITION_PROFILES['drug-store'];
const product = (id: string) => agro.products.find((item) => item.id === id)!;

describe('edition selection', () => {
  it('reads the edition the main process passes in the page URL, and falls back to the Drug Store', () => {
    expect(resolveEdition('?edition=agro-chemicals')).toBe('agro-chemicals');
    expect(resolveEdition('?edition=drug-store')).toBe('drug-store');
    expect(resolveEdition('?edition=cloud')).toBe('drug-store');
    expect(resolveEdition('')).toBe('drug-store');
    expect(resolveEdition(undefined)).toBe('drug-store');
    expect(EDITION).toBe('drug-store'); // tests run without a page URL
  });

  it('gives each edition its own name, brand, defaults and storage', () => {
    expect([AGRO.appName, AGRO.editionLabel, DRUG.appName, DRUG.editionLabel]).toEqual(['AgroStock', 'Agro-Chemicals', 'MedStock', 'Drug Store']);
    expect(AGRO.storagePrefix).not.toBe(DRUG.storagePrefix);
    expect(AGRO.filePrefix).toBe('agrostock');
    expect(AGRO.units).toEqual(AGRO_UNITS_OF_MEASURE);
    expect(AGRO.defaultBusinessName).not.toMatch(/drug|med/i);
    // The Drug Store edition keeps exactly what it had.
    expect(DEFAULT_SETTINGS.business.name).toBe('MedStock Drug Store');
    expect(DEFAULT_SETTINGS.inventory.defaultUnit).toBe('Pack');
  });
});

describe('navigation', () => {
  it('lists the eight Agro-Chemicals modules, with no Purchases, suppliers, users, expenses or categories', () => {
    const labels = navigationSectionsFor(AGRO).flatMap((section) => section.items.map((item) => item.label));
    expect(labels).toEqual(['Dashboard', 'Products', 'Stock management', 'Batch and expiry', 'Point of sale', 'Sales history', 'Reports', 'Settings']);
    const text = JSON.stringify(navigationSectionsFor(AGRO)).toLowerCase();
    expect(text).not.toMatch(/purchas|supplier|expense|categor|medicine|users/);
  });

  it('gives the Drug Store the same eight modules, also without Purchases', () => {
    const labels = navigationSectionsFor(DRUG).flatMap((section) => section.items.map((item) => item.label));
    expect(labels).toEqual(navigationSectionsFor(AGRO).flatMap((section) => section.items.map((item) => item.label)));
  });
});

describe('Agro-Chemicals demonstration data', () => {
  it('is its own catalogue: no Drug Store product, and the Drug Store has no agro product', () => {
    const drug = createProductMockData(now);
    expect(agro.products.every((item) => item.agro !== null && item.id.startsWith('agr-'))).toBe(true);
    expect(drug.products.every((item) => item.agro === null)).toBe(true);
    const drugSkus = new Set(drug.products.map((item) => item.sku));
    expect(agro.products.some((item) => drugSkus.has(item.sku))).toBe(false);
    const data = createEditionData('agro-chemicals', now);
    expect(data.sales.flatMap((sale) => sale.lines).every((line) => line.productId.startsWith('agr-'))).toBe(true);
  });

  it('covers every product type, and sells several sizes of one product as separate products', () => {
    expect(new Set(agro.products.map((item) => item.agro!.productType))).toEqual(new Set(['Herbicide', 'Insecticide', 'Fungicide', 'Pesticide', 'Fertilizer', 'Seed', 'Other']));
    const weedkill = agro.products.filter((item) => item.name === 'Weedkill 480 SL Herbicide');
    expect(weedkill.map((item) => formatPackaging(item.agro!.packaging!))).toEqual(['500 ml', '1 L', '5 L', '20 L']);
    expect(new Set(weedkill.map((item) => item.sku)).size).toBe(4);
    expect(new Set(weedkill.map((item) => item.sellingPrice)).size).toBe(4);
  });

  it('has products with and without batches and expiry, and every batch state', () => {
    const fertilizer = product('agr-014');
    expect([fertilizer.trackBatches, fertilizer.trackExpiry]).toEqual([true, false]);
    expect(agro.batches.filter((batch) => batch.productId === 'agr-014').every((batch) => batch.expiryDate === null && batch.batchNumber)).toBe(true);
    expect([product('agr-022').trackBatches, product('agr-022').trackExpiry]).toEqual([false, false]);
    const statuses = new Set(agro.batches.filter((batch) => batch.quantity > 0).map((batch) => expiryStatus(batch, now)));
    expect(statuses).toEqual(new Set(['active', 'expiring-soon', 'expired', 'no-expiry']));
    expect(agro.batches.some((batch) => batch.quantity === 0)).toBe(true); // depleted
  });

  it('reconciles: every product’s movements add up to what it holds', () => {
    for (const item of agro.products) {
      const movements = agro.movements.filter((movement) => movement.productId === item.id);
      expect(movements.reduce((total, movement) => total + movement.quantityIn - movement.quantityOut, 0)).toBe(onHandFor(item.id, agro.batches));
    }
  });

  it('values stock at batch cost and never counts expired stock as sellable', () => {
    const cypermex = summarizeStock(product('agr-008'), agro.batches, now);
    expect(cypermex).toMatchObject({ available: 11, expiredQuantity: 4 });
    const expired = agro.batches.find((batch) => batch.batchNumber === 'CX-23K15')!;
    expect(isAvailableForSale(expired, now)).toBe(false);
  });
});

describe('agro product form', () => {
  const base: ProductFormValues = { ...EMPTY_PRODUCT_FORM, name: 'Test Herbicide', sku: 'TST-1', purchaseCost: '10', sellingPrice: '15', reorderLevel: '5', unit: 'Bottle' };
  const errors = (values: Partial<ProductFormValues>) => validateProductForm({ ...base, ...values }, agro.products, null, AGRO).errors;

  it('requires a product type, then only the fields that type needs', () => {
    expect(errors({}).productType).toBe('Choose the product type.');
    const herbicide = errors({ productType: 'Herbicide' });
    expect(Object.keys(herbicide).sort()).toEqual(['activeIngredient', 'concentration', 'formulation', 'packagingPreset']);
    const fertilizer = errors({ productType: 'Fertilizer', unit: 'Bag' });
    expect(Object.keys(fertilizer).sort()).toEqual(['packagingPreset', 'strength']);
    expect(Object.keys(errors({ productType: 'Seed', unit: 'Packet' })).sort()).toEqual(['application', 'packagingPreset']);
    expect(errors({ productType: 'Other', unit: 'Piece' })).toEqual({});
  });

  it('accepts a complete herbicide and a custom package size, and checks the custom amount', () => {
    const herbicide = { productType: 'Herbicide' as const, activeIngredient: 'Glyphosate', concentration: '480 g/L', formulation: 'SL' as const, packagingPreset: '1 L' };
    expect(errors(herbicide)).toEqual({});
    expect(errors({ ...herbicide, packagingPreset: 'other', packagingAmount: '2.5', packagingUnit: 'kg' })).toEqual({});
    expect(errors({ ...herbicide, packagingPreset: 'other', packagingAmount: '0' }).packagingAmount).toBeDefined();
    expect(errors({ ...herbicide, formulation: 'Granular' }).formulation).toBe('Choose a formulation from the list.');
    expect(errors({ ...herbicide, unit: 'Strip' }).unit).toBe('Choose a unit from the list.');
  });

  it('stores only the fields the type uses, and none of the medicine fields', () => {
    const values: ProductFormValues = { ...base, productType: 'Fertilizer', strength: 'NPK 15-15-15', packagingPreset: '50 kg', activeIngredient: 'left over', unit: 'Bag', genericName: 'not for agro', dosageStrength: '500mg' };
    const saved = formToProduct(values, { id: 'p', createdAt: now.toISOString() }, now.toISOString(), AGRO);
    expect(saved.agro).toEqual({ productType: 'Fertilizer', brand: null, activeIngredient: null, concentration: null, formulation: null, strength: 'NPK 15-15-15', packaging: { amount: 50, unit: 'kg' }, application: null });
    expect([saved.genericName, saved.dosageStrength, saved.prescriptionClass]).toEqual([null, null, 'not-applicable']);
    // Round trip for editing.
    expect(productToForm(saved)).toMatchObject({ productType: 'Fertilizer', packagingPreset: '50 kg', strength: 'NPK 15-15-15' });
    const custom = formToProduct({ ...base, productType: 'Fungicide', activeIngredient: 'Mancozeb', concentration: '800 g/kg', formulation: 'WP', packagingPreset: 'other', packagingAmount: '1', packagingUnit: 'kg', unit: 'Packet' }, { id: 'q', createdAt: now.toISOString() }, now.toISOString(), AGRO);
    expect(productToForm(custom)).toMatchObject({ packagingPreset: 'other', packagingAmount: '1', packagingUnit: 'kg' });
  });

  it('leaves the Drug Store form rules as they were', () => {
    const drugErrors = validateProductForm({ ...base, unit: 'Pack' }, [], null, DRUG).errors;
    expect(drugErrors).toEqual({});
    expect(formToProduct({ ...base, unit: 'Pack', productType: 'Herbicide' }, { id: 'd', createdAt: now.toISOString() }, now.toISOString(), DRUG).agro).toBeNull();
  });

  it('plans which fields each type shows', () => {
    expect(agroFieldPlan('Herbicide').formulations).toHaveProperty('SL');
    expect(agroFieldPlan('Fertilizer').formulations).toHaveProperty('Granular');
    expect(agroFieldPlan('Seed').applicationLabel).toBe('Crop and variety');
  });
});

describe('packaging', () => {
  it('describes a package apart from the number of packages', () => {
    expect(formatPackaging({ amount: 500, unit: 'ml' })).toBe('500 ml');
    expect(formatPackagingLong({ amount: 1, unit: 'L' })).toBe('1 litre');
    expect(formatPackagingLong({ amount: 5, unit: 'L' })).toBe('5 litres');
    expect(packageDescription(product('agr-002'))).toBe('1 L bottle');
    expect(packageDescription(product('agr-014'))).toBe('50 kg bag');
    expect(nameWithPackaging(product('agr-003'))).toBe('Weedkill 480 SL Herbicide · 5 L');
    expect(agroSummary(product('agr-020'))).toBe('Seed · 100 g packet');
    expect(agroSummary(product('agr-022'))).toBe('Other input');
    expect(packageDescription(createProductMockData(now).products[0]!)).toBeNull();
  });
});

describe('selling agro products', () => {
  const sales = createSampleSales(agro.products, now, AGRO_SALE_PATTERNS);
  const cash = (amountReceived: string): PaymentInput => ({ method: 'Cash', amountReceived, confirmed: false, reference: '' });
  const meta = { at: now.toISOString(), actor: 'Tester', newId: (prefix: string) => `${prefix}-x${Math.random()}`, saleId: 'sale-agro-1', receiptNumber: nextReceiptNumber(sales.map((sale) => sale.receiptNumber)) };

  it('sells whole packages, records the package size on the sale and the receipt, and takes stock first-expired-first', () => {
    const result = applySale({ products: agro.products, batches: agro.batches, sales }, [{ productId: 'agr-002', quantity: 3 }], cash('300'), meta, now);
    const line = result.sale.lines[0]!;
    expect(line).toMatchObject({ productName: 'Weedkill 480 SL Herbicide', packaging: '1 L', quantity: 3, unitPrice: 70, lineTotal: 210 });
    expect(soldItemName(line)).toBe('Weedkill 480 SL Herbicide · 1 L');
    expect(onHandFor('agr-002', result.batches)).toBe(onHandFor('agr-002', agro.batches) - 3);
    const html = renderToStaticMarkup(createElement(Receipt, { sale: result.sale, paper: '80mm', profile: receiptProfile({ business: { ...DEFAULT_SETTINGS.business, name: AGRO.defaultBusinessName }, receipt: DEFAULT_SETTINGS.receipt }) }));
    expect(html).toContain('1 L · 3 × 70.00');
    expect(html).toContain('AgroStock Farm Inputs');
  });

  it('never sells expired agro stock', () => {
    // Cypermex 1 L: 4 expired bottles and 11 in date. Twelve is more than can be sold.
    expect(() => applySale({ products: agro.products, batches: agro.batches, sales }, [{ productId: 'agr-008', quantity: 12 }], cash('1000'), { ...meta, saleId: 'sale-agro-2' }, now)).toThrow();
    const ok = applySale({ products: agro.products, batches: agro.batches, sales }, [{ productId: 'agr-008', quantity: 11 }], cash('1000'), { ...meta, saleId: 'sale-agro-3' }, now);
    expect(ok.sale.lines[0]!.allocations.every((allocation) => allocation.batchNumber !== 'CX-23K15')).toBe(true);
  });

  it('accepts Cash and Mobile Money only', () => {
    expect(PAYMENT_METHODS).toEqual(['Cash', 'Mobile Money']);
    expect(checkPayment(70, { method: 'Card' as never, amountReceived: '70', confirmed: false, reference: '' }).valid).toBe(false);
    expect(checkPayment(70, { method: 'Mobile Money', amountReceived: '', confirmed: false, reference: '' }).valid).toBe(false);
    expect(sales.every((sale) => PAYMENT_METHODS.includes(sale.paymentMethod as never))).toBe(true);
  });
});
