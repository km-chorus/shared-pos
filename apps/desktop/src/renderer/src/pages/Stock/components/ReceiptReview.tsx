import { CircleAlert } from 'lucide-react';
import { formatCalendarDate, formatGhc } from '../../../lib/format.js';
import type { ReceiptInput } from '../../../inventory/stock.js';
import type { Product, ProductBatch } from '../../../inventory/types.js';
import { receiptPreview, type LineMessages, type ReceiptDraft } from '../utils/stockValidation.js';

interface ReceiptReviewProps {
  draft: ReceiptDraft;
  input: ReceiptInput;
  products: Product[];
  batches: ProductBatch[];
  warnings: Record<string, LineMessages>;
  reference: string;
}

/** What will be recorded, line by line, with each product's stock before and after. */
export function ReceiptReview({ draft, input, products, batches, warnings, reference }: ReceiptReviewProps) {
  const names = new Map(products.map((product) => [product.id, product]));
  const preview = receiptPreview(input, batches);
  const units = input.lines.reduce((total, line) => total + line.quantity, 0);
  const value = input.lines.reduce((total, line) => total + line.quantity * line.unitCost, 0);
  const warningList = draft.lines.flatMap((line, index) => Object.values(warnings[line.key] ?? {}).map((message) => `Product ${index + 1}: ${message}`));

  return (
    <section className="card review-card" aria-labelledby="review-title">
      <div className="review-head">
        <div>
          <h2 id="review-title">Review receipt {reference}</h2>
          <p className="page-sub">Check the details. Stock changes only when you confirm.</p>
        </div>
        <dl className="review-meta">
          <div><dt>Received</dt><dd>{formatCalendarDate(input.receivedDate)}</dd></div>
          <div><dt>Supplier</dt><dd>{input.supplierName ?? '—'}</dd></div>
          <div><dt>Purchase reference</dt><dd>{input.purchaseReference ?? '—'}</dd></div>
        </dl>
      </div>

      {warningList.length > 0 && (
        <ul className="review-warnings" aria-label="Warnings">
          {warningList.map((warning) => <li key={warning}><CircleAlert size={15} aria-hidden="true" />{warning}</li>)}
        </ul>
      )}

      <div className="table-scroll">
        <table className="stock-table review-table">
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">Batch</th>
              <th scope="col">Expiry</th>
              <th scope="col" className="is-end">Quantity</th>
              <th scope="col" className="is-end">Unit cost</th>
              <th scope="col" className="is-end">Line total</th>
              <th scope="col" className="is-end">Stock before → after</th>
            </tr>
          </thead>
          <tbody>
            {input.lines.map((line, index) => {
              const product = names.get(line.productId)!;
              const { before, after, mergesInto } = preview[index]!;
              return (
                <tr key={draft.lines[index]!.key}>
                  <td><span className="row-title">{product.name}</span><span className="cell-sub num">{product.sku}</span></td>
                  <td>
                    {line.batchNumber ? <span className="num">{line.batchNumber}</span> : <span className="is-muted">Not tracked</span>}
                    {line.batchNumber && <span className="cell-sub">{mergesInto ? 'Adds to existing batch' : 'New batch'}</span>}
                  </td>
                  <td className="num">{line.expiryDate ? formatCalendarDate(line.expiryDate) : '—'}</td>
                  <td className="is-end num">+{line.quantity}</td>
                  <td className="is-end num">{formatGhc(line.unitCost)}</td>
                  <td className="is-end num">{formatGhc(line.quantity * line.unitCost)}</td>
                  <td className="is-end num">{before} → <strong>{after}</strong></td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={3}>{input.lines.length} {input.lines.length === 1 ? 'product' : 'products'}</th>
              <td className="is-end num"><strong>{units}</strong></td>
              <td />
              <td className="is-end num"><strong>{formatGhc(value)}</strong></td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      {input.notes && <p className="review-notes"><span>Notes</span>{input.notes}</p>}
    </section>
  );
}
