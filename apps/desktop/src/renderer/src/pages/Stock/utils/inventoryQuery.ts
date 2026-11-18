import { stockStatus, summarizeStock, type StockStatus, type StockSummary } from '../../../inventory/stock.js';
import type { MovementType, Product, ProductBatch, StockMovement } from '../../../inventory/types.js';

export interface InventoryRow {
  product: Product;
  stock: StockSummary;
  status: StockStatus;
  /** When the product's stock last changed, from the ledger; null if it has never had stock. */
  lastUpdate: string | null;
}

export type InventorySortKey = 'name' | 'sku' | 'onHand' | 'reorderLevel' | 'value' | 'status' | 'lastUpdate';
export type SortDirection = 'asc' | 'desc';

export function buildInventoryRows(products: Product[], batches: ProductBatch[], movements: StockMovement[], now: Date): InventoryRow[] {
  const lastUpdate = new Map<string, string>();
  for (const movement of movements) {
    const current = lastUpdate.get(movement.productId);
    if (!current || movement.at > current) lastUpdate.set(movement.productId, movement.at);
  }
  return products.map((product) => {
    const stock = summarizeStock(product, batches, now);
    return { product, stock, status: stockStatus(stock), lastUpdate: lastUpdate.get(product.id) ?? null };
  });
}

export interface InventorySummary {
  totalProducts: number;
  /** Sellable units: expired stock is held and not counted. */
  totalUnits: number;
  lowStock: number;
  outOfStock: number;
  /** Sellable units valued at the cost of the batch they came from. */
  totalValue: number;
}

export function summarizeInventory(rows: InventoryRow[]): InventorySummary {
  return {
    totalProducts: rows.length,
    totalUnits: rows.reduce((total, row) => total + row.stock.available, 0),
    lowStock: rows.filter((row) => row.status === 'low-stock').length,
    outOfStock: rows.filter((row) => row.status === 'out-of-stock').length,
    totalValue: Math.round(rows.reduce((total, row) => total + row.stock.value, 0) * 100) / 100,
  };
}

const normalise = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');

export function filterInventory(rows: InventoryRow[], search: string, status: StockStatus | 'all'): InventoryRow[] {
  const term = normalise(search);
  return rows.filter(({ product, status: rowStatus }) => {
    if (status !== 'all' && rowStatus !== status) return false;
    if (!term) return true;
    return [product.name, product.genericName, product.sku, product.barcode].filter(Boolean).join(' ').toLowerCase().includes(term);
  });
}

const STATUS_ORDER: Record<StockStatus, number> = { 'out-of-stock': 0, 'low-stock': 1, 'in-stock': 2 };

export function sortInventory(rows: InventoryRow[], key: InventorySortKey, direction: SortDirection): InventoryRow[] {
  const factor = direction === 'asc' ? 1 : -1;
  const value = (row: InventoryRow): string | number => {
    switch (key) {
      case 'name': return row.product.name.toLowerCase();
      case 'sku': return row.product.sku.toLowerCase();
      case 'onHand': return row.stock.onHand;
      case 'reorderLevel': return row.product.reorderLevel;
      case 'value': return row.stock.value;
      case 'status': return STATUS_ORDER[row.status];
      case 'lastUpdate': return row.lastUpdate ?? '';
    }
  };
  return [...rows].sort((left, right) => {
    const a = value(left);
    const b = value(right);
    const order = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
    return order !== 0 ? order * factor : left.product.name.localeCompare(right.product.name);
  });
}

export interface MovementRow {
  movement: StockMovement;
  product: Product | undefined;
  batchNumber: string | null;
}

export interface MovementFilter {
  search: string;
  type: MovementType | 'all';
  /** Inclusive local dates (YYYY-MM-DD); empty for no limit. */
  from: string;
  to: string;
}

/** Newest first. Search covers product name, SKU, reference, batch number and notes. */
export function filterMovements(movements: StockMovement[], products: Product[], batches: ProductBatch[], filter: MovementFilter): MovementRow[] {
  const productById = new Map(products.map((product) => [product.id, product]));
  const batchById = new Map(batches.map((batch) => [batch.id, batch]));
  const term = normalise(filter.search);
  return movements
    .map((movement) => ({ movement, product: productById.get(movement.productId), batchNumber: movement.batchId ? batchById.get(movement.batchId)?.batchNumber ?? null : null }))
    .filter(({ movement, product, batchNumber }) => {
      if (filter.type !== 'all' && movement.type !== filter.type) return false;
      const day = localDay(movement.at);
      if (filter.from && day < filter.from) return false;
      if (filter.to && day > filter.to) return false;
      if (!term) return true;
      return [product?.name, product?.sku, movement.reference, batchNumber, movement.notes].filter(Boolean).join(' ').toLowerCase().includes(term);
    })
    .sort((left, right) => right.movement.at.localeCompare(left.movement.at));
}

function localDay(isoDateTime: string): string {
  const date = new Date(isoDateTime);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
