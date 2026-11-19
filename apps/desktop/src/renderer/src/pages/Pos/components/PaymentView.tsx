import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Banknote, Smartphone } from 'lucide-react';
import { ConfirmationDialog } from '../../../components/ui/ConfirmationDialog.js';
import { useSettings } from '../../../settings/SettingsStore.js';
import { InlineNotice } from '../../../components/ui/InlineNotice.js';
import { Field, MoneyInput, TextInput, describedBy } from '../../../components/ui/form/FormControls.js';
import { formatGhc } from '../../../lib/format.js';
import { checkPayment, suggestedCashAmounts, type PaymentInput, type PricedCart } from '../../../inventory/sales.js';
import { PAYMENT_METHODS, type PaymentMethod } from '../../../inventory/types.js';
import { edition } from '../../../edition/edition.js';
import { nameWithPackaging } from '../../../inventory/packaging.js';

interface PaymentViewProps {
  cart: PricedCart;
  onBack: () => void;
  /** Completes the sale. Throws with a message when it cannot; nothing has changed in that case. */
  onComplete: (payment: PaymentInput) => Promise<void>;
}

/** Cash and Mobile Money are the only methods offered; the list comes from PAYMENT_METHODS. */
const ICONS: Record<PaymentMethod, typeof Banknote> = { Cash: Banknote, 'Mobile Money': Smartphone };
const EMPTY: Omit<PaymentInput, 'method'> = { amountReceived: '', confirmed: false, reference: '' };

