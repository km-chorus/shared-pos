import type { LucideIcon } from 'lucide-react';
import { SummaryCards } from '../../../components/ui/SummaryCards.js';

export interface Figure {
  key: string;
  label: string;
  value: string;
  note?: string;
  icon: LucideIcon;
  /** accent for the report's key figure; warning or danger when it needs attention; muted when it cannot be given. */
  tone?: 'accent' | 'warning' | 'danger' | 'muted';
  /** A name rather than a figure. */
  text?: boolean;
}

/** A row of headline figures, as the same cards every other page uses. */
export function Figures({ figures, label, className = '' }: { figures: Figure[]; label: string; className?: string }) {
  return <SummaryCards label={label} className={`report-figures ${className}`.trim()} cards={figures} />;
}
