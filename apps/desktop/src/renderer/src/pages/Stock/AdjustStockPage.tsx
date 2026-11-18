import { describeFailure } from '../../api/inventoryApi.js';
import { useMemo, useRef, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Link, useBlocker, useNavigate, useSearchParams } from 'react-router-dom';
import { ConfirmationDialog } from '../../components/ui/ConfirmationDialog.js';
import { describedBy, Field, SelectInput, TextArea, TextInput } from '../../components/ui/form/FormControls.js';
import { LoadingState } from '../../components/ui/LoadingState.js';
import { formatCalendarDate, toIsoDate } from '../../lib/format.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import { allowedDirections, batchStatus, unitLabel } from '../../inventory/stock.js';
import { ADJUSTMENT_TYPES, type AdjustmentDirection, type AdjustmentType, type ProductBatch } from '../../inventory/types.js';
import { adjustableBatches, toAdjustmentInput, validateAdjustment, type AdjustmentDraft, type AdjustmentField } from './utils/stockValidation.js';
import './stock.css';
import { nameWithPackaging } from '../../inventory/packaging.js';

function batchLabel(batch: ProductBatch, now: Date): string {
  const expiry = batch.expiryDate ? `expires ${formatCalendarDate(batch.expiryDate)}` : 'no expiry';
  const expired = batchStatus(batch, now) === 'expired' ? ' (expired)' : '';
  return `${batch.batchNumber} · ${batch.quantity} left · ${expiry}${expired}`;
}

