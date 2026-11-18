import { navigationItems } from '../config/navigation.js';
import { EmptyState } from '../components/ui/EmptyState.js';
import { PageHeader } from '../components/ui/PageHeader.js';

interface PlaceholderPageProps {
  path: string;
}

export function PlaceholderPage({ path }: PlaceholderPageProps) {
  const page = navigationItems.find((item) => item.path === path);
  if (!page) return null;

  const Icon = page.icon;

  return (
    <>
      <PageHeader title={page.label} description={page.description} />
      <EmptyState
        title={page.emptyTitle}
        description={page.emptyDescription}
        icon={<Icon size={20} strokeWidth={1.8} />}
      />
    </>
  );
}