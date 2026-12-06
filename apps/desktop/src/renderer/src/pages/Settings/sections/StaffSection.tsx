import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { KeyRound, UserPlus } from 'lucide-react';
import type { StaffAccountDto } from '@pos/shared-types';
import { ConfirmationDialog } from '../../../components/ui/ConfirmationDialog.js';
import { formatDateTime } from '../../../lib/format.js';
import { newPasswordProblem, normaliseUsername, USERNAME_PATTERN } from '../../../auth/authForm.js';
import { SectionFrame, SettingsCard } from '../components/SectionFrame.js';
import type { SectionFeedback } from '../useSectionDraft.js';

type AddField = 'displayName' | 'username' | 'password';

/** The add-attendant form's checks, the same rules as the local service's (which checks again). */
export function validateNewAttendant(values: { displayName: string; username: string; password: string }): Partial<Record<AddField, string>> {
  const errors: Partial<Record<AddField, string>> = {};
  const username = normaliseUsername(values.username);
  if (!values.displayName.trim()) errors.displayName = 'Enter the attendant\'s name.';
  else if (values.displayName.trim().length > 120) errors.displayName = 'Use 120 characters or fewer.';
  if (!username) errors.username = 'Choose a username.';
  else if (username.length < 3) errors.username = 'Use at least 3 characters.';
  else if (username.length > 64 || !USERNAME_PATTERN.test(username)) errors.username = 'Use letters, numbers, dots, dashes or underscores, starting with a letter or number.';
  const problem = newPasswordProblem(values.password, username);
  if (problem) errors.password = problem;
  return errors;
}

/**
 * Staff accounts (owner only). Attendants sell at the till and see stock levels and their own sales; they never see
 * cost prices or profit, and cannot change products, stock, settings or backups. The owner gives each attendant a
 * first password, which they must replace at their first sign-in. Accounts are never deleted (their sales keep
 * their name): an attendant who leaves is disabled. Passwords live only in the input boxes.
 */
