import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { navigationSections } from '../../config/navigation.js';
import { edition } from '../../edition/edition.js';
import { BrandMark } from '../ui/BrandMark.js';

interface AppSidebarProps {
  collapsed: boolean;
  onToggle: () => void;
}

export function AppSidebar({ collapsed, onToggle }: AppSidebarProps) {
  return (
    <aside className="app-sidebar">
      <div className="sidebar-top">
        <NavLink className="brand-link" to="/dashboard" aria-label={`${edition.appName} ${edition.editionLabel}, go to dashboard`}>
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
        {navigationSections.map((section) => (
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
        <div className="sidebar-status" title={collapsed ? 'Working offline on this computer' : undefined}>
          <span className="status-dot" aria-hidden="true" />
          {!collapsed && (
            <span className="sidebar-status-copy">
              <strong>Working offline</strong>
              Data stays on this computer
            </span>
          )}
        </div>
      </div>
    </aside>
  );
}
