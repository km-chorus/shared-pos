import { useEffect, useRef } from 'react';
import { CircleCheck, Printer, ShoppingCart } from 'lucide-react';
import { Receipt } from '../../../components/receipt/Receipt.js';
import { PaperPicker, PrintableReceipt, printReceipt, usePaperWidth } from '../../../components/receipt/ReceiptPrint.js';
import { useSettings } from '../../../settings/SettingsStore.js';
import { formatGhc } from '../../../lib/format.js';
import type { SaleRecord } from '../../../inventory/types.js';

/**
 * Shown after a sale: the outcome, the receipt preview, and the two next steps.
 * Printing opens the system print dialog, where the receipt printer is chosen;
 * the app does not talk to the printer directly.
 */
export function SaleComplete({ sale, onNewSale }: { sale: SaleRecord; onNewSale: () => void }) {
  const [paper, setPaper] = usePaperWidth();
  const { settings, receipt } = useSettings();
  const newSaleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => newSaleRef.current?.focus(), []);
  // Sales preference "Print automatically": open the print dialog once the receipt is on the page.
  useEffect(() => {
    if (settings.sales.printPreference !== 'auto') return undefined;
    const timer = window.setTimeout(printReceipt, 300);
    return () => window.clearTimeout(timer);
  }, [sale.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="pos-complete">
      <section className="card pos-complete-card" aria-labelledby="sale-done-title">
        <div className="pos-complete-status">
          <CircleCheck size={28} strokeWidth={1.75} aria-hidden="true" />
          <div>
            <h2 id="sale-done-title">Sale completed</h2>
            <p className="num">{sale.receiptNumber}</p>
          </div>
        </div>
        <dl className="pay-figures pos-complete-figures">
          <div><dt>Total</dt><dd className="num">{formatGhc(sale.totalAmount)}</dd></div>
          <div><dt>Paid by</dt><dd>{sale.paymentMethod}</dd></div>
          <div><dt>Received</dt><dd className="num">{formatGhc(sale.amountReceived)}</dd></div>
          <div className="pay-change"><dt>Change due</dt><dd className="num">{formatGhc(sale.changeGiven)}</dd></div>
        </dl>
        <p className="pos-complete-note">Stock has been deducted from {sale.lines.reduce((count, line) => count + line.allocations.length, 0)} batch records and the sale is recorded.</p>

        <div className="pos-complete-actions">
          <button className="button" type="button" onClick={printReceipt}>
            <Printer size={16} strokeWidth={1.75} aria-hidden="true" />
            Print receipt
          </button>
          <button ref={newSaleRef} className="button button-primary" type="button" onClick={onNewSale}>
            <ShoppingCart size={16} strokeWidth={1.75} aria-hidden="true" />
            New sale
          </button>
        </div>

        <PaperPicker paper={paper} onChange={setPaper} />
      </section>

      <div className="receipt-stage">
        <p className="receipt-stage-label">Receipt preview</p>
        <Receipt sale={sale} profile={receipt} paper={paper} />
      </div>
      <PrintableReceipt sale={sale} paper={paper} />
    </div>
  );
}
