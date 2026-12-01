import type { Logger } from 'pino';
import type { ApiFieldError, BusinessEdition, ProductDto, ProductListResult } from '@pos/shared-types';
import type { PrismaClient } from '@pos/database';
import { AppError, validationError } from '../../http/errors.js';
import { recordAudit } from '../audit/audit.js';
import * as repository from './product.repository.js';
import { editableProductFields, productInputSchema, type ProductImageBody, type ProductInput, type ProductListQuery } from './product.schemas.js';

/**
 * Product rules. The edition comes from this installation's configuration, never from a request, so a
 * Drug Store API can only ever write Drug Store products into its own database (the edition guard in the
 * database gateway refuses the other edition's database outright).
 *
 * Products are never deleted: deactivating keeps every batch, movement and sale that refers to them.
 * Product changes never touch stock: batches and movements belong to Stock receiving and adjustments.
 */

const DUPLICATE_MESSAGES = {
  sku: 'This SKU is already used by another product.',
  barcode: 'This barcode is already used by another product.',
} as const;

export const productNotFound = () => new AppError(404, 'PRODUCT_NOT_FOUND', 'This product was not found.');

function duplicate(field: 'sku' | 'barcode'): AppError {
  return new AppError(409, field === 'sku' ? 'DUPLICATE_SKU' : 'DUPLICATE_BARCODE', DUPLICATE_MESSAGES[field], [{ path: `body.${field}`, message: DUPLICATE_MESSAGES[field] }]);
}

/** A unique-constraint race (two saves at once) becomes the same friendly 409 as the pre-check. */
function uniqueViolation(error: unknown): AppError | null {
  if ((error as { code?: unknown } | null)?.code !== 'P2002') return null;
  const target = String((error as { meta?: { target?: unknown } }).meta?.target ?? '');
  if (target.includes('barcode')) return duplicate('barcode');
  if (target.includes('sku')) return duplicate('sku');
  return new AppError(409, 'CONFLICT', 'This product conflicts with one that already exists.');
}

interface ProductServiceOptions {
  database: () => Promise<PrismaClient>;
  logger: Logger;
  edition: BusinessEdition;
}

interface Actor {
  actorId: string;
  requestId?: string | undefined;
}

export class ProductService {
  constructor(private readonly options: ProductServiceOptions) {}

  async list(query: ProductListQuery): Promise<ProductListResult> {
    return repository.listProducts(await this.options.database(), query);
  }

  async get(id: string): Promise<ProductDto> {
    const product = await repository.findProduct(await this.options.database(), id);
    if (!product) throw productNotFound();
    return repository.toProductDto(product);
  }

  async create(input: ProductInput & { status: 'active' | 'inactive' }, actor: Actor): Promise<ProductDto> {
    const db = await this.options.database();
    await this.assertUnique(db, input);
    try {
      const created = await db.product.create({ data: { ...repository.toProductData(input), status: input.status === 'active' ? 'ACTIVE' : 'INACTIVE' } });
      await this.audit(db, actor, 'product.create', created.id, { sku: created.sku, status: input.status });
      this.options.logger.info({ requestId: actor.requestId, productId: created.id }, 'Product created');
      return repository.toProductDto(created);
    } catch (error) {
      throw uniqueViolation(error) ?? error;
    }
  }

  /**
   * Applies a partial change. The stored product and the change are merged and validated as a whole, so
   * cross-field rules (expiry needs batches, minimum price below selling price, agro type rules) can never
   * be bypassed by sending one field at a time. With expectedUpdatedAt, a save based on an out-of-date
   * copy is refused instead of silently overwriting someone else's change.
   */
  async update(id: string, changes: Record<string, unknown>, expectedUpdatedAt: string | undefined, actor: Actor): Promise<ProductDto> {
    const db = await this.options.database();
    const existing = await repository.findProduct(db, id);
    if (!existing) throw productNotFound();
    if (expectedUpdatedAt && new Date(expectedUpdatedAt).getTime() !== existing.updatedAt.getTime()) throw changedElsewhere();

    const parsed = productInputSchema(this.options.edition).safeParse({ ...repository.toProductInputShape(existing, editableProductFields(this.options.edition)), ...changes });
    if (!parsed.success) {
      throw validationError(parsed.error.issues.map((issue): ApiFieldError => ({ path: ['body', ...issue.path].join('.'), message: issue.message })));
    }
    const input = parsed.data;

    // Batch numbers already recorded for this product would lose their meaning without batch tracking.
    if (existing.trackBatches && !input.trackBatches && (await repository.countNamedBatches(db, id)) > 0) {
      throw new AppError(409, 'BATCH_TRACKING_LOCKED', 'Batch tracking can’t be turned off: this product already has stock recorded in batches.', [{ path: 'body.trackBatches', message: 'This product already has batches.' }]);
    }
    await this.assertUnique(db, input, id);

    const data = repository.toProductData(input);
    // Field names (never values) for the audit log: the stored product and the new one, both normalised the same way.
    const stored = productInputSchema(this.options.edition).safeParse(repository.toProductInputShape(existing, editableProductFields(this.options.edition)));
    const before = (stored.success ? stored.data : {}) as Record<string, unknown>;
    const changed = Object.keys(input).filter((key) => JSON.stringify(before[key] ?? null) !== JSON.stringify((input as Record<string, unknown>)[key] ?? null));
    try {
      // Only applied if nobody saved in between (the updatedAt we read is still current).
      const result = await db.product.updateMany({ where: { id, updatedAt: existing.updatedAt }, data });
      if (result.count === 0) throw changedElsewhere();
    } catch (error) {
      throw uniqueViolation(error) ?? error;
    }
    const updated = await repository.findProduct(db, id);
    if (!updated) throw productNotFound();
    await this.audit(db, actor, 'product.update', id, { fields: changed.join(',').slice(0, 300) || 'none' });
    this.options.logger.info({ requestId: actor.requestId, productId: id, fields: changed }, 'Product updated');
    return repository.toProductDto(updated);
  }

