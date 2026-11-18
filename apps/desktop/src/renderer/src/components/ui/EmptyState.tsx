import type { ReactNode } from 'react';

interface EmptyStateProps {
  title: string;
  description: string;
  icon?: ReactNode;
  /** A short in-card version that keeps the block's frame instead of filling the page. */
  compact?: boolean;
}

export function EmptyState({ title, description, icon, compact = false }: EmptyStateProps) {
  return (
    <section className={`empty-state${compact ? ' is-compact' : ''}`} aria-label={title}>
      {icon && <div className="empty-state-icon" aria-hidden="true">{icon}</div>}
      {compact ? <p className="empty-state-title">{title}</p> : <h2>{title}</h2>}
      <p>{description}</p>
    </section>
  );
}
