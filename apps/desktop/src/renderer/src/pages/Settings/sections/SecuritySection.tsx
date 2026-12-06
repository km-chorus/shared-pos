import { useRef, useState } from 'react';
import { Check, Eye, EyeOff, LogOut, ShieldCheck } from 'lucide-react';
import { useAuth, useOwner } from '../../../auth/AuthProvider.js';
import { SectionFrame, SettingsCard } from '../components/SectionFrame.js';
import type { SectionFeedback } from '../useSectionDraft.js';
import { MIN_PASSWORD_LENGTH, passwordStrength, validatePasswordChange, type PasswordField, type PasswordStrength } from './passwordRules.js';

const FIELDS: Array<{ key: PasswordField; label: string; autoComplete: string }> = [
  { key: 'current', label: 'Current password', autoComplete: 'current-password' },
  { key: 'next', label: 'New password', autoComplete: 'new-password' },
  { key: 'confirm', label: 'Confirm new password', autoComplete: 'new-password' },
];

/** How sign-in is protected in this version, as built in the local service. */
export const SIGN_IN_PROTECTIONS = [
  'The password is checked by the local service on this computer, never in the screen code.',
  'Passwords are stored only as a slow, salted hash (scrypt); the plain password is never written anywhere.',
  'Sessions end after a period without use, after a maximum length, on Log out, and when the app restarts.',
  'After 5 wrong passwords in a row the account is locked for 15 minutes, so a password cannot be guessed by trying repeatedly.',
  'Each attendant has their own account and password; the owner adds them, disables them, or sets a new password for one who forgot theirs (Settings › Staff accounts), and an attendant must replace a password the owner set.',
  'Still to come: a recovery route for a forgotten owner password.',
];

/**
 * Change password and log out, both done by the local service. Password values
 * live only in the input boxes: they are never copied into app state, stored, logged or shown elsewhere.
 */
export function SecuritySection() {
  const owner = useOwner();
  const { signOut, changePassword } = useAuth();
  const [busy, setBusy] = useState(false);
  const refs = { current: useRef<HTMLInputElement>(null), next: useRef<HTMLInputElement>(null), confirm: useRef<HTMLInputElement>(null) };
  const [visible, setVisible] = useState<Record<PasswordField, boolean>>({ current: false, next: false, confirm: false });
  const [strength, setStrength] = useState<PasswordStrength>(passwordStrength(''));
  const [errors, setErrors] = useState<Partial<Record<PasswordField, string>>>({});
  const [feedback, setFeedback] = useState<SectionFeedback | null>(null);

  const values = () => ({ current: refs.current.current?.value ?? '', next: refs.next.current?.value ?? '', confirm: refs.confirm.current?.value ?? '' });
  const clear = () => {
    for (const ref of Object.values(refs)) if (ref.current) ref.current.value = '';
    setStrength(passwordStrength(''));
    setVisible({ current: false, next: false, confirm: false });
  };

  const submit = async () => {
    if (busy) return;
    const { current, next, confirm } = values();
    const found = validatePasswordChange(current, next, confirm);
    setErrors(found);
    const first = FIELDS.find((field) => found[field.key]);
    if (first) {
      setFeedback({ tone: 'error', message: 'Check the highlighted fields.' });
      refs[first.key].current?.focus();
      return;
    }
    setBusy(true);
    const result = await changePassword(current, next);
    setBusy(false);
    clear();
    if (result.ok) { setErrors({}); setFeedback({ tone: 'success', message: 'Your password has been changed. Other open sessions of your account have been signed out.' }); return; }
    const wrongCurrent = result.failure.errors?.some((error) => error.path === 'body.currentPassword');
    if (wrongCurrent) setErrors({ current: 'The current password is not right.' });
    setFeedback({ tone: 'error', message: result.failure.message });
    refs.current.current?.focus();
  };

  return (
    <SectionFrame
      title="Security"
      description="Your password and signing out."
      feedback={feedback}
      onDismissFeedback={() => setFeedback(null)}
    >
      <SettingsCard title="Change password">
        <form className="password-form" onSubmit={(event) => { event.preventDefault(); void submit(); }} noValidate>
          {FIELDS.map((field) => {
            const id = `setting-password-${field.key}`;
            const error = errors[field.key];
            return (
              <div key={field.key} className={`field${error ? ' has-error' : ''}`}>
                <label className="field-label" htmlFor={id}>{field.label}<span className="field-required" aria-hidden="true">*</span></label>
                <div className="password-input">
                  <input
                    ref={refs[field.key]}
                    id={id}
                    className="input"
                    type={visible[field.key] ? 'text' : 'password'}
                    autoComplete={field.autoComplete}
                    maxLength={128}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={[error ? `${id}-error` : '', field.key === 'next' ? 'password-guidance' : ''].filter(Boolean).join(' ') || undefined}
                    onChange={(event) => {
                      if (field.key === 'next') setStrength(passwordStrength(event.target.value));
                      if (errors[field.key]) setErrors((current) => ({ ...current, [field.key]: undefined }));
                    }}
                  />
                  <button
                    className="icon-button password-toggle"
                    type="button"
                    aria-label={visible[field.key] ? `Hide ${field.label.toLowerCase()}` : `Show ${field.label.toLowerCase()}`}
                    aria-pressed={visible[field.key]}
                    onClick={() => setVisible((current) => ({ ...current, [field.key]: !current[field.key] }))}
                  >
                    {visible[field.key] ? <EyeOff size={16} strokeWidth={1.75} /> : <Eye size={16} strokeWidth={1.75} />}
                  </button>
                </div>
                {error && <p className="field-error" id={`${id}-error`}>{error}</p>}
              </div>
            );
          })}

          <div className="password-guidance" id="password-guidance" aria-live="polite">
            <div className="strength-meter" aria-hidden="true">
              {[1, 2, 3, 4].map((step) => <span key={step} className={strength.score >= step && strength.length ? `is-on is-${strength.label.toLowerCase()}` : ''} />)}
            </div>
            <p className="strength-label">Strength: <strong>{strength.label}</strong></p>
            <ul className="strength-list">
              {[
                [strength.length, `At least ${MIN_PASSWORD_LENGTH} characters`],
                [strength.letters, 'Upper- and lower-case letters'],
                [strength.numbers, 'At least one number'],
                [strength.symbols, 'A symbol, such as ! or #'],
              ].map(([met, text]) => (
                <li key={String(text)} className={met ? 'is-met' : ''}><Check size={14} aria-hidden="true" />{text}</li>
              ))}
            </ul>
          </div>

          <div className="password-actions">
            <button className="button" type="button" onClick={() => { clear(); setErrors({}); setFeedback(null); }}>Clear</button>
            <button className="button button-primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button>
          </div>
        </form>
      </SettingsCard>

      <SettingsCard title="Session">
        <div className="session-row">
          <p className="field-hint">Signed in as <strong>{owner.displayName}</strong> ({owner.username}). Log out ends the session on this computer and returns to the sign-in screen. The session also ends by itself after a period without use.</p>
          <button className="button" type="button" onClick={() => void signOut()}>
            <LogOut size={16} strokeWidth={1.75} aria-hidden="true" />
            Log out
          </button>
        </div>
      </SettingsCard>

      <SettingsCard title="How sign-in is protected" aside={<ShieldCheck size={18} aria-hidden="true" className="settings-card-icon" />}>
        <ul className="requirements-list">
          {SIGN_IN_PROTECTIONS.map((item) => <li key={item}>{item}</li>)}
        </ul>
      </SettingsCard>
    </SectionFrame>
  );
}
