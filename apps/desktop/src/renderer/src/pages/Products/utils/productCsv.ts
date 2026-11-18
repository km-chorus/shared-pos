import { PRESCRIPTION_CLASSES } from '../../../inventory/types.js';
import type { ProductListItem } from './productQuery.js';
import { escapeCsvValue } from '../../../lib/csv.js';

// Re-exported so existing imports keep working; the helpers now live in lib/csv.
export { downloadCsv, escapeCsvValue } from '../../../lib/csv.js';

const HEADERS = [
  'Product name', 'SKU', 'Barcode', 'Generic name', 'Brand or manufacturer',
  'Dosage strength', 'Dosage form', 'Pack size', 'Classification',
  'Purchase cost (GHS)', 'Selling price (GHS)', 'Available stock', 'Unit', 'Reorder level', 'Status',
];

export function productsToCsv(items: ProductListItem[]): string {
  const lines = items.map(({ product, stock }) => [
    product.name, product.sku, product.barcode, product.genericName, product.manufacturer,
    product.dosageStrength, product.dosageForm, product.packSize, PRESCRIPTION_CLASSES[product.prescriptionClass],
    product.purchaseCost.toFixed(2), product.sellingPrice.toFixed(2), stock.available, product.unit, product.reorderLevel,
    product.status === 'active' ? 'Active' : 'Inactive',
  ].map(escapeCsvValue).join(','));
  return [HEADERS.map(escapeCsvValue).join(','), ...lines].join('\r\n');
}
