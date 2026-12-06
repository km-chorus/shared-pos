import { ArrowDown, ArrowUp, Pencil } from 'lucide-react';
import { useIsOwner } from '../../../auth/AuthProvider.js';
import type { MouseEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { formatGhc } from '../../../lib/format.js';
import type { ProductListItem, ProductSortKey, SortDirection } from '../utils/productQuery.js';
import { unitLabel } from '../../../inventory/stock.js';
import { agroSummary } from '../../../inventory/packaging.js';
import { LineThumb } from '../../../components/ui/LineThumb.js';

interface ProductTableProps {
  rows: ProductListItem[];
  loading: boolean;
  skeletonRows: number;
  sortKey: ProductSortKey;
  sortDirection: SortDirection;
  emptyReason: 'none' | 'no-match' | null;
  onSort: (key: ProductSortKey) => void;
  onClearFilters: () => void;
}

const COLUMNS: Array<{ key: string; label: string; sortKey?: ProductSortKey; className: string }> = [
  { key: 'name', label: 'Product', sortKey: 'name', className: 'col-name' },
  { key: 'sku', label: 'SKU', sortKey: 'sku', className: 'col-sku' },
  { key: 'price', label: 'Price', sortKey: 'sellingPrice', className: 'col-price is-end' },
  { key: 'stock', label: 'In stock', sortKey: 'available', className: 'col-stock is-end' },
  { key: 'actions', label: 'Edit', className: 'col-actions' },
];

/** Strength and pack size in one quiet line under the name, so the table stays narrow. */
function detailLine(item: ProductListItem): string {
  const { product } = item;
  // Agro-Chemicals products show their type and package instead: "Herbicide · 1 L bottle".
  const agro = agroSummary(product);
  if (agro) return agro;
  return [product.dosageStrength, product.packSize].filter(Boolean).join(' · ') || (product.genericName ?? '');
}

export function ProductTable(props: ProductTableProps) {
  const isOwner = useIsOwner();
  const navigate = useNavigate();
  const open = (event: MouseEvent<HTMLTableRowElement>, id: string) => {
    if ((event.target as HTMLElement).closest('a, button')) return;
    navigate(`/products/${id}`);
  };

  return (
    <table className="product-table" aria-busy={props.loading}>
      <caption className="visually-hidden">Products. Select a product to see its stock and batches.</caption>
      <colgroup>{COLUMNS.map((column) => <col key={column.key} className={column.className} />)}</colgroup>
      <thead>
        <tr>
          {COLUMNS.map((column) => {
            const active = column.sortKey === props.sortKey;
            return (
              <th
                key={column.key}
                scope="col"
                className={column.className}
                aria-sort={column.sortKey ? (active ? (props.sortDirection === 'asc' ? 'ascending' : 'descending') : 'none') : undefined}
              >
                {column.sortKey ? (
                  <button type="button" className={`sort-button${active ? ' is-active' : ''}`} onClick={() => props.onSort(column.sortKey!)}>
                    {column.label}
                    {active && (props.sortDirection === 'asc' ? <ArrowUp size={13} aria-hidden="true" /> : <ArrowDown size={13} aria-hidden="true" />)}
                  </button>
                ) : <span className="visually-hidden">{column.label}</span>}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {props.loading && Array.from({ length: props.skeletonRows }, (_, index) => (
          <tr key={index} className="skeleton-row" aria-hidden="true">
            {COLUMNS.map((column) => <td key={column.key} className={column.className}><span className="skeleton" style={column.key === 'name' ? { width: `${50 + ((index * 17) % 35)}%` } : undefined} /></td>)}
          </tr>
        ))}

        {!props.loading && props.emptyReason && (
          <tr>
            <td colSpan={COLUMNS.length} className="table-empty">
              {props.emptyReason === 'none' ? (
                <>
                  <p className="table-empty-title">No products yet</p>
                  {isOwner && <Link className="button button-primary" to="/products/new">Add product</Link>}
                </>
              ) : (
                <>
                  <p className="table-empty-title">No matching products</p>
                  <button className="button" type="button" onClick={props.onClearFilters}>Clear search</button>
                </>
              )}
            </td>
          </tr>
        )}

        {!props.loading && props.rows.map((item) => {
          const { product, stock } = item;
          const inactive = product.status === 'inactive';
          const tone = stock.outOfStock ? ' is-out' : stock.lowStock ? ' is-low' : '';
          return (
            <tr key={product.id} className={`product-row${inactive ? ' is-inactive' : ''}`} onClick={(event) => open(event, product.id)}>
              <td className="col-name">
                <div className="name-with-thumb">
                <LineThumb product={product} name={product.name} />
                <div className="name-stack">
                <div className="name-line">
                  <Link className="product-link" to={`/products/${product.id}`}>{product.name}</Link>
                  {inactive && <span className="tag">Inactive</span>}
                </div>
                {detailLine(item) && <span className="cell-sub">{detailLine(item)}</span>}
                </div>
                </div>
              </td>
              <td className="col-sku"><span className="num code-text">{product.sku}</span></td>
              <td className="col-price is-end num">{formatGhc(product.sellingPrice)}</td>
              <td className={`col-stock is-end${tone}`}>
                {stock.outOfStock
                  ? 'Out of stock'
                  : <><span className="num stock-qty">{stock.available}</span> <span className="stock-unit">{unitLabel(stock.available, product.unit)}</span></>}
              </td>
              <td className="col-actions">
                {isOwner && (
                  <Link className="icon-button row-edit" to={`/products/${product.id}/edit`} aria-label={`Edit ${product.name}`} title="Edit">
                    <Pencil size={15} strokeWidth={1.75} />
                  </Link>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
