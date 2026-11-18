import { describe, expect, it } from 'vitest';
import { createProductMockData } from '../../../inventory/mockData.js';
import { escapeCsvValue, productsToCsv } from './productCsv.js';
import { paginate } from '../../../lib/pagination.js';
import { buildListItems, filterProducts, sortProducts, type ProductQuery } from './productQuery.js';
import { batchStatus, summarizeStock } from '../../../inventory/stock.js';
import {
  EMPTY_PRODUCT_FORM,
  formToProduct,
  productToForm,
  validateProductForm,
  type ProductFormValues,
} from './productValidation.js';

const now = new Date(2026, 10, 15, 14, 0, 0);
const data = createProductMockData(now);
const items = buildListItems(data.products, data.batches, now);
const baseQuery: Pick<ProductQuery, 'search' | 'status' | 'view'> = { search: '', status: 'all', view: 'all' };

const validForm: ProductFormValues = {
  ...EMPTY_PRODUCT_FORM,
  name: 'Test Paracetamol 1g Tablets',
  sku: 'tst-1000-t',
  purchaseCost: '10.00',
  sellingPrice: '15.50',
  reorderLevel: '10',
};

describe('mock data', () => {
  it('has unique ids, SKUs and barcodes, and every batch belongs to a product', () => {
    const skus = data.products.map((product) => product.sku);
    const barcodes = data.products.map((product) => product.barcode).filter(Boolean);
    const ids = new Set(data.products.map((product) => product.id));
    expect(new Set(skus).size).toBe(skus.length);
    expect(new Set(barcodes).size).toBe(barcodes.length);
    expect(data.batches.every((batch) => ids.has(batch.productId))).toBe(true);
    expect(data.products.length).toBeGreaterThan(20);
  });
});

describe('stock summary', () => {
  it('excludes expired batches from available stock and counts them separately', () => {
    const multivitamin = data.products.find((product) => product.id === 'prd-009')!;
    const stock = summarizeStock(multivitamin, data.batches, now);
    expect(stock.available).toBe(27);
    expect(stock.expiredQuantity).toBe(7);
    expect(stock.activeBatches).toBe(1);
  });

  it('flags low and out-of-stock products against the reorder level', () => {
    const cipro = items.find((item) => item.product.id === 'prd-006')!;
    const paracetamol = items.find((item) => item.product.id === 'prd-001')!;
    expect(cipro.stock.outOfStock).toBe(true);
    expect(paracetamol.stock.available).toBe(18);
    expect(paracetamol.stock.lowStock).toBe(true);
  });

  it('classifies batch status by expiry date', () => {
    const batch = { id: 'b', productId: 'p', batchNumber: 'X', quantity: 5, manufactureDate: null, unitCost: 1, receivedAt: now.toISOString(), receiptId: 'r' };
    expect(batchStatus({ ...batch, expiryDate: '2026-11-14' }, now)).toBe('expired');
    expect(batchStatus({ ...batch, expiryDate: '2026-11-15' }, now)).toBe('expires-soon');
    expect(batchStatus({ ...batch, expiryDate: '2027-01-30' }, now)).toBe('approaching');
    expect(batchStatus({ ...batch, expiryDate: '2028-01-01' }, now)).toBe('in-date');
    expect(batchStatus({ ...batch, expiryDate: null }, now)).toBe('no-expiry');
    expect(batchStatus({ ...batch, quantity: 0, expiryDate: '2028-01-01' }, now)).toBe('empty');
  });

});

describe('search, filters, sorting and paging', () => {
  it('searches by name, SKU and barcode without regard to case', () => {
    expect(filterProducts(items, { ...baseQuery, search: 'amoxicillin' }).map((item) => item.product.id)).toEqual(['prd-004', 'prd-005']);
    expect(filterProducts(items, { ...baseQuery, search: 'ctz-10' })[0]!.product.id).toBe('prd-015');
    expect(filterProducts(items, { ...baseQuery, search: '6034000180017' })[0]!.product.id).toBe('prd-019');
    expect(filterProducts(items, { ...baseQuery, search: 'no such product' })).toHaveLength(0);
  });

  it('filters by status and stock view together', () => {
    const inactive = filterProducts(items, { ...baseQuery, status: 'inactive' });
    expect(inactive.map((item) => item.product.id).sort()).toEqual(['prd-011', 'prd-025']);
    const reorder = filterProducts(items, { ...baseQuery, view: 'reorder' });
    expect(reorder.length).toBeGreaterThan(0);
    expect(reorder.every((item) => item.stock.lowStock)).toBe(true);
    expect(reorder.some((item) => item.stock.outOfStock)).toBe(true);
    const expiring = filterProducts(items, { ...baseQuery, view: 'expiring' });
    expect(expiring.every((item) => item.stock.expiringQuantity > 0 || item.stock.expiredQuantity > 0)).toBe(true);
  });

  it('works without categories anywhere in the product record', () => {
    expect(data.products.every((product) => !('category' in product))).toBe(true);
  });

  it('sorts by price and stock in both directions with a stable tie-break', () => {
    const byPrice = sortProducts(items, 'sellingPrice', 'asc').map((item) => item.product.sellingPrice);
    expect(byPrice).toEqual([...byPrice].sort((a, b) => a - b));
    const byStockDesc = sortProducts(items, 'available', 'desc').map((item) => item.stock.available);
    expect(byStockDesc).toEqual([...byStockDesc].sort((a, b) => b - a));
    const byName = sortProducts(items, 'name', 'asc').map((item) => item.product.name);
    expect(byName[0]!.localeCompare(byName[1]!)).toBeLessThanOrEqual(0);
  });

  it('pages results and clamps a page past the end', () => {
    const first = paginate(items, 1, 10);
    expect(first.rows).toHaveLength(10);
    expect(first.firstIndex).toBe(1);
    expect(first.pageCount).toBe(3);
    const beyond = paginate(items, 9, 10);
    expect(beyond.page).toBe(3);
    expect(beyond.lastIndex).toBe(items.length);
    expect(paginate([], 1, 10)).toMatchObject({ page: 1, pageCount: 1, firstIndex: 0, lastIndex: 0 });
  });
});

