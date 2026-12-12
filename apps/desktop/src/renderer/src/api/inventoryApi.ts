import type { AdjustResult, ApiFailure, BatchDto, InventoryOverview, MovementDto, PageMeta, ProductStockDto, ReceiveResult } from '@pos/shared-types';
import type { AdjustmentInput, ReceiptInput } from '../inventory/stock.js';
import { movementTypeFor } from '../inventory/stock.js';
import type { AdjustmentType, ProductBatch, StockMovement, StockReceipt } from '../inventory/types.js';
import type { ApiResult } from './productsApi.js';
import { notifySessionEnded } from './session.js';

/**
 * The renderer's inventory API: typed calls through window.pos.inventory, and the mapping between the API
 * and the screens' existing types (ProductBatch, StockMovement, StockReceipt). Stock figures always come
 * from the service; the screens only add them up for display.
 */

type Bridge = Window['pos']['inventory'];
const NO_BRIDGE: ApiFailure = { success: false, code: 'NO_BRIDGE', message: 'Stock can only be loaded inside the desktop app.' };

async function call<T>(run: (bridge: Bridge) => Promise<{ success: true; data: T } | ApiFailure>): Promise<ApiResult<T>> {
  const bridge = typeof window !== 'undefined' ? window.pos?.inventory : undefined;
  if (!bridge) return { ok: false, failure: NO_BRIDGE };
  const result = await run(bridge);
  if (result.success) return { ok: true, data: result.data };
  if (result.code === 'UNAUTHENTICATED') notifySessionEnded();
  return { ok: false, failure: result };
}

export type MovementParams = { search?: string; productId?: string; type?: string; adjustmentType?: string; from?: string; to?: string; sort?: 'occurredAt' | 'recordedAt'; direction?: 'asc' | 'desc'; page?: number; pageSize?: number };

export const inventoryApi = {
  overview: (params: Record<string, string | number | undefined>) => call<InventoryOverview>((bridge) => bridge.overview(params)),
  product: (productId: string) => call<ProductStockDto>((bridge) => bridge.product(productId)),
  movements: (params: MovementParams) => call<{ items: MovementDto[]; meta: PageMeta }>((bridge) => bridge.movements(params)),
  movement: (id: string) => call<MovementDto>((bridge) => bridge.movement(id)),
  batches: (params: { productId?: string; stock?: 'in-stock' | 'used-up'; page?: number; pageSize?: number }) => call<{ items: BatchDto[]; meta: PageMeta }>((bridge) => bridge.batches(params)),
  receive: (input: ReceiptInput) => call<ReceiveResult>((bridge) => bridge.receive(receiptBody(input))),
  adjust: (input: AdjustmentInput) => call<AdjustResult>((bridge) => bridge.adjust(adjustmentBody(input))),
};

/** Stock records and recent movements are loaded in bounded pages; above these, loading stops and says so. */
export const STOCK_RECORD_LIMIT = 20_000;
export const RECENT_MOVEMENT_LIMIT = 5_000;

/**
 * Stock records and the movement history. The history (suppliers, invoices, costs) is the owner's: an attendant's
 * screens load the stock records only.
 */
export async function loadStock(options: { includeMovements?: boolean } = {}): Promise<ApiResult<{ batches: ProductBatch[]; movements: StockMovement[]; receipts: StockReceipt[]; truncated: boolean }>> {
  const batches: ProductBatch[] = [];
  let truncated = false;
  // Every batch that still holds units, with no limit: the till and the stock screens count stock from these, so a
  // shop with years of deliveries must never lose sight of what is on its shelves.
  for (let page = 1; ; page += 1) {
    const result = await inventoryApi.batches({ stock: 'in-stock', page, pageSize: 500 });
    if (!result.ok) return result;
    batches.push(...result.data.items.map(batchFromDto));
    if (page >= result.data.meta.totalPages) break;
  }
  // Then used-up batches (history only), newest first, while there is room.
  for (let page = 1; batches.length < STOCK_RECORD_LIMIT; page += 1) {
    const result = await inventoryApi.batches({ stock: 'used-up', page, pageSize: 500 });
    if (!result.ok) return result;
    batches.push(...result.data.items.map(batchFromDto));
    if (page >= result.data.meta.totalPages) break;
    if (batches.length >= STOCK_RECORD_LIMIT) { truncated = true; break; }
  }
  const dtos: MovementDto[] = [];
  for (let page = 1; options.includeMovements !== false; page += 1) {
    const result = await inventoryApi.movements({ page, pageSize: 100, direction: 'desc' });
    if (!result.ok) return result;
    dtos.push(...result.data.items);
    if (page >= result.data.meta.totalPages) break;
    if (dtos.length >= RECENT_MOVEMENT_LIMIT) { truncated = true; break; }
  }
  // The screens expect the ledger oldest first.
  dtos.reverse();
  return { ok: true, data: { batches, movements: dtos.map(movementFromDto), receipts: receiptsFromMovements(dtos), truncated } };
}

