import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { paymentMethodLabel, type SaleRecord } from '../../../inventory/types.js';
import { formatGhc, formatTime } from '../../../lib/format.js';

interface RecentTransactionsProps {
  sales: SaleRecord[];
  total: number;
}

/** The dashboard always shows this many; the rest are one click away on Sales history. */
export const RECENT_TRANSACTION_LIMIT = 5;

const dayFormatter = new Intl.DateTimeFormat('en-GH', { day: 'numeric', month: 'short' });

function when(soldAt: string): string {
  const date = new Date(soldAt);
  const now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const day = date.toDateString() === now.toDateString()
    ? 'Today'
    : date.toDateString() === yesterday.toDateString() ? 'Yesterday' : dayFormatter.format(date);
  return `${day}, ${formatTime(soldAt)}`;
}

export function RecentTransactions({ sales, total }: RecentTransactionsProps) {
  return (
    <section className="card list-card" aria-labelledby="recent-title">
      <div className="card-head">
        <h2 id="recent-title">Recent transactions</h2>
        <span className="card-count num">{Math.min(RECENT_TRANSACTION_LIMIT, sales.length)} of {total}</span>
      </div>

      {sales.length === 0 ? (
        <p className="list-empty">No sales yet. Completed sales will appear here.</p>
      ) : (
        <div className="tx-table" role="table" aria-label="Five most recent sales">
          <div className="tx-row tx-head" role="row">
            <span role="columnheader">Receipt</span>
            <span role="columnheader">Payment</span>
            <span role="columnheader" className="is-end">Items</span>
            <span role="columnheader" className="is-end">Amount</span>
          </div>
          {sales.slice(0, RECENT_TRANSACTION_LIMIT).map((sale) => (
            <div className="tx-row" role="row" key={sale.id}>
              <span className="tx-main" role="cell">
                <Link className="tx-receipt num" to={`/sales/${sale.id}`}>{sale.receiptNumber}</Link>
                <span className="tx-sub">{when(sale.soldAt)} · {sale.cashier}</span>
              </span>
              <span role="cell"><span className="method-chip">{paymentMethodLabel(sale.paymentMethod, sale.paymentNote)}</span></span>
              <span role="cell" className="is-end num tx-items">{sale.lines.reduce((count, line) => count + line.quantity, 0)}</span>
              <span role="cell" className="is-end num tx-amount">{formatGhc(sale.totalAmount)}</span>
            </div>
          ))}
        </div>
      )}

      <Link className="card-footer-link" to="/sales">
        View all transactions <ArrowRight size={15} aria-hidden="true" />
      </Link>
    </section>
  );
}
