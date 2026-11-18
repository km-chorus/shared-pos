import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fieldErrorsFrom, initialsOf, normaliseUsername, validateSetup, validateSignIn } from './authForm.js';

const setup = { displayName: 'Ama Mensah', username: 'Ama.Owner', password: 'Owner-Pass-2026', confirm: 'Owner-Pass-2026' };

describe('sign-in form', () => {
  it('asks for both fields', () => {
    expect(validateSignIn({ username: '  ', password: '' })).toEqual({ username: 'Enter your username.', password: 'Enter your password.' });
    expect(validateSignIn({ username: 'ama', password: 'x' })).toEqual({});
  });

  it('sends the username trimmed and in lower case, as the service stores it', () => {
    expect(normaliseUsername('  Ama.Owner ')).toBe('ama.owner');
  });
});

describe('owner setup form', () => {
  it('accepts a complete form', () => {
    expect(validateSetup(setup)).toEqual({});
  });

  it('applies the service’s username rules', () => {
    expect(validateSetup({ ...setup, username: 'am' }).username).toMatch(/3 characters/);
    expect(validateSetup({ ...setup, username: '.ama' }).username).toMatch(/letters, numbers/);
    expect(validateSetup({ ...setup, username: 'ama owner' }).username).toMatch(/letters, numbers/);
  });

  it('applies the service’s password rules and never echoes the password', () => {
    const short = validateSetup({ ...setup, password: 'Ab1!', confirm: 'Ab1!' });
    expect(short.password).toMatch(/10 characters/);
    expect(validateSetup({ ...setup, password: 'alllowercaseletters', confirm: 'alllowercaseletters' }).password).toMatch(/Mix/);
    const same = validateSetup({ ...setup, username: 'owner-pass-2026' });
    expect(same.password).toMatch(/different from the username/);
    for (const message of Object.values({ ...short, ...same })) expect(message).not.toContain('Owner-Pass');
  });

  it('requires the confirmation to match', () => {
    expect(validateSetup({ ...setup, confirm: 'Owner-Pass-2025' }).confirm).toMatch(/do not match/);
    expect(validateSetup({ ...setup, confirm: '' }).confirm).toMatch(/again/);
  });

  it('requires a name', () => {
    expect(validateSetup({ ...setup, displayName: '   ' }).displayName).toBe('Enter your name.');
  });
});

describe('service errors', () => {
  it('maps body.* paths onto form fields and ignores unknown ones', () => {
    const errors = fieldErrorsFrom({
      success: false, code: 'VALIDATION_ERROR', message: 'Some of the information sent is not valid.',
      errors: [{ path: 'body.password', message: 'Too short.' }, { path: 'body.password', message: 'Second.' }, { path: 'body.role', message: 'Unknown.' }],
    }, ['username', 'password'] as const);
    expect(errors).toEqual({ password: 'Too short.' });
  });
});

describe('account badge', () => {
  it('uses first and last initials', () => {
    expect(initialsOf('Ama Mensah')).toBe('AM');
    expect(initialsOf('Kwame Owusu Ansah')).toBe('KA');
    expect(initialsOf('kofi')).toBe('KO');
    expect(initialsOf('  ')).toBe('?');
  });
});

describe('sign-in screens (static)', () => {
  const read = (path: string) => readFileSync(join(__dirname, path), 'utf8');

  it('never keeps passwords or tokens in browser storage or React state', () => {
    for (const file of ['AuthProvider.tsx', 'AuthGate.tsx', 'screens/SignInScreen.tsx', 'screens/SetupOwnerScreen.tsx', 'components/AuthLayout.tsx']) {
      // Comments may explain where the token lives; the code itself must never touch one.
      const source = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(source).not.toMatch(/\b(localStorage|sessionStorage|indexedDB)\s*[.[]/);
      // No React state variable holds a password; the boxes are read through refs on submit.
      expect(source).not.toMatch(/const \[\s*(password|confirm|currentPassword)\s*,\s*set\w+\s*\]\s*=\s*useState/);      expect(source).not.toMatch(/\btoken\b/i);
    }
  });

  it('puts the whole app behind the gate', () => {
    const app = read('../App.tsx');
    expect(app).toMatch(/<AuthProvider>\s*<AuthGate>\s*<RouterProvider/);
  });
});