describe('validation', () => {
  it('accepts a complete minimal product', () => {
    const result = validateProductForm(validForm, data.products, null);
    expect(result.errors).toEqual({});
  });

  it('requires name, SKU, prices and reorder level, but no category', () => {
    const result = validateProductForm(EMPTY_PRODUCT_FORM, data.products, null);
    expect(Object.keys(result.errors).sort()).toEqual(['name', 'purchaseCost', 'reorderLevel', 'sellingPrice', 'sku']);
  });

  it('rejects negative or malformed prices and duplicate identifiers', () => {
    const result = validateProductForm({ ...validForm, purchaseCost: '-2', sellingPrice: '12.345', sku: 'PCM-500-T', barcode: '6034000120013' }, data.products, null);
    expect(result.errors.purchaseCost).toMatch(/negative/);
    expect(result.errors.sellingPrice).toMatch(/cedis/);
    expect(result.errors.sku).toMatch(/already used/);
    expect(result.errors.barcode).toMatch(/already used/);
  });

  it('allows an unchanged SKU when editing the same product', () => {
    const product = data.products[0]!;
    expect(validateProductForm(productToForm(product), data.products, product.id).errors.sku).toBeUndefined();
  });

  it('warns, without blocking, when the selling price is below cost', () => {
    const result = validateProductForm({ ...validForm, purchaseCost: '20', sellingPrice: '15' }, data.products, null);
    expect(result.errors).toEqual({});
    expect(result.warnings.sellingPrice).toMatch(/GH₵5\.00/);
  });

  it('keeps the minimum price and minimum stock within their limits', () => {
    const result = validateProductForm({ ...validForm, minimumSellingPrice: '20', minimumStockLevel: '15' }, data.products, null);
    expect(result.errors.minimumSellingPrice).toBeDefined();
    expect(result.errors.minimumStockLevel).toBeDefined();
  });

  it('requires batch tracking whenever expiry is tracked', () => {
    const result = validateProductForm({ ...validForm, trackExpiry: true, trackBatches: false }, data.products, null);
    expect(result.errors.trackBatches).toBeDefined();
  });

  it('round-trips a product through the form without changing it', () => {
    const product = data.products.find((item) => item.id === 'prd-004')!;
    expect(formToProduct(productToForm(product), product, product.updatedAt)).toEqual(product);
  });

  it('normalises the SKU and empties optional fields to null', () => {
    const product = formToProduct({ ...validForm, barcode: '  ' }, { id: 'x', createdAt: now.toISOString() }, now.toISOString());
    expect(product.sku).toBe('TST-1000-T');
    expect(product.barcode).toBeNull();
    expect(product.minimumStockLevel).toBe(0);
  });
});

describe('CSV export', () => {
  it('writes a header and one line per product with escaped values', () => {
    const csv = productsToCsv(items.slice(0, 3));
    const lines = csv.split('\r\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/^Product name,SKU,Barcode/);
    expect(lines[1]).toContain('Paracetamol 500mg Tablets');
  });

  it('quotes commas and quotes and neutralises formula-like text', () => {
    expect(escapeCsvValue('Bandages, Assorted')).toBe('"Bandages, Assorted"');
    expect(escapeCsvValue('5" strip')).toBe('"5"" strip"');
    expect(escapeCsvValue('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(escapeCsvValue(null)).toBe('');
  });
});

describe('quantity labels', () => {
  it('pluralises units correctly', async () => {
    const { formatQuantity } = await import('../../../inventory/stock.js');
    expect(formatQuantity(14, 'Box')).toBe('14 boxes');
    expect(formatQuantity(1, 'Box')).toBe('1 box');
    expect(formatQuantity(3, 'Bottle')).toBe('3 bottles');
  });
});
