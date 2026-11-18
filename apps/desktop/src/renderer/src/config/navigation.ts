import type { LucideIcon } from 'lucide-react';
import { edition as currentEdition, type EditionProfile } from '../edition/edition.js';
import {
  Boxes,
  ChartNoAxesCombined,
  LayoutDashboard,
  Pill,
  ReceiptText,
  Settings2,
  ShoppingCart,
  Warehouse,
} from 'lucide-react';

export interface NavigationItem {
  label: string;
  path: string;
  icon: LucideIcon;
  description: string;
  emptyTitle: string;
  emptyDescription: string;
}

export interface NavigationSection {
  label: string;
  items: NavigationItem[];
}

/**
 * Each edition's modules, in order. Categories, users, suppliers and expenses are out of scope for the
 * initial release, and so are purchases; their routes do not exist, so their old URLs show the not-found page.
 * Both editions receive stock in Stock management.
 */
export function navigationSectionsFor(profile: EditionProfile): NavigationSection[] {
  const sections: NavigationSection[] = [
  {
    label: 'Overview',
    items: [
      {
        label: 'Dashboard',
        path: '/dashboard',
        icon: LayoutDashboard,
        description: 'A clear view of your store activity.',
        emptyTitle: 'Your overview will appear here',
        emptyDescription: 'Business summaries will be available when the dashboard module is introduced.',
      },
    ],
  },
  {
    label: 'Inventory',
    items: [
      {
        label: 'Products',
        path: '/products',
        icon: Pill,
        description: profile.copy.productsDescription,
        emptyTitle: 'No product records yet',
        emptyDescription: 'Product registration will be available in a later module.',
      },
      {
        label: 'Stock management',
        path: '/stock',
        icon: Warehouse,
        description: 'Review stock records and movement history.',
        emptyTitle: 'Stock tools are not set up yet',
        emptyDescription: 'Stock tracking will be available after the inventory module is implemented.',
      },
      {
        label: 'Batch and expiry',
        path: '/batches',
        icon: Boxes,
        description: 'Keep batch and expiry information in view.',
        emptyTitle: 'No batch information yet',
        emptyDescription: 'Batch tracking and expiry monitoring will be available in a later module.',
      },
    ],
  },
  {
    label: 'Sales',
    items: [
      {
        label: 'Point of sale',
        path: '/pos',
        icon: ShoppingCart,
        description: 'A focused workspace for processing store sales.',
        emptyTitle: 'Point of sale is not set up yet',
        emptyDescription: 'Checkout and payment tools will be introduced in a later module.',
      },
      {
        label: 'Sales history',
        path: '/sales',
        icon: ReceiptText,
        description: 'Review completed sales and receipt records.',
        emptyTitle: 'No sales to show',
        emptyDescription: 'Sales history will appear here once the sales module is implemented.',
      },
    ],
  },
  {
    label: 'Store',
    items: [
      {
        label: 'Reports',
        path: '/reports',
        icon: ChartNoAxesCombined,
        description: 'Review store activity and business reports.',
        emptyTitle: 'Reports are not available yet',
        emptyDescription: 'Reports will be introduced after the underlying business records are available.',
      },
      {
        label: 'Settings',
        path: '/settings',
        icon: Settings2,
        description: 'Store details, owner account and application preferences.',
        emptyTitle: 'Settings are not available yet',
        emptyDescription: 'Application settings will be introduced in a later module.',
      },
    ],
  },
];
  return sections;
}

export const navigationSections: NavigationSection[] = navigationSectionsFor(currentEdition);

export const navigationItems = navigationSections.flatMap((section) => section.items);

/** True when the path is the item's page or one of its sub-pages, such as /products/new. */
function belongsTo(item: NavigationItem, pathname: string): boolean {
  return pathname === item.path || pathname.startsWith(`${item.path}/`);
}

export function getNavigationItem(pathname: string): NavigationItem | undefined {
  return navigationItems.find((item) => belongsTo(item, pathname));
}

export function getNavigationSection(pathname: string): NavigationSection | undefined {
  return navigationSections.find((section) => section.items.some((item) => belongsTo(item, pathname)));
}
