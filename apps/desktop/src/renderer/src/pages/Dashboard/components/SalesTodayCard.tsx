import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import type { SaleRecord } from '../../../inventory/types.js';
import { formatGhc } from '../../../lib/format.js';
import { edition } from '../../../edition/edition.js';

/** Remembered on this computer so the amount stays hidden when the dashboard is reopened. */
const HIDE_KEY = `${edition.storagePrefix}.dashboard.hideTodaySales`;

function readHidden(): boolean {
  try {
    return window.localStorage.getItem(HIDE_KEY) === '1';
  } catch {
    return false;
  }
}

interface SalesTodayCardProps {
  todayRevenue: number;
  todayTransactions: number;
  /** Today's completed sales by method: Cash and Mobile Money are the only ones accepted. */
  todayByMethod: { cash: number; momo: number };
  monthLabel: string;
  monthRevenue: number;
  monthTransactions: number;
  lastSale: SaleRecord | undefined;
  asOf: Date;
}

const timeFormatter = new Intl.DateTimeFormat('en-GH', { hour: '2-digit', minute: '2-digit', hour12: false });

/**
 * The page's focal point: today's takings at the largest size on the screen,
 * with the month so far and the latest sale as supporting facts underneath.
 */
export function SalesTodayCard(props: SalesTodayCardProps) {
  const average = props.todayTransactions === 0 ? null : props.todayRevenue / props.todayTransactions;
  const [hidden, setHidden] = useState(readHidden);

  const toggle = () => {
    setHidden((value) => {
      const next = !value;
      try {
        window.localStorage.setItem(HIDE_KEY, next ? '1' : '0');
      } catch {
        // Storage can be unavailable; the toggle still works for this session.
      }
      return next;
    });
  };

  return (
    <section className="card sales-card" aria-labelledby="sales-today-title">
      <div className="card-head">
        <div className="card-head-title">
          <h2 id="sales-today-title">Today's sales</h2>
          <button
            className="icon-button amount-toggle"
            type="button"
            onClick={toggle}
            aria-pressed={hidden}
            aria-controls="sales-today-amount"
            aria-label={hidden ? "Show today's sales amount" : "Hide today's sales amount"}
            title={hidden ? 'Show amount' : 'Hide amount'}
          >
            {hidden ? <EyeOff size={16} strokeWidth={1.75} /> : <Eye size={16} strokeWidth={1.75} />}
          </button>
        </div>
        <span className="card-count">As of <time className="num" dateTime={props.asOf.toISOString()}>{timeFormatter.format(props.asOf)}</time></span>
      </div>

      <div className="sales-hero">
        <strong id="sales-today-amount" className={`sales-amount num${hidden ? ' is-hidden' : ''}`}>
          {hidden ? <><span aria-hidden="true">GH₵ ••••••</span><span className="visually-hidden">Amount hidden</span></> : formatGhc(props.todayRevenue)}
        </strong>
        <p className="sales-caption">
          <span className="num">{props.todayTransactions}</span> {props.todayTransactions === 1 ? 'transaction' : 'transactions'}
          <span className="sep" aria-hidden="true">·</span>
          {/* The average would reveal the total (average × transactions), so it hides with it. */}
          Average sale <span className="num">{hidden ? '••••' : average === null ? '—' : formatGhc(average)}</span>
        </p>
        <p className="sales-caption sales-methods">
          Cash <span className="num">{hidden ? '••••' : formatGhc(props.todayByMethod.cash)}</span>
          <span className="sep" aria-hidden="true">·</span>
          Mobile Money <span className="num">{hidden ? '••••' : formatGhc(props.todayByMethod.momo)}</span>
        </p>
      </div>

      <dl className="sales-facts">
        <div>
          <dt>Revenue in {props.monthLabel}</dt>
          <dd className="num">{formatGhc(props.monthRevenue)}</dd>
        </div>
        <div>
          <dt>Transactions in {props.monthLabel}</dt>
          <dd className="num">{props.monthTransactions}</dd>
        </div>
        <div>
          <dt>Last sale</dt>
          <dd>
            {props.lastSale
              ? <><span className="num">{timeFormatter.format(new Date(props.lastSale.soldAt))}</span><span className="fact-sub">{props.lastSale.cashier}</span></>
              : <span className="is-muted">—</span>}
          </dd>
        </div>
      </dl>
    </section>
  );
}
