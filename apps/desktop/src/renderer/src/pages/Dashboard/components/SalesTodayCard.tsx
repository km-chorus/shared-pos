import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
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
  /** Today's completed sales by method: Cash and Mobile Money are the only ones accepted. */
  todayByMethod: { cash: number; momo: number };
  weekRevenue: number;
  month: { label: string; revenue: number };
  /** Completed sales not fully paid (0 while every sale is paid in full). */
  outstanding: number;
}

/**
 * The page's focal point: today's takings at the largest size on the screen, then the few figures the owner
 * checks during the day, as plain label-and-number pairs.
 */
export function SalesTodayCard(props: SalesTodayCardProps) {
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
  // Today's money hides with the total (the parts would add up to it); the week and month do not.
  const today = (value: number) => (props.loading ? '—' : hidden ? '••••' : formatGhc(value));
  const period = (value: number) => (props.loading ? '—' : formatGhc(value));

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
      </div>

      <div className="sales-hero">
        <strong id="sales-today-amount" className={`sales-amount num${hidden ? ' is-hidden' : ''}`}>
          {hidden ? <><span aria-hidden="true">GH₵ ••••••</span><span className="visually-hidden">Amount hidden</span></> : props.loading ? '—' : formatGhc(props.todayRevenue)}
        </strong>
        <p className="sales-caption">
          <span className="num">{props.loading ? '—' : props.todayTransactions}</span> {props.todayTransactions === 1 ? 'sale' : 'sales'}
          <span className="sep" aria-hidden="true">·</span>
          Profit <span className="num">{today(props.todayProfit)}</span>
          {!hidden && props.outstanding > 0 && <><span className="sep" aria-hidden="true">·</span><span className="text-danger">Unpaid <span className="num">{formatGhc(props.outstanding)}</span></span></>}
        </p>
      </div>

      <dl className="sales-facts">
        <div><dt>Cash</dt><dd className="num">{today(props.todayByMethod.cash)}</dd></div>
        <div><dt>Mobile Money</dt><dd className="num">{today(props.todayByMethod.momo)}</dd></div>
        <div><dt>This week</dt><dd className="num">{period(props.weekRevenue)}</dd></div>
        <div><dt>{props.month.label}</dt><dd className="num">{period(props.month.revenue)}</dd></div>
      </dl>
    </section>
  );
}
