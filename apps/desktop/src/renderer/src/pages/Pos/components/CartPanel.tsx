import { useEffect, useState } from 'react';
import { CircleAlert, Minus, Plus, ShoppingCart, Trash2, X } from 'lucide-react';
import { formatCalendarDate, formatGhc } from '../../../lib/format.js';
import { unitLabel } from '../../../inventory/stock.js';
import type { PricedCart, PricedLine } from '../../../inventory/sales.js';
import { formatPackagingLong } from '../../../inventory/packaging.js';
import { ProductPhoto } from '../../../components/ui/ProductPhoto.js';
import { edition } from '../../../edition/edition.js';

interface CartPanelProps {
  cart: PricedCart;
  /** Returns false when the quantity was refused; the line then keeps its previous quantity. */
  onSetQuantity: (productId: string, quantity: number) => boolean;
  onRemove: (productId: string) => void;
  onClear: () => void;
  onCheckout: () => void;
}

/** Right panel: what is being sold, the batches it comes from, and the total. */
export function CartPanel({ cart, onSetQuantity, onRemove, onClear, onCheckout }: CartPanelProps) {
  const empty = cart.lines.length === 0;
  return (
    <section className="card pos-cart" aria-labelledby="pos-cart-title">
      <header className="pos-cart-head">
        <h2 id="pos-cart-title">Cart</h2>
        {!empty && <span className="pos-cart-count num">{cart.itemCount} {cart.itemCount === 1 ? 'item' : 'items'}</span>}
        {!empty && (
          <button className="button button-quiet pos-clear" type="button" onClick={onClear}>
            <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
            Clear cart
          </button>
        )}
      </header>

      {empty ? (
        <div className="pos-cart-empty">
          <ShoppingCart size={22} strokeWidth={1.6} aria-hidden="true" />
          <p className="pos-cart-empty-title">The cart is empty</p>
          <p>Scan a barcode or search for a product to start a sale.</p>
        </div>
      ) : (
        <ul className="pos-lines" aria-label="Cart items">
          {cart.lines.map((line) => (
            <CartItem key={line.productId} line={line} onSetQuantity={onSetQuantity} onRemove={onRemove} />
          ))}
        </ul>
      )}

      <footer className="pos-cart-foot">
        {!empty && !cart.canCheckout && (
          <div className="pos-blocked" role="alert">
            <CircleAlert size={16} aria-hidden="true" />
            <div>
              <p className="pos-blocked-title">Checkout is blocked until this is fixed:</p>
              <ul>{cart.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
            </div>
          </div>
        )}
        <dl className="pos-totals">
          <div><dt>Subtotal</dt><dd className="num">{formatGhc(cart.subtotal)}</dd></div>
          {cart.discount > 0 && <div><dt>Discount</dt><dd className="num">−{formatGhc(cart.discount)}</dd></div>}
          <div className="pos-grand"><dt>Total</dt><dd className="num">{formatGhc(cart.total)}</dd></div>
        </dl>
        <button className="button button-primary pos-checkout" type="button" disabled={!cart.canCheckout} onClick={onCheckout}>
          Proceed to payment
        </button>
      </footer>
    </section>
  );
}

function CartItem({ line, onSetQuantity, onRemove }: { line: PricedLine; onSetQuantity: CartPanelProps['onSetQuantity']; onRemove: (productId: string) => void }) {
  const [draft, setDraft] = useState(String(line.quantity));
  // Keep the box in step when the quantity changes from elsewhere (+, −, or another scan).
  useEffect(() => setDraft(String(line.quantity)), [line.quantity]);
  const name = line.product?.name ?? 'Unknown product';
  const unit = line.product ? unitLabel(line.quantity, line.product.unit) : 'units';

  const commit = () => {
    const text = draft.trim();
    if (text === String(line.quantity)) return;
    const value = /^\d+$/.test(text) ? Number(text) : Number.NaN;
    if (!onSetQuantity(line.productId, value)) setDraft(String(line.quantity));
  };

  return (
    <li className={`pos-line${line.issue ? ' has-issue' : ''}`}>
      <div className="pos-line-top">
        {edition.features.productImages && line.product && <span className="pos-line-photo"><ProductPhoto product={line.product} /></span>}
        <div className="pos-line-name">
          <span className="pos-line-title">{name}</span>
          <span className="pos-line-sub num">
            {line.product?.sku ?? '—'}
            {line.product?.agro?.packaging && <> · Packaging <strong>{formatPackagingLong(line.product.agro.packaging)}</strong></>}
            {' · '}{formatGhc(line.unitPrice)} per {line.product ? unitLabel(1, line.product.unit) : 'unit'}
          </span>
        </div>
        <button className="icon-button pos-remove" type="button" onClick={() => onRemove(line.productId)} aria-label={`Remove ${name} from cart`} title="Remove item">
          <X size={16} />
        </button>
      </div>
      <div className="pos-line-row">
        <div className="qty-stepper" role="group" aria-label={`Quantity of ${name}`}>
          <button type="button" className="qty-step" onClick={() => onSetQuantity(line.productId, line.quantity - 1)} disabled={line.quantity <= 1} aria-label="Decrease quantity">
            <Minus size={15} />
          </button>
          <input
            className="qty-input num"
            value={draft}
            inputMode="numeric"
            aria-label={`Quantity of ${name}`}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commit();
              } else if (event.key === 'Escape') {
                setDraft(String(line.quantity));
              }
            }}
            onFocus={(event) => event.target.select()}
          />
          <button type="button" className="qty-step" onClick={() => onSetQuantity(line.productId, line.quantity + 1)} disabled={line.quantity >= line.available} aria-label="Increase quantity">
            <Plus size={15} />
          </button>
        </div>
        <span className="pos-line-unit">{unit}</span>
        <span className="pos-line-total num">{formatGhc(line.lineTotal)}</span>
      </div>
      {line.issue ? (
        <p className="pos-line-issue">{line.issue.message}</p>
      ) : line.allocations.length > 0 && line.allocations[0]!.batchNumber !== null && (
        <p className="pos-line-batches">
          <span className="is-muted">{line.allocations.length > 1 ? 'Batches' : 'Batch'} </span>
          {line.allocations.map((allocation, index) => (
            <span key={allocation.batchId} className="num">
              {index > 0 && ', '}
              {allocation.batchNumber} × {allocation.quantity}
              {allocation.expiryDate && <span className="is-muted"> (exp. {formatCalendarDate(allocation.expiryDate)})</span>}
            </span>
          ))}
        </p>
      )}
    </li>
  );
}
