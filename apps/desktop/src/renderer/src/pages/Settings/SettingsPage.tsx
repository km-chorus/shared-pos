import { useCallback, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Building2, DatabaseBackup, Info, Package, ReceiptText, ShieldCheck, ShoppingCart, Users } from 'lucide-react';
import { Link, Navigate, useBlocker, useParams } from 'react-router-dom';
import { ConfirmationDialog } from '../../components/ui/ConfirmationDialog.js';
import { AboutSection } from './sections/AboutSection.js';
import { BackupSection } from './sections/BackupSection.js';
import { BusinessSection } from './sections/BusinessSection.js';
import { InventorySection } from './sections/InventorySection.js';
import { ReceiptSection } from './sections/ReceiptSection.js';
import { SalesSection } from './sections/SalesSection.js';
import { SecuritySection } from './sections/SecuritySection.js';
import { StaffSection } from './sections/StaffSection.js';
import '../Stock/stock.css';
import '../../components/receipt/receipt.css';
import './settings.css';
import { edition } from '../../edition/edition.js';

export const SETTINGS_SECTIONS: Array<{ id: string; label: string; icon: LucideIcon; note: string }> = [
  { id: 'business', label: 'Business information', icon: Building2, note: 'Name, contact, logo, formats' },
  { id: 'receipt', label: 'Receipt settings', icon: ReceiptText, note: 'What receipts show' },
  { id: 'sales', label: 'Sales preferences', icon: ShoppingCart, note: 'Point of sale behaviour' },
  { id: 'inventory', label: 'Inventory preferences', icon: Package, note: 'Warnings and new-product defaults' },
  { id: 'security', label: 'Security', icon: ShieldCheck, note: 'Password and sign-out' },
  { id: 'staff', label: 'Staff accounts', icon: Users, note: 'Attendants and their sign-in' },
  { id: 'backup', label: 'Backup & Restore', icon: DatabaseBackup, note: 'Not built yet' },
  { id: 'about', label: 'Application information', icon: Info, note: 'Version and environment' },
];

/** Settings, one section at a time. Leaving a section with unsaved changes asks first. */
export function SettingsPage() {
  const { sectionId } = useParams();
  const [dirty, setDirty] = useState(false);
  const onDirtyChange = useCallback((value: boolean) => setDirty(value), []);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  const section = SETTINGS_SECTIONS.find((item) => item.id === sectionId);

  if (!section) return <Navigate to="/settings/business" replace />;

  return (
    <div className="stock-page settings-page">
      <header className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="page-sub">Set up the shop and how {edition.appName} works. Each section is saved on its own.</p>
        </div>
      </header>

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {SETTINGS_SECTIONS.map((item) => {
            const Icon = item.icon;
            const active = item.id === section.id;
            return (
              <Link key={item.id} to={`/settings/${item.id}`} className={`settings-nav-item${active ? ' is-active' : ''}`} aria-current={active ? 'page' : undefined}>
                <Icon size={17} strokeWidth={1.75} aria-hidden="true" />
                <span>
                  <span className="settings-nav-label">{item.label}</span>
                  <span className="settings-nav-note">{item.note}</span>
                </span>
              </Link>
            );
          })}
        </nav>

        <div className="settings-body" key={section.id}>
          {section.id === 'business' && <BusinessSection onDirtyChange={onDirtyChange} />}
          {section.id === 'receipt' && <ReceiptSection onDirtyChange={onDirtyChange} />}
          {section.id === 'sales' && <SalesSection onDirtyChange={onDirtyChange} />}
          {section.id === 'inventory' && <InventorySection onDirtyChange={onDirtyChange} />}
          {section.id === 'security' && <SecuritySection />}
          {section.id === 'staff' && <StaffSection />}
          {section.id === 'backup' && <BackupSection onDirtyChange={onDirtyChange} />}
          {section.id === 'about' && <AboutSection />}
        </div>
      </div>

      <ConfirmationDialog
        open={blocker.state === 'blocked'}
        title="Leave without saving?"
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        tone="danger"
        onConfirm={() => blocker.proceed?.()}
        onCancel={() => blocker.reset?.()}
      >
        <p>The changes in {section.label} have not been saved. Your saved settings stay as they are.</p>
      </ConfirmationDialog>
    </div>
  );
}
