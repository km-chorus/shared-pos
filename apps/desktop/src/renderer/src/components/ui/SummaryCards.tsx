import type { CSSProperties } from 'react';
import type { LucideIcon } from 'lucide-react';
import './summaryCards.css';

export type SummaryTone = 'neutral' | 'accent' | 'warning' | 'danger' | 'muted';

export interface SummaryCard {
  key: string;
  label: string;
  value: string | number;
  note?: string | undefined;
  icon: LucideIcon;
  /**
   * neutral: a plain count. accent: the page's key figure (brand colour).
   * warning / danger: something needs attention (the figure is coloured too).
   * muted: no figure can be given, for example "Not available".
   */
  tone?: SummaryTone;
  /** The value is a name rather than a figure: smaller, and may wrap onto two lines. */
  text?: boolean;
  /** Makes the card a filter for the list below it. */
  filter?: { selected: boolean; onToggle: () => void; title: string };
}

/**
 * A row of headline figures as separate cards, used at the top of every list and report page.
 * Cards that filter the list are buttons; the chosen one is outlined and says it is filtering.
 */
export function SummaryCards({ cards, label, className = '' }: { cards: SummaryCard[]; label: string; className?: string }) {
  const style = { '--cards': cards.length, '--cards-narrow': Math.min(cards.length, 3) } as CSSProperties;
  return (
    <div className={`summary-cards ${className}`.trim()} role="group" aria-label={label} style={style}>
      {cards.map((card) => {
        const Icon = card.icon;
        const tone = card.tone ?? 'neutral';
        const selected = card.filter?.selected ?? false;
        const content = (
          <>
            <span className="summary-card-top">
              <span className={`summary-card-icon is-${tone}`} aria-hidden="true"><Icon size={18} strokeWidth={1.75} /></span>
              <span className="summary-card-label" title={card.label}>{card.label}</span>
            </span>
            <span className={`summary-card-value ${card.text ? 'is-text' : 'num'} is-${tone}`} title={String(card.value)}>{card.value}</span>
            {(card.note || selected) && <span className="summary-card-note" title={card.note}>{selected ? 'Filtering the list' : card.note}</span>}
          </>
        );
        if (!card.filter) return <div key={card.key} className="summary-card">{content}</div>;
        return (
          <button
            key={card.key}
            type="button"
            className={`summary-card is-filter${selected ? ' is-selected' : ''}`}
            aria-pressed={selected}
            title={card.filter.title}
            onClick={card.filter.onToggle}
          >
            {content}
          </button>
        );
      })}
    </div>
  );
}
