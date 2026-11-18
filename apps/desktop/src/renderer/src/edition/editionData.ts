import type { BusinessEdition } from '@pos/shared-types';
import { AGRO_SALE_PATTERNS, createAgroMockData } from '../inventory/agroMockData.js';
import { createProductMockData, type ProductMockData } from '../inventory/mockData.js';
import { createSampleSales } from '../inventory/salesMockData.js';
import type { SaleRecord } from '../inventory/types.js';

export interface EditionData extends ProductMockData {
  sales: SaleRecord[];
}

/**
 * The demonstration records an edition starts with. Each edition has its own catalogue, ledger and sales;
 * nothing is shared between them, just as each installation has its own database.
 */
export function createEditionData(edition: BusinessEdition, now: Date): EditionData {
  if (edition === 'agro-chemicals') {
    const data = createAgroMockData(now);
    return { ...data, sales: createSampleSales(data.products, now, AGRO_SALE_PATTERNS) };
  }
  const data = createProductMockData(now);
  return { ...data, sales: createSampleSales(data.products, now) };
}
