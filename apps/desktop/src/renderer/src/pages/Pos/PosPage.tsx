import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmationDialog } from '../../components/ui/ConfirmationDialog.js';
import { InlineNotice } from '../../components/ui/InlineNotice.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import {
  addToCart,
  checkSaleQuantity,
  findByCode,
  priceCart,
  quantityInCart,
  removeFromCart,
  setCartQuantity,
  type PaymentInput,
} from '../../inventory/sales.js';
import type { Product, ProductBatch, SaleRecord } from '../../inventory/types.js';
import { useCart } from './CartContext.js';
import { CartPanel } from './components/CartPanel.js';
import { PaymentView } from './components/PaymentView.js';
import { ProductSearch } from './components/ProductSearch.js';
import { SaleComplete } from './components/SaleComplete.js';
import { useBarcodeScanner } from './utils/useBarcodeScanner.js';
import '../Stock/stock.css';
import './pos.css';
import { nameWithPackaging } from '../../inventory/packaging.js';
import { edition } from '../../edition/edition.js';

type Stage = 'cart' | 'payment' | 'completed';
const STAGES: Array<{ key: Stage; label: string }> = [
  { key: 'cart', label: 'Cart' },
  { key: 'payment', label: 'Payment pending' },
  { key: 'completed', label: 'Completed' },
];

interface Feedback {
  id: number;
  tone: 'success' | 'error' | 'warning' | 'info';
  message: string;
}
let feedbackCounter = 0;

/** One id per checkout: the service records a sale once per id, however often it is sent. */
const newCheckoutId = () => crypto.randomUUID();

/**
 * Point of sale: cart → payment pending → completed.
 * Stock checks, FEFO batches, totals and the sale itself all come from the shared inventory store,
 * so a completed sale shows at once in Stock, Batches and the Dashboard.
 */
