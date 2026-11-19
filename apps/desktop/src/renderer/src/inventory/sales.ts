import { fefoOrder, planFefoDeduction, type FefoAllocation } from './batches.js';
import { formatQuantity, onHandFor, type LedgerMeta } from './stock.js';
import { packagingLabel } from './packaging.js';
import { isPaymentMethod, type PaymentMethod, type Product, type ProductBatch, type SaleLine, type SaleRecord, type StockMovement } from './types.js';
import { formatGhc } from '../lib/format.js';

/**
 * Point of sale rules: the cart, FEFO pricing, payment and completing a sale.
 * Money is worked in whole pesewas so totals and change never pick up floating-point error.
 */

export const toPesewas = (cedis: number) => Math.round(cedis * 100);
export const fromPesewas = (pesewas: number) => pesewas / 100;

/* ---------- Cart ---------- */

export interface CartLine {
  productId: string;
  quantity: number;
}

export type SaleIssueCode = 'not-found' | 'inactive' | 'out-of-stock' | 'insufficient' | 'invalid-quantity';

export interface SaleIssue {
  code: SaleIssueCode;
  message: string;
}

/** Units of a product that can be sold now: in-date batches with stock. Expired stock never counts. */
export function sellableQuantity(productId: string, batches: ProductBatch[], now: Date): number {
  return fefoOrder(productId, batches, now).reduce((total, batch) => total + batch.quantity, 0);
}

/**
 * Whether a product may be in the cart at `quantity` units in total. Returns the first problem found,
 * in the order the cashier needs to hear it, or null when the quantity can be sold.
 */
export function checkSaleQuantity(product: Product | undefined, quantity: number, batches: ProductBatch[], now: Date): SaleIssue | null {
  if (!product) return { code: 'not-found', message: 'This product is not in the catalogue.' };
  if (product.status !== 'active') return { code: 'inactive', message: `${product.name} is inactive and cannot be sold.` };
  if (!Number.isInteger(quantity) || quantity <= 0) return { code: 'invalid-quantity', message: 'Quantity must be a whole number of at least 1.' };
  const available = sellableQuantity(product.id, batches, now);
  if (available === 0) {
    const expired = batches.some((batch) => batch.productId === product.id && batch.quantity > 0);
    return {
      code: 'out-of-stock',
      message: expired
        ? `${product.name} is out of stock. The only stock left has expired and cannot be sold.`
        : `${product.name} is out of stock.`,
    };
  }
  if (quantity > available) {
    return { code: 'insufficient', message: `Only ${formatQuantity(available, product.unit)} of ${product.name} available to sell.` };
  }
  return null;
}

/** Adds units to the cart, increasing the line if the product is already there. Validate first with checkSaleQuantity. */
export function addToCart(lines: CartLine[], productId: string, quantity = 1): CartLine[] {
  return lines.some((line) => line.productId === productId)
    ? lines.map((line) => (line.productId === productId ? { ...line, quantity: line.quantity + quantity } : line))
    : [...lines, { productId, quantity }];
}

export function setCartQuantity(lines: CartLine[], productId: string, quantity: number): CartLine[] {
  return lines.map((line) => (line.productId === productId ? { ...line, quantity } : line));
}

export function removeFromCart(lines: CartLine[], productId: string): CartLine[] {
  return lines.filter((line) => line.productId !== productId);
}

export function quantityInCart(lines: CartLine[], productId: string): number {
  return lines.find((line) => line.productId === productId)?.quantity ?? 0;
}

/** A cart line with its price, FEFO batches and any reason it cannot be sold as it stands. */
export interface PricedLine {
  productId: string;
  product: Product | undefined;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  allocations: FefoAllocation[];
  available: number;
  issue: SaleIssue | null;
}

export interface PricedCart {
  lines: PricedLine[];
  itemCount: number;
  subtotal: number;
  discount: number;
  total: number;
  /** Every line problem, in cart order; checkout is blocked while there are any. */
  issues: string[];
  canCheckout: boolean;
}

