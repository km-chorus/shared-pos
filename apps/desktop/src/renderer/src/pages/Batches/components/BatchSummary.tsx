import { Boxes, CalendarCheck, CalendarClock, CalendarX2 } from 'lucide-react';
import { SummaryCards } from '../../../components/ui/SummaryCards.js';
import type { BatchOverview } from '../../../inventory/batches.js';
import type { BatchFilterStatus } from '../../../api/batchesApi.js';
import { formatCalendarDate } from '../../../lib/format.js';

interface BatchSummaryProps {
  overview: BatchOverview | null;
  /** The longest warning period, from the service. */
  horizon: number | null;
  /** The business date the figures are for. */
  today: string | null;
  activeStatus: BatchFilterStatus;
  onSelectStatus: (status: BatchFilterStatus) => void;
}

/** Four figures as cards, matching Stock management. The three status counts double as filters. */
export function BatchSummary({ overview, horizon, today, activeStatus, onSelectStatus }: BatchSummaryProps) {
  const value = (figure: number) => (overview ? figure.toLocaleString('en-GH') : '—');
  const soon = overview?.expiringSoon ?? 0;
  const expired = overview?.expired ?? 0;
  const days = horizon ?? 90;
  const filter = (status: BatchFilterStatus, label: string) => ({
    selected: activeStatus === status,
    onToggle: () => onSelectStatus(activeStatus === status ? 'all' : status),
    title: activeStatus === status ? 'Show all batches' : `Show ${label} only`,
  });
  return (
    <SummaryCards
      label={today ? `Batch summary for ${formatCalendarDate(today)}` : 'Batch summary'}
      cards={[
        { key: 'active', label: 'Total active batches', value: value(overview?.active ?? 0), note: `More than ${days} days to expiry`, icon: CalendarCheck, tone: 'accent', filter: filter('active', 'active batches') },
        { key: 'soon', label: 'Expiring soon', value: value(soon), note: `Within the next ${days} days`, icon: CalendarClock, tone: soon > 0 ? 'warning' : 'neutral', filter: filter('expiring-soon', 'batches expiring soon') },
        { key: 'expired', label: 'Expired batches', value: value(expired), note: 'Held from sale', icon: CalendarX2, tone: expired > 0 ? 'danger' : 'neutral', filter: filter('expired', 'expired batches') },
        {
          key: 'units', label: 'Total units in batches', value: value(overview?.totalUnits ?? 0), icon: Boxes,
          note: overview && overview.expiredUnits > 0 ? `${overview.expiredUnits.toLocaleString('en-GH')} of them expired` : 'All batches with stock',
        },
      ]}
    />
  );
}
