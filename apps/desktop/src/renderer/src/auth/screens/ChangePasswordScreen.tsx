import { useRef, useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import { InlineNotice } from '../../components/ui/InlineNotice.js';
import { AuthLayout, PasswordField, useFormId } from '../components/AuthLayout.js';
import { useAuth, useOwner } from '../AuthProvider.js';
import { fieldErrorsFrom, validatePasswordChange, type PasswordChangeField } from '../authForm.js';

const FIELDS: readonly PasswordChangeField[] = ['currentPassword', 'newPassword', 'confirm'];

/**
 * Changing one's own password. The values live only in the input elements, are read when the form is sent, and are
 * cleared after any failure.
 */
export function ChangePasswordForm({ required = false, onDone }: { required?: boolean; onDone?: () => void }) {
  const { changePassword } = useAuth();
  const account = useOwner();
  const id = useFormId('change-password');
  const current = useRef<HTMLInputElement>(null);
  const next = useRef<HTMLInputElement>(null);
  const confirm = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<Partial<Record<PasswordChangeField, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const clear = () => { for (const input of [current, next, confirm]) if (input.current) input.current.value = ''; };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const values = { currentPassword: current.current?.value ?? '', newPassword: next.current?.value ?? '', confirm: confirm.current?.value ?? '' };
    const found = validatePasswordChange(values, account.username);
    setErrors(found);
    setFailure(null);
    setDone(false);
    const first = FIELDS.find((field) => found[field]);
    if (first) { document.getElementById(`${id}-${first}`)?.focus(); return; }
    setBusy(true);
    const result = await changePassword(values.currentPassword, values.newPassword);
    setBusy(false);
    clear();
    if (result.ok) { setDone(true); onDone?.(); return; }
    setErrors(fieldErrorsFrom(result.failure, FIELDS));
    setFailure(result.failure.message);
    current.current?.focus();
  };

  return (
    <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate aria-busy={busy}>
      {failure && <InlineNotice tone="error" message={failure} />}
      {done && <InlineNotice tone="success" message="Your password has been changed." />}
      <PasswordField id={`${id}-currentPassword`} label={required ? 'Password you were given' : 'Current password'} autoComplete="current-password" inputRef={current} error={errors.currentPassword} autoFocus />
      <PasswordField id={`${id}-newPassword`} label="New password" autoComplete="new-password" inputRef={next} error={errors.newPassword} />
      <p className="auth-help">At least 10 characters, mixing upper- and lower-case letters with numbers or symbols. Keep it to yourself.</p>
      <PasswordField id={`${id}-confirm`} label="New password again" autoComplete="new-password" inputRef={confirm} error={errors.confirm} />
      <button className="button button-primary auth-submit" type="submit" disabled={busy}>
        <KeyRound size={16} strokeWidth={1.9} aria-hidden="true" />
        {busy ? 'Saving…' : 'Change password'}
      </button>
    </form>
  );
}

/** Shown straight after signing in with a password the owner chose: it must be replaced before anything else. */
export function ChangePasswordScreen({ required = false }: { required?: boolean }) {
  const { signOut } = useAuth();
  const account = useOwner();
  return (
    <AuthLayout title="Choose your own password" lead={`Welcome, ${account.displayName}. The owner set your first password; choose one only you know before you start.`}>
      <ChangePasswordForm required={required} />
      <button className="button auth-submit" type="button" onClick={() => void signOut()}>Sign out</button>
    </AuthLayout>
  );
}
