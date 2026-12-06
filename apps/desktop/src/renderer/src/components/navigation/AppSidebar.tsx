import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { navigationSections } from '../../config/navigation.js';
import { useIsOwner } from '../../auth/AuthProvider.js';
import { visibleTo } from '../../app/RoleRoutes.js';
import { edition } from '../../edition/edition.js';
import { BrandMark } from '../ui/BrandMark.js';
import { useConnectionStatus } from './connectionStatus.js';

interface AppSidebarProps {
  collapsed: boolean;
  onToggle: () => void;
}

export function AppSidebar({ collapsed, onToggle }: AppSidebarProps) {
  const isOwner = useIsOwner();
  const { connection: status, cloud } = useConnectionStatus(isOwner);
  // An attendant sees only the pages they may use.
  const sections = navigationSections.map((section) => ({ ...section, items: section.items.filter((item) => visibleTo(isOwner, item.path)) })).filter((section) => section.items.length > 0);
  return (
    <aside className="app-sidebar">
      <div className="sidebar-top">
        <NavLink className="brand-link" to={isOwner ? '/dashboard' : '/pos'} aria-label={`${edition.appName} ${edition.editionLabel}, go to ${isOwner ? 'dashboard' : 'the till'}`}>
          <BrandMark />
          {!collapsed && (
            <span className="brand-copy">
              <span className="brand-name">{edition.appName}</span>
              <span className="brand-edition">{edition.editionLabel} edition</span>
            </span>
          )}
        </NavLink>
        <button
          className="icon-button sidebar-toggle"
          type="button"
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
          onClick={onToggle}
        >
          {collapsed ? <PanelLeftOpen size={16} strokeWidth={1.75} /> : <PanelLeftClose size={16} strokeWidth={1.75} />}
        </button>
      </div>

      <nav className="sidebar-scroll" aria-label="Main navigation">
        {sections.map((section) => (
          <section className="nav-section" key={section.label} aria-label={section.label}>
            <div className="nav-section-label" aria-hidden="true">{collapsed ? '' : section.label}</div>
            {section.items.map(({ label, path, icon: Icon }) => (
              <NavLink
                className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
                key={path}
                to={path}
                title={collapsed ? label : undefined}
                aria-label={label}
              >
                <span className="nav-link-icon"><Icon size={16} strokeWidth={1.75} /></span>
                {!collapsed && <span className="nav-link-label">{label}</span>}
              </NavLink>
            ))}
          </section>
        ))}
      </nav>

      <div className="sidebar-bottom">
        <div className="sidebar-status" role="status" aria-live="polite" aria-label={`${status.title} ${status.detail}`} title={collapsed ? `${status.title}: ${status.detail}` : undefined}>
          <span className={`status-dot is-${status.tone}`} aria-hidden="true" />
          {!collapsed && (
            <span className="sidebar-status-copy">
              <strong>{status.title}</strong>
              {status.detail}
            </span>
          )}
        </div>
        {cloud && (
          <div className="sidebar-status" role="status" aria-live="polite" aria-label={`${cloud.title} ${cloud.detail}`} title={collapsed ? `${cloud.title}: ${cloud.detail}` : undefined}>
            <span className={`status-dot is-${cloud.tone}`} aria-hidden="true" />
            {!collapsed && (
              <span className="sidebar-status-copy">
                <strong>{cloud.title}</strong>
                {cloud.detail}
              </span>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
