import { z } from 'zod';

/** Request schemas for authentication. Strict: unknown fields are refused. Passwords are never trimmed. */

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;

export const username = z
  .string({ required_error: 'Enter a username.' })
  .trim()
  .toLowerCase()
  .min(3, 'Use at least 3 characters.')
  .max(64, 'Use 64 characters or fewer.')
  .regex(/^[a-z0-9][a-z0-9._-]*$/, 'Use letters, numbers, dots, dashes or underscores.');

/** Same guidance as the Settings screen: at least 10 characters mixing at least two of case, numbers and symbols. */
export const newPassword = z
  .string({ required_error: 'Enter a password.' })
  .min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters.`)
  .max(MAX_PASSWORD_LENGTH, `Use ${MAX_PASSWORD_LENGTH} characters or fewer.`)
  .refine((value) => [/[a-z]/.test(value) && /[A-Z]/.test(value), /\d/.test(value), /[^A-Za-z0-9]/.test(value)].filter(Boolean).length >= 2, {
    message: 'Mix upper- and lower-case letters with numbers or symbols.',
  });

export const setupOwnerSchema = z
  .object({
    username,
    displayName: z.string({ required_error: 'Enter your name.' }).trim().min(1, 'Enter your name.').max(120, 'Use 120 characters or fewer.'),
    password: newPassword,
  })
  .strict()
  .refine((value) => value.password.toLowerCase() !== value.username, { message: 'The password must be different from the username.', path: ['password'] });

export const loginSchema = z
  .object({
    username: z.string({ required_error: 'Enter your username.' }).trim().toLowerCase().min(1, 'Enter your username.').max(64),
    password: z.string({ required_error: 'Enter your password.' }).min(1, 'Enter your password.').max(MAX_PASSWORD_LENGTH),
  })
  .strict();

/** An attendant created by the owner. The owner chooses a first password; the attendant must change it. */
export const createStaffSchema = z
  .object({
    username,
    displayName: z.string({ required_error: 'Enter the attendant\'s name.' }).trim().min(1, 'Enter the attendant\'s name.').max(120, 'Use 120 characters or fewer.'),
    password: newPassword,
  })
  .strict()
  .refine((value) => value.password.toLowerCase() !== value.username, { message: 'The password must be different from the username.', path: ['password'] });

export const updateStaffSchema = z
  .object({
    displayName: z.string().trim().min(1, 'Enter the name.').max(120, 'Use 120 characters or fewer.').optional(),
    status: z.enum(['active', 'disabled']).optional(),
  })
  .strict()
  .refine((value) => value.displayName !== undefined || value.status !== undefined, { message: 'Nothing to change.' });

export const resetStaffPasswordSchema = z.object({ password: newPassword }).strict();

export const changePasswordSchema = z
  .object({
    currentPassword: z.string({ required_error: 'Enter your current password.' }).min(1, 'Enter your current password.').max(MAX_PASSWORD_LENGTH),
    newPassword,
  })
  .strict()
  .refine((value) => value.currentPassword !== value.newPassword, { message: 'Choose a password different from the current one.', path: ['newPassword'] });

export type SetupOwnerInput = z.infer<typeof setupOwnerSchema>;
export type CreateStaffInput = z.infer<typeof createStaffSchema>;
export type UpdateStaffInput = z.infer<typeof updateStaffSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
