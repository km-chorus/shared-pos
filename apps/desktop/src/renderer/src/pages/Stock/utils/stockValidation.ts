import { formatCalendarDate, formatGhc } from '../../../lib/format.js';
import { calendarDaysRemaining, expiryWindows } from '../../../lib/stockRules.js';
import { allowedDirections, findMatchingBatch, onHandFor, type AdjustmentInput, type ReceiptInput } from '../../../inventory/stock.js';
import type { AdjustmentDirection, AdjustmentType, Product, ProductBatch } from '../../../inventory/types.js';

/**
 * Validation for receiving and adjusting stock. Pure functions: the forms show their messages,
 * and the same rules run before anything is written, so the UI and the ledger cannot disagree.
 */

export interface ValidationContext {
  products: Product[];
  batches: ProductBatch[];
  /** Today as YYYY-MM-DD in local time. */
  today: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY = /^\d+(\.\d{1,2})?$/;
const WHOLE = /^\d+$/;
const MAX_QUANTITY = 100_000;

export function isValidDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year!, month! - 1, day!);
  return date.getFullYear() === year && date.getMonth() === month! - 1 && date.getDate() === day;
}

function parseQuantity(raw: string): { value: number | null; error: string | null } {
  const text = raw.trim();
  if (text === '') return { value: null, error: 'Enter a quantity.' };
  if (text.startsWith('-')) return { value: null, error: 'Quantities can’t be negative.' };
  if (!WHOLE.test(text)) return { value: null, error: 'Enter a whole number.' };
  const value = Number(text);
  if (value === 0) return { value: null, error: 'Must be at least 1.' };
  if (value > MAX_QUANTITY) return { value: null, error: `Must be ${MAX_QUANTITY.toLocaleString('en-GH')} or less.` };
  return { value, error: null };
}

// ---------------------------------------------------------------- Receiving

export interface ReceiptLineDraft {
  key: string;
  productId: string;
  quantity: string;
  unitCost: string;
  batchNumber: string;
  manufactureDate: string;
  expiryDate: string;
}

export interface ReceiptDraft {
  receivedDate: string;
  supplierName: string;
  purchaseReference: string;
  notes: string;
  lines: ReceiptLineDraft[];
}

export type LineField = 'productId' | 'quantity' | 'unitCost' | 'batchNumber' | 'manufactureDate' | 'expiryDate';
export type HeaderField = 'receivedDate' | 'supplierName' | 'purchaseReference' | 'notes';
export type LineMessages = Partial<Record<LineField, string>>;

export interface ReceiptValidation {
  header: Partial<Record<HeaderField, string>>;
  lines: Record<string, LineMessages>;
  /** Do not block saving; shown on review. */
  warnings: Record<string, LineMessages>;
  /** A problem with the receipt as a whole, such as having no lines. */
  form: string | null;
}

export function emptyReceiptLine(key: string, product?: Product): ReceiptLineDraft {
  return {
    key,
    productId: product?.id ?? '',
    quantity: '',
    unitCost: product ? product.purchaseCost.toFixed(2) : '',
    batchNumber: '',
    manufactureDate: '',
    expiryDate: '',
  };
}

