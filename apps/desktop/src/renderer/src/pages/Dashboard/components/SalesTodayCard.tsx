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
  /** While the figures load, amounts show a dash rather than a misleading zero. */
  loading?: boolean;
  /** Net sales today (what customers paid for). */
  todayRevenue: number;
  todayTransactions: number;
  /** Net sales less the cost of the batches sold today. */
  todayProfit: number;
  yesterdayRevenue: number;
  week: { revenue: number; previous: number };
  month: { label: string; revenue: number; previous: number; profit: number };
  /** Completed sales not fully paid (0 while every sale is paid in full). */
  outstanding: number;
  /** Today's completed sales by method: Cash and Mobile Money are the only ones accepted. */
  todayByMethod: { cash: number; momo: number };
  lastSale: SaleRecord | undefined;
  asOf: Date;
}

/** "+12% vs yesterday": the change on the earlier period, or nothing to compare with. */
function versus(now: number, before: number, what: string): string {
  if (before === 0) return now === 0 ? '' : 'nothing ' + what;
  const percent = Math.round(((now - before) / before) * 1000) / 10;
  return '' + (percent >= 0 ? '+' : '') + percent.toFixed(1) + '% vs ' + what;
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
        <p className="sales-caption sales-compare">
          Gross profit <span className="num">{hidden ? '••••' : formatGhc(props.todayProfit)}</span>
          {!hidden && versus(props.todayRevenue, props.yesterdayRevenue, 'yesterday') && <><span className="sep" aria-hidden="true">·</span>Sales {versus(props.todayRevenue, props.yesterdayRevenue, 'yesterday')}</>}
          {!hidden && props.outstanding > 0 && <><span className="sep" aria-hidden="true">·</span><span className="text-danger">Outstanding <span className="num">{formatGhc(props.outstanding)}</span></span></>}
        </p>
      </div>

      <dl className="sales-facts">
        <div>
          <dt>This week</dt>
          <dd className="num">{props.loading ? '—' : formatGhc(props.week.revenue)}</dd>
          <dd className="fact-compare">{props.loading ? '' : versus(props.week.revenue, props.week.previous, 'last week') || 'No sales yet'}</dd>
        </div>
        <div>
          <dt>Sales in {props.month.label}</dt>
          <dd className="num">{props.loading ? '—' : formatGhc(props.month.revenue)}</dd>
          <dd className="fact-compare">{props.loading ? '' : versus(props.month.revenue, props.month.previous, 'last month') || 'No sales yet'}</dd>
        </div>
        <div>
          <dt>Gross profit in {props.month.label}</dt>
          <dd className="num">{props.loading ? '—' : formatGhc(props.month.profit)}</dd>
          <dd className="fact-compare">Net sales − cost of batches sold</dd>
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