  /** Activates or deactivates. Batches, movements and sales are untouched; inactive products just can't be sold. */
  async setStatus(id: string, status: 'active' | 'inactive', actor: Actor): Promise<ProductDto> {
    const db = await this.options.database();
    const existing = await repository.findProduct(db, id);
    if (!existing) throw productNotFound();
    const target = status === 'active' ? 'ACTIVE' : 'INACTIVE';
    if (existing.status === target) return repository.toProductDto(existing);
    const updated = await db.product.update({ where: { id }, data: { status: target } });
    await this.audit(db, actor, status === 'active' ? 'product.activate' : 'product.deactivate', id, { sku: existing.sku });
    this.options.logger.info({ requestId: actor.requestId, productId: id, status }, 'Product status changed');
    return repository.toProductDto(updated);
  }

  /** Sets or replaces the product's photo (the files are already stored by Electron main). Audited. */
  async setImage(id: string, image: ProductImageBody, actor: Actor): Promise<ProductDto> {
    const db = await this.options.database();
    const existing = await repository.findProduct(db, id);
    if (!existing) throw productNotFound();
    const updated = await db.product.update({
      where: { id },
      data: { imageFileName: image.fileName, imageThumbFileName: image.thumbFileName, imageSha256: image.sha256, imageMimeType: image.mimeType, imageWidth: image.width, imageHeight: image.height, imageBytes: image.bytes, imageUpdatedAt: new Date() },
    });
    await this.audit(db, actor, 'product.image.set', id, { sku: existing.sku, bytes: String(image.bytes) });
    return repository.toProductDto(updated);
  }

  /** Removes the photo from the product (the file stays until no product uses it; see the clean-up in main). */
  async removeImage(id: string, actor: Actor): Promise<ProductDto> {
    const db = await this.options.database();
    const existing = await repository.findProduct(db, id);
    if (!existing) throw productNotFound();
    if (!existing.imageFileName) return repository.toProductDto(existing);
    const updated = await db.product.update({
      where: { id },
      data: { imageFileName: null, imageThumbFileName: null, imageSha256: null, imageMimeType: null, imageWidth: null, imageHeight: null, imageBytes: null, imageUpdatedAt: null },
    });
    await this.audit(db, actor, 'product.image.remove', id, { sku: existing.sku });
    return repository.toProductDto(updated);
  }

  /** Every photo file name in use, so Electron main can remove files no product uses any more. */
  async imageFilesInUse(): Promise<string[]> {
    const rows = await (await this.options.database()).product.findMany({ where: { imageFileName: { not: null } }, select: { imageFileName: true, imageThumbFileName: true } });
    return rows.flatMap((row) => [row.imageFileName, row.imageThumbFileName]).filter((name): name is string => Boolean(name));
  }

  /** Active products matching a short search, for the point of sale. Inactive products are never offered. */
  async sellable(search: string, limit: number): Promise<ProductDto[]> {
    return (await repository.searchSellable(await this.options.database(), search, limit)).map(repository.toProductDto);
  }

  /**
   * For the sales milestone: the product, only if it may be sold now. A sale must call this inside its
   * transaction, so a product deactivated a moment earlier can't slip through.
   */
  async requireSellable(id: string): Promise<ProductDto> {
    const product = await repository.findProduct(await this.options.database(), id);
    if (!product) throw productNotFound();
    if (product.status !== 'ACTIVE') throw new AppError(409, 'PRODUCT_INACTIVE', `${product.name} is inactive and can’t be sold.`);
    return repository.toProductDto(product);
  }

  private async assertUnique(db: PrismaClient, input: { sku: string; barcode: string | null }, exceptId?: string): Promise<void> {
    if (await repository.findClash(db, 'sku', input.sku, exceptId)) throw duplicate('sku');
    if (input.barcode && (await repository.findClash(db, 'barcode', input.barcode, exceptId))) throw duplicate('barcode');
  }

  private audit(db: PrismaClient, actor: Actor, action: string, productId: string, details: Record<string, string>) {
    return recordAudit(db, this.options.logger, { action, outcome: 'SUCCESS', actorId: actor.actorId, entityType: 'product', entityId: productId, details, ...(actor.requestId ? { requestId: actor.requestId } : {}) });
  }
}

function changedElsewhere(): AppError {
  return new AppError(409, 'PRODUCT_CHANGED', 'This product was changed since you opened it. Reload it to see the latest details, then make your change again.');
}
