import type { ReactNode } from 'react';
import { useIsOwner } from '../../../auth/AuthProvider.js';
import { Link } from 'react-router-dom';
import { StatusBadge } from '../../../components/ui/StatusBadge.js';
import { formatCalendarDate, formatGhc } from '../../../lib/format.js';
import type { Product, ProductBatch } from '../../../inventory/types.js';
import { batchStatus, formatQuantity, type StockSummary } from '../../../inventory/stock.js';
import { formatPackagingLong, formulationLabel } from '../../../inventory/packaging.js';
import { unitLabel as packageUnit } from '../../../inventory/stock.js';
import { edition } from '../../../edition/edition.js';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="fact">
      <dt>{label}</dt>
      <dd>{children ?? <span className="is-faint">—</span>}</dd>
    </div>
  );
}

/** The product's permanent details in one short list. */
export function ProductFacts({ product }: { product: Product }) {
  // What a product costs the shop is the owner's to see.
  const isOwner = useIsOwner();
  return (
    <dl className="facts">
      <Fact label="Price">{formatGhc(product.sellingPrice)}</Fact>
      {isOwner && <Fact label="Cost">{formatGhc(product.purchaseCost)}</Fact>}
      {product.agro ? (
        <>
          <Fact label="Product type">{product.agro.productType}</Fact>
          <Fact label="Package size">{product.agro.packaging ? `${formatPackagingLong(product.agro.packaging)} per ${packageUnit(1, product.unit)}` : null}</Fact>
          <Fact label="Brand">{product.agro.brand}</Fact>
          <Fact label="Active ingredient">{[product.agro.activeIngredient, product.agro.concentration].filter(Boolean).join(' · ') || null}</Fact>
          <Fact label="Formulation">{product.agro.formulation ? formulationLabel(product.agro.formulation) : null}</Fact>
          <Fact label="Nutrient grade">{product.agro.strength}</Fact>
          <Fact label={product.agro.productType === 'Seed' ? 'Crop and variety' : 'Use'}>{product.agro.application}</Fact>
        </>
      ) : edition.features.medicineFields ? (
        <>
          <Fact label="Strength">{[product.dosageStrength, product.dosageForm].filter(Boolean).join(' · ') || null}</Fact>
          <Fact label="Pack size">{product.packSize}</Fact>
        </>
      ) : null}
      <Fact label="Barcode">{product.barcode ? <span className="num">{product.barcode}</span> : null}</Fact>
      {edition.features.medicineFields && <Fact label="Generic name">{product.genericName}</Fact>}
      <Fact label="Manufacturer">{product.manufacturer}</Fact>
      <Fact label="Reorder at">{product.reorderLevel}</Fact>
    </dl>
  );
}

/** Current stock, then each batch it is made of, earliest expiry first (the order it sells in). */
export function ProductStock({ product, stock, batches, now }: { product: Product; stock: StockSummary; batches: ProductBatch[]; now: Date }) {
  const ordered = batches
    .filter((batch) => batch.quantity > 0)
    .sort((left, right) => (left.expiryDate ?? '9999').localeCompare(right.expiryDate ?? '9999'));
  const tone = stock.outOfStock ? ' is-out' : stock.lowStock ? ' is-low' : '';

  return (
    <section className="card stock-card" aria-labelledby="stock-title">
      <div className="stock-head">
        <h2 id="stock-title">Stock</h2>
        <p className={`stock-total${tone}`}>
          {stock.outOfStock ? 'Out of stock' : <><span className="num">{formatQuantity(stock.available, product.unit)}</span> in stock</>}
        </p>
      </div>

      <div className="stock-links">
        <Link className="text-link" to={`/stock/receive?product=${product.id}`}>Receive stock</Link>
        {stock.onHand > 0 && <Link className="text-link" to={`/stock/adjust?product=${product.id}`}>Adjust</Link>}
      </div>

      {ordered.length === 0 ? (
        <p className="stock-empty">No stock received yet.</p>
      ) : (
        <table className="batch-table">
          <thead>
            <tr>
              <th scope="col">Batch</th>
              <th scope="col">Expires</th>
              <th scope="col" className="is-end">Quantity</th>
            </tr>
          </thead>
          <tbody>
            {ordered.map((batch) => {
              const status = batchStatus(batch, now);
              return (
                <tr key={batch.id}>
                  <td className="num">{batch.batchNumber ?? '—'}</td>
                  <td>
                    <span className="num">{batch.expiryDate ? formatCalendarDate(batch.expiryDate) : '—'}</span>
                    {status === 'expired' && <StatusBadge tone="danger">Expired</StatusBadge>}
                    {status === 'expires-soon' && <StatusBadge tone="warning">Soon</StatusBadge>}
                  </td>
                  <td className="is-end num">{batch.quantity}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
