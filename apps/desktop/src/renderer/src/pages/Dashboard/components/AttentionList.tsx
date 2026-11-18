import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { AttentionItem } from '../utils/dashboardMetrics.js';

interface AttentionListProps {
  items: AttentionItem[];
  loading?: boolean;
  limit?: number;
}

const kindLabel: Record<AttentionItem['kind'], string> = {
  expired: 'Expired',
  expiring: 'Expiring',
  'low-stock': 'Low stock',
};

/** The most urgent stock issues in one list, so the owner reads them in the order to act on them. */
export function AttentionList({ items, loading = false, limit = 5 }: AttentionListProps) {
  return (
    <section className="card list-card" aria-labelledby="attention-title">
      <div className="card-head">
        <h2 id="attention-title">Needs attention</h2>
        {items.length > 0 && <span className="count-badge num" aria-label={`${items.length} items`}>{items.length}</span>}
      </div>

      {loading ? (
        <p className="list-empty">Checking stock…</p>
      ) : items.length === 0 ? (
        <p className="list-empty">Nothing needs attention. Stock levels and expiry dates are fine.</p>
      ) : (
        <>
        <div className="attention-head" aria-hidden="true"><span>Item</span><span>Status</span></div>
        <ul className="attention-list">
          {items.slice(0, limit).map((item) => (
            <li key={`${item.kind}-${item.id}`}>
              <Link className={`attention-row is-${item.severity}`} to={item.kind === 'low-stock' ? `/products/${item.id}` : `/batches/${item.id}`}>
                <span className="severity-dot" aria-hidden="true" />
                <span className="attention-main">
                  <span className="attention-title">{item.title}</span>
                  <span className="attention-sub">{kindLabel[item.kind]} · {item.detail}</span>
                </span>
                <span className="attention-status num">{item.status}</span>
              </Link>
            </li>
          ))}
        </ul>
        </>
      )}

      <Link className="card-footer-link" to="/stock?status=low-stock">
        View all stock alerts <ArrowRight size={15} aria-hidden="true" />
      </Link>
    </section>
  );
}
