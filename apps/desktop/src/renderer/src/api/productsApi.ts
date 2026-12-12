import type { ApiFailure, ChosenPhoto, ProductDto, ProductListParams, ProductListResult } from '@pos/shared-types';
import type { EditionProfile } from '../edition/edition.js';
import { PACKAGING_PRESETS, packagingKey } from '../inventory/packaging.js';
import type { AgroProductDetails, AgroProductType, DosageForm, Formulation, PackagingUnit, PrescriptionClass, Product, TaxSetting, UnitOfMeasure } from '../inventory/types.js';
import { OTHER_PACKAGING, agroFieldPlan } from '../pages/Products/utils/agroProductFields.js';
import { normaliseSku, type FieldMessages, type ProductField, type ProductFormValues } from '../pages/Products/utils/productValidation.js';
import { notifySessionEnded } from './session.js';

/**
 * The renderer's product API: typed calls through the preload bridge (window.pos.products), and the
 * mapping between the API's format and the screens' Product type. Money goes to the API as the text the
 * owner typed ("12.50") and comes back as text, so the stored amount is never a floating-point value;
 * screens turn it into a number only to display or add it up.
 */

export type ApiResult<T> = { ok: true; data: T } | { ok: false; failure: ApiFailure };
export type ProductBody = Record<string, string | number | boolean | null | { amount: string | number; unit: string }>;

/** The catalogue other modules (stock, POS) need, loaded in bounded pages. Above this, loading stops and says so. */
export const CATALOGUE_PAGE_SIZE = 100;
export const CATALOGUE_LIMIT = 25_000;

const NO_BRIDGE: ApiFailure = { success: false, code: 'NO_BRIDGE', message: 'Products can only be loaded inside the desktop app.' };

async function call<T>(run: (bridge: Window['pos']['products']) => Promise<{ success: true; data: T } | ApiFailure>): Promise<ApiResult<T>> {
  const bridge = typeof window !== 'undefined' ? window.pos?.products : undefined;
  if (!bridge) return { ok: false, failure: NO_BRIDGE };
  const result = await run(bridge);
  if (result.success) return { ok: true, data: result.data };
  // The session ended on the service: send the owner back to the sign-in screen.
  if (result.code === 'UNAUTHENTICATED') notifySessionEnded();
  return { ok: false, failure: result };
}

export const productsApi = {
  list: (params: ProductListParams) => call<ProductListResult>((bridge) => bridge.list(params)),
  get: (id: string) => call<ProductDto>((bridge) => bridge.get(id)),
  create: (body: ProductBody) => call<ProductDto>((bridge) => bridge.create(body)),
  update: (id: string, body: ProductBody) => call<ProductDto>((bridge) => bridge.update(id, body)),
  setStatus: (id: string, status: 'active' | 'inactive') => call<ProductDto>((bridge) => bridge.setStatus(id, status)),
  /** Supermarket edition: the native picker. A cancelled pick is a failure with code CANCELLED. */
  chooseImage: () => call<ChosenPhoto>((bridge) => bridge.chooseImage()),
  setImage: (id: string, photoKey: string) => call<ProductDto>((bridge) => bridge.setImage(id, photoKey)),
  removeImage: (id: string) => call<ProductDto>((bridge) => bridge.removeImage(id)),
};

/** Photos are shown through Electron main's pos-image: address, by file name only. */
export const photoUrl = (fileName: string) => `pos-image://img/${encodeURIComponent(fileName)}`;

/** Every product, a page at a time, for the modules that still work from an in-memory catalogue. */
export async function loadCatalogue(): Promise<ApiResult<{ products: Product[]; truncated: boolean }>> {
  const products: Product[] = [];
  for (let page = 1; ; page += 1) {
    const result = await productsApi.list({ page, pageSize: CATALOGUE_PAGE_SIZE, sort: 'name', direction: 'asc', status: 'all' });
    if (!result.ok) return result;
    products.push(...result.data.items.map(productFromDto));
    if (page >= result.data.meta.totalPages) return { ok: true, data: { products, truncated: false } };
    if (products.length >= CATALOGUE_LIMIT) return { ok: true, data: { products, truncated: true } };
  }
}

const amount = (value: string | null) => (value === null ? null : Number(value));

