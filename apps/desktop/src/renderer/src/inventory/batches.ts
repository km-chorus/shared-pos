import { calendarDaysRemaining, expiryWindows } from '../lib/stockRules.js';
import type { Product, ProductBatch, StockMovement } from './types.js';

/**
 * Batch-level rules for the Batch and expiry module. Everything here reads the same batches and
 * stock ledger that Stock management writes, so receipts and adjustments show up at once.
 *
 * Expiry status, from the requirements:
 * - expired:        the expiry date is before today
 * - expiring-soon:  the expiry date is today or within the outer warning window (90 days by default, set in Settings)
 * - active:         the expiry date is beyond that window
 * - no-expiry:      no expiry date is recorded, or the product does not track expiry
 */
export type ExpiryStatus = 'active' | 'expiring-soon' | 'expired' | 'no-expiry';

export const EXPIRY_STATUS_LABELS: Record<ExpiryStatus, string> = {
  active: 'Active',
  'expiring-soon': 'Expiring soon',
  expired: 'Expired',
  'no-expiry': 'No expiry date',
};

export const EXPIRY_STATUSES: ExpiryStatus[] = ['active', 'expiring-soon', 'expired', 'no-expiry'];

export function expiryStatus(batch: Pick<ProductBatch, 'expiryDate'>, now: Date): ExpiryStatus {
  if (!batch.expiryDate) return 'no-expiry';
  const days = calendarDaysRemaining(batch.expiryDate, now);
  if (days < 0) return 'expired';
  if (days <= expiryWindows().third) return 'expiring-soon';
  return 'active';
}

/** Days until expiry (negative once expired); null when the batch has no expiry date. */
export function daysToExpiry(batch: Pick<ProductBatch, 'expiryDate'>, now: Date): number | null {
  return batch.expiryDate ? calendarDaysRemaining(batch.expiryDate, now) : null;
}

/** Why a batch cannot be sold, or null when it can. An empty batch is history, not stock. */
export type UnavailableReason = 'empty' | 'expired' | 'quarantined' | 'recalled';

export function unavailableReason(batch: ProductBatch, now: Date): UnavailableReason | null {
  if (batch.status === 'recalled' || batch.status === 'quarantined') return batch.status;
  if (batch.quantity <= 0) return 'empty';
  if (expiryStatus(batch, now) === 'expired') return 'expired';
  return null;
}

/** A batch can be sold only while it holds stock and has not expired. */
export function isAvailableForSale(batch: ProductBatch, now: Date): boolean {
  return unavailableReason(batch, now) === null;
}

/* ---------- FEFO (first expired, first out) ---------- */

/**
 * The order a product's stock should leave the shelf: sellable batches only, earliest expiry first.
 * Batches without an expiry date go last; ties fall back to the oldest delivery.
 */
export function fefoOrder(productId: string, batches: ProductBatch[], now: Date): ProductBatch[] {
  return batches
    .filter((batch) => batch.productId === productId && isAvailableForSale(batch, now))
    .sort((left, right) => (left.expiryDate ?? '9999-12-31').localeCompare(right.expiryDate ?? '9999-12-31')
      || left.receivedAt.localeCompare(right.receivedAt));
}

export interface FefoAllocation {
  batchId: string;
  batchNumber: string | null;
  expiryDate: string | null;
  quantity: number;
}

export interface FefoPlan {
  allocations: FefoAllocation[];
  /** Units requested that sellable stock cannot cover; 0 when the request can be met in full. */
  shortfall: number;
}

/**
 * Which batches a deduction of `quantity` units should come from under FEFO. It only plans:
 * nothing is changed. A future checkout applies each allocation as a batch-level movement,
 * so expired and empty batches are never sold from and no batch can go below zero.
 */
export function planFefoDeduction(productId: string, quantity: number, batches: ProductBatch[], now: Date): FefoPlan {
  if (!Number.isInteger(quantity) || quantity <= 0) throw new Error('Quantities to deduct must be whole numbers above zero.');
  let remaining = quantity;
  const allocations: FefoAllocation[] = [];
  for (const batch of fefoOrder(productId, batches, now)) {
    if (remaining === 0) break;
    const take = Math.min(batch.quantity, remaining);
    allocations.push({ batchId: batch.id, batchNumber: batch.batchNumber, expiryDate: batch.expiryDate, quantity: take });
    remaining -= take;
  }
  return { allocations, shortfall: remaining };
}

/* ---------- Batch history ---------- */

export interface BatchHistoryEntry {
  movement: StockMovement;
  /** Signed change to this batch: positive in, negative out. */
  change: number;
  /** This batch's quantity after the movement. */
  balance: number;
}