export function PosPage() {
  const store = useInventory();
  const { lookupByCode } = store;
  const { lines, setLines } = useCart();
  const [stage, setStage] = useState<Stage>('cart');
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [completed, setCompleted] = useState<SaleRecord | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  // One id per checkout: the store refuses to record the same id twice.
  const [checkoutId, setCheckoutId] = useState(newCheckoutId);
  const searchRef = useRef<HTMLInputElement>(null);
  const barcodeRef = useRef<HTMLInputElement>(null);
  const loading = store.status === 'loading';

  const cart = useMemo(() => priceCart(lines, store.products, store.batches, store.now), [lines, store.products, store.batches, store.now]);

  const say = useCallback((tone: Feedback['tone'], message: string) => {
    feedbackCounter += 1;
    setFeedback({ id: feedbackCounter, tone, message });
  }, []);

  const dismissFeedback = useCallback(() => setFeedback(null), []);

  useEffect(() => {
    if (stage === 'cart' && !loading) barcodeRef.current?.focus();
  }, [stage, loading]);

  /** `fetched`: a product just looked up in the database, with its batches (not yet in this render's store). */
  const add = useCallback((productId: string, quantity = 1, fetched?: { product: Product; batches: ProductBatch[] }) => {
    const product = fetched?.product ?? store.getProduct(productId);
    const batches = fetched ? [...store.batches.filter((batch) => batch.productId !== productId), ...fetched.batches] : store.batches;
    const next = quantityInCart(lines, productId) + quantity;
    const issue = checkSaleQuantity(product, next, batches, store.now);
    if (issue) {
      // Re-word the "only N available" message when part of that stock is already in the cart.
      const inCart = quantityInCart(lines, productId);
      say('error', issue.code === 'insufficient' && inCart > 0 ? `${issue.message} ${inCart} already in the cart.` : issue.message);
      return false;
    }
    setLines((current) => addToCart(current, productId, quantity));
    say('success', `Added ${nameWithPackaging(product!)}${next > 1 ? ` (${next} in cart)` : ''}.`);
    return true;
  }, [lines, setLines, say, store]);

  /** A scanned or typed code. From search, only an exact match counts, so partial typing stays a search. */
  const handleCode = useCallback((code: string, source: 'barcode' | 'search' | 'scanner') => {
    const product = findByCode(store.products, code);
    if (product) {
      add(product.id);
      if (source !== 'search') barcodeRef.current?.focus();
      return true;
    }
    if (source === 'search') return false;
    // Not among the products loaded at the till (a catalogue larger than it holds): ask the database.
    void lookupByCode(code).then((found) => {
      if (found) add(found.product.id, 1, found);
      else say('error', `No product matches barcode ${code.trim()}. Check the code or search by name.`);
      barcodeRef.current?.focus();
    });
    return true;
  }, [add, say, store.products, lookupByCode]);

  // A scanner used while no field has focus still adds to the cart. Off outside the cart step.
  useBarcodeScanner((code) => handleCode(code, 'scanner'), stage === 'cart' && !loading);

  const setQuantity = (productId: string, quantity: number) => {
    const issue = checkSaleQuantity(store.getProduct(productId), quantity, store.batches, store.now);
    if (issue) {
      say('error', issue.message);
      return false;
    }
    setLines((current) => setCartQuantity(current, productId, quantity));
    return true;
  };

  const remove = (productId: string) => {
    const name = store.getProduct(productId)?.name ?? 'Item';
    setLines((current) => removeFromCart(current, productId));
    say('info', `Removed ${name}.`);
  };

  const complete = async (payment: PaymentInput) => {
    // Rejects (and changes nothing) if anything fails; PaymentView shows the message.
    const sale = await store.completeSale(lines, payment, checkoutId);
    setCompleted(sale);
    setLines(() => []);
    setFeedback(null);
    setStage('completed');
  };

  const startNewSale = () => {
    setCompleted(null);
    setCheckoutId(newCheckoutId());
    setStage('cart');
    say('info', 'Ready for the next sale.');
  };

  const current = STAGES.findIndex((item) => item.key === stage);

  return (
    <div className="pos-page">
      <header className="pos-head">
        <div>
          <h1>Point of sale</h1>
          <p className="page-sub">Scan or search, check the batches, take payment.</p>
        </div>
        <ol className="steps" aria-label="Sale progress">
          {STAGES.map((item, index) => (
            <li key={item.key} className={index === current ? 'is-current' : index < current ? 'is-done' : undefined} aria-current={index === current ? 'step' : undefined}>
              {item.label}
            </li>
          ))}
        </ol>
      </header>

      {stage === 'cart' && (
        <>
          <div className="pos-feedback" aria-live="polite">
            {feedback && <InlineNotice key={feedback.id} tone={feedback.tone} message={feedback.message} autoDismissMs={4000} onDismiss={dismissFeedback} />}
          </div>
          <div className={`pos-grid${edition.features.productImages ? ' has-catalogue' : ''}`}>
            <ProductSearch
              products={store.products}
              batches={store.batches}
              cart={lines}
              now={store.now}
              loading={loading}
              searchRef={searchRef}
              barcodeRef={barcodeRef}
              onAdd={(productId) => add(productId)}
              onCode={(code, source) => handleCode(code, source)}
              layout={edition.features.productImages ? 'grid' : 'list'}
            />
            <CartPanel
              cart={cart}
              onSetQuantity={setQuantity}
              onRemove={remove}
              onClear={() => setConfirmClear(true)}
              onCheckout={() => {
                if (!cart.canCheckout) return;
                setFeedback(null);
                setStage('payment');
              }}
            />
          </div>
        </>
      )}

      {stage === 'payment' && (
        cart.canCheckout
          ? <PaymentView cart={cart} onBack={() => setStage('cart')} onComplete={complete} />
          : (
            // Stock changed after leaving the cart; go back and show why.
            <div className="pos-feedback">
              <InlineNotice tone="error" message={`The cart is no longer valid: ${cart.issues.join(' ') || 'it is empty.'}`} />
              <button className="button" type="button" onClick={() => setStage('cart')}>Back to cart</button>
            </div>
          )
      )}

      {stage === 'completed' && completed && <SaleComplete sale={completed} onNewSale={startNewSale} />}

      <ConfirmationDialog
        open={confirmClear}
        title="Clear the cart?"
        confirmLabel="Clear cart"
        tone="danger"
        onConfirm={() => {
          setLines(() => []);
          setConfirmClear(false);
          say('info', 'Cart cleared.');
        }}
        onCancel={() => setConfirmClear(false)}
      >
        <p>All {cart.lines.length} {cart.lines.length === 1 ? 'item' : 'items'} will be removed. No stock has been deducted yet.</p>
      </ConfirmationDialog>
    </div>
  );
}
