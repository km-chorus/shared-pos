import { Prisma, type PrismaClient, type Product } from '@pos/database';
import type { ProductDto, ProductListResult } from '@pos/shared-types';
import { likePattern } from '../../database/sql.js';
import type { ProductInput, ProductListQuery } from './product.schemas.js';

/** Data access for products. Every value is sent as a bound parameter (Prisma's query builder or tagged SQL). */

const money = (value: Prisma.Decimal | null) => (value === null ? null : value.toFixed(2));

export function toProductDto(product: Product): ProductDto {
  return {
    id: product.id,
    name: product.name,
    sku: product.sku,
    barcode: product.barcode,
    brand: product.brand,
    manufacturer: product.manufacturer,
    description: product.description,
    costPrice: product.costPrice.toFixed(2),
    sellingPrice: product.sellingPrice.toFixed(2),
    wholesalePrice: money(product.wholesalePrice),
    minimumSellingPrice: money(product.minimumSellingPrice),
    taxSetting: product.taxSetting,
    unit: product.unit,
    reorderLevel: product.reorderLevel,
    minimumStockLevel: product.minimumStockLevel,
    trackBatches: product.trackBatches,
    trackExpiry: product.trackExpiry,
    status: product.status === 'ACTIVE' ? 'active' : 'inactive',
    packaging: product.packagingAmount !== null && product.packagingUnit !== null ? { amount: product.packagingAmount.toString(), unit: product.packagingUnit } : null,
    genericName: product.genericName,
    dosageForm: product.dosageForm,
    dosageStrength: product.dosageStrength,
    packSize: product.packSize,
    unitsPerPack: product.unitsPerPack,
    prescriptionClass: product.prescriptionClass,
    productType: product.productType,
    activeIngredient: product.activeIngredient,
    concentration: product.concentration,
    formulation: product.formulation,
    nutrientGrade: product.nutrientGrade,
    application: product.application,
    image: product.imageFileName && product.imageThumbFileName && product.imageUpdatedAt
      ? { fileName: product.imageFileName, thumbFileName: product.imageThumbFileName, mimeType: product.imageMimeType ?? 'image/jpeg', width: product.imageWidth ?? 0, height: product.imageHeight ?? 0, updatedAt: product.imageUpdatedAt.toISOString() }
      : null,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
  };
}

/**
 * The columns a validated input writes. Every column is set, so a field cleared in the form is cleared in
 * the database, and the other edition's columns are always null.
 */
export function toProductData(input: ProductInput): Omit<Prisma.ProductUncheckedCreateInput, 'id' | 'status' | 'createdAt' | 'updatedAt'> {
  const drug = 'prescriptionClass' in input ? input : null;
  const agro = 'productType' in input ? input : null;
  return {
    name: input.name,
    sku: input.sku,
    barcode: input.barcode,
    brand: input.brand,
    manufacturer: input.manufacturer,
    description: input.description,
    costPrice: input.costPrice,
    sellingPrice: input.sellingPrice,
    wholesalePrice: input.wholesalePrice,
    minimumSellingPrice: input.minimumSellingPrice,
    taxSetting: input.taxSetting,
    unit: input.unit,
    reorderLevel: input.reorderLevel,
    minimumStockLevel: input.minimumStockLevel,
    trackBatches: input.trackBatches,
    trackExpiry: input.trackExpiry,
    packagingAmount: agro?.packaging?.amount ?? null,
    packagingUnit: agro?.packaging?.unit ?? null,
    genericName: drug?.genericName ?? null,
    dosageForm: drug?.dosageForm ?? null,
    dosageStrength: drug?.dosageStrength ?? null,
    packSize: drug?.packSize ?? null,
    unitsPerPack: drug?.unitsPerPack ?? null,
    prescriptionClass: drug?.prescriptionClass ?? null,
    productType: agro?.productType ?? null,
    activeIngredient: agro?.activeIngredient ?? null,
    concentration: agro?.concentration ?? null,
    formulation: agro?.formulation ?? null,
    nutrientGrade: agro?.nutrientGrade ?? null,
    application: agro?.application ?? null,
  };
}

/**
 * A stored product as the input shape, so a partial update can be merged and re-validated as a whole.
 * Only the fields this edition's form edits are included; the other edition's columns are left out.
 */
