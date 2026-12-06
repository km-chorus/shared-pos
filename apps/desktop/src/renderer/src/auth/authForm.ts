import type { ApiFailure } from '@pos/shared-types';
import { MIN_PASSWORD_LENGTH, passwordStrength } from '../pages/Settings/sections/passwordRules.js';

/**
 * Checks for the sign-in and first-run forms. They mirror the local service's rules so mistakes are shown
 * before anything is sent; the service checks everything again and has the final word. Messages never
 * contain any part of a password.
 */

export type SignInField = 'username' | 'password';
export type SetupField = 'displayName' | 'username' | 'password' | 'confirm';

export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

export function normaliseUsername(value: string): string {
  return value.trim().toLowerCase();
}

export function validateSignIn(values: { username: string; password: string }): Partial<Record<SignInField, string>> {
  const errors: Partial<Record<SignInField, string>> = {};
  if (!normaliseUsername(values.username)) errors.username = 'Enter your username.';
  if (!values.password) errors.password = 'Enter your password.';
  return errors;
}

export function validateSetup(values: { displayName: string; username: string; password: string; confirm: string }): Partial<Record<SetupField, string>> {
  const errors: Partial<Record<SetupField, string>> = {};
  const username = normaliseUsername(values.username);
  const displayName = values.displayName.trim();

  if (!displayName) errors.displayName = 'Enter your name.';
  else if (displayName.length > 120) errors.displayName = 'Use 120 characters or fewer.';

  if (!username) errors.username = 'Choose a username.';
  else if (username.length < 3) errors.username = 'Use at least 3 characters.';
  else if (username.length > 64) errors.username = 'Use 64 characters or fewer.';
  else if (!USERNAME_PATTERN.test(username)) errors.username = 'Use letters, numbers, dots, dashes or underscores, starting with a letter or number.';

  if (!values.password) errors.password = 'Choose a password.';
  else if (values.password.length < MIN_PASSWORD_LENGTH) errors.password = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  else if (values.password.length > 128) errors.password = 'Use 128 characters or fewer.';
  else if (passwordStrength(values.password).score < 3) errors.password = 'Mix upper- and lower-case letters with numbers or symbols.';
  else if (username && values.password.toLowerCase() === username) errors.password = 'The password must be different from the username.';

  if (!values.confirm) errors.confirm = 'Type the password again.';
  else if (values.password && values.confirm !== values.password) errors.confirm = 'The two passwords do not match.';
  return errors;
}

export type PasswordChangeField = 'currentPassword' | 'newPassword' | 'confirm';

/** A new password, the same rules as the owner's: checked here, and again by the local service. */
export function newPasswordProblem(password: string, username: string): string | undefined {
  if (!password) return 'Choose a password.';
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > 128) return 'Use 128 characters or fewer.';
  if (passwordStrength(password).score < 3) return 'Mix upper- and lower-case letters with numbers or symbols.';
  if (username && password.toLowerCase() === username) return 'The password must be different from the username.';
  return undefined;
}

export function validatePasswordChange(values: { currentPassword: string; newPassword: string; confirm: string }, username: string): Partial<Record<PasswordChangeField, string>> {
  const errors: Partial<Record<PasswordChangeField, string>> = {};
  if (!values.currentPassword) errors.currentPassword = 'Enter your current password.';
  const problem = newPasswordProblem(values.newPassword, username);
  if (problem) errors.newPassword = problem;
  else if (values.newPassword === values.currentPassword) errors.newPassword = 'Choose a password different from the current one.';
  if (!values.confirm) errors.confirm = 'Type the new password again.';
  else if (values.newPassword && values.confirm !== values.newPassword) errors.confirm = 'The two passwords do not match.';
  return errors;
}

/** Field errors the service returned ("body.password"), keyed by form field. The first message per field wins. */
export function fieldErrorsFrom<F extends string>(failure: ApiFailure, fields: readonly F[]): Partial<Record<F, string>> {
  const errors: Partial<Record<F, string>> = {};
  for (const error of failure.errors ?? []) {
    const field = error.path.replace(/^body\./, '') as F;
    if (fields.includes(field) && !errors[field]) errors[field] = error.message;
  }
  return errors;
}

/** Initials for the account badge: "Ama Mensah" → "AM", "kofi" → "KO". */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters = words.length === 1 ? words[0]!.slice(0, 2) : `${words[0]![0]}${words[words.length - 1]![0]}`;
  return letters.toUpperCase();
}
