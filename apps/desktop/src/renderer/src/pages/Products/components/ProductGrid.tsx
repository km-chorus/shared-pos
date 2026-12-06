import { Pencil } from 'lucide-react';
import { useIsOwner } from '../../../auth/AuthProvider.js';
import { Link } from 'react-router-dom';
import { formatGhc } from '../../../lib/format.js';
import { formatQuantity } from '../../../inventory/stock.js';
import { ProductPhoto } from '../../../components/ui/ProductPhoto.js';
import type { ProductListItem } from '../utils/productQuery.js';

/** Stock in shop words for a product card. */
export function stockLabel(item: ProductListItem): { tone: 'ok' | 'warning' | 'danger' | 'muted'; text: string } {
  const { product, stock } = item;
  if (product.status !== 'active') return { tone: 'muted', text: 'Inactive' };
  if (stock.outOfStock) return { tone: 'danger', text: 'Out of stock' };
  if (stock.lowStock) return { tone: 'warning', text: `Only ${formatQuantity(stock.available, product.unit)} left` };
  return { tone: 'ok', text: `${formatQuantity(stock.available, product.unit)} in stock` };
}

interface ProductGridProps {
  rows: ProductListItem[];
  loading: boolean;
  skeletonCards: number;
  emptyReason: 'none' | 'no-match' | null;
  onClearFilters: () => void;
}

/**
 * The Supermarket edition's product list: a photo catalogue, like a shop's website. Each card shows the photo,
 * the name, the barcode or SKU, the price per unit and the stock; it opens the product, and its pencil edits it
 * (the same action as the table).
 */
export function ProductGrid({ rows, loading, skeletonCards, emptyReason, onClearFilters }: ProductGridProps) {
  const isOwner = useIsOwner();
  if (loading) {
    return (
      <ul className="product-grid" aria-busy="true" aria-label="Loading products">
        {Array.from({ length: skeletonCards }, (_, index) => (
          <li key={index} className="product-card is-skeleton" aria-hidden="true">
            <span className="product-card-photo skeleton" />
            <span className="skeleton product-card-line" />
            <span className="skeleton product-card-line is-short" />
          </li>
        ))}
      </ul>
    );
  }
  if (emptyReason) {
    return (
      <div className="product-grid-empty">
        {emptyReason === 'none' ? (
          <>
            <p className="product-grid-empty-title">No products yet</p>
            <p>Add your first product, with its photo and price, to start selling.</p>
            {isOwner && <Link className="button button-primary" to="/products/new">Add product</Link>}
          </>
        ) : (
          <>
            <p className="product-grid-empty-title">No products match</p>
            <button className="button" type="button" onClick={onClearFilters}>Clear filters</button>
          </>
        )}
      </div>
    );
  }
  return (
    <ul className="product-grid" aria-label="Products">
      {rows.map((item) => {
        const { product } = item;
        const stock = stockLabel(item);
        return (
          <li key={product.id} className="product-card-item">
            <Link className={`product-card${product.status !== 'active' ? ' is-inactive' : ''}`} to={`/products/${product.id}`}>
              <span className="product-card-photo"><ProductPhoto product={product} /></span>
              <span className="product-card-body">
                <span className="product-card-name">{product.name}</span>
                <span className="product-card-code num">{product.barcode ?? product.sku}</span>
                <span className="product-card-price num">
                  {formatGhc(product.sellingPrice)}
                  <span className="product-card-unit"> / {product.unit.toLowerCase()}</span>
                </span>
                <span className={`product-card-stock is-${stock.tone}`}>{stock.text}</span>
              </span>
            </Link>
            {isOwner && (
              <Link className="icon-button product-card-edit" to={`/products/${product.id}/edit`} aria-label={`Edit ${product.name}`} title="Edit">
                <Pencil size={15} strokeWidth={1.75} />
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}