export function productFromDto(dto: ProductDto): Product {
  const agro: AgroProductDetails | null = dto.productType
    ? {
      productType: dto.productType as AgroProductType,
      brand: dto.brand,
      activeIngredient: dto.activeIngredient,
      concentration: dto.concentration,
      formulation: dto.formulation as Formulation | null,
      strength: dto.nutrientGrade,
      packaging: dto.packaging ? { amount: Number(dto.packaging.amount), unit: dto.packaging.unit as PackagingUnit } : null,
      application: dto.application,
    }
    : null;
  return {
    id: dto.id,
    name: dto.name,
    sku: dto.sku,
    barcode: dto.barcode,
    genericName: dto.genericName,
    manufacturer: dto.manufacturer,
    description: dto.description,
    imageUrl: dto.image ? photoUrl(dto.image.fileName) : null,
    thumbUrl: dto.image ? photoUrl(dto.image.thumbFileName) : null,
    dosageStrength: dto.dosageStrength,
    dosageForm: dto.dosageForm as DosageForm | null,
    packSize: dto.packSize,
    unitsPerPack: dto.unitsPerPack,
    prescriptionClass: (dto.prescriptionClass ?? 'not-applicable') as PrescriptionClass,
    purchaseCost: Number(dto.costPrice),
    sellingPrice: Number(dto.sellingPrice),
    wholesalePrice: amount(dto.wholesalePrice),
    minimumSellingPrice: amount(dto.minimumSellingPrice),
    taxSetting: dto.taxSetting as TaxSetting,
    unit: dto.unit as UnitOfMeasure,
    reorderLevel: dto.reorderLevel,
    minimumStockLevel: dto.minimumStockLevel,
    trackExpiry: dto.trackExpiry,
    trackBatches: dto.trackBatches,
    status: dto.status,
    createdAt: dto.createdAt,
    updatedAt: dto.updatedAt,
    agro,
  };
}

const text = (value: string) => (value.trim() === '' ? null : value.trim());
const moneyText = (value: string) => (value.trim() === '' ? null : value.trim().replace(/,/g, ''));
const whole = (value: string) => (value.trim() === '' ? null : Number(value.trim()));

/**
 * The API body for valid form values. Only this edition's fields are sent; the API refuses the other
 * edition's fields and anything it does not know.
 */
export function formToBody(values: ProductFormValues, profile: EditionProfile, include: { status: boolean }): ProductBody {
  const body: ProductBody = {
    name: values.name.trim(),
    sku: normaliseSku(values.sku),
    barcode: text(values.barcode),
    manufacturer: text(values.manufacturer),
    description: text(values.description),
    costPrice: moneyText(values.purchaseCost) ?? '',
    sellingPrice: moneyText(values.sellingPrice) ?? '',
    wholesalePrice: moneyText(values.wholesalePrice),
    minimumSellingPrice: moneyText(values.minimumSellingPrice),
    taxSetting: values.taxSetting,
    unit: values.unit,
    reorderLevel: whole(values.reorderLevel) ?? '',
    minimumStockLevel: whole(values.minimumStockLevel) ?? 0,
    trackBatches: values.trackBatches,
    trackExpiry: values.trackExpiry,
  };
  if (include.status) body.status = values.status;

  if (profile.features.medicineFields) {
    Object.assign(body, {
      genericName: text(values.genericName),
      dosageForm: values.dosageForm === '' ? null : values.dosageForm,
      dosageStrength: text(values.dosageStrength),
      packSize: text(values.packSize),
      unitsPerPack: whole(values.unitsPerPack),
      prescriptionClass: values.prescriptionClass,
    });
  }

  if (profile.features.agroFields && values.productType) {
    const plan = agroFieldPlan(values.productType);
    const keep = (need: string, value: string) => (need === 'hidden' ? null : text(value));
    const preset = PACKAGING_PRESETS.find((size) => packagingKey(size) === values.packagingPreset);
    const packaging = plan.packaging === 'hidden' ? null
      : preset ? { amount: String(preset.amount), unit: preset.unit }
        : values.packagingPreset === OTHER_PACKAGING ? { amount: values.packagingAmount.trim(), unit: values.packagingUnit } : null;
    Object.assign(body, {
      productType: values.productType,
      brand: text(values.brand),
      activeIngredient: keep(plan.activeIngredient, values.activeIngredient),
      concentration: keep(plan.concentration, values.concentration),
      formulation: plan.formulation === 'hidden' || !values.formulation ? null : values.formulation,
      nutrientGrade: keep(plan.strength, values.strength),
      packaging,
      application: keep(plan.application, values.application),
    });
  }
  return body;
}

/** API field paths ("body.costPrice") to the form's field names. */
const API_TO_FORM: Record<string, ProductField> = {
  costPrice: 'purchaseCost',
  nutrientGrade: 'strength',
  packaging: 'packagingPreset',
  'packaging.amount': 'packagingAmount',
  'packaging.unit': 'packagingUnit',
};

export function formErrorsFromFailure(failure: ApiFailure, fields: readonly ProductField[]): FieldMessages {
  const errors: FieldMessages = {};
  for (const error of failure.errors ?? []) {
    const path = error.path.replace(/^body\./, '');
    const field = API_TO_FORM[path] ?? (path as ProductField);
    if (fields.includes(field) && !errors[field]) errors[field] = error.message;
  }
  return errors;
}
