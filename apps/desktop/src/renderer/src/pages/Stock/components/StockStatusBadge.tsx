import { StatusBadge, type StatusTone } from '../../../components/ui/StatusBadge.js';
import { STOCK_STATUS_LABELS, type StockStatus } from '../../../inventory/stock.js';

const TONES: Record<StockStatus, StatusTone> = {
  'in-stock': 'success',
  'low-stock': 'warning',
  'out-of-stock': 'danger',
};

export function StockStatusBadge({ status }: { status: StockStatus }) {
  return <StatusBadge tone={TONES[status]}>{STOCK_STATUS_LABELS[status]}</StatusBadge>;
}
