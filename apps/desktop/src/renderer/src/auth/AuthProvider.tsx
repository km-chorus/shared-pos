import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ApiFailure, OwnerProfile } from '@pos/shared-types';
import { onSessionEnded } from '../api/session.js';

/**
 * The sign-in state of this window (the owner or an attendant). Everything goes through window.pos.auth (the preload bridge): the password
 * is checked by the local service and the session token stays in Electron's main process, so nothing
 * here, or in localStorage, ever holds a token.
 */

export type AuthStatus =
  | { kind: 'checking' }
  /** The local service or its database cannot be used; nothing can be signed into. */
  | { kind: 'unavailable'; code: string; message: string }
  /** First run: no owner account exists yet. */
  | { kind: 'setup' }
  | { kind: 'signed-out'; reason?: string }
  | { kind: 'signed-in'; owner: OwnerProfile };

export type AuthResult = { ok: true } | { ok: false; failure: ApiFailure };

interface AuthValue {
  status: AuthStatus;
  retry: () => void;
  signIn: (username: string, password: string) => Promise<AuthResult>;
  setupOwner: (input: { displayName: string; username: string; password: string }) => Promise<AuthResult>;
  /** Ends the session; `reason` is shown on the sign-in screen (for example after a restore). */
  signOut: (reason?: string) => Promise<void>;
  /** The signed-in account changes its own password (required when the owner chose it). */
  changePassword: (currentPassword: string, newPassword: string) => Promise<AuthResult>;
}

const AuthContext = createContext<AuthValue | null>(null);

/** The service starts with the app; give it this long to answer before showing a problem. */
const STARTUP_WAIT_MS = 20_000;
const STARTUP_RETRY_MS = 750;
/** Activity confirms the session with the service at most this often (it also keeps the session alive). */
const ACTIVITY_CHECK_MS = 60_000;
const SESSION_ENDED = 'Your session has ended. Sign in again to continue.';

const noBridge: ApiFailure = { success: false, code: 'NO_BRIDGE', message: 'Open the MedStock or AgroStock desktop app to sign in. This page cannot reach the local service on its own.' };

function bridge() {
  return typeof window !== 'undefined' && window.pos?.auth ? window.pos.auth : null;
}

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>({ kind: 'checking' });
  const [attempt, setAttempt] = useState(0);
  const signedIn = status.kind === 'signed-in';

  // Start-up: ask the service whether an owner exists and whether this window is already signed in.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setStatus({ kind: 'checking' });
      const auth = bridge();
      if (!auth) {
        setStatus({ kind: 'unavailable', code: noBridge.code, message: noBridge.message });
        return;
      }
      const started = Date.now();
      for (;;) {
        const result = await auth.getState();
        if (cancelled) return;
        if (result.success) {
          const { ownerExists, owner } = result.data;
          setStatus(owner ? { kind: 'signed-in', owner } : ownerExists ? { kind: 'signed-out' } : { kind: 'setup' });
          return;
        }
        // The service may still be starting; anything else is a real problem to show.
        if (result.code === 'API_OFFLINE' && Date.now() - started < STARTUP_WAIT_MS) {
          await wait(STARTUP_RETRY_MS);
          if (cancelled) return;
          continue;
        }
        setStatus({ kind: 'unavailable', code: result.code, message: result.message });
        return;
      }
    })();
    return () => { cancelled = true; };
  }, [attempt]);

  // While signed in, use of the app confirms the session (throttled). An idle app lets the session time out
  // on the service; the next click or key press then finds it ended and returns to the sign-in screen.
  const lastCheck = useRef(0);
  useEffect(() => {
    if (!signedIn) return undefined;
    lastCheck.current = Date.now();
    const check = () => {
      const auth = bridge();
      if (!auth || Date.now() - lastCheck.current < ACTIVITY_CHECK_MS) return;
      lastCheck.current = Date.now();
      void auth.me().then((result) => {
        if (result.success) setStatus((current) => (current.kind === 'signed-in' ? { kind: 'signed-in', owner: result.data } : current));
        else if (result.code === 'UNAUTHENTICATED') setStatus({ kind: 'signed-out', reason: SESSION_ENDED });
      });
    };
    const onFocus = () => { lastCheck.current = 0; check(); };
    window.addEventListener('pointerdown', check, { capture: true });
    window.addEventListener('keydown', check, { capture: true });
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('pointerdown', check, { capture: true });
      window.removeEventListener('keydown', check, { capture: true });
      window.removeEventListener('focus', onFocus);
    };
  }, [signedIn]);

  // Any API call that finds the session ended (products, and later stock and sales) returns here.
  useEffect(() => onSessionEnded(() => {
    setStatus((current) => (current.kind === 'signed-in' ? { kind: 'signed-out', reason: SESSION_ENDED } : current));
  }), []);

  const signIn = useCallback(async (username: string, password: string): Promise<AuthResult> => {
    const auth = bridge();
    if (!auth) return { ok: false, failure: noBridge };
    const result = await auth.login({ username, password });
    if (!result.success) return { ok: false, failure: result };
    setStatus({ kind: 'signed-in', owner: result.data.owner });
    return { ok: true };
  }, []);

  const setupOwner = useCallback(async (input: { displayName: string; username: string; password: string }): Promise<AuthResult> => {
    const auth = bridge();
    if (!auth) return { ok: false, failure: noBridge };
    const result = await auth.setupOwner(input);
    if (!result.success) {
      // Someone else finished setup first (a second window, or the command-line tool): go to sign-in.
      if (result.code === 'SETUP_ALREADY_COMPLETED') setStatus({ kind: 'signed-out', reason: result.message });
      return { ok: false, failure: result };
    }
    setStatus({ kind: 'signed-in', owner: result.data.owner });
    return { ok: true };
  }, []);

  const signOut = useCallback(async (reason?: string) => {
    await bridge()?.logout();
    setStatus({ kind: 'signed-out', reason: reason ?? 'You have signed out.' });
  }, []);

  const changePassword = useCallback(async (currentPassword: string, newPassword: string): Promise<AuthResult> => {
    const auth = bridge();
    if (!auth) return { ok: false, failure: noBridge };
    const result = await auth.changePassword({ currentPassword, newPassword });
    if (!result.success) {
      if (result.code === 'UNAUTHENTICATED') setStatus({ kind: 'signed-out', reason: SESSION_ENDED });
      return { ok: false, failure: result };
    }
    setStatus({ kind: 'signed-in', owner: result.data });
    return { ok: true };
  }, []);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  const value = useMemo<AuthValue>(() => ({ status, retry, signIn, setupOwner, signOut, changePassword }), [status, retry, signIn, setupOwner, signOut, changePassword]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}

/** The signed-in account (the owner or an attendant). Only for screens behind the sign-in gate. */
export function useOwner(): OwnerProfile {
  const { status } = useAuth();
  if (status.kind !== 'signed-in') throw new Error('useOwner needs a signed-in owner');
  return status.owner;
}

/**
 * True when the owner is signed in. Attendants sell and see stock levels and their own sales; cost prices, profit,
 * changes to products and stock, reports, settings and backups are the owner's. The local service enforces this;
 * the screens only leave out what an attendant could not use.
 */
export function useIsOwner(): boolean {
  const { status } = useAuth();
  return status.kind === 'signed-in' && status.owner.role === 'owner';
}