export function validateReceipt(draft: ReceiptDraft, context: ValidationContext): ReceiptValidation {
  const result: ReceiptValidation = { header: {}, lines: {}, warnings: {}, form: null };
  const products = new Map(context.products.map((product) => [product.id, product]));

  if (!draft.receivedDate) result.header.receivedDate = 'Enter the date the stock arrived.';
  else if (!isValidDate(draft.receivedDate)) result.header.receivedDate = 'Enter a valid date.';
  else if (draft.receivedDate > context.today) result.header.receivedDate = 'Can’t be in the future.';
  if (draft.supplierName.length > 120) result.header.supplierName = 'Keep it under 120 characters.';
  if (draft.purchaseReference.length > 60) result.header.purchaseReference = 'Keep it under 60 characters.';
  if (draft.notes.length > 500) result.header.notes = 'Keep notes under 500 characters.';

  if (draft.lines.length === 0) result.form = 'Add at least one product.';

  const seen = new Set<string>();
  for (const line of draft.lines) {
    const errors: LineMessages = {};
    const warnings: LineMessages = {};
    const product = products.get(line.productId);

    if (!line.productId) errors.productId = 'Choose a product.';
    else if (!product) errors.productId = 'This product no longer exists.';
    else if (product.status === 'inactive') errors.productId = 'This product is inactive. Activate it before receiving stock.';

    const quantity = parseQuantity(line.quantity);
    if (quantity.error) errors.quantity = quantity.error;

    const cost = line.unitCost.trim().replace(/,/g, '');
    if (cost === '') errors.unitCost = 'Enter the cost per unit.';
    else if (cost.startsWith('-')) errors.unitCost = 'Can’t be negative.';
    else if (!MONEY.test(cost)) errors.unitCost = 'Enter an amount, for example 12.50.';
    else if (product && Number(cost) > product.sellingPrice) warnings.unitCost = `Above the selling price of ${formatGhc(product.sellingPrice)}.`;

    const batchNumber = line.batchNumber.trim();
    if (product?.trackBatches) {
      if (!batchNumber) errors.batchNumber = 'Enter the batch number printed on the pack.';
      else if (!/^[A-Za-z0-9][A-Za-z0-9\-/.]{0,29}$/.test(batchNumber)) errors.batchNumber = 'Use letters, numbers, dashes or slashes (30 at most).';
    }

    if (line.manufactureDate) {
      if (!isValidDate(line.manufactureDate)) errors.manufactureDate = 'Enter a valid date.';
      else if (line.manufactureDate > context.today) errors.manufactureDate = 'Can’t be in the future.';
      else if (isValidDate(draft.receivedDate) && line.manufactureDate > draft.receivedDate) errors.manufactureDate = 'Must be on or before the date received.';
    }

    if (product?.trackExpiry) {
      if (!line.expiryDate) errors.expiryDate = 'Enter the expiry date.';
      else if (!isValidDate(line.expiryDate)) errors.expiryDate = 'Enter a valid date.';
      else if (line.manufactureDate && isValidDate(line.manufactureDate) && line.expiryDate <= line.manufactureDate) errors.expiryDate = 'Must be after the manufacturing date.';
      else if (line.expiryDate <= context.today) errors.expiryDate = 'Expires today or earlier. Expired stock can’t be received for sale.';
      else {
        const days = calendarDaysRemaining(line.expiryDate, new Date(`${context.today}T12:00:00`));
        if (days <= expiryWindows().first) warnings.expiryDate = `Short expiry: ${days} ${days === 1 ? 'day' : 'days'} left.`;
      }
    }

    if (product && !errors.batchNumber && !errors.expiryDate) {
      const key = `${product.id}|${product.trackBatches ? batchNumber.toUpperCase() : ''}`;
      if (seen.has(key)) {
        if (product.trackBatches) errors.batchNumber = 'This batch is already on this receipt.';
        else errors.productId = 'This product is already on this receipt.';
      }
      seen.add(key);

      if (product.trackBatches && batchNumber) {
        const sameNumber = context.batches.find((batch) => batch.productId === product.id && batch.batchNumber?.toUpperCase() === batchNumber.toUpperCase());
        if (sameNumber && sameNumber.expiryDate !== (line.expiryDate || null)) {
          errors.batchNumber = `Batch ${sameNumber.batchNumber} is already recorded with expiry ${sameNumber.expiryDate ? formatCalendarDate(sameNumber.expiryDate) : 'not set'}.`;
        } else if (sameNumber) {
          warnings.batchNumber = `Adds to existing batch ${sameNumber.batchNumber} (${sameNumber.quantity} in stock).`;
        }
      }
    }

    if (Object.keys(errors).length > 0) result.lines[line.key] = errors;
    if (Object.keys(warnings).length > 0) result.warnings[line.key] = warnings;
  }
  return result;
}

export function receiptHasErrors(validation: ReceiptValidation): boolean {
  return validation.form !== null || Object.keys(validation.header).length > 0 || Object.keys(validation.lines).length > 0;
}

const text = (value: string) => (value.trim() === '' ? null : value.trim());

/** Converts a validated draft into the input the inventory store applies. Batch numbers keep the stored spelling when merging. */
export function toReceiptInput(draft: ReceiptDraft, context: ValidationContext): ReceiptInput {
  const products = new Map(context.products.map((product) => [product.id, product]));
  return {
    receivedDate: draft.receivedDate,
    supplierName: text(draft.supplierName),
    purchaseReference: text(draft.purchaseReference),
    notes: text(draft.notes),
    lines: draft.lines.map((line) => {
      const product = products.get(line.productId)!;
      const typed = product.trackBatches ? line.batchNumber.trim() : null;
      const existing = typed ? context.batches.find((batch) => batch.productId === product.id && batch.batchNumber?.toUpperCase() === typed.toUpperCase()) : undefined;
      return {
        productId: line.productId,
        quantity: Number(line.quantity.trim()),
        unitCost: Number(line.unitCost.trim().replace(/,/g, '')),
        batchNumber: typed === null ? null : existing?.batchNumber ?? typed.toUpperCase(),
        manufactureDate: line.manufactureDate || null,
        expiryDate: product.trackExpiry ? line.expiryDate : null,
      };
    }),
  };
}

