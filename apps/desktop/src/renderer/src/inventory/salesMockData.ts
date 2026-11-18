/**
 * Demonstration sales that seed the shared sales list, so the dashboard has history before any
 * real sale is made. They use the shared catalogue's products, prices and costs.
 * They predate stock tracking: they have no batch allocations and did not deduct stock.
 * Sales completed at the point of sale are added after them and do deduct stock.
 */
import { packagingLabel } from './packaging.js';
import type { PaymentMethod, Product, SaleRecord } from './types.js';

const saleDayOffsets = [0, 0, 1, 1, 2, 3, 4, 5, 6, 7, 9, 10, 12, 14, 16, 19, 21, 24, 27, 29, 31, 34, 37, 40, 44, 48, 53, 58];
/** What each demonstration sale contains: [productId, quantity] pairs, cycled through in order. */
export type SaleLinePattern = ReadonlyArray<readonly [string, number]>;

/** Paracetamol, Amoxicillin, ORS, Vitamin C, Cough syrup, Cetirizine, Multivitamin and Antacid, by shared product ID. */
export const DRUG_STORE_SALE_PATTERNS: SaleLinePattern[] = [
  [['prd-001', 2], ['prd-019', 1]],
  [['prd-004', 1]],
  [['prd-008', 1], ['prd-015', 2]],
  [['prd-012', 1], ['prd-019', 2]],
  [['prd-001', 3], ['prd-009', 1]],
  [['prd-015', 2], ['prd-017', 1]],
  [['prd-019', 3], ['prd-008', 1]],
];

/**
 * Demonstration sales alternate Cash and Mobile Money, the only methods the store accepts.
 * (Before the payment scope change this generator also produced Card sales. They were generated
 * examples, not store records, so the generator was changed; no recorded sale was converted.)
 */
const paymentMethods: PaymentMethod[] = ['Cash', 'Mobile Money'];
const cashiers = ['Ama Mensah', 'Kojo Asare', 'Esi Owusu'];

function dateAtOffset(now: Date, daysAgo: number, hour: number, minute: number): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hour, minute, 0, 0).toISOString();
}

export function createSampleSales(products: Product[], now = new Date(), saleLinePatterns: SaleLinePattern[] = DRUG_STORE_SALE_PATTERNS): SaleRecord[] {
  const catalogue = new Map(products.map((product) => [product.id, product]));
  return saleDayOffsets.map((daysAgo, index): SaleRecord => {
    const pattern = saleLinePatterns[index % saleLinePatterns.length]!;
    const lines = pattern.map(([productId, quantity]) => {
      const product = catalogue.get(productId)!;
      return {
        productId,
        productName: product.name,
        sku: product.sku,
        packaging: packagingLabel(product),
        quantity,
        unitPrice: product.sellingPrice,
        unitCost: product.purchaseCost,
        lineTotal: Math.round(quantity * product.sellingPrice * 100) / 100,
        allocations: [],
      };
    });
    const total = Math.round(lines.reduce((sum, line) => sum + line.lineTotal, 0) * 100) / 100;
    return {
      id: `sale-${String(index + 1).padStart(3, '0')}`,
      receiptNumber: `DS-${String(26000 + index).padStart(6, '0')}`,
      soldAt: dateAtOffset(now, daysAgo, 8 + ((index * 2) % 10), (index * 13) % 60),
      lines,
      subtotal: total,
      discount: 0,
      totalAmount: total,
      paymentMethod: paymentMethods[index % paymentMethods.length]!,
      amountReceived: total,
      changeGiven: 0,
      paymentReference: null,
      paymentNote: null,
      cashier: cashiers[index % cashiers.length]!,
      status: 'Completed',
    };
  });
}
