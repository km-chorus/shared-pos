import type { BatchDto, CompleteSaleResult, InventoryOverview, ProductDto, ProductStockDto, SaleDto, StockLevelDto } from '@pos/shared-types';

/**
 * What an attendant may not see: what things cost the shop (cost prices, batch costs, stock value at cost, the
 * cost of each sale line) and the stock movement history (suppliers, invoices, costs). Selling prices, stock
 * quantities and their own sales stay visible. Applied to every answer an attendant gets; the owner gets
 * everything as it is.
 */
export const forAttendant = {
  product: (product: ProductDto): ProductDto => ({ ...product, costPrice: null }),
  batch: (batch: BatchDto): BatchDto => ({ ...batch, unitCost: null }),
  stockLevel: (level: StockLevelDto): StockLevelDto => ({ ...level, value: null }),
  overview: (overview: InventoryOverview): InventoryOverview => ({ ...overview, items: overview.items.map(forAttendant.stockLevel), summary: { ...overview.summary, value: null } }),
  productStock: (stock: ProductStockDto): ProductStockDto => ({ ...stock, stock: forAttendant.stockLevel(stock.stock), batches: stock.batches.map(forAttendant.batch), recentMovements: [] }),
  sale: (sale: SaleDto): SaleDto => ({
    ...sale,
    items: sale.items.map((item) => ({ ...item, unitCost: null, allocations: item.allocations.map((allocation) => ({ ...allocation, unitCost: null })) })),
  }),
  completed: (result: CompleteSaleResult): CompleteSaleResult => ({ ...result, sale: forAttendant.sale(result.sale), batches: result.batches.map(forAttendant.batch), movements: [] }),
};