export interface BatchHistory {
  entries: BatchHistoryEntry[];
  /** Quantity on the first receipt that created the batch. */
  initialQuantity: number;
  /** Everything received into the batch, including later receipts of the same batch number. */
  totalReceived: number;
  totalAddedByAdjustment: number;
  totalRemoved: number;
  /** Balance the ledger arrives at; equals the batch quantity when the ledger reconciles. */
  ledgerBalance: number;
  reconciles: boolean;
}

/** The batch's ledger, oldest first, with a running batch balance (movement totals are product-wide). */
export function batchHistory(batch: ProductBatch, movements: StockMovement[]): BatchHistory {
  const own = movements
    .filter((movement) => movement.batchId === batch.id)
    .sort((left, right) => left.at.localeCompare(right.at) || left.id.localeCompare(right.id));
  let balance = 0;
  let initialQuantity = 0;
  let totalReceived = 0;
  let totalAddedByAdjustment = 0;
  let totalRemoved = 0;
  const entries = own.map((movement) => {
    const change = movement.quantityIn - movement.quantityOut;
    if (movement.type === 'received') {
      if (totalReceived === 0) initialQuantity = movement.quantityIn;
      totalReceived += movement.quantityIn;
    } else {
      totalAddedByAdjustment += movement.quantityIn;
    }
    totalRemoved += movement.quantityOut;
    balance += change;
    return { movement, change, balance };
  });
  return { entries, initialQuantity, totalReceived, totalAddedByAdjustment, totalRemoved, ledgerBalance: balance, reconciles: balance === batch.quantity };
}

/**
 * Batches are part of the stock record. One that any movement refers to can never be deleted;
 * its stock is removed with an adjustment and the batch stays as history.
 */
export function canDeleteBatch(batch: ProductBatch, movements: StockMovement[]): boolean {
  return !movements.some((movement) => movement.batchId === batch.id);
}

/* ---------- Rows for the batch list ---------- */

export interface BatchRow {
  batch: ProductBatch;
  product: Product | undefined;
  status: ExpiryStatus;
  daysToExpiry: number | null;
  available: boolean;
  /** From the service, when the product isn't in the loaded catalogue. */
  productName?: string;
  productSku?: string;
  unit?: string;
  /** Why it can't be sold, from the service. */
  unavailable?: UnavailableReason | 'product-inactive' | null;
}

export function buildBatchRows(batches: ProductBatch[], products: Product[], now: Date): BatchRow[] {
  const productById = new Map(products.map((product) => [product.id, product]));
  return batches.map((batch) => ({
    batch,
    product: productById.get(batch.productId),
    status: expiryStatus(batch, now),
    daysToExpiry: daysToExpiry(batch, now),
    available: isAvailableForSale(batch, now),
  }));
}

export interface BatchOverview {
  /** Batches that still hold stock, counted by expiry status. Empty batches are history and are not counted. */
  active: number;
  expiringSoon: number;
  expired: number;
  noExpiry: number;
  /** Units held across every batch with stock, expired included. */
  totalUnits: number;
  /** Of totalUnits, how many are expired and cannot be sold. */
  expiredUnits: number;
}

export function summarizeBatches(rows: BatchRow[]): BatchOverview {
  const overview: BatchOverview = { active: 0, expiringSoon: 0, expired: 0, noExpiry: 0, totalUnits: 0, expiredUnits: 0 };
  for (const row of rows) {
    if (row.batch.quantity <= 0) continue;
    overview.totalUnits += row.batch.quantity;
    switch (row.status) {
      case 'active': overview.active += 1; break;
      case 'expiring-soon': overview.expiringSoon += 1; break;
      case 'no-expiry': overview.noExpiry += 1; break;
      case 'expired':
        overview.expired += 1;
        overview.expiredUnits += row.batch.quantity;
        break;
    }
  }
  return overview;
}

/* ---------- Expiry alerts ---------- */

/**
 * Band ids are stable names for the first, second and third warning windows (30, 60 and 90 days by default).
 * The day counts come from Settings. 'expired' is fixed: the expiry date is before today.
 */
export type ExpiryAlertBand = 'expired' | 'within-30' | 'within-60' | 'within-90';
export const EXPIRY_ALERT_BAND_IDS: ExpiryAlertBand[] = ['expired', 'within-30', 'within-60', 'within-90'];

export interface ExpiryAlertBandInfo {
  band: ExpiryAlertBand;
  title: string;
  range: string;
  /** Short name for tables, for example "0–30 days". */
  short: string;
  tone: 'danger' | 'warning';
}