export function AdjustStockPage() {
  const store = useInventory();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const today = toIsoDate(new Date());
  const done = useRef(false);

  const [draft, setDraft] = useState<AdjustmentDraft>(() => ({
    productId: params.get('product') ?? '',
    batchId: params.get('batch') ?? '',
    type: '',
    direction: 'decrease',
    quantity: '',
    reason: '',
    date: today,
  }));
  const [attempted, setAttempted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);

  const products = useMemo(() => [...store.products].sort((left, right) => left.name.localeCompare(right.name)), [store.products]);
  const product = store.products.find((item) => item.id === draft.productId);
  const batches = product?.trackBatches ? adjustableBatches(product.id, store.batches, draft.direction) : [];
  const context = { products: store.products, batches: store.batches, today };
  const validation = validateAdjustment(draft, context);
  const dirty = draft.quantity !== '' || draft.reason.trim() !== '' || draft.type !== '';
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !done.current && !confirming && currentLocation.pathname !== nextLocation.pathname);

  if (store.status === 'loading') return <LoadingState label="Loading stock" />;

  const set = (patch: Partial<AdjustmentDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const setType = (type: AdjustmentType | '') => {
    const allowed = type ? allowedDirections(type) : ['increase', 'decrease'];
    set({ type, direction: type === 'returned' ? 'increase' : allowed.includes(draft.direction) ? draft.direction : 'decrease' });
  };
  const errors = attempted ? validation.errors : {};
  const control = (field: AdjustmentField) => ({
    id: `adjust-${field}`,
    invalid: Boolean(errors[field]),
    describedById: describedBy(`adjust-${field}`, undefined, errors[field], validation.warnings[field]),
  });
  const directions: AdjustmentDirection[] = draft.type ? allowedDirections(draft.type) : ['increase', 'decrease'];

  const submit = () => {
    setAttempted(true);
    const first = Object.keys(validation.errors)[0];
    if (first) {
      window.requestAnimationFrame(() => document.getElementById(`adjust-${first}`)?.focus());
      return;
    }
    setConfirming(true);
  };

  const apply = async () => {
    if (saving) return;
    setSaving(true);
    const result = await store.adjustStock(toAdjustmentInput(draft, context));
    setSaving(false);
    setConfirming(false);
    if (!result.ok) {
      // The service checks the stock again at the moment of saving; if it changed underneath the form
      // (another adjustment, a delivery), nothing is applied and the reason is shown.
      store.showNotice('error', `Not applied. ${describeFailure(result.failure)}`);
      return;
    }
    const movement = result.data;
    done.current = true;
    store.showNotice('success', `${movement.reference} recorded: ${product?.name} ${movement.quantityIn > 0 ? `+${movement.quantityIn}` : `−${movement.quantityOut}`}, now ${movement.newStock} on hand.`, '/stock');
    navigate('/stock?tab=movements');
  };

  const preview = validation.preview;
  const unit = product ? (count: number) => unitLabel(count, product.unit) : () => 'units';
  const selectedBatch = store.batches.find((batch) => batch.id === draft.batchId);

  return (
    <div className="stock-page form-page">
      <Link className="back-link" to="/stock"><ChevronLeft size={16} aria-hidden="true" />Stock management</Link>
      <header className="page-head">
        <div>
          <h1>Stock adjustment</h1>
          <p className="page-sub">Record damaged, expired, lost or returned stock, or correct a count.</p>
        </div>
      </header>

      {store.notice && store.notice.tone === 'error' && <p className="form-error-line" role="alert">{store.notice.message}</p>}
      {attempted && Object.keys(validation.errors).length > 0 && <p className="form-error-line" role="alert">Fix the highlighted fields to continue.</p>}

      <div className="adjust-layout">
        <section className="card form-card" aria-label="Adjustment details">
          <div className="adjust-grid">
            <Field id="adjust-productId" label="Product" required error={errors.productId} className="span-all">
              <SelectInput {...control('productId')} value={draft.productId} onChange={(event) => set({ productId: event.target.value, batchId: '' })}>
                <option value="">Choose a product</option>
                {products.map((item) => <option key={item.id} value={item.id}>{nameWithPackaging(item)} · {item.sku}{item.status === 'inactive' ? ' (inactive)' : ''}</option>)}
              </SelectInput>
            </Field>

            {product?.trackBatches && (
              <Field id="adjust-batchId" label="Batch" required error={errors.batchId} className="span-all">
                <SelectInput {...control('batchId')} value={draft.batchId} onChange={(event) => set({ batchId: event.target.value })}>
                  <option value="">{batches.length === 0 ? 'No batches with stock' : 'Choose a batch'}</option>
                  {batches.map((batch) => <option key={batch.id} value={batch.id}>{batchLabel(batch, store.now)}</option>)}
                </SelectInput>
              </Field>
            )}

            <Field id="adjust-type" label="Adjustment type" required error={errors.type} warning={validation.warnings.type}>
              <SelectInput {...control('type')} value={draft.type} onChange={(event) => setType(event.target.value as AdjustmentType | '')}>
                <option value="">Choose a type</option>
                {Object.entries(ADJUSTMENT_TYPES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </SelectInput>
            </Field>

            <fieldset className="field direction-field">
              <legend className="field-label">Direction<span className="field-required" aria-hidden="true">*</span></legend>
              <div className="segmented" role="radiogroup" aria-label="Direction">
                {(['decrease', 'increase'] as const).map((direction) => (
                  <label key={direction} className={`segment${draft.direction === direction ? ' is-selected' : ''}${directions.includes(direction) ? '' : ' is-disabled'}`}>
                    <input type="radio" name="direction" value={direction} checked={draft.direction === direction} disabled={!directions.includes(direction)} onChange={() => set({ direction })} />
                    {direction === 'decrease' ? 'Decrease' : 'Increase'}
                  </label>
                ))}
              </div>
              {errors.direction && <p className="field-error">{errors.direction}</p>}
            </fieldset>

            <Field id="adjust-quantity" label="Quantity" required error={errors.quantity}>
              <TextInput {...control('quantity')} className="num" inputMode="numeric" autoComplete="off" value={draft.quantity} onChange={(event) => set({ quantity: event.target.value })} />
            </Field>

            <Field id="adjust-date" label="Date" required error={errors.date}>
              <TextInput {...control('date')} type="date" max={today} value={draft.date} onChange={(event) => set({ date: event.target.value })} />
            </Field>

            <Field id="adjust-reason" label="Reason" required error={errors.reason} className="span-all">
              <TextArea {...control('reason')} rows={3} maxLength={300} placeholder="e.g. Bottle broken while restocking" value={draft.reason} onChange={(event) => set({ reason: event.target.value })} />
            </Field>
          </div>
        </section>

        <aside className="card preview-card" aria-live="polite" aria-label="Quantity before and after">
          <h2 className="card-title">Before and after</h2>
          {preview && product ? (
            <dl className="preview-list">
              {product.trackBatches && selectedBatch && (
                <div>
                  <dt>Batch {selectedBatch.batchNumber}</dt>
                  <dd className="num">{preview.batchBefore} → <strong className={preview.batchAfter < 0 ? 'text-danger' : undefined}>{preview.batchAfter}</strong></dd>
                </div>
              )}
              <div>
                <dt>{product.name}, on hand</dt>
                <dd className="num">{preview.productBefore} → <strong className={preview.productAfter < 0 ? 'text-danger' : undefined}>{preview.productAfter}</strong> <span className="is-muted">{unit(preview.productAfter)}</span></dd>
              </div>
            </dl>
          ) : (
            <p className="is-muted">Choose a product{product?.trackBatches ? ', batch' : ''} and quantity to see the change.</p>
          )}
        </aside>
      </div>

      <div className="page-actions-bar">
        <button className="button" type="button" onClick={() => navigate('/stock')}>Cancel</button>
        <span className="spacer" />
        <button className="button button-primary" type="button" onClick={submit}>Apply adjustment</button>
      </div>

      <ConfirmationDialog
        open={confirming}
        title="Apply this adjustment?"
        confirmLabel={saving ? 'Applying…' : 'Apply adjustment'}
        tone={draft.direction === 'decrease' ? 'danger' : 'primary'}
        onConfirm={() => void apply()}
        confirmDisabled={saving}
        onCancel={() => setConfirming(false)}
      >
        {preview && product && draft.type && (
          <ul className="dialog-list">
            <li><strong>{ADJUSTMENT_TYPES[draft.type]}:</strong> {draft.direction === 'decrease' ? 'remove' : 'add'} {draft.quantity} {unit(Number(draft.quantity))} {draft.direction === 'decrease' ? 'from' : 'to'} {product.name}{selectedBatch?.batchNumber ? ` (batch ${selectedBatch.batchNumber})` : ''}.</li>
            <li>Stock on hand goes from {preview.productBefore} to {preview.productAfter}.</li>
            <li>This is recorded in the movement history and can’t be edited later.</li>
          </ul>
        )}
      </ConfirmationDialog>

      <ConfirmationDialog
        open={blocker.state === 'blocked'}
        title="Discard this adjustment?"
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        tone="danger"
        onConfirm={() => blocker.proceed?.()}
        onCancel={() => blocker.reset?.()}
      >
        <p>Nothing has been changed yet. The details you entered will be lost.</p>
      </ConfirmationDialog>
    </div>
  );
}