/** Re-runs every rule against current stock, so a cart that was valid can become blocked if stock changes. */
export function priceCart(lines: CartLine[], products: Product[], batches: ProductBatch[], now: Date): PricedCart {
  const productById = new Map(products.map((product) => [product.id, product]));
  const batchById = new Map(batches.map((batch) => [batch.id, batch]));
  const priced = lines.map((line): PricedLine => {
    const product = productById.get(line.productId);
    const issue = checkSaleQuantity(product, line.quantity, batches, now);
    const allocations = product && !issue ? planFefoDeduction(product.id, line.quantity, batches, now).allocations : [];
    // Same rule as the service: each batch sells at its own price when it has one, otherwise the product's.
    const productPrice = toPesewas(product?.sellingPrice ?? 0);
    const linePesewas = allocations.length > 0
      ? allocations.reduce((sum, allocation) => {
        const batchPrice = batchById.get(allocation.batchId)?.sellingPrice;
        return sum + (batchPrice != null ? toPesewas(batchPrice) : productPrice) * allocation.quantity;
      }, 0)
      : productPrice * line.quantity;
    // Shown per unit; a line drawing on batches with different prices shows the average (the receipt itemises them).
    const unitPrice = line.quantity > 0 ? fromPesewas(Math.round(linePesewas / line.quantity)) : fromPesewas(productPrice);
    return {
      productId: line.productId,
      product,
      quantity: line.quantity,
      unitPrice,
      lineTotal: fromPesewas(linePesewas),
      allocations,
      available: sellableQuantity(line.productId, batches, now),
      issue,
    };
  });
  const subtotalPesewas = priced.reduce((total, line) => total + toPesewas(line.lineTotal), 0);
  const discountPesewas = 0;
  const issues = priced.flatMap((line) => (line.issue ? [line.issue.message] : []));
  return {
    lines: priced,
    itemCount: priced.reduce((total, line) => total + line.quantity, 0),
    subtotal: fromPesewas(subtotalPesewas),
    discount: fromPesewas(discountPesewas),
    total: fromPesewas(subtotalPesewas - discountPesewas),
    issues,
    canCheckout: priced.length > 0 && issues.length === 0,
  };
}

/* ---------- Payment ---------- */

export interface PaymentInput {
  /** Cash or Mobile Money only. Anything else is refused by checkPayment, even if forced past the types. */
  method: PaymentMethod;
  /** Typed by the cashier for cash; ignored for Mobile Money, which is recorded at the exact amount. */
  amountReceived: string;
  /** The owner's confirmation that the Mobile Money payment has actually arrived. Never assumed. */
  confirmed: boolean;
  /** Optional Mobile Money transaction ID. */
  reference: string;
}

export type PaymentField = 'method' | 'amountReceived' | 'confirmed';

export interface PaymentCheck {
  errors: Partial<Record<PaymentField, string>>;
  amountReceived: number;
  change: number;
  valid: boolean;
}

const MONEY = /^\d+(\.\d{1,2})?$/;

export function checkPayment(total: number, input: PaymentInput): PaymentCheck {
  const errors: PaymentCheck['errors'] = {};
  let receivedPesewas = toPesewas(total);

  if (!isPaymentMethod(input.method)) {
    // Card, Other or anything unexpected: never accepted for a new sale.
    errors.method = 'Only Cash and Mobile Money payments are accepted.';
    receivedPesewas = 0;
  } else if (input.method === 'Cash') {
    const text = input.amountReceived.trim().replace(/,/g, '');
    if (!text) {
      errors.amountReceived = 'Enter the cash received.';
      receivedPesewas = 0;
    } else if (!MONEY.test(text)) {
      errors.amountReceived = 'Enter an amount in cedis, for example 50 or 50.00.';
      receivedPesewas = 0;
    } else {
      receivedPesewas = toPesewas(Number(text));
      if (receivedPesewas < toPesewas(total)) {
        errors.amountReceived = `Cash received is ${formatGhc(fromPesewas(toPesewas(total) - receivedPesewas))} short of the amount payable.`;
      }
    }
  } else if (input.confirmed !== true) {
    // Mobile Money: the owner must confirm the money arrived; the app cannot check.
    errors.confirmed = 'Confirm that the Mobile Money payment has been received before completing the sale.';
  }

  const change = Math.max(receivedPesewas - toPesewas(total), 0);
  return { errors, amountReceived: fromPesewas(receivedPesewas), change: fromPesewas(change), valid: Object.keys(errors).length === 0 };
}

/** Quick cash amounts: the exact total, then the next round sums a customer is likely to hand over. */
export function suggestedCashAmounts(total: number): number[] {
  const steps = [5, 10, 20, 50, 100, 200];
  const amounts = new Set<number>([total]);
  for (const step of steps) {
    const rounded = Math.ceil(total / step) * step;
    if (rounded > total) amounts.add(rounded);
    if (amounts.size >= 4) break;
  }
  return [...amounts];
}

/* ---------- Completing a sale ---------- */

export class SaleError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join(' '));
    this.name = 'SaleError';
  }
}

export interface SaleMeta extends LedgerMeta {
  /** Chosen once per checkout; a second attempt with the same id is refused, so a sale can never be recorded twice. */
  saleId: string;
  receiptNumber: string;
}

