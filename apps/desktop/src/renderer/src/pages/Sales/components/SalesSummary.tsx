import { Banknote, Calculator, ReceiptText, Smartphone, TrendingUp } from 'lucide-react';
import { SummaryCards } from '../../../components/ui/SummaryCards.js';
import { formatGhc, plural } from '../../../lib/format.js';
import type { SalesSummary as Summary } from '../utils/salesQuery.js';

/** Five figures for the selected date range, from completed sales only. Payment is Cash or Mobile Money. */
export function SalesSummary({ summary, rangeLabel }: { summary: Summary | null; rangeLabel: string }) {
  const money = (value: number | undefined) => (summary ? formatGhc(value ?? 0) : '—');
  const count = (value: number | undefined, one = 'sale', many = 'sales') => (summary ? plural(value ?? 0, one, many) : '');
  const retired = summary?.retired;
  return (
    <SummaryCards
      label="Sales summary"
      cards={[
        { key: 'revenue', label: 'Total sales revenue', value: money(summary?.revenue), note: retired && retired.count > 0 ? `Includes ${formatGhc(retired.amount)} by methods no longer accepted` : rangeLabel, icon: TrendingUp, tone: 'accent' },
        { key: 'count', label: 'Transactions', value: summary ? String(summary.transactions) : '—', note: 'Completed sales', icon: ReceiptText },
        { key: 'average', label: 'Average transaction', value: money(summary?.average), note: 'Revenue ÷ transactions', icon: Calculator },
        { key: 'cash', label: 'Cash sales', value: money(summary?.byMethod.Cash.amount), note: count(summary?.byMethod.Cash.count), icon: Banknote },
        { key: 'momo', label: 'Mobile Money sales', value: money(summary?.byMethod['Mobile Money'].amount), note: count(summary?.byMethod['Mobile Money'].count), icon: Smartphone },
      ]}
    />
  );
}
