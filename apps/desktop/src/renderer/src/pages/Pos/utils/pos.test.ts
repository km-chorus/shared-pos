import { describe, expect, it } from 'vitest';
import { createProductMockData } from '../../../inventory/mockData.js';
import { createSampleSales } from '../../../inventory/salesMockData.js';
import { batchHistory } from '../../../inventory/batches.js';
import { onHandFor, summarizeStock } from '../../../inventory/stock.js';
import {
  addToCart,
  applySale,
  checkPayment,
  checkSaleQuantity,
  findByCode,
  nextReceiptNumber,
  priceCart,
  removeFromCart,
  SaleError,
  searchProducts,
  sellableQuantity,
  setCartQuantity,
  suggestedCashAmounts,
  type CartLine,
  type PaymentInput,
  type SaleMeta,
} from '../../../inventory/sales.js';
import { PAYMENT_METHODS, type PaymentMethod, type ProductBatch } from '../../../inventory/types.js';
import { calculateDashboardKpis, resolveDateRange } from '../../Dashboard/utils/dashboardMetrics.js';
import { createScanDetector, isEditableTarget } from './barcode.js';

const now = new Date(2026, 10, 15, 14, 0, 0);
const data = createProductMockData(now);
const sales = createSampleSales(data.products, now);
const state = { products: data.products, batches: data.batches, sales };
const product = (id: string) => data.products.find((item) => item.id === id)!;
const batch = (batchNumber: string) => data.batches.find((item) => item.batchNumber === batchNumber)!;
let counter = 0;
const meta = (saleId = `sale-test-${(counter += 1)}`): SaleMeta => ({
  at: now.toISOString(), actor: 'Tester', newId: (prefix) => `${prefix}-p${(counter += 1)}`, saleId, receiptNumber: nextReceiptNumber(sales.map((sale) => sale.receiptNumber)),
});
const cash = (amountReceived: string): PaymentInput => ({ method: 'Cash', amountReceived, confirmed: false, reference: '' });

describe('1–3. finding products', () => {
  it('searches by name, including partial and generic names', () => {
    expect(searchProducts(data.products, 'paracetamol').map((item) => item.id)).toEqual(['prd-013', 'prd-001']);
    expect(searchProducts(data.products, 'ascorbic').map((item) => item.id)).toEqual(['prd-008']);
  });

  it('searches by SKU and puts an exact code first', () => {
    expect(searchProducts(data.products, 'amx-500-c')[0]!.id).toBe('prd-004');
    expect(findByCode(data.products, 'amx-500-c')!.id).toBe('prd-004');
  });

  it('finds a product by its exact barcode, and nothing for an unknown code', () => {
    expect(findByCode(data.products, '6034000120013')!.id).toBe('prd-001');
    expect(findByCode(data.products, ' 6034000120013 ')!.id).toBe('prd-001');
    expect(findByCode(data.products, '603400012001')).toBeUndefined();
    expect(findByCode(data.products, '')).toBeUndefined();
  });

  it('lists only active products when nothing is typed, but shows inactive ones in a search', () => {
    expect(searchProducts(data.products, '').every((item) => item.status === 'active')).toBe(true);
    expect(searchProducts(data.products, 'zinc')[0]!.status).toBe('inactive');
  });
});