export function toProductInputShape(product: Product, editable: ReadonlySet<string>): Record<string, unknown> {
  const dto = toProductDto(product) as unknown as Record<string, unknown>;
  return Object.fromEntries(Object.entries(dto).filter(([key]) => editable.has(key)));
}

/**
 * The filter for products whose name, SKU, barcode or generic name contains the search text, matched literally (a
 * typed % or _ is that character, not a wildcard) and without regard to case. Prisma's `contains` sends no ESCAPE
 * on SQLite, so text holding a wildcard character is searched with a query of its own.
 */
async function searchCondition(db: PrismaClient, term: string): Promise<Prisma.ProductWhereInput> {
  // Ordinary text: Prisma's `contains` (SQLite's LIKE ignores the case of A–Z). Only a search holding a wildcard
  // character needs the escaped query, and its matches are few, so the id list stays short.
  if (!/[\\%_]/.test(term)) return { OR: [{ name: { contains: term } }, { sku: { contains: term } }, { barcode: { contains: term } }, { genericName: { contains: term } }] };
  const pattern = likePattern(term);
  const rows = await db.$queryRaw<Array<{ id: string }>>`SELECT id FROM products
    WHERE name LIKE ${pattern} ESCAPE '\\' OR sku LIKE ${pattern} ESCAPE '\\' OR barcode LIKE ${pattern} ESCAPE '\\' OR genericName LIKE ${pattern} ESCAPE '\\'
    LIMIT 500`;
  return { id: { in: rows.map((row) => row.id) } };
}

async function listWhere(db: PrismaClient, query: ProductListQuery): Promise<Prisma.ProductWhereInput> {
  const and: Prisma.ProductWhereInput[] = [];
  if (query.status !== 'all') and.push({ status: query.status === 'active' ? 'ACTIVE' : 'INACTIVE' });
  if (query.productType) and.push({ productType: query.productType });
  if (query.classification) and.push({ prescriptionClass: query.classification });
  const term = query.search?.trim();
  if (term) {
    and.push(await searchCondition(db, term));
  }
  return and.length > 0 ? { AND: and } : {};
}

export async function listProducts(db: PrismaClient, query: ProductListQuery): Promise<ProductListResult> {
  const where = await listWhere(db, query);
  // A stable order: ties on the chosen field fall back to the name, then the id, so pages never overlap.
  const orderBy: Prisma.ProductOrderByWithRelationInput[] = [{ [query.sort]: query.direction }];
  if (query.sort !== 'name') orderBy.push({ name: 'asc' });
  orderBy.push({ id: 'asc' });

  const [total, rows, byStatus] = await db.$transaction([
    db.product.count({ where }),
    db.product.findMany({ where, orderBy, skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    db.product.groupBy({ by: ['status'], _count: { _all: true }, orderBy: { status: 'asc' } }),
  ]);
  const countOf = (status: 'ACTIVE' | 'INACTIVE') => {
    const group = byStatus.find((entry) => entry.status === status);
    const counted = group?._count;
    return typeof counted === 'object' && counted ? counted._all ?? 0 : 0;
  };
  const active = countOf('ACTIVE');
  const inactive = countOf('INACTIVE');
  return {
    items: rows.map(toProductDto),
    meta: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) },
    counts: { all: active + inactive, active, inactive },
  };
}

export function findProduct(db: PrismaClient, id: string): Promise<Product | null> {
  return db.product.findUnique({ where: { id } });
}

/** Another product already using this SKU or barcode, if any. */
export function findClash(db: PrismaClient, field: 'sku' | 'barcode', value: string, exceptId?: string): Promise<{ id: string } | null> {
  return db.product.findFirst({ where: { [field]: value, ...(exceptId ? { NOT: { id: exceptId } } : {}) }, select: { id: true } });
}

export function countNamedBatches(db: PrismaClient, productId: string): Promise<number> {
  return db.productBatch.count({ where: { productId, batchNumber: { not: null } } });
}

export async function searchSellable(db: PrismaClient, search: string, limit: number): Promise<Product[]> {
  return db.product.findMany({
    where: { AND: [{ status: 'ACTIVE' }, await searchCondition(db, search)] },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: limit,
  });
}