export function StaffSection() {
  const [staff, setStaff] = useState<StaffAccountDto[] | null>(null);
  const [feedback, setFeedback] = useState<SectionFeedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const password = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<Partial<Record<AddField, string>>>({});
  const [resetFor, setResetFor] = useState<StaffAccountDto | null>(null);
  const [disableFor, setDisableFor] = useState<StaffAccountDto | null>(null);
  const clearError = (field: AddField) => setErrors((current) => { const next = { ...current }; delete next[field]; return next; });
  const resetPassword = useRef<HTMLInputElement>(null);
  const [resetError, setResetError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await window.pos.staff.list();
    if (result.success) setStaff(result.data);
    else setFeedback({ tone: 'error', message: result.message });
  }, []);
  useEffect(() => { void load(); }, [load]);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const values = { displayName: name, username, password: password.current?.value ?? '' };
    const found = validateNewAttendant(values);
    setErrors(found);
    if (Object.keys(found).length > 0) { document.getElementById(`staff-new-${Object.keys(found)[0]}`)?.focus(); return; }
    setBusy(true);
    const result = await window.pos.staff.create({ displayName: values.displayName.trim(), username: normaliseUsername(values.username), password: values.password });
    setBusy(false);
    if (password.current) password.current.value = '';
    if (!result.success) {
      if (result.code === 'USERNAME_TAKEN') setErrors({ username: result.message });
      setFeedback({ tone: 'error', message: result.message });
      return;
    }
    setName('');
    setUsername('');
    setFeedback({ tone: 'success', message: `${result.data.displayName} can now sign in as "${result.data.username}" with the password you chose, and will be asked to choose their own.` });
    await load();
  };

  const setStatus = async (account: StaffAccountDto, status: 'active' | 'disabled') => {
    setBusy(true);
    const result = await window.pos.staff.update(account.id, { status });
    setBusy(false);
    setFeedback(result.success
      ? { tone: 'success', message: status === 'disabled' ? `${account.displayName} can no longer sign in, and was signed out. Their sales are kept.` : `${account.displayName} can sign in again.` }
      : { tone: 'error', message: result.message });
    await load();
  };

  const confirmReset = async () => {
    if (!resetFor) return;
    const value = resetPassword.current?.value ?? '';
    const problem = newPasswordProblem(value, resetFor.username);
    if (problem) { setResetError(problem); resetPassword.current?.focus(); return; }
    setBusy(true);
    const result = await window.pos.staff.resetPassword(resetFor.id, value);
    setBusy(false);
    if (resetPassword.current) resetPassword.current.value = '';
    if (!result.success) { setResetError(result.message); return; }
    setFeedback({ tone: 'success', message: `New password set for ${resetFor.displayName}. They were signed out, and will choose their own password when they next sign in.` });
    setResetFor(null);
    await load();
  };

  return (
    <SectionFrame
      title="Staff accounts"
      description="Attendants sell at the till and see stock levels and their own sales. They never see cost prices or profit, and cannot change products, stock, settings or backups."
      feedback={feedback}
      onDismissFeedback={() => setFeedback(null)}
    >
      <SettingsCard title="Accounts">
        {staff === null ? <p className="field-hint">Loading…</p> : (
          <div className="table-scroll">
            <table className="stock-table staff-table">
              <caption className="visually-hidden">Staff accounts</caption>
              <thead>
                <tr><th scope="col">Name</th><th scope="col">Username</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Last sign-in</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr>
              </thead>
              <tbody>
                {staff.map((account) => (
                  <tr key={account.id}>
                    <td>{account.displayName}</td>
                    <td className="num code-text">{account.username}</td>
                    <td>{account.role === 'owner' ? 'Owner' : 'Attendant'}</td>
                    <td>
                      <span className={`tag${account.status === 'disabled' ? ' is-muted' : ''}`}>{account.status === 'active' ? 'Active' : 'Disabled'}</span>
                      {account.mustChangePassword && account.status === 'active' && <span className="cell-sub">Must choose a password</span>}
                    </td>
                    <td className="num is-muted">{account.lastLoginAt ? formatDateTime(account.lastLoginAt) : 'Never'}</td>
                    <td className="staff-actions">
                      {account.role === 'attendant' && (
                        <>
                          <button className="button" type="button" disabled={busy} onClick={() => { setResetError(null); setResetFor(account); }}>
                            <KeyRound size={15} strokeWidth={1.75} aria-hidden="true" />
                            Set new password
                          </button>
                          {account.status === 'active'
                            ? <button className="text-button" type="button" disabled={busy} onClick={() => setDisableFor(account)}>Disable</button>
                            : <button className="text-button" type="button" disabled={busy} onClick={() => void setStatus(account, 'active')}>Enable</button>}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SettingsCard>

      <SettingsCard title="Add an attendant">
        <form className="staff-form" onSubmit={(event) => void add(event)} noValidate aria-busy={busy}>
          <div className={`field${errors.displayName ? ' has-error' : ''}`}>
            <label className="field-label" htmlFor="staff-new-displayName">Full name<span className="field-required" aria-hidden="true">*</span></label>
            <input id="staff-new-displayName" className="input" value={name} maxLength={120} autoComplete="off" onChange={(event) => { setName(event.target.value); clearError('displayName'); }} aria-invalid={errors.displayName ? true : undefined} />
            {errors.displayName && <p className="field-error">{errors.displayName}</p>}
          </div>
          <div className={`field${errors.username ? ' has-error' : ''}`}>
            <label className="field-label" htmlFor="staff-new-username">Username<span className="field-required" aria-hidden="true">*</span></label>
            <input id="staff-new-username" className="input" value={username} maxLength={64} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(event) => { setUsername(event.target.value); clearError('username'); }} aria-invalid={errors.username ? true : undefined} />
            {errors.username && <p className="field-error">{errors.username}</p>}
          </div>
          <div className={`field${errors.password ? ' has-error' : ''}`}>
            <label className="field-label" htmlFor="staff-new-password">First password<span className="field-required" aria-hidden="true">*</span></label>
            <input id="staff-new-password" ref={password} className="input" type="password" maxLength={128} autoComplete="new-password" onChange={() => clearError('password')} aria-invalid={errors.password ? true : undefined} aria-describedby="staff-new-password-hint" />
            {errors.password && <p className="field-error">{errors.password}</p>}
            <p className="field-hint" id="staff-new-password-hint">At least 10 characters, mixing upper- and lower-case letters with numbers or symbols. Tell it to the attendant in person; they must replace it when they first sign in.</p>
          </div>
          <div className="password-actions">
            <button className="button button-primary" type="submit" disabled={busy}>
              <UserPlus size={16} strokeWidth={1.75} aria-hidden="true" />
              {busy ? 'Saving…' : 'Add attendant'}
            </button>
          </div>
        </form>
      </SettingsCard>

      <ConfirmationDialog
        open={resetFor !== null}
        title={`New password for ${resetFor?.displayName ?? ''}`}
        confirmLabel="Set password"
        onConfirm={() => void confirmReset()}
        onCancel={() => { if (resetPassword.current) resetPassword.current.value = ''; setResetFor(null); }}
      >
        <p>They will be signed out now, and must choose their own password when they next sign in.</p>
        <div className={`field${resetError ? ' has-error' : ''}`}>
          <label className="field-label" htmlFor="staff-reset-password">New password</label>
          <input id="staff-reset-password" ref={resetPassword} className="input" type="password" maxLength={128} autoComplete="new-password" onChange={() => setResetError(null)} />
          {resetError && <p className="field-error">{resetError}</p>}
        </div>
      </ConfirmationDialog>

      <ConfirmationDialog
        open={disableFor !== null}
        title={`Disable ${disableFor?.displayName ?? ''}?`}
        confirmLabel="Disable"
        tone="danger"
        onConfirm={() => { const account = disableFor; setDisableFor(null); if (account) void setStatus(account, 'disabled'); }}
        onCancel={() => setDisableFor(null)}
      >
        <p>They are signed out now and cannot sign in again until you enable the account. Their sales stay in the records under their name.</p>
      </ConfirmationDialog>
    </SectionFrame>
  );
}
