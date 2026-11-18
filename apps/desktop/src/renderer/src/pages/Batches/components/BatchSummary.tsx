import { Boxes, CalendarCheck, CalendarClock, CalendarX2 } from 'lucide-react';
import { SummaryCards } from '../../../components/ui/SummaryCards.js';
import type { BatchOverview, ExpiryStatus } from '../../../inventory/batches.js';
import { expiryWindows } from '../../../lib/stockRules.js';

interface BatchSummaryProps {
  overview: BatchOverview | null;
  activeStatus: ExpiryStatus | 'all';
  onSelectStatus: (status: ExpiryStatus | 'all') => void;
}

/** Four figures as cards, matching Stock management. The three status counts double as filters. */
export function BatchSummary({ overview, activeStatus, onSelectStatus }: BatchSummaryProps) {
  const value = (figure: number) => (overview ? figure.toLocaleString('en-GH') : '—');
  const soon = overview?.expiringSoon ?? 0;
  const expired = overview?.expired ?? 0;
  const filter = (status: ExpiryStatus, label: string) => ({
    selected: activeStatus === status,
    onToggle: () => onSelectStatus(activeStatus === status ? 'all' : status),
    title: activeStatus === status ? 'Show all batches' : `Show ${label} only`,
  });
  return (
    <SummaryCards
      label="Batch summary"
      cards={[
        { key: 'active', label: 'Total active batches', value: value(overview?.active ?? 0), note: `More than ${expiryWindows().third} days to expiry`, icon: CalendarCheck, tone: 'accent', filter: filter('active', 'active batches') },
        { key: 'soon', label: 'Expiring soon', value: value(soon), note: `Within the next ${expiryWindows().third} days`, icon: CalendarClock, tone: soon > 0 ? 'warning' : 'neutral', filter: filter('expiring-soon', 'batches expiring soon') },
        { key: 'expired', label: 'Expired batches', value: value(expired), note: 'Held from sale', icon: CalendarX2, tone: expired > 0 ? 'danger' : 'neutral', filter: filter('expired', 'expired batches') },
        {
          key: 'units', label: 'Total units in batches', value: value(overview?.totalUnits ?? 0), icon: Boxes,
          note: overview && overview.expiredUnits > 0 ? `${overview.expiredUnits.toLocaleString('en-GH')} of them expired` : 'All batches with stock',
        },
      ]}
    />
  );
}
