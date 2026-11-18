import { PackagePlus, ShoppingCart } from 'lucide-react';
import { Link } from 'react-router-dom';
import { StatusBadge } from '../../../components/ui/StatusBadge.js';

interface DashboardHeaderProps {
  now: Date;
}

const dateFormatter = new Intl.DateTimeFormat('en-GH', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

export function DashboardHeader({ now }: DashboardHeaderProps) {
  return (
    <header className="dash-header">
      <div className="dash-header-copy">
        <div className="dash-title-line">
          <h1>Dashboard</h1>
          <span title="Figures on this screen are examples only and are not live store records.">
            <StatusBadge tone="warning">Demonstration data</StatusBadge>
          </span>
        </div>
        <p className="dash-date"><time dateTime={now.toISOString()}>{dateFormatter.format(now)}</time></p>
      </div>
      <div className="dash-header-actions">
        <Link className="button" to="/products">
          <PackagePlus size={16} strokeWidth={1.75} aria-hidden="true" />
          Add product
        </Link>
        <Link className="button button-primary" to="/pos">
          <ShoppingCart size={16} strokeWidth={1.9} aria-hidden="true" />
          New sale
        </Link>
      </div>
    </header>
  );
}
