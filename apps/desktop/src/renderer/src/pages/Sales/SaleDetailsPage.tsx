import { useState, type ReactNode } from 'react';
import { ChevronLeft, Printer, ReceiptText } from 'lucide-react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { LoadingState } from '../../components/ui/LoadingState.js';
import { PrintableReceipt, printReceipt, ReceiptDialog, usePaperWidth } from '../../components/receipt/ReceiptPrint.js';
import { formatCalendarDate, formatDateTime, formatGhc } from '../../lib/format.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import { paymentMethodLabel } from '../../inventory/types.js';
import { SaleStatusBadge } from './components/SaleStatusBadge.js';
import { totalQuantity } from './utils/salesQuery.js';
import '../Stock/stock.css';
import './sales.css';
import { soldItemName } from '../../inventory/packaging.js';
import { LineThumb } from '../../components/ui/LineThumb.js';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="sale-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/**
 * One sale exactly as it was recorded: items at the prices charged, the batches stock came from,
 * and the payment. Read-only; viewing or reprinting never changes the sale or inventory.
 */
export function SaleDetailsPage() {
  const { saleId = '' } = useParams();
  const location = useLocation();
  const store = useInventory();
  const sale = store.sales.find((item) => item.id === saleId);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [paper, setPaper] = usePaperWidth();
  // Return to the list as it was left (range, filters, page), when we came from it.
  const back = (location.state as { from?: string } | null)?.from ?? '/sales';

  if (store.status === 'loading') return <LoadingState label="Loading sale" />;

  if (!sale) {
    return (
      <div className="stock-page">
        <div className="empty-state">
          <h2>Sale not found</h2>
          <Link className="button" to="/sales">Back to sales history</Link>
        </div>
      </div>
    );
  }

  const allocations = sale.lines.flatMap((line) => line.allocations.map((allocation) => ({ line, allocation })));
  const batchExists = new Set(store.batches.map((batch) => batch.id));

  return (
    <div className="stock-page sale-details">
      <Link className="back-link" to={back}>
        <ChevronLeft size={16} aria-hidden="true" />
        Sales history
      </Link>

      <header className="page-head">
        <div>
          <div className="title-line">
            <h1>Sale <span className="num">{sale.receiptNumber}</span></h1>
            <SaleStatusBadge status={sale.status} />
          </div>
          <p className="page-sub num">{formatDateTime(sale.soldAt)} · {sale.cashier}</p>
        </div>
        <div className="page-head-actions">
          <button className="button" type="button" onClick={() => setReceiptOpen(true)}>
            <ReceiptText size={16} strokeWidth={1.75} aria-hidden="true" />
            View receipt
          </button>
          <button className="button button-primary" type="button" onClick={printReceipt}>
            <Printer size={16} strokeWidth={1.75} aria-hidden="true" />
            Print receipt
          </button>
        </div>
      </header>

      <div className="sale-details-grid">
        <section className="card sale-card" aria-labelledby="sale-info-title">
          <h2 className="card-title" id="sale-info-title">Transaction</h2>
          <dl className="sale-facts">
            <Fact label="Sale reference"><span className="num">{sale.receiptNumber}</span></Fact>
            <Fact label="Date and time"><span className="num">{formatDateTime(sale.soldAt)}</span></Fact>
            <Fact label="Status"><SaleStatusBadge status={sale.status} /></Fact>
            <Fact label="Payment method">{paymentMethodLabel(sale.paymentMethod, sale.paymentNote)}</Fact>
            {sale.paymentReference && <Fact label="MoMo transaction ID"><span className="num">{sale.paymentReference}</span></Fact>}
            <Fact label="Served by">{sale.cashier}</Fact>
          </dl>
        </section>

        <section className="card sale-card" aria-labelledby="sale-money-title">
          <h2 className="card-title" id="sale-money-title">Financial summary</h2>
          <dl className="sale-facts">
            <Fact label="Subtotal"><span className="num">{formatGhc(sale.subtotal)}</span></Fact>
            <Fact label="Discount"><span className="num">{sale.discount > 0 ? `−${formatGhc(sale.discount)}` : formatGhc(0)}</span></Fact>
            <Fact label="Grand total"><strong className="num sale-grand">{formatGhc(sale.totalAmount)}</strong></Fact>
            <Fact label="Amount received"><span className="num">{formatGhc(sale.amountReceived)}</span></Fact>
            <Fact label="Change given"><span className="num">{formatGhc(sale.changeGiven)}</span></Fact>
          </dl>
        </section>
      </div>

      <section className="card stock-card-main" aria-labelledby="sale-items-title">
        <div className="sale-section-head">
          <h2 className="card-title" id="sale-items-title">Items</h2>
          <p className="is-muted">{sale.lines.length} {sale.lines.length === 1 ? 'product' : 'products'}, {totalQuantity(sale)} units, at the prices charged on the day.</p>
        </div>
        <div className="table-scroll">
          <table className="stock-table sale-items-table">
            <colgroup><col className="col-product" /><col className="col-sku" /><col className="col-qty" /><col className="col-money" /><col className="col-money" /><col className="col-money" /></colgroup>
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col">SKU</th>
                <th scope="col" className="is-end">Quantity</th>
                <th scope="col" className="is-end">Unit price</th>
                <th scope="col" className="is-end">Discount</th>
                <th scope="col" className="is-end">Line total</th>
              </tr>
            </thead>
            <tbody>
              {sale.lines.map((line) => (
                <tr key={line.productId}>
                  <td>
                    <div className="name-with-thumb">
                    <LineThumb product={store.getProduct(line.productId)} name={line.productName} />
                    <div className="name-stack">
                    {store.getProduct(line.productId)
                      ? <Link className="row-title" to={`/products/${line.productId}`}>{line.productName}</Link>
                      : <span className="row-title">{line.productName}</span>}
                    {line.packaging && <span className="cell-sub">Packaging {line.packaging}</span>}
                    </div>
                    </div>
                  </td>
                  <td className="num code-text is-muted">{line.sku}</td>
                  <td className="is-end num">{line.quantity}</td>
                  <td className="is-end num">{formatGhc(line.unitPrice)}</td>
                  <td className="is-end num is-muted">—</td>
                  <td className="is-end num"><strong>{formatGhc(line.lineTotal)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card stock-card-main" aria-labelledby="sale-batches-title">
        <div className="sale-section-head">
          <h2 className="card-title" id="sale-batches-title">Batch allocation</h2>
          <p className="is-muted">Where the stock came from, earliest expiry first, as deducted at the time of sale.</p>
        </div>
        {allocations.length === 0 ? (
          <p className="sale-section-empty">This demonstration sale was recorded before batch tracking, so it has no batch details.</p>
        ) : (
          <div className="table-scroll">
            <table className="stock-table sale-batches-table">
              <colgroup><col className="col-product" /><col className="col-batch" /><col className="col-qty" /><col className="col-expiry" /></colgroup>
              <thead>
                <tr>
                  <th scope="col">Product</th>
                  <th scope="col">Batch</th>
                  <th scope="col" className="is-end">Quantity deducted</th>
                  <th scope="col">Expiry date</th>
                </tr>
              </thead>
              <tbody>
                {allocations.map(({ line, allocation }) => (
                  <tr key={`${line.productId}-${allocation.batchId}`}>
                    <td><span className="row-title">{soldItemName(line)}</span></td>
                    <td className="num code-text">
                      {batchExists.has(allocation.batchId)
                        ? <Link className="text-link" to={`/batches/${allocation.batchId}`}>{allocation.batchNumber ?? 'Untracked stock'}</Link>
                        : allocation.batchNumber ?? 'Untracked stock'}
                    </td>
                    <td className="is-end num">{allocation.quantity}</td>
                    <td className="num">{allocation.expiryDate ? formatCalendarDate(allocation.expiryDate) : 'No expiry date'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="record-note">Sale records are permanent. They cannot be edited or deleted, and reprinting a receipt does not create a new sale.</p>

      <ReceiptDialog sale={sale} open={receiptOpen} paper={paper} onPaperChange={setPaper} onClose={() => setReceiptOpen(false)} />
      <PrintableReceipt sale={sale} paper={paper} />
    </div>
  );
}
