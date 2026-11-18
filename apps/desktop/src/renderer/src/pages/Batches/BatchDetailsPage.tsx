import { useMemo, type ReactNode } from 'react';
import { ChevronLeft, ExternalLink, SlidersHorizontal } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { InlineNotice } from '../../components/ui/InlineNotice.js';
import { LoadingState } from '../../components/ui/LoadingState.js';
import { formatCalendarDate, formatDateTime, formatGhc, plural } from '../../lib/format.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import { formatQuantity, summarizeStock } from '../../inventory/stock.js';
import { ADJUSTMENT_TYPES, MOVEMENT_TYPES, PRESCRIPTION_CLASSES } from '../../inventory/types.js';
import { batchHistory, canDeleteBatch, daysToExpiry, expiryStatus, fefoOrder, unavailableReason } from '../../inventory/batches.js';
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

export function BatchDetailsPage() {
  const { batchId = '' } = useParams();
  const store = useInventory();
  const batch = store.batches.find((item) => item.id === batchId);
  const product = batch ? store.getProduct(batch.productId) : undefined;
  const history = useMemo(() => (batch ? batchHistory(batch, store.movements) : null), [batch, store.movements]);

  if (store.status === 'loading') return <LoadingState label="Loading batch" />;

  if (!batch || !history) {
    return (
      <div className="stock-page">
        <div className="empty-state">
          <h2>Batch not found</h2>
          <Link className="button" to="/batches">Back to batches</Link>
        </div>
      </div>
    );
  }

  const status = expiryStatus(batch, store.now);
  const days = daysToExpiry(batch, store.now);
  const reason = unavailableReason(batch, store.now);
  const receipt = store.receipts.find((item) => item.id === batch.receiptId);
  const productBatches = store.batches.filter((item) => item.productId === batch.productId);
  const sellingOrder = fefoOrder(batch.productId, productBatches, store.now);
  const fefoPosition = sellingOrder.findIndex((item) => item.id === batch.id);
  const productStock = product ? summarizeStock(product, productBatches, store.now) : null;
  const unit = (quantity: number) => (product ? formatQuantity(quantity, product.unit) : `${quantity} units`);
  const title = batch.batchNumber ? `Batch ${batch.batchNumber}` : 'Untracked stock';
  // Other batches of the product: sellable ones in the order they sell, then the rest by expiry.
  const siblings = [
    ...sellingOrder,
    ...productBatches
      .filter((item) => !sellingOrder.includes(item))
      .sort((left, right) => (left.expiryDate ?? '9999').localeCompare(right.expiryDate ?? '9999')),
  ];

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
            <ExpiryStatusBadge status={status} />
          </div>
          <p className="page-sub">{product?.name ?? 'Unknown product'}{product && <span className="num"> · {product.sku}</span>}</p>
        </div>
        <div className="page-head-actions">
          {product && (
            <Link className="button" to={`/products/${product.id}`}>
              <ExternalLink size={15} strokeWidth={1.75} aria-hidden="true" />
              View product
            </Link>
          )}
          {batch.quantity > 0 && (
            <Link className="button" to={`/stock/adjust?product=${batch.productId}${batch.batchNumber ? `&batch=${batch.id}` : ''}`}>
              <SlidersHorizontal size={15} strokeWidth={1.75} aria-hidden="true" />
              Adjust stock
            </Link>
          )}
        </div>
      </header>

      {store.notice && <InlineNotice key={store.notice.id} tone={store.notice.tone} message={store.notice.message} onDismiss={store.dismissNotice} />}

      {reason === 'expired' && (
        <InlineNotice tone="error" message={`This batch expired on ${formatCalendarDate(batch.expiryDate!)} and is not available for sale. Its ${unit(batch.quantity)} stay on record until you write them off with an "Expired stock" adjustment.`} />
      )}
      {reason === 'empty' && (
        <InlineNotice tone="info" message="This batch is used up. It is kept as history and is not counted as available stock." />
      )}
      {!reason && status === 'expiring-soon' && days !== null && (
        <InlineNotice tone="warning" message={`This batch expires ${days === 0 ? 'today' : `in ${plural(days, 'day', 'days')}`}. Sell it before later batches of the same product.`} />
      )}

      <div className="batch-details-grid">
        <section className="card batch-card" aria-labelledby="batch-facts-title">
          <h2 className="card-title" id="batch-facts-title">Batch</h2>
          <dl className="batch-facts">
            <Fact label="Batch number">{batch.batchNumber ? <span className="num">{batch.batchNumber}</span> : 'Not tracked'}</Fact>
            <Fact label="Initial quantity received"><span className="num">{unit(history.initialQuantity)}</span></Fact>
            <Fact label="Remaining quantity"><strong className="num">{unit(batch.quantity)}</strong></Fact>
            <Fact label="Purchase cost per unit"><span className="num">{formatGhc(batch.unitCost)}</span></Fact>
            <Fact label="Remaining value"><span className="num">{formatGhc(batch.quantity * batch.unitCost)}</span></Fact>
            <Fact label="Manufacturing date">{batch.manufactureDate ? <span className="num">{formatCalendarDate(batch.manufactureDate)}</span> : null}</Fact>
            <Fact label="Expiry date">
              {batch.expiryDate ? (
                <>
                  <span className="num">{formatCalendarDate(batch.expiryDate)}</span>
                  {days !== null && <span className={`fact-sub num${status === 'expired' ? ' text-danger' : status === 'expiring-soon' ? ' text-warning' : ''}`}>{describeDaysToExpiry(days)}</span>}
                </>
              ) : null}
            </Fact>
            <Fact label="Date received">
              <span className="num">{formatDateTime(batch.receivedAt)}</span>
              {receipt && <span className="fact-sub num">{receipt.reference}{receipt.supplierName ? ` · ${receipt.supplierName}` : ''}</span>}
            </Fact>
            <Fact label="Available for sale">
              {reason === null ? 'Yes' : <span className="text-danger">{reason === 'expired' ? 'No, expired' : 'No, none left'}</span>}
            </Fact>
          </dl>
        </section>

        <section className="card batch-card" aria-labelledby="batch-product-title">
          <h2 className="card-title" id="batch-product-title">Product</h2>
          {product ? (
            <dl className="batch-facts">
              <Fact label="Name"><Link className="text-link" to={`/products/${product.id}`}>{product.name}</Link></Fact>
              <Fact label="SKU"><span className="num">{product.sku}</span></Fact>
              {product.agro ? (
                <>
                  <Fact label="Product type">{product.agro.productType}</Fact>
                  <Fact label="Package size">{packageDescription(product)}</Fact>
                  <Fact label="Active ingredient">{[product.agro.activeIngredient, product.agro.concentration].filter(Boolean).join(' · ') || null}</Fact>
                </>
              ) : (
                <>
                  <Fact label="Generic name">{product.genericName}</Fact>
                  <Fact label="Strength">{[product.dosageStrength, product.dosageForm].filter(Boolean).join(' · ') || null}</Fact>
                  <Fact label="Pack size">{product.packSize}</Fact>
                  <Fact label="Classification">{PRESCRIPTION_CLASSES[product.prescriptionClass]}</Fact>
                </>
              )}
              <Fact label="Product stock available">{productStock && <span className="num">{unit(productStock.available)}</span>}</Fact>
              <Fact label="Selling order (FEFO)">
                {fefoPosition >= 0
                  ? <span className="num">{fefoPosition === 0 ? 'Sells next' : `${ordinal(fefoPosition + 1)} of ${sellingOrder.length}`}</span>
                  : <span className="is-muted">Not in the selling order</span>}
              </Fact>
            </dl>
          ) : <p className="batch-card-empty">The product for this batch is not loaded.</p>}
        </section>
      </div>

      <section className="card stock-card-main" aria-labelledby="batch-history-title">
        <div className="batch-section-head">
          <div>
            <h2 className="card-title" id="batch-history-title">How the quantity changed</h2>
            <p className="is-muted">Every stock movement recorded against this batch, oldest first. Movements cannot be edited or deleted.</p>
          </div>
        </div>

        <dl className="quantity-equation" aria-label="Quantity summary">
          <div><dt>Received</dt><dd className="num">{history.totalReceived}</dd></div>
          <div className="op" aria-hidden="true">+</div>
          <div><dt>Added</dt><dd className="num qty-in">{history.totalAddedByAdjustment}</dd></div>
          <div className="op" aria-hidden="true">−</div>
          <div><dt>Removed</dt><dd className="num qty-out">{history.totalRemoved}</dd></div>
          <div className="op" aria-hidden="true">=</div>
          <div><dt>Remaining</dt><dd className="num"><strong>{batch.quantity}</strong></dd></div>
        </dl>
        {!history.reconciles && (
          <div className="batch-section-pad">
            <InlineNotice tone="warning" message={`The movement history adds up to ${history.ledgerBalance}, but the batch holds ${batch.quantity}. Check the stock ledger.`} />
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
              {history.entries.length === 0 && (
                <tr><td colSpan={8} className="table-empty"><p className="table-empty-title">No movements recorded for this batch</p></td></tr>
              )}
              {history.entries.map(({ movement, balance }) => (
                <tr key={movement.id}>
                  <td className="num is-muted">{formatDateTime(movement.at)}</td>
                  <td>
                    <span className={`movement-type is-${movement.type}`}>{MOVEMENT_TYPES[movement.type]}</span>
                    {movement.type === 'adjustment' && movement.adjustmentType && <span className="cell-sub">{ADJUSTMENT_TYPES[movement.adjustmentType]}</span>}
                  </td>
                  <td className="num code-text">{movement.reference}</td>
                  <td className="is-end num qty-in">{movement.quantityIn > 0 ? `+${movement.quantityIn}` : ''}</td>
                  <td className="is-end num qty-out">{movement.quantityOut > 0 ? `−${movement.quantityOut}` : ''}</td>
                  <td className="is-end num"><strong>{balance}</strong></td>
                  <td><span className="truncate is-muted" title={movement.notes ?? undefined}>{movement.notes ?? '—'}</span></td>
                  <td className="is-muted"><span className="truncate">{movement.actor}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {siblings.length > 1 && (
        <section className="card stock-card-main" aria-labelledby="batch-siblings-title">
          <div className="batch-section-head">
            <div>
              <h2 className="card-title" id="batch-siblings-title">All batches of this product</h2>
              <p className="is-muted">Kept separate. Sellable batches are listed in the order they should sell: earliest expiry first.</p>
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
                {siblings.map((item) => {
                  const position = sellingOrder.indexOf(item);
                  const itemReason = unavailableReason(item, store.now);
                  return (
                    <tr key={item.id} className={item.id === batch.id ? 'is-current' : undefined}>
                      <td className="num">{position >= 0 ? position + 1 : <span className="is-muted">{itemReason === 'expired' ? 'Expired' : 'Used up'}</span>}</td>
                      <td className="num code-text">
                        {item.id === batch.id
                          ? <strong>{item.batchNumber ?? 'Untracked'} <span className="is-muted">(this batch)</span></strong>
                          : <Link className="text-link" to={`/batches/${item.id}`}>{item.batchNumber ?? 'Untracked'}</Link>}
                      </td>
                      <td className="num">{item.expiryDate ? formatCalendarDate(item.expiryDate) : '—'}</td>
                      <td><ExpiryStatusBadge status={expiryStatus(item, store.now)} /></td>
                      <td className="is-end num">{item.quantity}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <p className="record-note">
        {canDeleteBatch(batch, store.movements)
          ? 'This batch has no stock movements.'
          : `This batch has ${plural(history.entries.length, 'stock movement', 'stock movements')} and is part of the stock record, so it cannot be deleted. To remove its stock, record a stock adjustment.`}
      </p>
    </div>
  );
}

function ordinal(value: number): string {
  const suffix = value % 100 >= 11 && value % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[value % 10] ?? 'th';
  return `${value}${suffix}`;
}
