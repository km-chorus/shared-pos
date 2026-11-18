import { formatDateTime, formatGhc } from '../../lib/format.js';
import { paymentMethodLabel, type SaleRecord } from '../../inventory/types.js';
import type { PaperWidth, ReceiptProfile } from '../../settings/settings.js';

export type { PaperWidth };

/** The software credit printed at the foot of every receipt, in both editions. Not editable in Settings. */
export const RECEIPT_CREDIT = { line: 'Software powered by Chorvex', phone: '0556556080' } as const;

/** Plain amounts on receipts: the currency is stated once in the header row, which keeps narrow columns readable. */
const amount = (value: number) => formatGhc(value).replace('GH₵', '');

/**
 * A thermal-printer receipt: one narrow column, monospaced figures, no colour.
 * The same markup is the on-screen preview, the Settings preview and what is printed.
 * What it shows (business details, logo, footer, optional lines) comes from Settings via the profile.
 */
export function Receipt({ sale, profile, paper }: { sale: SaleRecord; profile: ReceiptProfile; paper: PaperWidth }) {
  const showPayment = profile.showPaymentMethod || profile.showAmountReceived || profile.showChange;
  return (
    <article className={`receipt is-${paper}`} aria-label={`Receipt ${sale.receiptNumber}`}>
      <header className="receipt-head">
        {profile.logoDataUrl && <img className="receipt-logo" src={profile.logoDataUrl} alt="" />}
        <p className="receipt-business">{profile.name}</p>
        {profile.address && <p>{profile.address}</p>}
        {profile.phone && <p>Tel: {profile.phone}</p>}
      </header>

      <dl className="receipt-meta">
        {profile.showReference && <div><dt>Receipt</dt><dd>{sale.receiptNumber}</dd></div>}
        <div><dt>Date</dt><dd>{formatDateTime(sale.soldAt)}</dd></div>
        <div><dt>Served by</dt><dd>{sale.cashier}</dd></div>
      </dl>

      <table className="receipt-items">
        <thead>
          <tr><th scope="col">Item</th><th scope="col">GH₵</th></tr>
        </thead>
        <tbody>
          {sale.lines.map((line) => (
            <tr key={line.productId}>
              <td>
                <span className="receipt-item-name">{line.productName}</span>
                <span className="receipt-item-qty">{line.packaging ? `${line.packaging} · ` : ''}{line.quantity} × {amount(line.unitPrice)}</span>
              </td>
              <td>{amount(line.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <dl className="receipt-totals">
        <div><dt>Subtotal</dt><dd>{amount(sale.subtotal)}</dd></div>
        {sale.discount > 0 && <div><dt>Discount</dt><dd>−{amount(sale.discount)}</dd></div>}
        <div className="receipt-grand"><dt>TOTAL</dt><dd>{formatGhc(sale.totalAmount)}</dd></div>
      </dl>

      {showPayment && (
        <dl className="receipt-totals receipt-payment">
          {profile.showPaymentMethod && <div><dt>Paid by</dt><dd>{paymentMethodLabel(sale.paymentMethod, sale.paymentNote)}</dd></div>}
          {profile.showPaymentMethod && sale.paymentReference && <div><dt>MoMo ID</dt><dd>{sale.paymentReference}</dd></div>}
          {profile.showAmountReceived && <div><dt>Amount received</dt><dd>{amount(sale.amountReceived)}</dd></div>}
          {profile.showChange && <div><dt>Change</dt><dd>{amount(sale.changeGiven)}</dd></div>}
        </dl>
      )}

      <footer className="receipt-foot">
        <p>{sale.lines.reduce((total, line) => total + line.quantity, 0)} items</p>
        {profile.footer && <p>{profile.footer}</p>}
        <p className="receipt-credit">{RECEIPT_CREDIT.line}<br />{RECEIPT_CREDIT.phone}</p>
      </footer>
    </article>
  );
}