/** The payment step: what is owed, how it was paid, and the change to hand back. */
export function PaymentView({ cart, onBack, onComplete }: PaymentViewProps) {
  const { settings } = useSettings();
  const [payment, setPayment] = useState<PaymentInput>({ method: settings.sales.defaultPaymentMethod, ...EMPTY });
  const [attempted, setAttempted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** While the service records the sale; the complete button is held. */
  const [recording, setRecording] = useState(false);
  // Set synchronously on the first confirm, so a second click before React re-renders does nothing.
  const submitting = useRef(false);
  const cashRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (payment.method === 'Cash') cashRef.current?.querySelector('input')?.focus();
  }, [payment.method]);

  const check = checkPayment(cart.total, payment);
  const errors = attempted ? check.errors : {};
  const set = (patch: Partial<PaymentInput>) => setPayment((current) => ({ ...current, ...patch }));
  const choose = (method: PaymentMethod) => {
    setPayment({ method, ...EMPTY });
    setAttempted(false);
  };

  const requestComplete = () => {
    setAttempted(true);
    setError(null);
    if (!check.valid) return;
    // Sales preference: with confirmation off, a valid payment completes at once. Every check still runs.
    if (settings.sales.confirmBeforeComplete) setConfirming(true);
    else void confirm();
  };

  const confirm = async () => {
    if (submitting.current) return;
    submitting.current = true;
    setRecording(true);
    setConfirming(false);
    try {
      await onComplete(payment);
    } catch (failure) {
      submitting.current = false;
      setError(failure instanceof Error ? failure.message : 'The sale could not be completed.');
    } finally {
      setRecording(false);
    }
  };

  return (
    <div className="pos-payment">
      <section className="card pos-summary" aria-labelledby="summary-title">
        <header className="pos-panel-head">
          <h2 id="summary-title">Order summary</h2>
          <span className="pos-cart-count num">{cart.itemCount} {cart.itemCount === 1 ? 'item' : 'items'}</span>
        </header>
        <ul className="summary-lines">
          {cart.lines.map((line) => (
            <li key={line.productId}>
              <span className="summary-name">
                {line.product ? nameWithPackaging(line.product) : 'Unknown product'}
                <span className="summary-sub num">{line.quantity} × {formatGhc(line.unitPrice)}</span>
              </span>
              <span className="num">{formatGhc(line.lineTotal)}</span>
            </li>
          ))}
        </ul>
        <dl className="pos-totals summary-totals">
          <div><dt>Subtotal</dt><dd className="num">{formatGhc(cart.subtotal)}</dd></div>
          {cart.discount > 0 && <div><dt>Discount</dt><dd className="num">−{formatGhc(cart.discount)}</dd></div>}
          <div className="pos-grand"><dt>Amount payable</dt><dd className="num">{formatGhc(cart.total)}</dd></div>
        </dl>
      </section>

      <section className="card pos-pay" aria-labelledby="payment-title">
        <header className="pos-panel-head">
          <h2 id="payment-title">Payment</h2>
          <button className="button button-quiet" type="button" onClick={onBack}>
            <ArrowLeft size={15} aria-hidden="true" />
            Back to cart
          </button>
        </header>

        <div className="pos-pay-body">
          {error && <InlineNotice tone="error" message={error} onDismiss={() => setError(null)} />}

          <fieldset className="method-picker">
            <legend className="field-label">Payment method</legend>
            <div className="method-options" role="radiogroup" aria-label="Payment method">
              {PAYMENT_METHODS.map((method) => {
                const Icon = ICONS[method];
                return (
                  <label key={method} className={`method-option${payment.method === method ? ' is-selected' : ''}`}>
                    <input type="radio" name="payment-method" value={method} checked={payment.method === method} onChange={() => choose(method)} />
                    <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
                    {method}
                  </label>
                );
              })}
            </div>
          </fieldset>

          {payment.method === 'Cash' ? (
            <>
              <div ref={cashRef}>
                <Field id="pay-received" label="Cash received" required error={errors.amountReceived}>
                <MoneyInput
                  id="pay-received"
                  value={payment.amountReceived}
                  onChange={(event) => set({ amountReceived: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      requestComplete();
                    }
                  }}
                  invalid={Boolean(errors.amountReceived)}
                  describedById={describedBy('pay-received', undefined, errors.amountReceived)}
                  placeholder="0.00"
                />
                </Field>
              </div>
              <div className="cash-quick" aria-label="Quick amounts">
                {suggestedCashAmounts(cart.total).map((amount, index) => (
                  <button key={amount} type="button" className="button" onClick={() => set({ amountReceived: amount.toFixed(2) })}>
                    {index === 0 ? 'Exact' : formatGhc(amount, 0)}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <Field id="pay-reference" label="MoMo transaction ID" aside="Optional" hint="As shown on the Mobile Money confirmation message.">
                <TextInput id="pay-reference" value={payment.reference} onChange={(event) => set({ reference: event.target.value })} maxLength={60} autoComplete="off" describedById="pay-reference-hint" />
              </Field>
              <div className={`confirm-received${errors.confirmed ? ' has-error' : ''}`}>
                <label>
                  <input type="checkbox" checked={payment.confirmed} onChange={(event) => set({ confirmed: event.target.checked })} aria-describedby={errors.confirmed ? 'pay-confirm-error' : 'pay-confirm-note'} />
                  <span>I confirm that <strong className="num">{formatGhc(cart.total)}</strong> has been received by Mobile Money.</span>
                </label>
                <p id="pay-confirm-note" className="field-hint">{edition.appName} does not check with the Mobile Money network. Tick this only after you have seen the payment arrive. The sale cannot be completed until you do.</p>
                {errors.confirmed && <p id="pay-confirm-error" className="field-error">{errors.confirmed}</p>}
              </div>
            </>
          )}
        </div>

        <footer className="pos-pay-foot">
          <dl className="pay-figures">
            <div><dt>Amount payable</dt><dd className="num">{formatGhc(cart.total)}</dd></div>
            <div><dt>Amount received</dt><dd className="num">{payment.method === 'Cash' && !payment.amountReceived.trim() ? '—' : formatGhc(check.amountReceived)}</dd></div>
            <div className="pay-change"><dt>Change due</dt><dd className="num">{formatGhc(check.change)}</dd></div>
          </dl>
          <button className="button button-primary pos-checkout" type="button" onClick={requestComplete} disabled={recording} aria-busy={recording}>
            {recording ? 'Recording sale…' : 'Complete sale'}
          </button>
        </footer>
      </section>

      <ConfirmationDialog
        open={confirming}
        title="Complete this sale?"
        confirmLabel="Complete sale"
        onConfirm={() => void confirm()}
        onCancel={() => setConfirming(false)}
      >
        <ul className="dialog-list">
          <li><strong>{cart.itemCount} {cart.itemCount === 1 ? 'item' : 'items'}</strong> totalling <strong className="num">{formatGhc(cart.total)}</strong></li>
          <li>Paid by <strong>{payment.method}</strong>{payment.method === 'Mobile Money' && <>, confirmed received by you{payment.reference.trim() ? <> (ID <span className="num">{payment.reference.trim()}</span>)</> : null}</>}</li>
          {payment.method === 'Cash' && (
            <li>Received <strong className="num">{formatGhc(check.amountReceived)}</strong>, change <strong className="num">{formatGhc(check.change)}</strong></li>
          )}
        </ul>
        <p>Stock will be deducted from the batches shown in the cart. This cannot be undone here.</p>
      </ConfirmationDialog>
    </div>
  );
}
