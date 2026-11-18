import type { Product, ProductBatch, ProductStatus } from '../../../inventory/types.js';
import { summarizeStock, type StockSummary } from '../../../inventory/stock.js';

export interface ProductListItem {
  product: Product;
  stock: StockSummary;
}

/** 'reorder' is everything at or below its reorder level, out of stock included. */
export type ProductView = 'all' | 'reorder' | 'expiring';
export type ProductSortKey = 'name' | 'sku' | 'sellingPrice' | 'available';
export type SortDirection = 'asc' | 'desc';

export interface ProductQuery {
  search: string;
  status: ProductStatus | 'all';
  /** Agro-Chemicals product type or Drug Store classification; '' for all. */
  type: string;
  view: ProductView;
  sortKey: ProductSortKey;
  sortDirection: SortDirection;
  page: number;
  pageSize: number;
}

export const DEFAULT_PRODUCT_QUERY: ProductQuery = {
  search: '',
  status: 'all',
  type: '',
  view: 'all',
  sortKey: 'name',
  sortDirection: 'asc',
  page: 1,
  pageSize: 12,
};

export function buildListItems(products: Product[], batches: ProductBatch[], now: Date): ProductListItem[] {
  return products.map((product) => ({ product, stock: summarizeStock(product, batches, now) }));
}

function matchesView(item: ProductListItem, view: ProductView): boolean {
  switch (view) {
    case 'all': return true;
    case 'reorder': return item.stock.lowStock;
    case 'expiring': return item.stock.expiringQuantity > 0 || item.stock.expiredQuantity > 0;
  }
}

/** Search matches the product name, generic name, SKU or barcode, ignoring case and spacing. */
export function filterProducts(items: ProductListItem[], query: Pick<ProductQuery, 'search' | 'status' | 'view'> & { type?: string }): ProductListItem[] {
  const term = query.search.trim().toLowerCase().replace(/\s+/g, ' ');
  return items.filter((item) => {
    const { product } = item;
    if (query.status !== 'all' && product.status !== query.status) return false;
    if (!matchesView(item, query.view)) return false;
    if (query.type && (product.agro ? product.agro.productType : product.prescriptionClass) !== query.type) return false;
    if (!term) return true;
    const haystack = [product.name, product.genericName, product.sku, product.barcode].filter(Boolean).join(' ').toLowerCase();
    return haystack.includes(term);
  });
}

export function sortProducts(items: ProductListItem[], key: ProductSortKey, direction: SortDirection): ProductListItem[] {
  const factor = direction === 'asc' ? 1 : -1;
  const value = (item: ProductListItem): string | number => {
    switch (key) {
      case 'name': return item.product.name.toLowerCase();
      case 'sku': return item.product.sku.toLowerCase();
      case 'sellingPrice': return item.product.sellingPrice;
      case 'available': return item.stock.available;
    }
  };
  return [...items].sort((left, right) => {
    const a = value(left);
    const b = value(right);
    const order = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
    // Ties fall back to the name so the order never jumps between renders.
    return order !== 0 ? order * factor : left.product.name.localeCompare(right.product.name);
  });
}

