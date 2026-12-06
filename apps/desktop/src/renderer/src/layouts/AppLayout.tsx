import { useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { AppHeader } from '../components/layout/AppHeader.js';
import { AppSidebar } from '../components/navigation/AppSidebar.js';
import { getNavigationItem, getNavigationSection } from '../config/navigation.js';

/**
 * Framed-sheet shell: the sidebar and the top bar share one tinted frame;
 * the current page sits on a white sheet that scrolls on its own.
 */
export function AppLayout() {
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const currentPage = getNavigationItem(location.pathname);
  const currentSection = getNavigationSection(location.pathname);

  return (
    <div className={`app-frame${collapsed ? ' is-collapsed' : ''}`}>
      <AppSidebar collapsed={collapsed} onToggle={() => setCollapsed((value) => !value)} />
      <div className="workspace">
        <AppHeader sectionLabel={currentSection?.label} pageTitle={currentPage?.label ?? (location.pathname === '/account' ? 'My account' : 'Not found')} />
        <main className="sheet">
          <div className="page-container"><Outlet /></div>
        </main>
      </div>
    </div>
  );
}
