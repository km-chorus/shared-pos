import { CalendarClock, CalendarX2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { formatCalendarDate } from '../../../lib/format.js';
import { unitLabel } from '../../../inventory/stock.js';
import { expiryAlertBands, type BatchRow, type ExpiryAlertBand } from '../../../inventory/batches.js';
import { describeDaysToExpiry } from './ExpiryStatusBadge.js';
import { expiryWindows } from '../../../lib/stockRules.js';
import { nameWithPackaging } from '../../../inventory/packaging.js';

interface ExpiryAlertsProps {
  groups: Record<ExpiryAlertBand, BatchRow[]> | null;
}

/**
 * Batches with stock that are expired or expire within the outer warning window (Settings), in four non-overlapping groups.
 * Derived from the batch records and today's date; nothing here is stored.
 */
export function ExpiryAlerts({ groups }: ExpiryAlertsProps) {
  if (!groups) {
    return <p className="alerts-empty">Checking expiry dates…</p>;
  }
  const bands = expiryAlertBands();
  const total = bands.reduce((count, { band }) => count + groups[band].length, 0);
  if (total === 0) {
    return <p className="alerts-empty">No batch with stock is expired or expires within {expiryWindows().third} days.</p>;
  }

  return (
    <div className="alert-groups">
      {bands.map(({ band, title, range, tone }) => {
        const rows = groups[band];
        const Icon = band === 'expired' ? CalendarX2 : CalendarClock;
        return (
          <section key={band} className={`alert-group is-${tone}`} aria-labelledby={`alerts-${band}`}>
            <header className="alert-group-head">
              <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
              <h3 id={`alerts-${band}`}>{title}</h3>
              <span className="alert-group-range">{range}</span>
              <span className={`alert-count num${rows.length === 0 ? ' is-zero' : ''}`} aria-label={`${rows.length} batches`}>{rows.length}</span>
            </header>
            {rows.length === 0 ? (
              <p className="alert-group-empty">None</p>
            ) : (
              <ul className="alert-list">
                {rows.map(({ batch, product, daysToExpiry }) => (
                  <li key={batch.id}>
                    <Link className="alert-row" to={`/batches/${batch.id}`}>
                      <span className="alert-main">
                        <span className="alert-title">{product ? nameWithPackaging(product) : 'Unknown product'}</span>
                        <span className="alert-sub num">Batch {batch.batchNumber ?? '—'}</span>
                      </span>
                      <span className="alert-qty num">
                        {batch.quantity} <span className="unit-word">{product ? unitLabel(batch.quantity, product.unit) : 'units'}</span>
                      </span>
                      <span className="alert-date">
                        <span className="num">{formatCalendarDate(batch.expiryDate!)}</span>
                        <span className="alert-days num">{describeDaysToExpiry(daysToExpiry!)}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