export function batchFromDto(dto: BatchDto): ProductBatch {
  return {
    id: dto.id,
    productId: dto.productId,
    batchNumber: dto.batchNumber,
    quantity: dto.quantityRemaining,
    manufactureDate: dto.manufactureDate,
    expiryDate: dto.expiryDate,
    unitCost: Number(dto.unitCost),
    receivedAt: dto.receivedAt,
    receiptId: dto.receiptReference ?? '',
    status: dto.status,
    sellingPrice: dto.sellingPrice === null ? null : Number(dto.sellingPrice),
    supplierName: dto.supplierName,
    initialQuantity: dto.initialQuantity,
    version: dto.version,
  };
}

export function movementFromDto(dto: MovementDto): StockMovement {
  const adjustmentType = dto.adjustmentType as AdjustmentType | null;
  const type = dto.type === 'STOCK_RECEIVED' ? 'received'
    : dto.type === 'SALE' ? 'sold'
      : dto.type === 'REVERSAL' ? 'other'
        : adjustmentType ? movementTypeFor(adjustmentType) : 'adjustment';
  // Receipts show where the stock came from; adjustments show their reason.
  const notes = dto.type === 'STOCK_RECEIVED' ? [dto.supplierName, dto.invoiceReference, dto.reason].filter(Boolean).join(' · ') || null : dto.reason;
  return {
    id: dto.id,
    at: dto.occurredAt,
    productId: dto.product.id,
    batchId: dto.batch?.id ?? null,
    type,
    adjustmentType,
    quantityIn: dto.quantityIn,
    quantityOut: dto.quantityOut,
    previousStock: dto.previousStock,
    newStock: dto.newStock,
    reference: dto.reference,
    notes,
    actor: dto.actor?.displayName ?? 'Store owner',
  };
}

/** Receipts are the received movements grouped by their GRN reference; there is no separate receipt record. */
export function receiptsFromMovements(movements: MovementDto[]): StockReceipt[] {
  const receipts = new Map<string, StockReceipt>();
  for (const movement of movements) {
    if (movement.type !== 'STOCK_RECEIVED') continue;
    let receipt = receipts.get(movement.reference);
    if (!receipt) {
      receipt = {
        id: movement.reference,
        reference: movement.reference,
        receivedDate: movement.occurredAt.slice(0, 10),
        supplierName: movement.supplierName,
        purchaseReference: movement.invoiceReference,
        notes: movement.reason,
        recordedAt: movement.recordedAt,
        actor: movement.actor?.displayName ?? 'Store owner',
        lines: [],
      };
      receipts.set(movement.reference, receipt);
    }
    receipt.lines.push({ productId: movement.product.id, batchId: movement.batch?.id ?? '', quantity: movement.quantityIn, unitCost: movement.unitCost ? Number(movement.unitCost) : 0 });
  }
  return [...receipts.values()];
}

function receiptBody(input: ReceiptInput) {
  return {
    receivedDate: input.receivedDate,
    supplierName: input.supplierName,
    invoiceReference: input.purchaseReference,
    notes: input.notes,
    lines: input.lines.map((line) => ({
      productId: line.productId,
      quantity: line.quantity,
      // The form allows at most two decimals, so this is the exact amount typed.
      unitCost: line.unitCost.toFixed(2),
      batchNumber: line.batchNumber,
      manufactureDate: line.manufactureDate,
      expiryDate: line.expiryDate,
    })),
  };
}

function adjustmentBody(input: AdjustmentInput) {
  return {
    productId: input.productId,
    batchId: input.batchId,
    adjustmentType: input.type,
    direction: input.direction,
    quantity: input.quantity,
    reason: input.reason,
    date: input.date,
  };
}

/** API paths ("body.lines.0.batchNumber") as readable lines for the form's error area. */
export function describeFailure(failure: ApiFailure): string {
  const details = (failure.errors ?? []).map((error) => error.message);
  return details.length > 0 ? `${failure.message} ${[...new Set(details)].join(' ')}` : failure.message;
}
