import { Boxes, Coins, Package, PackageMinus, PackageX } from 'lucide-react';
import { SummaryCards } from '../../../components/ui/SummaryCards.js';
import { formatGhc } from '../../../lib/format.js';
import type { StockStatus } from '../../../inventory/stock.js';
import type { InventorySummary } from '../utils/inventoryQuery.js';

interface StockSummaryProps {
  summary: InventorySummary | null;
  activeStatus: StockStatus | 'all';
  onSelectStatus: (status: StockStatus | 'all') => void;
}

/** Five figures as cards. Low and out of stock double as filters for the table below. */
export function StockSummary({ summary, activeStatus, onSelectStatus }: StockSummaryProps) {
  const value = (figure: number | string) => (summary ? figure : '—');
  const low = summary?.lowStock ?? 0;
  const out = summary?.outOfStock ?? 0;
  const filter = (status: StockStatus, label: string) => ({
    selected: activeStatus === status,
    onToggle: () => onSelectStatus(activeStatus === status ? 'all' : status),
    title: activeStatus === status ? 'Show all products' : `Show ${label} only`,
  });
  return (
    <SummaryCards
      label="Stock summary"
      cards={[
        { key: 'products', label: 'Total products', value: value(summary?.totalProducts ?? 0), note: 'Registered in the catalogue', icon: Package },
        { key: 'units', label: 'Units in stock', value: value((summary?.totalUnits ?? 0).toLocaleString('en-GH')), note: 'Sellable, expired excluded', icon: Boxes },
        { key: 'low', label: 'Low stock', value: value(low), note: 'At or below reorder level', icon: PackageMinus, tone: low > 0 ? 'warning' : 'neutral', filter: filter('low-stock', 'low stock') },
        { key: 'out', label: 'Out of stock', value: value(out), note: 'Nothing left to sell', icon: PackageX, tone: out > 0 ? 'danger' : 'neutral', filter: filter('out-of-stock', 'out of stock') },
        { key: 'value', label: 'Inventory value', value: value(formatGhc(summary?.totalValue ?? 0)), note: 'At purchase cost', icon: Coins, tone: 'accent' },
      ]}
    />
  );
}