describe('barcode scanner input', () => {
  it('recognises a fast burst ending in Enter', () => {
    const detector = createScanDetector();
    let result: string | null = null;
    [...'6034000120013'].forEach((key, index) => { result = detector.push(key, 1000 + index * 8); });
    expect(result).toBeNull();
    expect(detector.push('Enter', 1000 + 13 * 8)).toBe('6034000120013');
  });

  it('ignores normal typing speed, short bursts and modifier keys', () => {
    const slow = createScanDetector();
    [...'60340001'].forEach((key, index) => slow.push(key, index * 200));
    expect(slow.push('Enter', 1800)).toBeNull();

    const short = createScanDetector();
    [...'12'].forEach((key, index) => short.push(key, index * 5));
    expect(short.push('Enter', 15)).toBeNull();

    const shifted = createScanDetector();
    [...'6034'].forEach((key, index) => shifted.push(key, index * 5));
    shifted.push('Shift', 22);
    expect(shifted.push('Enter', 25)).toBeNull();
  });

  it('leaves keystrokes in fields to those fields', () => {
    expect(isEditableTarget({ tagName: 'INPUT', isContentEditable: false } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: 'TEXTAREA', isContentEditable: false } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: 'BODY', isContentEditable: false } as unknown as EventTarget)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});

describe('4–7. cart management', () => {
  it('adds the same product twice as one line with a higher quantity', () => {
    let cart: CartLine[] = addToCart([], 'prd-001');
    cart = addToCart(cart, 'prd-001');
    cart = addToCart(cart, 'prd-019', 3);
    expect(cart).toEqual([{ productId: 'prd-001', quantity: 2 }, { productId: 'prd-019', quantity: 3 }]);
  });

  it('increases, decreases and removes lines', () => {
    let cart: CartLine[] = [{ productId: 'prd-001', quantity: 2 }, { productId: 'prd-019', quantity: 1 }];
    cart = setCartQuantity(cart, 'prd-001', 5);
    cart = setCartQuantity(cart, 'prd-001', 4);
    expect(cart[0]!.quantity).toBe(4);
    cart = removeFromCart(cart, 'prd-019');
    expect(cart).toEqual([{ productId: 'prd-001', quantity: 4 }]);
  });

  it('refuses zero, negative, fractional and non-numeric quantities', () => {
    for (const quantity of [0, -1, 1.5, Number.NaN]) {
      expect(checkSaleQuantity(product('prd-001'), quantity, data.batches, now)?.code).toBe('invalid-quantity');
    }
    expect(checkSaleQuantity(product('prd-001'), 1, data.batches, now)).toBeNull();
  });

  it('prices lines and totals in whole pesewas', () => {
    const priced = priceCart([{ productId: 'prd-001', quantity: 3 }, { productId: 'prd-019', quantity: 2 }], data.products, data.batches, now);
    expect(priced.lines.map((line) => line.lineTotal)).toEqual([55.5, 17]);
    expect(priced.subtotal).toBe(72.5);
    expect(priced.discount).toBe(0);
    expect(priced.total).toBe(72.5);
    expect(priced.itemCount).toBe(5);
    expect(priced.canCheckout).toBe(true);
  });
});

describe('8–9. stock and product validation', () => {
  it('refuses more than the sellable stock and says how much there is', () => {
    expect(sellableQuantity('prd-001', data.batches, now)).toBe(18);
    const issue = checkSaleQuantity(product('prd-001'), 19, data.batches, now);
    expect(issue).toMatchObject({ code: 'insufficient' });
    expect(issue!.message).toContain('Only 18 boxes');
  });

  it('refuses inactive and out-of-stock products', () => {
    expect(checkSaleQuantity(product('prd-011'), 1, data.batches, now)?.code).toBe('inactive');
    expect(checkSaleQuantity(product('prd-006'), 1, data.batches, now)?.code).toBe('out-of-stock');
    expect(checkSaleQuantity(undefined, 1, data.batches, now)?.code).toBe('not-found');
  });

  it('never counts expired stock as sellable', () => {
    // Multivitamin: 7 expired bottles and 27 in date.
    expect(onHandFor('prd-009', data.batches)).toBe(34);
    expect(sellableQuantity('prd-009', data.batches, now)).toBe(27);
    expect(checkSaleQuantity(product('prd-009'), 28, data.batches, now)?.code).toBe('insufficient');
  });

  it('explains when the only stock left has expired', () => {
    const onlyExpired = data.batches.filter((item) => item.batchNumber !== 'MVT-25A01');
    const issue = checkSaleQuantity(product('prd-009'), 1, onlyExpired, now);
    expect(issue?.code).toBe('out-of-stock');
    expect(issue?.message).toMatch(/expired/);
  });

  it('blocks checkout when stock drops below what the cart holds', () => {
    const cart = [{ productId: 'prd-001', quantity: 12 }];
    expect(priceCart(cart, data.products, data.batches, now).canCheckout).toBe(true);
    const reduced = data.batches.map((item) => (item.productId === 'prd-001' ? { ...item, quantity: 5 } : item));
    const priced = priceCart(cart, data.products, reduced, now);
    expect(priced.canCheckout).toBe(false);
    expect(priced.issues[0]).toContain('Only 10 boxes');
  });
});

describe('10–11. FEFO batch allocation', () => {
  const batchFor = (id: string, quantity: number, expiryDate: string | null): ProductBatch => ({
    id, productId: 'prd-001', batchNumber: id, quantity, manufactureDate: null, expiryDate, unitCost: 10, receivedAt: '2026-01-01T09:00:00.000Z', receiptId: 'r',
  });
  // The example from the requirements.
  const exampleBatches = [batchFor('B', 20, '2027-06-30'), batchFor('C', 15, '2026-10-31'), batchFor('A', 10, '2027-01-31')];

  it('allocates 10 from A and 5 from B, nothing from expired C', () => {
    const line = priceCart([{ productId: 'prd-001', quantity: 15 }], data.products, exampleBatches, now).lines[0]!;
    expect(line.available).toBe(30);
    expect(line.allocations.map(({ batchId, quantity }) => [batchId, quantity])).toEqual([['A', 10], ['B', 5]]);
  });

  it('takes from the earliest-expiring batch first in the demonstration data', () => {
    const line = priceCart([{ productId: 'prd-001', quantity: 3 }], data.products, data.batches, now).lines[0]!;
    expect(line.allocations.map((item) => [item.batchNumber, item.quantity])).toEqual([['PCM-24A08', 3]]);
  });

  it('skips empty batches and puts batches without expiry after dated ones', () => {
    const batches = [batchFor('none', 5, null), batchFor('empty', 0, '2026-12-01'), batchFor('dated', 2, '2027-03-01')];
    const line = priceCart([{ productId: 'prd-001', quantity: 4 }], data.products, batches, now).lines[0]!;
    expect(line.allocations.map(({ batchId, quantity }) => [batchId, quantity])).toEqual([['dated', 2], ['none', 2]]);
  });

  it('never allocates expired stock, even when that would cover the quantity', () => {
    const line = priceCart([{ productId: 'prd-001', quantity: 31 }], data.products, exampleBatches, now).lines[0]!;
    expect(line.issue?.code).toBe('insufficient');
    expect(line.allocations).toEqual([]);
  });
});

describe('12–15. payment', () => {
  it('works out change on a cash sale', () => {
    expect(checkPayment(72.5, cash('100'))).toMatchObject({ valid: true, amountReceived: 100, change: 27.5 });
    expect(checkPayment(18.5, cash('18.50'))).toMatchObject({ valid: true, change: 0 });
    expect(checkPayment(0.3, cash('0.5')).change).toBe(0.2); // no floating-point drift
  });

  it('refuses too little cash and badly formed amounts', () => {
    expect(checkPayment(72.5, cash('70')).errors.amountReceived).toMatch(/GH₵2.50 short/);
    expect(checkPayment(72.5, cash('')).valid).toBe(false);
    expect(checkPayment(72.5, cash('abc')).valid).toBe(false);
    expect(checkPayment(72.5, cash('-100')).valid).toBe(false);
    expect(checkPayment(72.5, cash('100.555')).valid).toBe(false);
  });

  it('offers exactly two payment methods: Cash and Mobile Money', () => {
    expect(PAYMENT_METHODS).toEqual(['Cash', 'Mobile Money']);
  });

  it('records Mobile Money at the exact amount, only after the owner confirms receipt', () => {
    const unconfirmed = checkPayment(72.5, { method: 'Mobile Money', amountReceived: '', confirmed: false, reference: '' });
    expect(unconfirmed.valid).toBe(false);
    expect(unconfirmed.errors.confirmed).toMatch(/Mobile Money payment has been received/);
    expect(checkPayment(72.5, { method: 'Mobile Money', amountReceived: '', confirmed: true, reference: 'MP123' })).toMatchObject({ valid: true, amountReceived: 72.5, change: 0 });
    // Typing an amount does not stand in for the confirmation.
    expect(checkPayment(72.5, { method: 'Mobile Money', amountReceived: '72.50', confirmed: false, reference: '' }).valid).toBe(false);
  });

  it('refuses Card, Other and unknown methods even when forced past the types', () => {
    for (const method of ['Card', 'Other', 'Bank transfer', ''] as unknown as PaymentMethod[]) {
      const check = checkPayment(10, { method, amountReceived: '10', confirmed: true, reference: '' });
      expect(check.valid).toBe(false);
      expect(check.errors.method).toBe('Only Cash and Mobile Money payments are accepted.');
    }
  });

  it('suggests the exact amount and the next round notes', () => {
    expect(suggestedCashAmounts(72.5)).toEqual([72.5, 75, 80, 100]);
    expect(suggestedCashAmounts(20)).toEqual([20, 50, 100, 200]);
  });
});

describe('16–19. completing a sale', () => {
  const cart: CartLine[] = [{ productId: 'prd-001', quantity: 12 }, { productId: 'prd-019', quantity: 2 }];

  it('records the sale with lines, batches, payment and a new receipt number', () => {
    const { sale } = applySale(state, cart, cash('300'), meta('sale-a'), now);
    expect(sale.receiptNumber).toBe('DS-026028');
    expect(sale).toMatchObject({ id: 'sale-a', subtotal: 239, discount: 0, totalAmount: 239, paymentMethod: 'Cash', amountReceived: 300, changeGiven: 61, status: 'Completed', soldAt: now.toISOString() });
    expect(sale.lines[0]).toMatchObject({ productName: 'Paracetamol 500mg Tablets', sku: 'PCM-500-T', quantity: 12, unitPrice: 18.5, lineTotal: 222 });
    expect(sale.lines[0]!.allocations.map((item) => [item.batchNumber, item.quantity])).toEqual([['PCM-24A08', 8], ['PCM-24C15', 4]]);
    // Cost of goods uses each batch's own cost: 8 × 10.80 + 4 × 11.25 = 131.40, or 10.95 a box.
    expect(sale.lines[0]!.unitCost).toBe(10.95);
  });

  it('reduces the right batches and the product total, and leaves other stock alone', () => {
    const result = applySale(state, cart, cash('300'), meta(), now);
    const after = (batchNumber: string) => result.batches.find((item) => item.batchNumber === batchNumber)!.quantity;
    expect(after('PCM-24A08')).toBe(0);
    expect(after('PCM-24C15')).toBe(6);
    expect(after('ORS-24B14')).toBe(38); // earliest ORS batch
    expect(after('ORS-24E01')).toBe(24);
    expect(summarizeStock(product('prd-001'), result.batches, now).available).toBe(6);
    expect(result.batches.filter((item) => item.productId === 'prd-005')).toEqual(data.batches.filter((item) => item.productId === 'prd-005'));
    expect(result.batches.every((item) => item.quantity >= 0)).toBe(true);
    // The input is never modified.
    expect(batch('PCM-24A08').quantity).toBe(8);
  });

  it('writes one Sale movement per batch, with running product totals that reconcile', () => {
    const result = applySale(state, cart, cash('300'), meta(), now);
    expect(result.movements.map((item) => [item.type, item.quantityOut, item.previousStock, item.newStock, item.reference])).toEqual([
      ['sold', 8, 18, 10, 'DS-026028'],
      ['sold', 4, 10, 6, 'DS-026028'],
      ['sold', 2, 64, 62, 'DS-026028'],
    ]);
    const emptied = result.batches.find((item) => item.batchNumber === 'PCM-24A08')!;
    const history = batchHistory(emptied, [...data.movements, ...result.movements]);
    expect(history.reconciles).toBe(true);
    expect(history.entries.at(-1)).toMatchObject({ change: -8, balance: 0 });
  });

  it('refuses a duplicate completion of the same checkout', () => {
    const first = applySale(state, cart, cash('300'), meta('sale-dup'), now);
    const after = { products: data.products, batches: first.batches, sales: [...sales, first.sale] };
    expect(() => applySale(after, cart, cash('300'), meta('sale-dup'), now)).toThrow(/already been completed/);
  });

  it('changes nothing when any line or the payment is invalid', () => {
    const before = JSON.stringify(data.batches);
    const tooMany = [{ productId: 'prd-001', quantity: 2 }, { productId: 'prd-009', quantity: 28 }];
    expect(() => applySale(state, tooMany, cash('5000'), meta(), now)).toThrow(SaleError);
    expect(() => applySale(state, [{ productId: 'prd-011', quantity: 1 }], cash('50'), meta(), now)).toThrow(/inactive/);
    expect(() => applySale(state, cart, cash('100'), meta(), now)).toThrow(/short/);
    expect(() => applySale(state, [], cash('0'), meta(), now)).toThrow(/empty/);
    expect(JSON.stringify(data.batches)).toBe(before);
  });

  it('continues the receipt sequence', () => {
    expect(nextReceiptNumber(['DS-026000', 'DS-026027', 'GRN-0009'])).toBe('DS-026028');
    expect(nextReceiptNumber([])).toBe('DS-000001');
  });
});

describe('20. shared sales data', () => {
  it('adds a completed sale to today’s dashboard figures', () => {
    const later = new Date(now.getTime() + 60_000);
    const today = resolveDateRange('today', later);
    const before = calculateDashboardKpis(sales, today);
    const { sale } = applySale(state, [{ productId: 'prd-004', quantity: 2 }], { method: 'Mobile Money', amountReceived: '', confirmed: true, reference: 'MP-1' }, meta(), now);
    const after = calculateDashboardKpis([...sales, sale], today);
    expect(after.transactions).toBe(before.transactions + 1);
    expect(after.revenue).toBeCloseTo(before.revenue + 84, 2);
    expect(after.costOfGoodsSold).toBeCloseTo(before.costOfGoodsSold + 2 * 26, 2); // the earlier Amoxicillin batch cost GH₵26
    expect(sale.paymentReference).toBe('MP-1');
  });
});

describe('payment scope: Cash and Mobile Money only', () => {
  it('refuses to complete a sale paid by Card or Other, and changes nothing', () => {
    const before = JSON.stringify(data.batches);
    for (const method of ['Card', 'Other'] as unknown as PaymentMethod[]) {
      expect(() => applySale(state, [{ productId: 'prd-001', quantity: 1 }], { method, amountReceived: '20', confirmed: true, reference: '' }, meta(), now))
        .toThrow(/Only Cash and Mobile Money/);
    }
    expect(JSON.stringify(data.batches)).toBe(before);
  });

  it('refuses an unconfirmed Mobile Money sale, then records it once confirmed', () => {
    const cart = [{ productId: 'prd-019', quantity: 2 }];
    expect(() => applySale(state, cart, { method: 'Mobile Money', amountReceived: '', confirmed: false, reference: '' }, meta(), now)).toThrow(/Confirm that the Mobile Money payment/);
    const { sale } = applySale(state, cart, { method: 'Mobile Money', amountReceived: '', confirmed: true, reference: ' MP240001 ' }, meta(), now);
    expect(sale).toMatchObject({ paymentMethod: 'Mobile Money', amountReceived: 17, changeGiven: 0, paymentReference: 'MP240001', paymentNote: null });
  });

  it('never stores a reference or note on a cash sale', () => {
    const { sale } = applySale(state, [{ productId: 'prd-019', quantity: 1 }], { method: 'Cash', amountReceived: '10', confirmed: false, reference: 'stray' }, meta(), now);
    expect(sale).toMatchObject({ paymentMethod: 'Cash', amountReceived: 10, changeGiven: 1.5, paymentReference: null, paymentNote: null });
  });

  it('generates demonstration sales with accepted methods only', () => {
    expect(new Set(sales.map((sale) => sale.paymentMethod))).toEqual(new Set(['Cash', 'Mobile Money']));
  });
});

describe('batch selling prices (Task 18)', () => {
  it('prices each FEFO batch at its own price when it has one, matching the service', async () => {
    const { priceCart: price } = await import('../../../inventory/sales.js');
    const now = new Date('2026-11-18T12:00:00');
    const product = { id: 'p1', name: 'Amoxicillin', sku: 'AMX', status: 'active', sellingPrice: 9.5, unit: 'Pack', reorderLevel: 1 } as Parameters<typeof price>[1][number];
    const base = { productId: 'p1', manufactureDate: null, unitCost: 4, receivedAt: '2026-11-01T09:00:00.000Z', receiptId: 'GRN-0001', status: 'active' as const };
    const batches = [
      { ...base, id: 'soon', batchNumber: 'SOON', quantity: 3, expiryDate: '2026-12-01', sellingPrice: 8 },
      { ...base, id: 'late', batchNumber: 'LATE', quantity: 10, expiryDate: '2027-12-01', sellingPrice: null },
    ];
    const cart = price([{ productId: 'p1', quantity: 5 }], [product], batches, now);
    expect(cart.total).toBe(43); // 3 × 8.00 + 2 × 9.50
    expect(cart.lines[0]).toMatchObject({ lineTotal: 43, unitPrice: 8.6 });
    expect(price([{ productId: 'p1', quantity: 2 }], [product], batches, now).total).toBe(16);
  });
});