/** Before and after on-hand quantities per product for the review step, taking every line into account. */
export function receiptPreview(input: ReceiptInput, batches: ProductBatch[]): Array<{ before: number; after: number; mergesInto: ProductBatch | undefined }> {
  const running = new Map<string, number>();
  return input.lines.map((line) => {
    const before = running.get(line.productId) ?? onHandFor(line.productId, batches);
    const after = before + line.quantity;
    running.set(line.productId, after);
    return { before, after, mergesInto: findMatchingBatch(line, batches) };
  });
}

// ---------------------------------------------------------------- Adjustments

export interface AdjustmentDraft {
  productId: string;
  /** '' means the product's untracked stock record. */
  batchId: string;
  type: AdjustmentType | '';
  direction: AdjustmentDirection;
  quantity: string;
  reason: string;
  date: string;
}

export type AdjustmentField = keyof AdjustmentDraft;

export interface AdjustmentPreview {
  batchBefore: number;
  batchAfter: number;
  productBefore: number;
  productAfter: number;
}

export interface AdjustmentValidation {
  errors: Partial<Record<AdjustmentField, string>>;
  warnings: Partial<Record<AdjustmentField, string>>;
  /** Null until product, batch and quantity are valid. */
  preview: AdjustmentPreview | null;
}

/** The stock records an adjustment can target: each batch with a number, or the single untracked record. */
export function adjustableBatches(productId: string, batches: ProductBatch[], direction: AdjustmentDirection): ProductBatch[] {
  return batches
    .filter((batch) => batch.productId === productId && (direction === 'increase' || batch.quantity > 0))
    .sort((left, right) => (left.expiryDate ?? '9999').localeCompare(right.expiryDate ?? '9999'));
}

export function validateAdjustment(draft: AdjustmentDraft, context: ValidationContext): AdjustmentValidation {
  const errors: AdjustmentValidation['errors'] = {};
  const warnings: AdjustmentValidation['warnings'] = {};
  const product = context.products.find((item) => item.id === draft.productId);

  if (!draft.productId) errors.productId = 'Choose a product.';
  else if (!product) errors.productId = 'This product no longer exists.';

  let batch: ProductBatch | undefined;
  if (product) {
    if (product.trackBatches) {
      if (!draft.batchId) errors.batchId = 'Choose the batch to adjust.';
      else {
        batch = context.batches.find((item) => item.id === draft.batchId && item.productId === product.id);
        if (!batch) errors.batchId = 'Choose a batch of this product.';
      }
    } else {
      batch = context.batches.find((item) => item.productId === product.id && item.batchNumber === null);
      if (!batch && draft.direction === 'decrease') errors.productId = 'This product has no stock to reduce.';
    }
  }

  if (!draft.type) errors.type = 'Choose the type of adjustment.';
  else if (!allowedDirections(draft.type).includes(draft.direction)) errors.direction = 'This type of adjustment can only reduce stock.';

  const quantity = parseQuantity(draft.quantity);
  if (quantity.error) errors.quantity = quantity.error;
  else if (draft.direction === 'decrease' && batch && quantity.value! > batch.quantity) {
    errors.quantity = `Only ${batch.quantity} in ${batch.batchNumber ? `batch ${batch.batchNumber}` : 'stock'}. Stock can’t go below zero.`;
  }

  const reason = draft.reason.trim();
  if (!reason) errors.reason = 'Give a reason for this adjustment.';
  else if (reason.length < 3) errors.reason = 'Describe the reason in a few words.';
  else if (reason.length > 300) errors.reason = 'Keep it under 300 characters.';

  if (!draft.date) errors.date = 'Enter the date.';
  else if (!isValidDate(draft.date)) errors.date = 'Enter a valid date.';
  else if (draft.date > context.today) errors.date = 'Can’t be in the future.';

  if (draft.type === 'expired' && batch?.expiryDate && batch.expiryDate >= context.today) {
    warnings.type = `Batch ${batch.batchNumber} expires ${formatCalendarDate(batch.expiryDate)}; it has not expired yet.`;
  }

  let preview: AdjustmentPreview | null = null;
  if (product && quantity.value !== null && !errors.batchId && !errors.productId) {
    const signed = draft.direction === 'increase' ? quantity.value : -quantity.value;
    const batchBefore = batch?.quantity ?? 0;
    const productBefore = onHandFor(product.id, context.batches);
    preview = { batchBefore, batchAfter: batchBefore + signed, productBefore, productAfter: productBefore + signed };
  }

  return { errors, warnings, preview };
}

export function toAdjustmentInput(draft: AdjustmentDraft, context: ValidationContext): AdjustmentInput {
  const product = context.products.find((item) => item.id === draft.productId)!;
  return {
    productId: draft.productId,
    batchId: product.trackBatches ? draft.batchId : context.batches.find((item) => item.productId === product.id && item.batchNumber === null)?.id ?? null,
    type: draft.type as AdjustmentType,
    direction: draft.direction,
    quantity: Number(draft.quantity.trim()),
    reason: draft.reason.trim(),
    date: draft.date,
  };
}
