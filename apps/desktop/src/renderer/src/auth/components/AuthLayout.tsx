import { useId, useState, type ReactNode, type Ref } from 'react';
import { Eye, EyeOff, WifiOff } from 'lucide-react';
import { edition } from '../../edition/edition.js';
import { ChorvexLogo } from '../../components/ui/ChorvexLogo.js';

/**
 * The frame every sign-in screen shares, in two columns: the edition's brand on the left, the form on the right.
 * On a narrow window the brand sits above the form.
 */
export function AuthLayout({ title, lead, wide = false, children }: { title: string; lead?: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <div className="auth-screen">
      <aside className="auth-side">
        <ChorvexLogo className="auth-maker" />
        <div className="auth-brand">
          <span className="auth-brand-name">{edition.appName}</span>
          <span className="auth-brand-edition">{edition.editionLabel} edition</span>
        </div>
        <p className="auth-footnote"><WifiOff size={14} strokeWidth={1.75} aria-hidden="true" />Works offline</p>
      </aside>
      <main className={`auth-panel${wide ? ' is-wide' : ''}`} aria-labelledby="auth-title">
        <section className="auth-card">
          <header className="auth-card-header">
            <h1 id="auth-title">{title}</h1>
            {lead && <p className="auth-lead">{lead}</p>}
          </header>
          {children}
        </section>
      </main>
    </div>
  );
}

interface PasswordFieldProps {
  id: string;
  label: string;
  autoComplete: 'current-password' | 'new-password';
  inputRef: Ref<HTMLInputElement>;
  error?: string | undefined;
  /** Ids of extra guidance shown below, read out with the field. */
  describedBy?: string | undefined;
  autoFocus?: boolean;
  onChange?: (value: string) => void;
}

/**
 * A password box with a show/hide button. The value lives only in the input element: it is read when the
 * form is submitted and never kept in React state.
 */
export function PasswordField({ id, label, autoComplete, inputRef, error, describedBy, autoFocus, onChange }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const errorId = `${id}-error`;
  return (
    <div className={`field${error ? ' has-error' : ''}`}>
      <label className="field-label" htmlFor={id}>{label}</label>
      <div className="auth-password">
        <input
          ref={inputRef}
          id={id}
          className="input"
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          maxLength={128}
          spellCheck={false}
          autoFocus={autoFocus}
          aria-invalid={error ? true : undefined}
          aria-describedby={[error ? errorId : '', describedBy ?? ''].filter(Boolean).join(' ') || undefined}
          onChange={(event) => onChange?.(event.target.value)}
        />
        <button
          className="icon-button auth-password-toggle"
          type="button"
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={visible}
          onClick={() => setVisible((value) => !value)}
        >
          {visible ? <EyeOff size={16} strokeWidth={1.75} /> : <Eye size={16} strokeWidth={1.75} />}
        </button>
      </div>
      {error && <p className="field-error" id={errorId}>{error}</p>}
    </div>
  );
}

/** A stable id prefix per form instance. */
export function useFormId(prefix: string): string {
  return `${prefix}-${useId().replace(/:/g, '')}`;
}