/**
 * Completes a sale as one unit of work. Everything is validated first (products, stock, FEFO batches,
 * payment); only then are new batch quantities, movements and the sale record built. Nothing is
 * changed in place, so a failure leaves inventory exactly as it was. The backend must do the same
 * inside one database transaction.
 */
export function applySale(
  state: { products: Product[]; batches: ProductBatch[]; sales: SaleRecord[] },
  cart: CartLine[],
  payment: PaymentInput,
  meta: SaleMeta,
  now: Date,
): { batches: ProductBatch[]; movements: StockMovement[]; sale: SaleRecord } {
  if (state.sales.some((sale) => sale.id === meta.saleId)) throw new SaleError(['This sale has already been completed.']);
  if (cart.length === 0) throw new SaleError(['The cart is empty.']);

  const priced = priceCart(cart, state.products, state.batches, now);
  if (!priced.canCheckout) throw new SaleError(priced.issues);
  const paid = checkPayment(priced.total, payment);
  if (!paid.valid) throw new SaleError(Object.values(paid.errors));

  const batchById = new Map(state.batches.map((batch) => [batch.id, { ...batch }]));
  const movements: StockMovement[] = [];
  const lines: SaleLine[] = priced.lines.map((line) => {
    const product = line.product!;
    let costPesewas = 0;
    const allocations = line.allocations.map((allocation) => {
      const batch = batchById.get(allocation.batchId);
      // Defensive: planFefoDeduction never over-allocates, but a batch must never go below zero.
      if (!batch || batch.quantity < allocation.quantity) throw new SaleError([`Batch ${allocation.batchNumber ?? ''} no longer has enough stock.`]);
      const before = onHandFor(product.id, [...batchById.values()]);
      batch.quantity -= allocation.quantity;
      costPesewas += toPesewas(batch.unitCost) * allocation.quantity;
      movements.push({
        id: meta.newId('mov'),
        at: meta.at,
        productId: product.id,
        batchId: batch.id,
        type: 'sold',
        adjustmentType: null,
        quantityIn: 0,
        quantityOut: allocation.quantity,
        previousStock: before,
        newStock: before - allocation.quantity,
        reference: meta.receiptNumber,
        notes: `${payment.method} sale`,
        actor: meta.actor,
      });
      return { batchId: batch.id, batchNumber: batch.batchNumber, expiryDate: batch.expiryDate, quantity: allocation.quantity, unitCost: batch.unitCost };
    });
    return {
      productId: product.id,
      productName: product.name,
      sku: product.sku,
      packaging: packagingLabel(product),
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      unitCost: fromPesewas(Math.round(costPesewas / line.quantity)),
      lineTotal: line.lineTotal,
      allocations,
    };
  });

  const sale: SaleRecord = {
    id: meta.saleId,
    receiptNumber: meta.receiptNumber,
    soldAt: meta.at,
    lines,
    subtotal: priced.subtotal,
    discount: priced.discount,
    totalAmount: priced.total,
    paymentMethod: payment.method,
    amountReceived: paid.amountReceived,
    changeGiven: paid.change,
    paymentReference: payment.method === 'Mobile Money' ? payment.reference.trim() || null : null,
    paymentNote: null,
    cashier: meta.actor,
    status: 'Completed',
  };
  return { batches: state.batches.map((batch) => batchById.get(batch.id)!), movements, sale };
}

/** The next receipt number, continuing the DS-026000 sequence from the highest already used. */
export function nextReceiptNumber(existing: string[]): string {
  const highest = existing
    .filter((number) => number.startsWith('DS-'))
    .reduce((max, number) => Math.max(max, Number(number.slice(3)) || 0), 0);
  return `DS-${String(highest + 1).padStart(6, '0')}`;
}

/** Products matching a search by name, generic name, SKU or barcode. An empty search lists every active product. */
export function searchProducts(products: Product[], query: string): Product[] {
  const term = query.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!term) return products.filter((product) => product.status === 'active').sort((left, right) => left.name.localeCompare(right.name));
  const exact = (product: Product) => product.barcode === term || product.sku.toLowerCase() === term;
  return products
    .filter((product) => [product.name, product.genericName, product.sku, product.barcode].filter(Boolean).join(' ').toLowerCase().includes(term))
    // Exact code matches first, then active before inactive, then by name.
    .sort((left, right) => Number(exact(right)) - Number(exact(left))
      || Number(left.status !== 'active') - Number(right.status !== 'active')
      || left.name.localeCompare(right.name));
}

/** The product a scanned or typed code refers to: an exact barcode, or failing that an exact SKU. */
export function findByCode(products: Product[], code: string): Product | undefined {
  const value = code.trim();
  if (!value) return undefined;
  return products.find((product) => product.barcode === value)
    ?? products.find((product) => product.sku.toLowerCase() === value.toLowerCase());
}
