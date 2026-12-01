import { useMemo, useState, type RefObject } from 'react';
import { Plus, ScanBarcode, Search } from 'lucide-react';
import { formatCalendarDate, formatGhc } from '../../../lib/format.js';
import { fefoOrder } from '../../../inventory/batches.js';
import { formatQuantity } from '../../../inventory/stock.js';
import { quantityInCart, searchProducts, sellableQuantity, type CartLine } from '../../../inventory/sales.js';
import type { Product, ProductBatch } from '../../../inventory/types.js';
import { packageDescription } from '../../../inventory/packaging.js';
import { ProductPhoto } from '../../../components/ui/ProductPhoto.js';

interface ProductSearchProps {
  products: Product[];
  batches: ProductBatch[];
  cart: CartLine[];
  now: Date;
  loading: boolean;
  searchRef: RefObject<HTMLInputElement | null>;
  barcodeRef: RefObject<HTMLInputElement | null>;
  onAdd: (productId: string) => void;
  /** A code from the barcode box, or one typed into search and confirmed with Enter. */
  onCode: (code: string, source: 'barcode' | 'search') => boolean;
  /** 'grid': a photo catalogue, a card per product (Supermarket edition). 'list': rows (the other editions). */
  layout?: 'list' | 'grid';
}

/** Left panel: find a product by name, SKU or barcode and add it. Results update as you type. */
export function ProductSearch(props: ProductSearchProps) {
  const [query, setQuery] = useState('');
  const [barcode, setBarcode] = useState('');
  const results = useMemo(() => searchProducts(props.products, query), [props.products, query]);

  const onSearchEnter = () => {
    const term = query.trim();
    if (!term) return;
    // An exact barcode or SKU adds straight away; otherwise a single match is added.
    if (props.onCode(term, 'search')) {
      setQuery('');
      return;
    }
    if (results.length === 1) {
      props.onAdd(results[0]!.id);
      setQuery('');
    }
  };

  return (
    <section className="card pos-products" aria-labelledby="pos-products-title">
      <h2 id="pos-products-title" className="visually-hidden">Products</h2>
      <div className="pos-inputs">
        <label className="pos-search">
          <Search size={17} aria-hidden="true" />
          <span className="visually-hidden">Search products</span>
          <input
            ref={props.searchRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                onSearchEnter();
              } else if (event.key === 'Escape') {
                setQuery('');
              }
            }}
            placeholder="Search name, SKU or barcode"
            autoComplete="off"
          />
        </label>
        <form
          className="pos-barcode"
          onSubmit={(event) => {
            event.preventDefault();
            if (barcode.trim()) props.onCode(barcode, 'barcode');
            // Cleared either way, ready for the next scan.
            setBarcode('');
          }}
        >
          <label>
            <ScanBarcode size={17} aria-hidden="true" />
            <span className="visually-hidden">Barcode</span>
            <input
              ref={props.barcodeRef}
              value={barcode}
              onChange={(event) => setBarcode(event.target.value)}
              placeholder="Scan or type a barcode"
              title="Scan, or type the code and press Enter"
              inputMode="numeric"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        </form>
      </div>

      {props.layout === 'grid' ? (
        <>
          <p className="pos-catalogue-head" aria-hidden="true">{query.trim() ? `${results.length} ${results.length === 1 ? 'match' : 'matches'}` : 'All products'}</p>
          <ul className="pos-catalogue" aria-label="Products" aria-busy={props.loading}>
            {props.loading && Array.from({ length: 8 }, (_, index) => (
              <li key={index} className="pos-tile is-skeleton" aria-hidden="true"><span className="pos-tile-photo skeleton" /><span className="skeleton pos-tile-line" /></li>
            ))}
            {!props.loading && results.length === 0 && (
              <li className="pos-results-empty">{query.trim() ? `No product matches “${query.trim()}”.` : 'No active products to sell.'}</li>
            )}
            {!props.loading && results.map((product) => {
              const available = sellableQuantity(product.id, props.batches, props.now);
              const inCart = quantityInCart(props.cart, product.id);
              const inactive = product.status !== 'active';
              const left = available - inCart;
              const blocked = inactive || left <= 0;
              const stock = inactive ? { tone: 'danger', text: 'Not for sale' }
                : available === 0 ? { tone: 'danger', text: 'Out of stock' }
                  : left <= 0 ? { tone: 'muted', text: 'All in cart' }
                    : available <= product.reorderLevel ? { tone: 'warning', text: `${available} left` }
                      : { tone: 'ok', text: `${available} in stock` };
              return (
                <li key={product.id}>
                  <button
                    type="button"
                    className={`pos-tile${blocked ? ' is-blocked' : ''}`}
                    onClick={() => props.onAdd(product.id)}
                    disabled={blocked}
                    aria-label={`Add ${product.name}, ${formatGhc(product.sellingPrice)}${inCart > 0 ? `, ${inCart} in cart` : ''}`}
                  >
                    <span className="pos-tile-photo">
                      <ProductPhoto product={product} />
                      {inCart > 0 && <span className="pos-tile-count num" aria-hidden="true">{inCart}</span>}
                    </span>
                    <span className="pos-tile-name">{product.name}</span>
                    <span className="pos-tile-foot">
                      <span className="pos-tile-price num">{formatGhc(product.sellingPrice)}</span>
                      <span className={`pos-tile-stock is-${stock.tone}`}>{stock.text}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
      <>
      <div className="pos-results-head" aria-hidden="true">
        <span>{query.trim() ? `${results.length} ${results.length === 1 ? 'match' : 'matches'}` : 'All products for sale'}</span>
        <span>Price</span>
      </div>
      <ul className="pos-results" aria-label="Search results" aria-busy={props.loading}>
        {props.loading && Array.from({ length: 6 }, (_, index) => (
          <li key={index} className="pos-result is-skeleton" aria-hidden="true"><span className="skeleton" /></li>
        ))}
        {!props.loading && results.length === 0 && (
          <li className="pos-results-empty">
            {query.trim() ? `No product matches “${query.trim()}”.` : 'No active products to sell.'}
          </li>
        )}
        {!props.loading && results.map((product) => {
          const available = sellableQuantity(product.id, props.batches, props.now);
          const inCart = quantityInCart(props.cart, product.id);
          const nextExpiry = fefoOrder(product.id, props.batches, props.now)[0]?.expiryDate ?? null;
          const inactive = product.status !== 'active';
          const status = inactive
            ? { tone: 'danger', text: 'Inactive: not for sale' }
            : available === 0
              ? { tone: 'danger', text: 'Out of stock' }
              : available - inCart <= 0
                ? { tone: 'muted', text: `All ${available} in cart` }
                : available <= product.reorderLevel
                  ? { tone: 'warning', text: `${formatQuantity(available, product.unit)} left` }
                  : { tone: 'ok', text: `${formatQuantity(available, product.unit)} available` };
          const blocked = inactive || available - inCart <= 0;
          return (
            <li key={product.id} className={`pos-result${blocked ? ' is-blocked' : ''}`}>
              <div className="pos-result-main">
                <span className="pos-result-name">{product.name}</span>
                <span className="pos-result-sub">
                  <span className="num">{product.sku}</span>
                  {product.barcode && <span className="num"> · {product.barcode}</span>}
                  {product.packSize && <span> · {product.packSize}</span>}
                  {packageDescription(product) && <span className="pos-packaging"> · {packageDescription(product)}</span>}
                </span>
                <span className={`pos-result-stock is-${status.tone}`}>
                  {status.text}
                  {!inactive && available > 0 && nextExpiry && <span className="is-muted"> · next expiry {formatCalendarDate(nextExpiry)}</span>}
                  {inCart > 0 && available - inCart > 0 && <span className="is-muted"> · {inCart} in cart</span>}
                </span>
              </div>
              <span className="pos-result-price num">{formatGhc(product.sellingPrice)}<span className="pos-result-unit">per {product.unit.toLowerCase()}</span></span>
              <button
                type="button"
                className="button pos-add"
                onClick={() => props.onAdd(product.id)}
                disabled={blocked}
                aria-label={`Add ${product.name} to cart`}
              >
                <Plus size={16} strokeWidth={2} aria-hidden="true" />
                Add
              </button>
            </li>
          );
        })}
      </ul>
      </>
      )}
    </section>
  );
}
