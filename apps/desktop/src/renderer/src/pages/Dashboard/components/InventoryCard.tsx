import type { LucideIcon } from 'lucide-react';
import { CalendarClock, CalendarX2, ChevronRight, Package, PackageMinus } from 'lucide-react';
import { Link } from 'react-router-dom';

interface InventoryCardProps {
  /** While the shared inventory loads, figures show a dash rather than a misleading zero. */
  loading: boolean;
  totalProducts: number;
  /** Products with sellable stock now. */
  inStock: number;
  lowStock: number;
  expiringSoon: number;
  expired: number;
}

interface InventoryRow {
  label: string;
  value: number | string;
  icon: LucideIcon;
  to: string;
  tone?: 'warning' | 'danger';
}

/** Four stock counts, each one click from the page that resolves it. */
export function InventoryCard({ loading, totalProducts, lowStock, expiringSoon, expired }: InventoryCardProps) {
  const shown = (value: number) => (loading ? '—' : value);
  const rows: InventoryRow[] = [
    { label: 'Total products', value: shown(totalProducts), icon: Package, to: '/products' },
    { label: 'Low stock', value: shown(lowStock), icon: PackageMinus, to: '/stock?status=low-stock', ...(lowStock > 0 ? { tone: 'warning' as const } : {}) },
    { label: 'Expiring soon', value: shown(expiringSoon), icon: CalendarClock, to: '/batches?status=expiring-soon', ...(expiringSoon > 0 ? { tone: 'warning' as const } : {}) },
    { label: 'Expired', value: shown(expired), icon: CalendarX2, to: '/batches?status=expired', ...(expired > 0 ? { tone: 'danger' as const } : {}) },
  ];

  return (
    <section className="card inventory-card" aria-labelledby="inventory-title">
      <div className="card-head">
        <h2 id="inventory-title">Inventory</h2>
      </div>
      <ul className="inventory-list">
        {rows.map(({ label, value, icon: Icon, to, tone }) => (
          <li key={label}>
            <Link className={`inventory-row${tone ? ` is-${tone}` : ''}`} to={to}>
              <span className="inventory-icon" aria-hidden="true"><Icon size={16} strokeWidth={1.75} /></span>
              <span className="inventory-copy">
                <span className="inventory-label">{label}</span>
              </span>
              <span className="inventory-value num">{value}</span>
              <ChevronRight className="inventory-chevron" size={16} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
