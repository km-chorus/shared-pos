import { CalendarClock, CalendarX2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { BatchDetailDto, ExpiryReportDto } from '@pos/shared-types';
import { formatCalendarDate } from '../../../lib/format.js';
import { unitLabel } from '../../../inventory/stock.js';
import type { Product } from '../../../inventory/types.js';
import { bandTitle } from '../../../api/batchesApi.js';
import { describeDaysToExpiry } from './ExpiryStatusBadge.js';
import { nameWithPackaging } from '../../../inventory/packaging.js';

interface ExpiryAlertsProps {
  report: ExpiryReportDto | null;
  getProduct: (id: string) => Product | undefined;
}

/**
 * Batches with stock that are expired or expire within the warning periods, in non-overlapping groups
 * (7, 30, 60 and 90 days by default). Worked out by the service for the business date.
 */
export function ExpiryAlerts({ report, getProduct }: ExpiryAlertsProps) {
  if (!report) {
    return <p className="alerts-empty">Checking expiry dates…</p>;
  }
  const horizon = Math.max(...report.warningDays);
  const groups = [
    { key: 'expired', title: 'Already expired', range: 'Not available for sale', tone: 'danger', items: report.expired, icon: CalendarX2 },
    ...report.bands.map((band, index) => ({ key: `within-${band.withinDays}`, ...bandTitle(band), tone: index === 0 ? 'danger' : 'warning', items: band.items, icon: CalendarClock })),
  ];
  const total = groups.reduce((count, group) => count + group.items.length, 0);
  if (total === 0) {
    return <p className="alerts-empty">No batch with stock is expired or expires within {horizon} days.</p>;
  }

  return (
    <div className="alert-groups">
      {groups.map(({ key, title, range, tone, items, icon: Icon }) => (
        <section key={key} className={`alert-group is-${tone}`} aria-labelledby={`alerts-${key}`}>
          <header className="alert-group-head">
            <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
            <h3 id={`alerts-${key}`}>{title}</h3>
            <span className="alert-group-range">{range}</span>
            <span className={`alert-count num${items.length === 0 ? ' is-zero' : ''}`} aria-label={`${items.length} batches`}>{items.length}</span>
          </header>
          {items.length === 0 ? (
            <p className="alert-group-empty">None</p>
          ) : (
            <ul className="alert-list">
              {items.map((item) => <AlertRow key={item.id} item={item} product={getProduct(item.productId)} />)}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

function AlertRow({ item, product }: { item: BatchDetailDto; product: Product | undefined }) {
  return (
    <li>
      <Link className="alert-row" to={`/batches/${item.id}`}>
        <span className="alert-main">
          <span className="alert-title">{product ? nameWithPackaging(product) : item.product.name}</span>
          <span className="alert-sub num">Batch {item.batchNumber ?? '—'}{item.status !== 'active' ? ` · ${item.status === 'recalled' ? 'Recalled' : 'Quarantined'}` : ''}</span>
        </span>
        <span className="alert-qty num">
          {item.quantityRemaining} <span className="unit-word">{unitLabel(item.quantityRemaining, item.product.unit as Product['unit'])}</span>
        </span>
        <span className="alert-date">
          <span className="num">{formatCalendarDate(item.expiryDate!)}</span>
          <span className="alert-days num">{describeDaysToExpiry(item.expiry.daysRemaining!)}</span>
        </span>
      </Link>
    </li>
  );
}
