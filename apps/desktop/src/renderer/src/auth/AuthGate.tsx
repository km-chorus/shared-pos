import type { ReactNode } from 'react';
import { DatabaseZap, RefreshCw, ServerCrash } from 'lucide-react';
import { edition } from '../edition/edition.js';
import { useAuth } from './AuthProvider.js';
import { AuthLayout } from './components/AuthLayout.js';
import { SetupOwnerScreen } from './screens/SetupOwnerScreen.js';
import { SignInScreen } from './screens/SignInScreen.js';
import { ChangePasswordScreen } from './screens/ChangePasswordScreen.js';
import './auth.css';

const PROBLEMS: Record<string, { title: string; steps: string[] }> = {
  DATABASE_UNAVAILABLE: {
    title: 'The database is not available',
    steps: ['Close any other copy of the app, and any program that may have its records file open.', 'Then choose Try again. If this keeps happening, restart the computer.'],
  },
  DATABASE_EDITION_MISMATCH: {
    title: 'This database belongs to the other edition',
    steps: [`${edition.appName} must use its own database. Point DATABASE_URL at the ${edition.editionLabel} database, then restart the app.`],
  },
  API_OFFLINE: {
    title: 'The local service did not start',
    steps: ['Close and reopen the app.', 'If it happens again, another program may be using the same port.'],
  },
};

/**
 * Nothing behind this gate (the app, its routes and its data) renders until the owner is signed in.
 * Signing out unmounts the whole app, so no screen keeps showing records after the session has ended.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const { status, retry } = useAuth();

  switch (status.kind) {
    case 'signed-in':
      // A password the owner chose (a new attendant, or a reset) is replaced before anything else.
      return status.owner.mustChangePassword ? <ChangePasswordScreen required /> : <>{children}</>;
    case 'setup':
      return <SetupOwnerScreen />;
    case 'signed-out':
      return <SignInScreen key={status.reason ?? 'signed-out'} reason={status.reason} />;
    case 'checking':
      return (
        <AuthLayout title={`Starting ${edition.appName}`}>
          <div className="auth-status" role="status">
            <span className="auth-spinner" aria-hidden="true" />
            <p>Connecting to the local service…</p>
          </div>
        </AuthLayout>
      );
    case 'unavailable': {
      const problem = PROBLEMS[status.code];
      const Icon = status.code.startsWith('DATABASE') ? DatabaseZap : ServerCrash;
      return (
        <AuthLayout title={problem?.title ?? 'Sign-in is not available'}>
          <div className="auth-problem" role="alert">
            <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
            <div>
              <p>{status.message}</p>
              {problem && <ul>{problem.steps.map((step) => <li key={step}>{step}</li>)}</ul>}
            </div>
          </div>
          {status.code !== 'NO_BRIDGE' && (
            <button className="button auth-submit" type="button" onClick={retry}>
              <RefreshCw size={16} strokeWidth={1.75} aria-hidden="true" />
              Try again
            </button>
          )}
        </AuthLayout>
      );
    }
  }
}
