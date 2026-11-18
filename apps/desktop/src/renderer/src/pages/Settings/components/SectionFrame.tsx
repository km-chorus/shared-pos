import type { ReactNode } from 'react';
import { InlineNotice } from '../../../components/ui/InlineNotice.js';
import type { SectionFeedback } from '../useSectionDraft.js';

interface SectionFrameProps {
  title: string;
  description: string;
  children: ReactNode;
  feedback?: SectionFeedback | null;
  onDismissFeedback?: () => void;
  /** Present for sections that are saved; omitted for read-only ones. */
  actions?: { dirty: boolean; onSave: () => void; onCancel: () => void; saveLabel?: string };
}

/** One settings section: title, what it does, its fields, and Save / Cancel. */
export function SectionFrame({ title, description, children, feedback, onDismissFeedback, actions }: SectionFrameProps) {
  return (
    <section className="settings-section" aria-labelledby="settings-section-title">
      <header className="settings-section-head">
        <h2 id="settings-section-title">{title}</h2>
        <p>{description}</p>
      </header>
      {feedback && <InlineNotice tone={feedback.tone} message={feedback.message} {...(onDismissFeedback ? { onDismiss: onDismissFeedback } : {})} />}
      {children}
      {actions && (
        <div className="settings-actions">
          <span className="settings-dirty" aria-live="polite">{actions.dirty ? 'Unsaved changes' : 'All changes saved'}</span>
          <button className="button" type="button" onClick={actions.onCancel} disabled={!actions.dirty}>Cancel</button>
          <button className="button button-primary" type="button" onClick={actions.onSave} disabled={!actions.dirty}>{actions.saveLabel ?? 'Save changes'}</button>
        </div>
      )}
    </section>
  );
}

/** A titled group of fields inside a section. */
export function SettingsCard({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="card settings-card">
      <div className="settings-card-head">
        <h3>{title}</h3>
        {aside}
      </div>
      {children}
    </div>
  );
}
