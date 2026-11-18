import { unitLabel } from './stock.js';
import { FERTILIZER_FORMS, PESTICIDE_FORMULATIONS, type Formulation, type PackagingSize, type PackagingUnit, type Product } from './types.js';

/**
 * Package sizes for the Agro-Chemicals edition. A product's packaging says what one package holds
 * (1 L, 50 kg); its stock and every sale count whole packages (bottles, bags). The two are never mixed,
 * and there is no conversion between sizes: a 1 L and a 5 L bottle of the same herbicide are two products.
 */

export const PACKAGING_PRESETS: PackagingSize[] = [
  { amount: 100, unit: 'ml' },
  { amount: 250, unit: 'ml' },
  { amount: 500, unit: 'ml' },
  { amount: 1, unit: 'L' },
  { amount: 5, unit: 'L' },
  { amount: 10, unit: 'L' },
  { amount: 20, unit: 'L' },
  { amount: 25, unit: 'kg' },
  { amount: 50, unit: 'kg' },
];

const amountText = (amount: number) => (Number.isInteger(amount) ? String(amount) : String(Math.round(amount * 1000) / 1000));

/** Short form for labels and receipts: 1 L, 500 ml, 25 kg. */
export function formatPackaging(size: PackagingSize): string {
  return `${amountText(size.amount)} ${size.unit}`;
}

const LONG_UNITS: Record<PackagingUnit, [string, string]> = { ml: ['ml', 'ml'], L: ['litre', 'litres'], g: ['g', 'g'], kg: ['kg', 'kg'] };

/** Spelled out where there is room: 1 litre, 5 litres, 500 ml. */
export function formatPackagingLong(size: PackagingSize): string {
  const [one, many] = LONG_UNITS[size.unit];
  return `${amountText(size.amount)} ${size.amount === 1 ? one : many}`;
}

/** A stable key for the preset list: "1 L". */
export const packagingKey = (size: PackagingSize) => formatPackaging(size);

/** The product's package size, or null when it has none (every Drug Store product). */
export function packagingLabel(product: Pick<Product, 'agro'> | undefined): string | null {
  return product?.agro?.packaging ? formatPackaging(product.agro.packaging) : null;
}

/** One package in words, for example "1 L bottle" or "50 kg bag". */
export function packageDescription(product: Pick<Product, 'agro' | 'unit'>): string | null {
  const size = packagingLabel(product);
  return size ? `${size} ${unitLabel(1, product.unit)}` : null;
}

/** A product name with its package size, to tell sizes of one product apart: "Weedkill 480 SL Herbicide · 1 L". */
export function nameWithPackaging(product: Pick<Product, 'name' | 'agro'>): string {
  const size = packagingLabel(product);
  return size ? `${product.name} · ${size}` : product.name;
}

/** The quiet line under an Agro product's name: "Herbicide · 1 L bottle". Null for Drug Store products. */
export function agroSummary(product: Pick<Product, 'agro' | 'unit'>): string | null {
  if (!product.agro) return null;
  return [product.agro.productType === 'Other' ? 'Other input' : product.agro.productType, packageDescription(product)].filter(Boolean).join(' · ');
}

/** A sold line's name with the package size recorded at the time of sale: "Weedkill 480 SL Herbicide · 1 L". */
export function soldItemName(line: { productName: string; packaging: string | null }): string {
  return line.packaging ? `${line.productName} · ${line.packaging}` : line.productName;
}

/** "SL · Soluble liquid", or the fertilizer form name. */
export function formulationLabel(formulation: Formulation): string {
  return (PESTICIDE_FORMULATIONS as Record<string, string>)[formulation] ?? (FERTILIZER_FORMS as Record<string, string>)[formulation] ?? formulation;
}
