import { Search } from 'lucide-react';
import type { ProductQuery } from '../utils/productQuery.js';
import { edition } from '../../../edition/edition.js';
import { AGRO_PRODUCT_TYPES, PRESCRIPTION_CLASSES } from '../../../inventory/types.js';

/**
 * The second filter: product type in the Agro-Chemicals edition, classification in the Drug Store, none in
 * the Supermarket edition (its category filter comes with categories).
 */
export const TYPE_FILTER = edition.features.agroFields
  ? { label: 'Product type', all: 'All types', options: AGRO_PRODUCT_TYPES.map((type) => ({ value: type, label: type })) }
  : edition.features.medicineFields
    ? { label: 'Classification', all: 'All classifications', options: Object.entries(PRESCRIPTION_CLASSES).filter(([value]) => value !== 'not-applicable').map(([value, label]) => ({ value, label })) }
    : null;

export type ProductTab = 'all' | 'reorder' | 'expiring' | 'inactive';

export function tabOf(query: ProductQuery): ProductTab {
  if (query.status === 'inactive') return 'inactive';
  if (query.view === 'reorder') return 'reorder';
  if (query.view === 'expiring') return 'expiring';
  return 'all';
}

export function queryForTab(tab: ProductTab): Partial<ProductQuery> {
  switch (tab) {
    case 'all': return { view: 'all', status: 'all', page: 1 };
    case 'reorder': return { view: 'reorder', status: 'all', page: 1 };
    case 'expiring': return { view: 'expiring', status: 'all', page: 1 };
    case 'inactive': return { view: 'all', status: 'inactive', page: 1 };
  }
}

interface ProductFiltersProps {
  query: ProductQuery;
  counts: Record<ProductTab, number>;
  onChange: (patch: Partial<ProductQuery>) => void;
}

const TABS: Array<{ id: ProductTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'reorder', label: 'Low stock' },
  { id: 'expiring', label: 'Expiring' },
  { id: 'inactive', label: 'Inactive' },
];

/** One row: quick views on the left, search on the right. */
export function ProductFilters({ query, counts, onChange }: ProductFiltersProps) {
  const active = tabOf(query);
  return (
    <div className="list-bar">
      <div className="tabs" role="group" aria-label="Show">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`tab${active === tab.id ? ' is-active' : ''}`}
            aria-pressed={active === tab.id}
            onClick={() => onChange(queryForTab(tab.id))}
          >
            {tab.label}
            <span className={`tab-count num${tab.id === 'reorder' && counts.reorder > 0 ? ' is-alert' : ''}`}>{counts[tab.id]}</span>
          </button>
        ))}
      </div>

      {TYPE_FILTER && (
      <label className="filter-type">
        <span className="visually-hidden">{TYPE_FILTER.label}</span>
        <select className="input select" value={query.type} onChange={(event) => onChange({ type: event.target.value, page: 1 })}>
          <option value="">{TYPE_FILTER.all}</option>
          {TYPE_FILTER.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>
      )}

      <label className="filter-search">
        <Search size={15} aria-hidden="true" />
        <span className="visually-hidden">Search products</span>
        <input
          type="search"
          value={query.search}
          onChange={(event) => onChange({ search: event.target.value, page: 1 })}
          placeholder="Search name, SKU or barcode"
          autoComplete="off"
        />
      </label>
    </div>
  );
}
