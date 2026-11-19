import { describeFailure } from '../../api/inventoryApi.js';
import { useMemo, useRef, useState } from 'react';
import { ChevronLeft, Plus } from 'lucide-react';
import { Link, useBlocker, useNavigate, useSearchParams } from 'react-router-dom';
import { ConfirmationDialog } from '../../components/ui/ConfirmationDialog.js';
import { Field, TextArea, TextInput } from '../../components/ui/form/FormControls.js';
import { LoadingState } from '../../components/ui/LoadingState.js';
import { plural, toIsoDate } from '../../lib/format.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import { nextReference } from '../../inventory/stock.js';
import { ReceiptLineFields } from './components/ReceiptLineFields.js';
import { ReceiptReview } from './components/ReceiptReview.js';
import {
  emptyReceiptLine,
  receiptHasErrors,
  toReceiptInput,
  validateReceipt,
  type ReceiptDraft,
  type ReceiptLineDraft,
} from './utils/stockValidation.js';
import './stock.css';

let lineCounter = 0;
const newKey = () => `line-${(lineCounter += 1)}`;

export function ReceiveStockPage() {
  const store = useInventory();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const today = toIsoDate(new Date());

  const activeProducts = useMemo(
    () => store.products.filter((product) => product.status === 'active').sort((left, right) => left.name.localeCompare(right.name)),
    [store.products],
  );

  const [draft, setDraft] = useState<ReceiptDraft | null>(null);
  const [step, setStep] = useState<'edit' | 'review'>('edit');
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const done = useRef(false);

  // Start the draft once products have loaded, with the product from the link pre-selected.
  if (draft === null && store.status === 'ready') {
    const preselected = activeProducts.find((product) => product.id === params.get('product'));
    setDraft({ receivedDate: today, supplierName: '', purchaseReference: '', notes: '', lines: [emptyReceiptLine(newKey(), preselected)] });
  }

  const context = { products: store.products, batches: store.batches, today };
  const validation = draft ? validateReceipt(draft, context) : null;
  const dirty = draft !== null && (draft.supplierName !== '' || draft.purchaseReference !== '' || draft.notes !== ''
    || draft.lines.some((line) => line.quantity !== '' || line.batchNumber !== '' || line.expiryDate !== ''));
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !done.current && currentLocation.pathname !== nextLocation.pathname);

  // A failed load must say so; the draft only starts once products and stock have loaded.
  if (store.status === 'error') {
    return (
      <div className="stock-page">
        <Link className="back-link" to="/stock"><ChevronLeft size={16} aria-hidden="true" />Stock management</Link>
        <div className="list-error" role="alert">
          <p>Products and stock could not be loaded, so stock can’t be received right now. {store.loadError}</p>
          <button className="button" type="button" onClick={store.reload}>Try again</button>
        </div>
      </div>
    );
  }
  if (store.status === 'loading' || !draft || !validation) return <LoadingState label="Loading products" />;

  const setLine = (key: string, patch: Partial<ReceiptLineDraft>) =>
    setDraft({ ...draft, lines: draft.lines.map((line) => (line.key === key ? { ...line, ...patch } : line)) });
  const changeProduct = (key: string, productId: string) => {
    const product = store.products.find((item) => item.id === productId);
    // A new product starts from its usual cost; batch details belong to the old product, so they are cleared.
    setLine(key, { productId, unitCost: product ? product.purchaseCost.toFixed(2) : '', batchNumber: '', manufactureDate: '', expiryDate: '' });
  };
  const addLine = () => {
    const key = newKey();
    setDraft({ ...draft, lines: [...draft.lines, emptyReceiptLine(key)] });
    window.requestAnimationFrame(() => document.getElementById(`line-${key}-productId`)?.focus());
  };

  const review = () => {
    setAttempted(true);
    if (receiptHasErrors(validation)) {
      const firstLine = draft.lines.find((line) => validation.lines[line.key]);
      const field = validation.header.receivedDate ? 'receipt-receivedDate' : firstLine ? `line-${firstLine.key}-${Object.keys(validation.lines[firstLine.key]!)[0]}` : null;
      if (field) window.requestAnimationFrame(() => document.getElementById(field)?.focus());
      return;
    }
    setStep('review');
    window.scrollTo({ top: 0 });
  };

  const confirm = async () => {
    if (saving) return;
    setSaving(true);
    setFailure(null);
    const result = await store.receiveStock(toReceiptInput(draft, context));
    setSaving(false);
    if (!result.ok) {
      // The service re-checks everything; if something changed since the review (a product deactivated,
      // a batch recorded elsewhere), nothing was saved and the reason is shown here.
      setFailure(`Not saved. ${describeFailure(result.failure)}`);
      window.scrollTo({ top: 0 });
      return;
    }
    const receipt = result.data;
    done.current = true;
    const units = receipt.lines.reduce((total, line) => total + line.quantity, 0);
    store.showNotice('success', `${receipt.reference} recorded: ${plural(receipt.lines.length, 'product', 'products')}, ${plural(units, 'unit', 'units')} received.`, '/stock');
    navigate('/stock?tab=movements');
  };

  const headerErrors = attempted ? validation.header : {};
  const reference = nextReference('GRN', store.receipts.map((receipt) => receipt.reference));
  const errorCount = Object.keys(validation.header).length + Object.values(validation.lines).reduce((total, line) => total + Object.keys(line).length, 0) + (validation.form ? 1 : 0);

  return (
    <div className="stock-page form-page">
      <Link className="back-link" to="/stock"><ChevronLeft size={16} aria-hidden="true" />Stock management</Link>
      <header className="page-head">
        <div>
          <h1>Receive stock</h1>
          <p className="page-sub">{step === 'edit' ? 'Record a delivery. You can add several products to one receipt.' : 'Confirm to add this stock to inventory.'}</p>
        </div>
        <ol className="steps" aria-label="Steps">
          <li className={step === 'edit' ? 'is-current' : 'is-done'} aria-current={step === 'edit' ? 'step' : undefined}>Enter delivery</li>
          <li className={step === 'review' ? 'is-current' : ''} aria-current={step === 'review' ? 'step' : undefined}>Review and confirm</li>
        </ol>
      </header>

      {step === 'edit' ? (
        <>
          {attempted && errorCount > 0 && <p className="form-error-line" role="alert">{validation.form ?? `Fix the ${plural(errorCount, 'highlighted field', 'highlighted fields')} to continue.`}</p>}

          <section className="card form-card" aria-labelledby="delivery-title">
            <h2 id="delivery-title" className="card-title">Delivery</h2>
            <div className="delivery-grid">
              <Field id="receipt-receivedDate" label="Date received" required error={headerErrors.receivedDate}>
                <TextInput id="receipt-receivedDate" type="date" max={today} value={draft.receivedDate} invalid={attempted && Boolean(validation.header.receivedDate)} onChange={(event) => setDraft({ ...draft, receivedDate: event.target.value })} />
              </Field>
              <Field id="receipt-supplierName" label="Supplier" aside="Optional" error={headerErrors.supplierName}>
                <TextInput id="receipt-supplierName" autoComplete="off" maxLength={120} value={draft.supplierName} onChange={(event) => setDraft({ ...draft, supplierName: event.target.value })} />
              </Field>
              <Field id="receipt-purchaseReference" label="Invoice or purchase reference" aside="Optional" error={headerErrors.purchaseReference}>
                <TextInput id="receipt-purchaseReference" autoComplete="off" maxLength={60} value={draft.purchaseReference} onChange={(event) => setDraft({ ...draft, purchaseReference: event.target.value })} />
              </Field>
              <Field id="receipt-notes" label="Notes" aside="Optional" error={headerErrors.notes} className="span-all">
                <TextArea id="receipt-notes" rows={2} maxLength={500} value={draft.notes} onChange={(event) => setDraft({ ...draft, notes: event.target.value })} />
              </Field>
            </div>
          </section>

          <section className="card form-card" aria-labelledby="lines-title">
            <h2 id="lines-title" className="card-title">Products received</h2>
            <div className="receipt-lines">
              {draft.lines.map((line, index) => (
                <ReceiptLineFields
                  key={line.key}
                  index={index}
                  line={line}
                  products={activeProducts}
                  errors={attempted ? validation.lines[line.key] ?? {} : {}}
                  warnings={validation.warnings[line.key] ?? {}}
                  canRemove={draft.lines.length > 1}
                  onChange={(patch) => setLine(line.key, patch)}
                  onProductChange={(productId) => changeProduct(line.key, productId)}
                  onRemove={() => setDraft({ ...draft, lines: draft.lines.filter((item) => item.key !== line.key) })}
                />
              ))}
            </div>
            <button className="button add-line" type="button" onClick={addLine}>
              <Plus size={16} aria-hidden="true" />
              Add another product
            </button>
          </section>

          <div className="page-actions-bar">
            <button className="button" type="button" onClick={() => navigate('/stock')}>Cancel</button>
            <span className="spacer" />
            <button className="button button-primary" type="button" onClick={review}>Review receipt</button>
          </div>
        </>
      ) : (
        <>
          {failure && <p className="form-error-line" role="alert">{failure}</p>}
          <ReceiptReview draft={draft} input={toReceiptInput(draft, context)} products={store.products} batches={store.batches} warnings={validation.warnings} reference={reference} />
          <div className="page-actions-bar">
            <button className="button" type="button" onClick={() => { setFailure(null); setStep('edit'); }} disabled={saving}>Back to edit</button>
            <span className="spacer" />
            <button className="button button-primary" type="button" onClick={() => void confirm()} disabled={saving}>{saving ? 'Saving…' : 'Confirm receipt'}</button>
          </div>
        </>
      )}

      <ConfirmationDialog
        open={blocker.state === 'blocked'}
        title="Discard this receipt?"
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        tone="danger"
        onConfirm={() => blocker.proceed?.()}
        onCancel={() => blocker.reset?.()}
      >
        <p>Nothing has been added to stock yet. The details you entered will be lost.</p>
      </ConfirmationDialog>
    </div>
  );
}