/** The bands with their titles and ranges, for the warning windows in force. */
export function expiryAlertBands(): ExpiryAlertBandInfo[] {
  const { first, second, third } = expiryWindows();
  return [
    { band: 'expired', title: 'Already expired', range: 'Not available for sale', short: 'Expired', tone: 'danger' },
    { band: 'within-30', title: `Expiring within ${first} days`, range: `Today to ${first} days`, short: `0–${first} days`, tone: 'danger' },
    { band: 'within-60', title: `Expiring within ${second} days`, range: `${first + 1} to ${second} days`, short: `${first + 1}–${second} days`, tone: 'warning' },
    { band: 'within-90', title: `Expiring within ${third} days`, range: `${second + 1} to ${third} days`, short: `${second + 1}–${third} days`, tone: 'warning' },
  ];
}

/** Bands do not overlap: each batch appears once, in the nearest band. */
export function alertBand(days: number): ExpiryAlertBand | null {
  const { first, second, third } = expiryWindows();
  if (days < 0) return 'expired';
  if (days <= first) return 'within-30';
  if (days <= second) return 'within-60';
  if (days <= third) return 'within-90';
  return null;
}

/**
 * Alerts derived from the batches and today's date. Only batches still holding stock raise an alert:
 * an empty batch has nothing left to sell or dispose of. Each group is soonest first.
 */
export function expiryAlerts(rows: BatchRow[]): Record<ExpiryAlertBand, BatchRow[]> {
  const groups: Record<ExpiryAlertBand, BatchRow[]> = { expired: [], 'within-30': [], 'within-60': [], 'within-90': [] };
  for (const row of rows) {
    if (row.batch.quantity <= 0 || row.daysToExpiry === null) continue;
    const band = alertBand(row.daysToExpiry);
    if (band) groups[band].push(row);
  }
  for (const band of Object.keys(groups) as ExpiryAlertBand[]) groups[band].sort((left, right) => left.daysToExpiry! - right.daysToExpiry!);
  return groups;
}

/* ---------- Search, filter and sort ---------- */

export type BatchSortKey = 'product' | 'sku' | 'batchNumber' | 'quantity' | 'unitCost' | 'manufactureDate' | 'expiryDate' | 'status' | 'receivedAt';
export type SortDirection = 'asc' | 'desc';
export type BatchDateField = 'expiry' | 'received';

export interface BatchFilter {
  search: string;
  status: ExpiryStatus | 'all';
  productId: string;
  dateField: BatchDateField;
  /** Inclusive local dates (YYYY-MM-DD); empty for no limit. */
  from: string;
  to: string;
  /** Empty batches are history; they are hidden unless asked for. */
  includeEmpty: boolean;
}

const normalise = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');

function localDay(isoDateTime: string): string {
  const date = new Date(isoDateTime);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function filterBatches(rows: BatchRow[], filter: BatchFilter): BatchRow[] {
  const term = normalise(filter.search);
  return rows.filter(({ batch, product, status }) => {
    if (!filter.includeEmpty && batch.quantity <= 0) return false;
    if (filter.status !== 'all' && status !== filter.status) return false;
    if (filter.productId && batch.productId !== filter.productId) return false;
    if (filter.from || filter.to) {
      const day = filter.dateField === 'expiry' ? batch.expiryDate : localDay(batch.receivedAt);
      if (!day) return false;
      if (filter.from && day < filter.from) return false;
      if (filter.to && day > filter.to) return false;
    }
    if (!term) return true;
    return [product?.name, product?.genericName, product?.sku, batch.batchNumber].filter(Boolean).join(' ').toLowerCase().includes(term);
  });
}

/** Most urgent first when sorted ascending. */
const STATUS_ORDER: Record<ExpiryStatus, number> = { expired: 0, 'expiring-soon': 1, active: 2, 'no-expiry': 3 };

export function sortBatches(rows: BatchRow[], key: BatchSortKey, direction: SortDirection): BatchRow[] {
  const factor = direction === 'asc' ? 1 : -1;
  // Missing dates sort after every real date in either direction.
  const value = (row: BatchRow): string | number | null => {
    switch (key) {
      case 'product': return (row.product?.name ?? '').toLowerCase();
      case 'sku': return (row.product?.sku ?? '').toLowerCase();
      case 'batchNumber': return row.batch.batchNumber?.toLowerCase() ?? null;
      case 'quantity': return row.batch.quantity;
      case 'unitCost': return row.batch.unitCost;
      case 'manufactureDate': return row.batch.manufactureDate;
      case 'expiryDate': return row.batch.expiryDate;
      case 'status': return STATUS_ORDER[row.status];
      case 'receivedAt': return row.batch.receivedAt;
    }
  };
  return [...rows].sort((left, right) => {
    const a = value(left);
    const b = value(right);
    if (a === null && b !== null) return 1;
    if (b === null && a !== null) return -1;
    const order = a === null || b === null ? 0 : typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
    if (order !== 0) return order * factor;
    return (left.batch.expiryDate ?? '9999').localeCompare(right.batch.expiryDate ?? '9999') || left.batch.id.localeCompare(right.batch.id);
  });
}
