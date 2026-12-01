import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ChevronLeft, ExternalLink, PencilLine, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import type { BatchDetailDto, BatchDetailsResult, BatchMovementsResult } from '@pos/shared-types';
import { ConfirmationDialog } from '../../components/ui/ConfirmationDialog.js';
import { InlineNotice } from '../../components/ui/InlineNotice.js';
import { LoadingState } from '../../components/ui/LoadingState.js';
import { StatusBadge } from '../../components/ui/StatusBadge.js';
import { formatCalendarDate, formatDateTime, formatGhc, plural } from '../../lib/format.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import { formatQuantity } from '../../inventory/stock.js';
import { ADJUSTMENT_TYPES, MOVEMENT_TYPES, PRESCRIPTION_CLASSES, type Product } from '../../inventory/types.js';
import { movementFromDto } from '../../api/inventoryApi.js';
import { batchesApi, expiryStatusOf, unavailableText, type BatchEdit } from '../../api/batchesApi.js';
import { edition } from '../../edition/edition.js';
import { describeDaysToExpiry, ExpiryStatusBadge } from './components/ExpiryStatusBadge.js';
import '../Stock/stock.css';
import './batches.css';
import { packageDescription } from '../../inventory/packaging.js';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="batch-fact">
      <dt>{label}</dt>
      <dd>{children ?? <span className="is-muted">—</span>}</dd>
    </div>
  );
}

const isDrugStore = edition.id === 'drug-store';
const isAgro = edition.id === 'agro-chemicals';

/**
 * One batch, as the batch service reports it for the business date: expiry status, days remaining, its
 * place in the selling order (FEFO) and its whole stock history with a running balance.
 */
