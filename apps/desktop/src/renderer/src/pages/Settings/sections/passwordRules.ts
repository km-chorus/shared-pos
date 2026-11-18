/**
 * Password rules for the change-password form. Pure checks on a value that is never stored:
 * the form calls these while typing and on submit, then clears the fields.
 */

export const MIN_PASSWORD_LENGTH = 10;

export interface PasswordStrength {
  length: boolean;
  letters: boolean;
  numbers: boolean;
  symbols: boolean;
  /** 0–4: how many of the guidance points are met. */
  score: number;
  label: 'Too short' | 'Weak' | 'Fair' | 'Strong';
}

export function passwordStrength(value: string): PasswordStrength {
  const length = value.length >= MIN_PASSWORD_LENGTH;
  const letters = /[a-z]/.test(value) && /[A-Z]/.test(value);
  const numbers = /\d/.test(value);
  const symbols = /[^A-Za-z0-9]/.test(value);
  const score = [length, letters, numbers, symbols].filter(Boolean).length;
  const label = !length ? 'Too short' : score <= 2 ? 'Weak' : score === 3 ? 'Fair' : 'Strong';
  return { length, letters, numbers, symbols, score, label };
}

export type PasswordField = 'current' | 'next' | 'confirm';

/** Field messages for the form. Messages never include any part of a password. */
export function validatePasswordChange(current: string, next: string, confirm: string): Partial<Record<PasswordField, string>> {
  const errors: Partial<Record<PasswordField, string>> = {};
  if (!current) errors.current = 'Enter your current password.';
  if (!next) errors.next = 'Enter a new password.';
  else if (next.length < MIN_PASSWORD_LENGTH) errors.next = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  else if (next.length > 128) errors.next = 'Use 128 characters or fewer.';
  else if (current && next === current) errors.next = 'Choose a password different from the current one.';
  else if (passwordStrength(next).score < 3) errors.next = 'Mix upper- and lower-case letters with numbers or symbols.';
  if (!confirm) errors.confirm = 'Type the new password again.';
  else if (next && confirm !== next) errors.confirm = 'The two new passwords do not match.';
  return errors;
}
