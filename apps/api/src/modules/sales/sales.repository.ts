import { Prisma, type PrismaClient } from '@pos/database';
import type { SaleDto, SaleListResult } from '@pos/shared-types';
import type { SaleListQuery } from './sales.schemas.js';

type Db = PrismaClient | Prisma.TransactionClient;

export const saleInclude = {
  items: { include: { allocations: { include: { batch: { select: { receivedAt: true } } } } }, orderBy: [{ productName: 'asc' }, { unitPrice: 'asc' }, { id: 'asc' }] },
  payments: { orderBy: { createdAt: 'asc' } },
  cashier: { select: { id: true, displayName: true } },
} satisfies Prisma.SaleInclude;

type SaleRow = Prisma.SaleGetPayload<{ include: typeof saleInclude }>;

const isoDay = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);

export function toSaleDto(row: SaleRow): SaleDto {
  const payment = row.payments[0];
  return {
    id: row.id,
    receiptNumber: row.receiptNumber,
    status: row.status.toLowerCase() as SaleDto['status'],
    soldAt: row.soldAt.toISOString(),
    subtotal: row.subtotal.toFixed(2),
    discountTotal: row.discountTotal.toFixed(2),
    totalAmount: row.totalAmount.toFixed(2),
    amountReceived: row.amountReceived.toFixed(2),
    changeGiven: row.changeGiven.toFixed(2),
    payment: payment ? { method: payment.method === 'CASH' ? 'cash' : 'momo', amount: payment.amount.toFixed(2), reference: payment.reference, status: payment.status === 'CONFIRMED' ? 'confirmed' : 'reversed' } : null,
    cashier: row.cashier,
    items: row.items.map((item) => ({
      id: item.id,
      productId: item.productId,
      productName: item.productName,
      sku: item.sku,
      packaging: item.packaging,
      quantity: item.quantity,
      unitPrice: item.unitPrice.toFixed(2),
      unitCost: item.unitCost.toFixed(2),
      lineTotal: item.lineTotal.toFixed(2),
      // In the order the units left the shelf (FEFO): earliest expiry, undated last, then the oldest delivery.
      allocations: [...item.allocations].sort((left, right) => (isoDay(left.expiryDate) ?? '9999-12-31').localeCompare(isoDay(right.expiryDate) ?? '9999-12-31')
        || left.batch.receivedAt.getTime() - right.batch.receivedAt.getTime() || left.id.localeCompare(right.id)).map((allocation) => ({
        batchId: allocation.batchId, batchNumber: allocation.batchNumber, expiryDate: isoDay(allocation.expiryDate), quantity: allocation.quantity, unitCost: allocation.unitCost.toFixed(2),
      })),
    })),
  };
}

export function saleWhere(query: SaleListQuery, range: { gte?: Date; lt?: Date }, cashierId?: string): Prisma.SaleWhereInput {
  const and: Prisma.SaleWhereInput[] = [];
  // An attendant's list: their own sales only.
  if (cashierId) and.push({ cashierId });
  if (range.gte || range.lt) and.push({ soldAt: { ...(range.gte ? { gte: range.gte } : {}), ...(range.lt ? { lt: range.lt } : {}) } });
  if (query.status) and.push({ status: query.status.toUpperCase() as 'COMPLETED' });
  if (query.method) and.push({ payments: { some: { method: query.method === 'cash' ? 'CASH' : 'MOMO' } } });
  const term = query.search?.trim();
  if (term) {
    // SQLite: Prisma's contains sends the text as it is, so it must not be escaped the MySQL way (a typed % or _
    // then acts as a wildcard, which only ever finds more).
    const contains = term;
    and.push({ OR: [{ receiptNumber: { contains } }, { items: { some: { productName: { contains } } } }, { items: { some: { sku: { contains } } } }] });
  }
  return and.length > 0 ? { AND: and } : {};
}

export async function listSales(db: Db, query: SaleListQuery, range: { gte?: Date; lt?: Date }, cashierId?: string): Promise<SaleListResult> {
  const where = saleWhere(query, range, cashierId);
  const [total, rows, completed] = await Promise.all([
    db.sale.count({ where }),
    db.sale.findMany({ where, include: saleInclude, orderBy: [{ soldAt: query.direction }, { receiptNumber: query.direction }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    db.sale.aggregate({ where: { AND: [where, { status: 'COMPLETED' }] }, _count: true, _sum: { totalAmount: true } }),
  ]);
  return {
    items: rows.map(toSaleDto),
    meta: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) },
    totals: { sales: completed._count, amount: (completed._sum.totalAmount ?? new Prisma.Decimal(0)).toFixed(2) },
  };
}
