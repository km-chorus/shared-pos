import { useRef, useState, type FormEvent } from 'react';
import { LogIn } from 'lucide-react';
import { Field, TextInput } from '../../components/ui/form/FormControls.js';
import { InlineNotice } from '../../components/ui/InlineNotice.js';
import { AuthLayout, PasswordField, useFormId } from '../components/AuthLayout.js';
import { useAuth } from '../AuthProvider.js';
import { fieldErrorsFrom, normaliseUsername, validateSignIn, type SignInField } from '../authForm.js';

const FIELDS: readonly SignInField[] = ['username', 'password'];

/** Sign-in for the owner and the attendants. A wrong username and a wrong password get the same message from the service. */
export function SignInScreen({ reason }: { reason?: string | undefined }) {
  const { signIn } = useAuth();
  const id = useFormId('sign-in');
  const [username, setUsername] = useState('');
  const password = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<Partial<Record<SignInField, string>>>({});
  const [failure, setFailure] = useState<{ tone: 'error' | 'warning'; message: string } | null>(null);
  const [notice, setNotice] = useState(reason ?? null);
  const [busy, setBusy] = useState(false);
  const clearError = (field: SignInField) => { if (errors[field]) setErrors((current) => ({ ...current, [field]: undefined })); };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const values = { username, password: password.current?.value ?? '' };
    const found = validateSignIn(values);
    setErrors(found);
    setFailure(null);
    setNotice(null);
    if (found.username) { document.getElementById(`${id}-username`)?.focus(); return; }
    if (found.password) { password.current?.focus(); return; }

    setBusy(true);
    const result = await signIn(normaliseUsername(values.username), values.password);
    setBusy(false);
    if (result.ok) return;
    // Clear the password after any failure, so it is never left sitting in the box.
    if (password.current) password.current.value = '';
    setErrors(fieldErrorsFrom(result.failure, FIELDS));
    setFailure({ tone: result.failure.code === 'TOO_MANY_ATTEMPTS' ? 'warning' : 'error', message: result.failure.message });
    password.current?.focus();
  };

  return (
    <AuthLayout title="Sign in" lead="Sign in with your own account: the owner's, or the one the owner made for you.">
      <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate aria-busy={busy}>
        {notice && <InlineNotice tone="info" message={notice} onDismiss={() => setNotice(null)} autoDismissMs={15_000} />}
        {failure && <InlineNotice tone={failure.tone} message={failure.message} />}

        <Field id={`${id}-username`} label="Username" error={errors.username}>
          <TextInput
            id={`${id}-username`}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={64}
            autoFocus
            value={username}
            invalid={Boolean(errors.username)}
            describedById={errors.username ? `${id}-username-error` : undefined}
            onChange={(event) => {
              setUsername(event.target.value);
              clearError('username');
            }}
          />
        </Field>

        <PasswordField
          id={`${id}-password`}
          label="Password"
          autoComplete="current-password"
          inputRef={password}
          error={errors.password}
          onChange={() => clearError('password')}
        />

        <button className="button button-primary auth-submit" type="submit" disabled={busy}>
          <LogIn size={16} strokeWidth={1.9} aria-hidden="true" />
          {busy ? 'Signing in…' : 'Sign in'}
        </button>

        <p className="auth-help">Forgot your password? Attendants: ask the owner to set a new one (Settings › Staff accounts). The owner's own password cannot be reset from this screen in this version. Your records are not affected.</p>
      </form>
    </AuthLayout>
  );
}
