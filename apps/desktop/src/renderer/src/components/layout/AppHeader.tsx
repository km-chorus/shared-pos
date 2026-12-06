import { Bell, ChevronDown, KeyRound, LogOut } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth, useOwner } from '../../auth/AuthProvider.js';
import { initialsOf } from '../../auth/authForm.js';
import { DropdownMenu } from '../ui/DropdownMenu.js';
import { SearchInput } from '../ui/SearchInput.js';

interface AppHeaderProps {
  sectionLabel?: string | undefined;
  pageTitle: string;
}

export function AppHeader({ sectionLabel, pageTitle }: AppHeaderProps) {
  const owner = useOwner();
  const { signOut } = useAuth();
  return (
    <header className="app-topbar">
      <div className="topbar-trail">
        {sectionLabel && <><span>{sectionLabel}</span><span aria-hidden="true">/</span></>}
        <strong>{pageTitle}</strong>
      </div>

      <SearchInput placeholder="Search products, batches and receipts" aria-label="Search (available in a later module)" title="Search will be available in a later module" readOnly />

      <div className="topbar-tools">
        <DropdownMenu
          label="Notifications"
          trigger={<span className="icon-button notification-button"><Bell size={16} strokeWidth={1.75} /><span className="notification-count" /></span>}
        >
          <strong>Notifications</strong>
          <p>Stock and backup alerts will appear here in a later module.</p>
        </DropdownMenu>
        <DropdownMenu
          label={`Account menu for ${owner.displayName}`}
          trigger={
            <span className="profile-trigger">
              <span className="profile-avatar" aria-hidden="true">{initialsOf(owner.displayName)}</span>
              <span className="profile-copy"><span className="profile-name">{owner.displayName}</span><span className="profile-role">{owner.role === 'owner' ? 'Owner' : 'Attendant'}</span></span>
              <ChevronDown className="profile-chevron" size={14} />
            </span>
          }
        >
          <span className="account-menu-name">{owner.displayName}</span>
          <span className="account-menu-meta">Signed in as {owner.username}</span>
          <Link className="button account-menu-signout" to="/account">
            <KeyRound size={16} strokeWidth={1.75} aria-hidden="true" />
            My account
          </Link>
          <button className="button account-menu-signout" type="button" onClick={() => void signOut()}>
            <LogOut size={16} strokeWidth={1.75} aria-hidden="true" />
            Sign out
          </button>
        </DropdownMenu>
      </div>
    </header>
  );
}
