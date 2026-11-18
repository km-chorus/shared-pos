import { StatusBadge, type StatusTone } from '../../../components/ui/StatusBadge.js';
import type { SaleStatus } from '../../../inventory/types.js';

const TONES: Record<SaleStatus, StatusTone> = {
  Completed: 'success',
  Pending: 'warning',
  Cancelled: 'neutral',
  Refunded: 'danger',
};

export function SaleStatusBadge({ status }: { status: SaleStatus }) {
  return <StatusBadge tone={TONES[status]}>{status}</StatusBadge>;
}
