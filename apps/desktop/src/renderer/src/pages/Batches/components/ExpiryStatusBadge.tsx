import { StatusBadge, type StatusTone } from '../../../components/ui/StatusBadge.js';
import { EXPIRY_STATUS_LABELS, type ExpiryStatus } from '../../../inventory/batches.js';

const TONES: Record<ExpiryStatus, StatusTone> = {
  active: 'success',
  'expiring-soon': 'warning',
  expired: 'danger',
  'no-expiry': 'neutral',
};

export function ExpiryStatusBadge({ status }: { status: ExpiryStatus }) {
  return <StatusBadge tone={TONES[status]}>{EXPIRY_STATUS_LABELS[status]}</StatusBadge>;
}

/** "Expires in 18 days", "Expires today", "Expired 6 days ago". */
export function describeDaysToExpiry(days: number): string {
  if (days === 0) return 'Expires today';
  const count = Math.abs(days);
  const unit = count === 1 ? 'day' : 'days';
  return days < 0 ? `Expired ${count} ${unit} ago` : `In ${count} ${unit}`;
}