export function BatchDetailsPage() {
  const { batchId = '' } = useParams();
  const store = useInventory();
  const [details, setDetails] = useState<BatchDetailsResult | null>(null);
  const [history, setHistory] = useState<BatchMovementsResult | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [detailResult, historyResult] = await Promise.all([batchesApi.get(batchId), batchesApi.movements(batchId)]);
    if (!detailResult.ok) { setError(detailResult.failure); return; }
    setError(null);
    setDetails(detailResult.data);
    if (historyResult.ok) setHistory(historyResult.data);
  }, [batchId]);
  // A different batch starts from a loading state; a stock refresh updates in place.
  useEffect(() => { setDetails(null); setHistory(null); }, [batchId]);
  useEffect(() => { void load(); }, [load, store.batches]);

  if (error && !details) {
    if (error.code === 'BATCH_NOT_FOUND' || error.code === 'VALIDATION_ERROR') {
      return (
        <div className="stock-page">
          <div className="empty-state">
            <h2>Batch not found</h2>
            <Link className="button" to="/batches">Back to batches</Link>
          </div>
        </div>
      );
    }
    return (
      <div className="stock-page">
        <div className="list-error" role="alert">
          <p>The batch could not be loaded. {error.message}</p>
          <button className="button" type="button" onClick={() => void load()}><RefreshCw size={15} aria-hidden="true" />Try again</button>
        </div>
      </div>
    );
  }
  if (!details) return <LoadingState label="Loading batch" />;

  const { batch, fefoPosition, siblings } = details;
  const product = store.getProduct(batch.productId);
  const status = expiryStatusOf(batch.expiry.state);
  const days = batch.expiry.daysRemaining;
  const reason = batch.unavailableReason;
  const unit = (quantity: number) => formatQuantity(quantity, batch.product.unit as Product['unit']);
  const title = batch.batchNumber ? `Batch ${batch.batchNumber}` : 'Untracked stock';
  const held = batch.status !== 'active';
  const sellingCount = siblings.filter((item) => item.sellable).length;
  const productAvailable = siblings.filter((item) => item.sellable).reduce((sum, item) => sum + item.quantityRemaining, 0);
  const totals = history?.totals;

  return (
    <div className="stock-page batch-details">
      <Link className="back-link" to="/batches">
        <ChevronLeft size={16} aria-hidden="true" />
        Batch and expiry
      </Link>

      <header className="page-head">
        <div>
          <div className="title-line">
            <h1 className="num">{title}</h1>
            {held ? <StatusBadge tone="danger">{batch.status === 'recalled' ? 'Recalled' : 'Quarantined'}</StatusBadge> : <ExpiryStatusBadge status={status} />}
          </div>
          <p className="page-sub">{batch.product.name}<span className="num"> · {batch.product.sku}</span></p>
        </div>
        <div className="page-head-actions">
          <Link className="button" to={`/products/${batch.productId}`}>
            <ExternalLink size={15} strokeWidth={1.75} aria-hidden="true" />
            View product
          </Link>
          <button className="button" type="button" onClick={() => setEditing(true)}>
            <PencilLine size={15} strokeWidth={1.75} aria-hidden="true" />
            Edit details
          </button>
          {batch.quantityRemaining > 0 && (
            <Link className="button" to={`/stock/adjust?product=${batch.productId}${batch.batchNumber ? `&batch=${batch.id}` : ''}`}>
              <SlidersHorizontal size={15} strokeWidth={1.75} aria-hidden="true" />
              Adjust stock
            </Link>
          )}
        </div>
      </header>

      {notice && <InlineNotice tone="success" message={notice} onDismiss={() => setNotice(null)} />}
      {store.notice && <InlineNotice key={store.notice.id} tone={store.notice.tone} message={store.notice.message} onDismiss={store.dismissNotice} />}

      {reason === 'expired' && (
        <InlineNotice tone="error" message={`This batch expired on ${formatCalendarDate(batch.expiryDate!)} and is not available for sale. Its ${unit(batch.quantityRemaining)} stay on record until you write them off with an "Expired stock" adjustment.`} />
      )}
      {(reason === 'quarantined' || reason === 'recalled') && (
        <InlineNotice tone="error" message={`This batch is ${reason} and is not available for sale. ${batch.quantityRemaining > 0 ? `Its ${unit(batch.quantityRemaining)} stay on record until you return or write them off with an adjustment, or set the batch back to active.` : ''}`} />
      )}
      {reason === 'empty' && (
        <InlineNotice tone="info" message="This batch is used up. It is kept as history and is not counted as available stock." />
      )}
      {!reason && batch.expiry.state === 'expiring' && days !== null && (
        <InlineNotice tone="warning" message={`This batch expires ${days === 0 ? 'today' : `in ${plural(days, 'day', 'days')}`}. Sell it before later batches of the same product.`} />
      )}

      <div className="batch-details-grid">
        <section className="card batch-card" aria-labelledby="batch-facts-title">
          <h2 className="card-title" id="batch-facts-title">Batch</h2>
          <dl className="batch-facts">
            <Fact label="Batch number">{batch.batchNumber ? <span className="num">{batch.batchNumber}</span> : 'Not tracked'}</Fact>
            <Fact label="Initial quantity received"><span className="num">{unit(batch.initialQuantity)}</span></Fact>
            {batch.quantityReceived !== batch.initialQuantity && <Fact label="Received in total"><span className="num">{unit(batch.quantityReceived)}</span></Fact>}
            <Fact label="Remaining quantity"><strong className="num">{unit(batch.quantityRemaining)}</strong></Fact>
            <Fact label={isDrugStore ? 'Purchase cost per unit' : 'Unit cost'}><span className="num">{formatGhc(Number(batch.unitCost))}</span></Fact>
            <Fact label="Remaining value"><span className="num">{formatGhc(Number(batch.value))}</span></Fact>
            {isDrugStore && (
              <Fact label="Selling price">
                <span className="num">{formatGhc(Number(batch.sellingPrice ?? batch.product.sellingPrice))}</span>
                <span className="fact-sub">{batch.sellingPrice ? 'Price for this batch' : 'Product price'}</span>
              </Fact>
            )}
            {isAgro && <Fact label="Packaging unit">{packagingText(batch)}</Fact>}
            <Fact label="Manufacturing date">{batch.manufactureDate ? <span className="num">{formatCalendarDate(batch.manufactureDate)}</span> : null}</Fact>
            <Fact label="Expiry date">
              {batch.expiryDate ? (
                <>
                  <span className="num">{formatCalendarDate(batch.expiryDate)}</span>
                  {days !== null && <span className={`fact-sub num${status === 'expired' ? ' text-danger' : status === 'expiring-soon' ? ' text-warning' : ''}`}>{describeDaysToExpiry(days)}</span>}
                </>
              ) : batch.product.trackExpiry ? null : 'Does not expire'}
            </Fact>
            <Fact label="Date received">
              <span className="num">{formatDateTime(batch.receivedAt)}</span>
              {(batch.receiptReference || batch.supplierName) && <span className="fact-sub num">{[batch.receiptReference, batch.supplierName].filter(Boolean).join(' · ')}</span>}
            </Fact>
            <Fact label="Available for sale">
              {reason === null ? 'Yes' : <span className="text-danger">No, {unavailableText(reason)?.toLowerCase()}</span>}
            </Fact>
          </dl>
        </section>

        <section className="card batch-card" aria-labelledby="batch-product-title">
          <h2 className="card-title" id="batch-product-title">Product</h2>
          <dl className="batch-facts">
            <Fact label="Name"><Link className="text-link" to={`/products/${batch.productId}`}>{batch.product.name}</Link></Fact>
            <Fact label="SKU"><span className="num">{batch.product.sku}</span></Fact>
            {isDrugStore ? (
              <>
                <Fact label="Generic name">{batch.product.genericName}</Fact>
                <Fact label="Strength">{[batch.product.dosageStrength, batch.product.dosageForm].filter(Boolean).join(' · ') || null}</Fact>
                {product?.packSize !== undefined && <Fact label="Pack size">{product.packSize}</Fact>}
                {product && <Fact label="Classification">{PRESCRIPTION_CLASSES[product.prescriptionClass]}</Fact>}
              </>
            ) : isAgro ? (
              <>
                <Fact label="Product type">{batch.product.productType}</Fact>
                <Fact label="Package size">{product ? packageDescription(product) : packagingText(batch)}</Fact>
                {product?.agro && <Fact label="Active ingredient">{[product.agro.activeIngredient, product.agro.concentration].filter(Boolean).join(' · ') || null}</Fact>}
              </>
            ) : null}
            <Fact label="Product stock available"><span className="num">{unit(productAvailable)}</span></Fact>
            <Fact label="Selling order (FEFO)">
              {fefoPosition !== null
                ? <span className="num">{fefoPosition === 1 ? 'Sells next' : `${ordinal(fefoPosition)} of ${sellingCount}`}</span>
                : <span className="is-muted">Not in the selling order</span>}
            </Fact>
          </dl>
        </section>
      </div>

      <section className="card stock-card-main" aria-labelledby="batch-history-title">
        <div className="batch-section-head">
          <div>
            <h2 className="card-title" id="batch-history-title">How the quantity changed</h2>
            <p className="is-muted">Every stock movement recorded against this batch, oldest first. Movements cannot be edited or deleted.</p>
          </div>
        </div>

        {totals && (
          <dl className="quantity-equation" aria-label="Quantity summary">
            <div><dt>Received</dt><dd className="num">{totals.received}</dd></div>
            <div className="op" aria-hidden="true">+</div>
            <div><dt>Added</dt><dd className="num qty-in">{totals.addedByAdjustment}</dd></div>
            <div className="op" aria-hidden="true">−</div>
            <div><dt>Removed</dt><dd className="num qty-out">{totals.removed}</dd></div>
            <div className="op" aria-hidden="true">=</div>
            <div><dt>Remaining</dt><dd className="num"><strong>{batch.quantityRemaining}</strong></dd></div>
          </dl>
        )}
        {totals && !totals.reconciles && (
          <div className="batch-section-pad">
            <InlineNotice tone="warning" message={`The movement history adds up to ${totals.ledgerBalance}, but the batch holds ${batch.quantityRemaining}. Check the stock ledger.`} />
          </div>
        )}

        <div className="table-scroll">
          <table className="stock-table batch-history-table">
            <caption className="visually-hidden">Stock movements for this batch, oldest first</caption>
            <colgroup>
              <col className="col-when" /><col className="col-type" /><col className="col-ref" />
              <col className="col-in" /><col className="col-out" /><col className="col-balance" />
              <col className="col-notes" /><col className="col-actor" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Date and time</th>
                <th scope="col">Movement</th>
                <th scope="col">Reference</th>
                <th scope="col" className="is-end">In</th>
                <th scope="col" className="is-end">Out</th>
                <th scope="col" className="is-end">Batch balance</th>
                <th scope="col">Notes</th>
                <th scope="col">Recorded by</th>
              </tr>
            </thead>
            <tbody>
              {!history && <tr><td colSpan={8} className="table-empty"><p className="is-muted">Loading history…</p></td></tr>}
              {history && history.items.length === 0 && (
                <tr><td colSpan={8} className="table-empty"><p className="table-empty-title">No movements recorded for this batch</p></td></tr>
              )}
              {history?.items.map((entry) => {
                const movement = movementFromDto(entry.movement);
                return (
                  <tr key={movement.id}>
                    <td className="num is-muted">{formatDateTime(movement.at)}</td>
                    <td>
                      <span className={`movement-type is-${movement.type}`}>{MOVEMENT_TYPES[movement.type]}</span>
                      {movement.type === 'adjustment' && movement.adjustmentType && <span className="cell-sub">{ADJUSTMENT_TYPES[movement.adjustmentType]}</span>}
                    </td>
                    <td className="num code-text">{movement.reference}</td>
                    <td className="is-end num qty-in">{movement.quantityIn > 0 ? `+${movement.quantityIn}` : ''}</td>
                    <td className="is-end num qty-out">{movement.quantityOut > 0 ? `−${movement.quantityOut}` : ''}</td>
                    <td className="is-end num"><strong>{entry.balance}</strong></td>
                    <td><span className="truncate is-muted" title={movement.notes ?? undefined}>{movement.notes ?? '—'}</span></td>
                    <td className="is-muted"><span className="truncate">{movement.actor}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {history && history.meta.total > history.items.length && <p className="record-note">Showing the first {history.items.length} of {history.meta.total} movements.</p>}
      </section>

      {siblings.length > 1 && (
        <section className="card stock-card-main" aria-labelledby="batch-siblings-title">
          <div className="batch-section-head">
            <div>
              <h2 className="card-title" id="batch-siblings-title">All batches of this product</h2>
              <p className="is-muted">Kept separate. Sellable batches are listed in the order they should sell: earliest expiry first{batch.product.trackExpiry ? '' : ', then the oldest delivery'}.</p>
            </div>
          </div>
          <div className="table-scroll">
            <table className="stock-table batch-siblings-table">
              <caption className="visually-hidden">Every batch of this product, sellable ones in selling order</caption>
              <colgroup><col className="col-order" /><col className="col-batch" /><col className="col-expiry" /><col className="col-status" /><col className="col-qty" /></colgroup>
              <thead>
                <tr>
                  <th scope="col">Order</th>
                  <th scope="col">Batch</th>
                  <th scope="col">Expiry date</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="is-end">Remaining</th>
                </tr>
              </thead>
              <tbody>
                {siblings.map((item, index) => (
                  <tr key={item.id} className={item.id === batch.id ? 'is-current' : undefined}>
                    <td className="num">{item.sellable ? index + 1 : <span className="is-muted">{unavailableText(item.unavailableReason)}</span>}</td>
                    <td className="num code-text">
                      {item.id === batch.id
                        ? <strong>{item.batchNumber ?? 'Untracked'} <span className="is-muted">(this batch)</span></strong>
                        : <Link className="text-link" to={`/batches/${item.id}`}>{item.batchNumber ?? 'Untracked'}</Link>}
                    </td>
                    <td className="num">{item.expiryDate ? formatCalendarDate(item.expiryDate) : '—'}</td>
                    <td>{item.status !== 'active' ? <StatusBadge tone="danger">{item.status === 'recalled' ? 'Recalled' : 'Quarantined'}</StatusBadge> : <ExpiryStatusBadge status={expiryStatusOf(item.expiry.state)} />}</td>
                    <td className="is-end num">{item.quantityRemaining}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <p className="record-note">
        {history && history.meta.total === 0
          ? 'This batch has no stock movements.'
          : `This batch has ${plural(history?.meta.total ?? 0, 'stock movement', 'stock movements')} and is part of the stock record, so it cannot be deleted. To remove its stock, record a stock adjustment.`}
      </p>

      {editing && (
        <EditBatchDialog
          batch={batch}
          onCancel={() => setEditing(false)}
          onSaved={(result, message) => { setEditing(false); setDetails(result); setNotice(message); void load(); store.reload(); }}
        />
      )}
    </div>
  );
}

function packagingText(batch: BatchDetailDto): string | null {
  return batch.product.packagingAmount && batch.product.packagingUnit ? `${Number(batch.product.packagingAmount)} ${batch.product.packagingUnit} per ${batch.product.unit.toLowerCase()}` : null;
}

function ordinal(value: number): string {
  const suffix = value % 100 >= 11 && value % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[value % 10] ?? 'th';
  return `${value}${suffix}`;
}

/* ---------- Edit details ---------- */

/**
 * Corrections to a batch's details. Quantities and cost can't be edited here: they change only through
 * receiving and adjustments, which keep the stock history. Every change needs a reason and is audited.
 */
function EditBatchDialog({ batch, onCancel, onSaved }: { batch: BatchDetailDto; onCancel: () => void; onSaved: (result: BatchDetailsResult, message: string) => void }) {
  const [draft, setDraft] = useState({
    batchNumber: batch.batchNumber ?? '', manufactureDate: batch.manufactureDate ?? '', expiryDate: batch.expiryDate ?? '',
    sellingPrice: batch.sellingPrice ?? '', supplierName: batch.supplierName ?? '', status: batch.status, reason: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof draft>) => { setDraft((current) => ({ ...current, ...patch })); setErrors({}); };

  const save = async () => {
    const edit: BatchEdit = { version: batch.version, reason: draft.reason.trim() };
    if (batch.product.trackBatches && draft.batchNumber.trim().toUpperCase() !== (batch.batchNumber ?? '')) edit.batchNumber = draft.batchNumber.trim();
    if (draft.manufactureDate !== (batch.manufactureDate ?? '')) edit.manufactureDate = draft.manufactureDate || null;
    if (batch.product.trackExpiry && draft.expiryDate !== (batch.expiryDate ?? '')) edit.expiryDate = draft.expiryDate || null;
    if (isDrugStore && draft.sellingPrice.trim() !== (batch.sellingPrice ?? '')) edit.sellingPrice = draft.sellingPrice.trim() || null;
    if (draft.supplierName.trim() !== (batch.supplierName ?? '')) edit.supplierName = draft.supplierName.trim() || null;
    if (draft.status !== batch.status) edit.status = draft.status;
    if (Object.keys(edit).length === 2) { setErrors({ form: 'Nothing was changed.' }); return; }
    if (edit.reason.length < 3) { setErrors({ reason: 'Give a reason for the change.' }); return; }
    setSaving(true);
    const result = await batchesApi.update(batch.id, edit);
    setSaving(false);
    if (result.ok) { onSaved(result.data, 'Batch details saved.'); return; }
    const fieldErrors: Record<string, string> = {};
    for (const item of result.failure.errors ?? []) fieldErrors[item.path.replace(/^body\./, '')] = item.message;
    setErrors(Object.keys(fieldErrors).length > 0 ? fieldErrors : { form: result.failure.message });
  };

  const field = (key: keyof typeof draft, label: string, input: ReactNode, hint?: string) => (
    <label className="restore-type">
      <span>{label}</span>
      {input}
      {hint && <span className="field-hint">{hint}</span>}
      {errors[key] && <span className="field-error" role="alert">{errors[key]}</span>}
    </label>
  );

  return (
    <ConfirmationDialog open title={`Edit batch ${batch.batchNumber ?? ''}`.trim()} confirmLabel={saving ? 'Saving…' : 'Save changes'} confirmDisabled={saving} onConfirm={() => void save()} onCancel={onCancel}>
      <p className="field-hint">Quantities and cost can’t be changed here: use Adjust stock, so the history stays complete.</p>
      {batch.product.trackBatches && field('batchNumber', 'Batch number', <input className="input num" value={draft.batchNumber} maxLength={30} onChange={(event) => set({ batchNumber: event.target.value })} />)}
      {field('manufactureDate', 'Manufacturing date', <input className="input" type="date" value={draft.manufactureDate} onChange={(event) => set({ manufactureDate: event.target.value })} />)}
      {batch.product.trackExpiry && field('expiryDate', 'Expiry date', <input className="input" type="date" value={draft.expiryDate} onChange={(event) => set({ expiryDate: event.target.value })} />, 'Correct it only if it was recorded wrongly. A past date marks the batch expired.')}
      {isDrugStore && field('sellingPrice', 'Selling price for this batch (GH₵)', <input className="input num" inputMode="decimal" value={draft.sellingPrice} placeholder={`Product price ${batch.product.sellingPrice}`} onChange={(event) => set({ sellingPrice: event.target.value })} />, 'Leave blank to use the product’s price.')}
      {field('supplierName', 'Supplier', <input className="input" value={draft.supplierName} maxLength={120} onChange={(event) => set({ supplierName: event.target.value })} />)}
      {field('status', 'Status', (
        <select className="input select" value={draft.status} onChange={(event) => set({ status: event.target.value as typeof draft.status })}>
          <option value="active">Active: can be sold</option>
          <option value="quarantined">Quarantined: held for checking, not sold</option>
          <option value="recalled">Recalled: withdrawn, never sold</option>
        </select>
      ))}
      {field('reason', 'Reason for the change', <input className="input" value={draft.reason} maxLength={300} placeholder="For example: expiry date misread on delivery" onChange={(event) => set({ reason: event.target.value })} />)}
      {errors.form && <p className="field-error" role="alert">{errors.form}</p>}
      {errors.version && <p className="field-error" role="alert">{errors.version}</p>}
    </ConfirmationDialog>
  );
}
