import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useIsOwner, useOwner } from '../auth/AuthProvider.js';
import { ChangePasswordForm } from '../auth/screens/ChangePasswordScreen.js';

/**
 * Pages only the owner uses (the dashboard, reports, batches, settings, and adding or changing products and stock).
 * An attendant who reaches one (an old link, a typed address) is taken to the till. The local service refuses
 * them anyway; this only keeps them from landing on a page that could not work.
 */
export function OwnerOnly({ children }: { children: ReactNode }) {
  return useIsOwner() ? <>{children}</> : <Navigate to="/pos" replace />;
}

/** Where the app opens: the dashboard for the owner, the till for an attendant. */
export function HomeRoute() {
  return <Navigate to={useIsOwner() ? '/dashboard' : '/pos'} replace />;
}

/** My account: who is signed in, and changing one's own password. Every account has it. */
export function AccountPage() {
  const account = useOwner();
  return (
    <div className="account-page">
      <div className="page-heading">
        <div>
          <h1 className="page-title">My account</h1>
          <p className="page-sub">Signed in as {account.displayName} ({account.username}), {account.role === 'owner' ? 'the owner' : 'an attendant'}.</p>
        </div>
      </div>
      <section className="card account-card" aria-labelledby="account-password-title">
        <h2 id="account-password-title">Change password</h2>
        <ChangePasswordForm />
      </section>
    </div>
  );
}

/** Pages an attendant may open (everything else is the owner's). */
export const ATTENDANT_PATHS: ReadonlySet<string> = new Set(['/pos', '/products', '/stock', '/sales', '/account']);

/** For pages that show both: true when the signed-in account may see this one. */
export function visibleTo(isOwner: boolean, path: string): boolean {
  return isOwner || ATTENDANT_PATHS.has(path);
}

