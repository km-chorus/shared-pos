import { useRef, useState, type FormEvent } from 'react';
import { Check, ShieldCheck } from 'lucide-react';
import { Field, TextInput } from '../../components/ui/form/FormControls.js';
import { InlineNotice } from '../../components/ui/InlineNotice.js';
import { edition } from '../../edition/edition.js';
import { MIN_PASSWORD_LENGTH, passwordStrength } from '../../pages/Settings/sections/passwordRules.js';
import { AuthLayout, PasswordField, useFormId } from '../components/AuthLayout.js';
import { useAuth } from '../AuthProvider.js';
import { fieldErrorsFrom, normaliseUsername, validateSetup, type SetupField } from '../authForm.js';

const FIELDS: readonly SetupField[] = ['displayName', 'username', 'password', 'confirm'];

/**
 * First run: creates the one owner account. The service accepts this only while no owner exists, so the
 * screen cannot be used to add a second account later.
 */
export function SetupOwnerScreen() {
  const { setupOwner } = useAuth();
  const id = useFormId('setup');
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const password = useRef<HTMLInputElement>(null);
  const confirm = useRef<HTMLInputElement>(null);
  const [strength, setStrength] = useState(passwordStrength(''));
  const [errors, setErrors] = useState<Partial<Record<SetupField, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const clearError = (field: SetupField) => { if (errors[field]) setErrors((current) => ({ ...current, [field]: undefined })); };
  const focus = (field: SetupField) => {
    if (field === 'password') password.current?.focus();
    else if (field === 'confirm') confirm.current?.focus();
    else document.getElementById(`${id}-${field}`)?.focus();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const values = { displayName, username, password: password.current?.value ?? '', confirm: confirm.current?.value ?? '' };
    const found = validateSetup(values);
    setErrors(found);
    setFailure(null);
    const first = FIELDS.find((field) => found[field]);
    if (first) { focus(first); return; }

    setBusy(true);
    const result = await setupOwner({ displayName: displayName.trim(), username: normaliseUsername(username), password: values.password });
    setBusy(false);
    if (result.ok) return;
    const fromService = fieldErrorsFrom(result.failure, FIELDS);
    setErrors(fromService);
    setFailure(Object.keys(fromService).length > 0 ? 'Check the highlighted fields.' : result.failure.message);
    const firstFromService = FIELDS.find((field) => fromService[field]);
    if (firstFromService) focus(firstFromService);
  };

  const guidance = [
    [strength.length, `At least ${MIN_PASSWORD_LENGTH} characters`],
    [strength.letters, 'Upper- and lower-case letters'],
    [strength.numbers, 'A number'],
    [strength.symbols, 'A symbol, such as ! or #'],
  ] as const;

  return (
    <AuthLayout
      wide
      title="Set up the owner account"
      lead={`This is the first time ${edition.appName} has started with this database. Create the owner account you will sign in with. It can be created only once.`}
    >
      <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate aria-busy={busy}>
        {failure && <InlineNotice tone="error" message={failure} />}

        <Field id={`${id}-displayName`} label="Your name" error={errors.displayName} hint="Shown in the app, for example on the account menu.">
          <TextInput
            id={`${id}-displayName`}
            autoComplete="name"
            maxLength={120}
            autoFocus
            value={displayName}
            invalid={Boolean(errors.displayName)}
            describedById={errors.displayName ? `${id}-displayName-error` : `${id}-displayName-hint`}
            onChange={(event) => { setDisplayName(event.target.value); clearError('displayName'); }}
          />
        </Field>

        <Field id={`${id}-username`} label="Username" error={errors.username} hint="Letters, numbers, dots or dashes. You type this to sign in.">
          <TextInput
            id={`${id}-username`}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={64}
            value={username}
            invalid={Boolean(errors.username)}
            describedById={errors.username ? `${id}-username-error` : `${id}-username-hint`}
            onChange={(event) => { setUsername(event.target.value); clearError('username'); }}
          />
        </Field>

        <div className="auth-pair">
          <PasswordField
            id={`${id}-password`}
            label="Password"
            autoComplete="new-password"
            inputRef={password}
            error={errors.password}
            describedBy={`${id}-guidance`}
            onChange={(value) => { setStrength(passwordStrength(value)); clearError('password'); }}
          />
          <PasswordField
            id={`${id}-confirm`}
            label="Confirm password"
            autoComplete="new-password"
            inputRef={confirm}
            error={errors.confirm}
            onChange={() => clearError('confirm')}
          />
        </div>

        <div className="auth-guidance" id={`${id}-guidance`} aria-live="polite">
          <p className="auth-guidance-label">Strength: <strong>{strength.label}</strong></p>
          <ul>
            {guidance.map(([met, text]) => (
              <li key={text} className={met ? 'is-met' : ''}><Check size={14} aria-hidden="true" />{text}</li>
            ))}
          </ul>
        </div>

        <button className="button button-primary auth-submit" type="submit" disabled={busy}>
          <ShieldCheck size={16} strokeWidth={1.9} aria-hidden="true" />
          {busy ? 'Creating the account…' : 'Create owner account'}
        </button>
        <p className="auth-help">Keep the password somewhere safe. It is stored only as a secure hash and cannot be read back.</p>
      </form>
    </AuthLayout>
  );
}
