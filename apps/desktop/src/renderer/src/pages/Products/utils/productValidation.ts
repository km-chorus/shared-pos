import { formatGhc } from '../../../lib/format.js';
import { edition as currentEdition, type EditionProfile } from '../../../edition/edition.js';
import { agroDetailsToForm, agroFormToDetails, EMPTY_AGRO_FORM, validateAgroFields, type AgroFormValues } from './agroProductFields.js';
import {
  DOSAGE_FORMS,
  type DosageForm,
  type PrescriptionClass,
  type Product,
  type ProductStatus,
  type TaxSetting,
  type UnitOfMeasure,
} from '../../../inventory/types.js';

/**
 * Everything the form edits, as the user typed it. Numbers stay strings until validated.
 * Medicine fields are used by the Drug Store edition, agricultural fields (AgroFormValues) by the Agro-Chemicals edition.
 */
export interface ProductFormValues extends AgroFormValues {
  name: string;
  sku: string;
  barcode: string;
  genericName: string;
  manufacturer: string;
  description: string;
  /** The photo shown on the form: the saved one, or one just chosen (then imageToken is set). Null: none. */
  imageUrl: string | null;
  /** A photo chosen but not yet saved with the product (a one-time token from main). */
  imageToken: string | null;
  dosageStrength: string;
  dosageForm: DosageForm | '';
  packSize: string;
  unitsPerPack: string;
  prescriptionClass: PrescriptionClass;
  purchaseCost: string;
  sellingPrice: string;
  wholesalePrice: string;
  minimumSellingPrice: string;
  taxSetting: TaxSetting;
  unit: UnitOfMeasure;
  reorderLevel: string;
  minimumStockLevel: string;
  trackExpiry: boolean;
  trackBatches: boolean;
  status: ProductStatus;
}

export type ProductField = keyof ProductFormValues;
export type FieldMessages = Partial<Record<ProductField, string>>;

export interface ProductValidation {
  errors: FieldMessages;
  /** Allowed to save, but the user must confirm them first. */
  warnings: FieldMessages;
}

export const EMPTY_PRODUCT_FORM: ProductFormValues = {
  name: '', sku: '', barcode: '', genericName: '', manufacturer: '', description: '', imageUrl: null, imageToken: null,
  dosageStrength: '', dosageForm: '', packSize: '', unitsPerPack: '', prescriptionClass: 'not-applicable',
  purchaseCost: '', sellingPrice: '', wholesalePrice: '', minimumSellingPrice: '', taxSetting: 'not-configured',
  unit: 'Pack', reorderLevel: '', minimumStockLevel: '0', trackExpiry: true, trackBatches: true, status: 'active',
  ...EMPTY_AGRO_FORM,
};

/** Field order for the error summary and for moving focus to the first problem. */
export const FIELD_ORDER: ProductField[] = [
  'name', 'sku', 'barcode',
  'productType', 'brand', 'activeIngredient', 'concentration', 'formulation', 'strength', 'packagingPreset', 'packagingAmount', 'packagingUnit', 'application',
  'genericName', 'manufacturer', 'description', 'imageUrl', 'imageToken',
  'dosageStrength', 'dosageForm', 'packSize', 'unitsPerPack', 'prescriptionClass',
  'purchaseCost', 'sellingPrice', 'wholesalePrice', 'minimumSellingPrice', 'taxSetting',
  'unit', 'reorderLevel', 'minimumStockLevel', 'trackExpiry', 'trackBatches', 'status',
];

const MONEY = /^\d+(\.\d{1,2})?$/;
const WHOLE = /^\d+$/;

/** Parses a cedi amount: '' is "not given", anything else must be a non-negative number with at most two decimals. */
function parseMoney(raw: string): { value: number | null; error: string | null } {
  const text = raw.trim().replace(/,/g, '');
  if (text === '') return { value: null, error: null };
  if (text.startsWith('-')) return { value: null, error: 'Prices cannot be negative.' };
  if (!MONEY.test(text)) return { value: null, error: 'Enter an amount in cedis, for example 12.50.' };
  return { value: Number(text), error: null };
}

function parseWhole(raw: string): { value: number | null; error: string | null } {
  const text = raw.trim();
  if (text === '') return { value: null, error: null };
  if (text.startsWith('-')) return { value: null, error: 'Enter zero or a positive whole number.' };
  if (!WHOLE.test(text)) return { value: null, error: 'Enter a whole number, for example 12.' };
  return { value: Number(text), error: null };
}

export function normaliseSku(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '-');
}

export function validateProductForm(values: ProductFormValues, existing: Product[], editingId: string | null, profile: EditionProfile = currentEdition): ProductValidation {
  const errors: FieldMessages = {};
  const warnings: FieldMessages = {};
  const others = existing.filter((product) => product.id !== editingId);

  // Basic information
  const name = values.name.trim();
  if (!name) errors.name = 'Enter a name.';
  else if (name.length > 120) errors.name = 'Keep the name under 120 characters.';
  else if (others.some((product) => product.name.toLowerCase() === name.toLowerCase())) {
    warnings.name = 'Another product has this name.';
  }

  const sku = normaliseSku(values.sku);
  if (!sku) errors.sku = 'Enter a SKU.';
  else if (!/^[A-Z0-9][A-Z0-9-]{1,23}$/.test(sku)) errors.sku = 'Use letters, numbers and dashes only.';
  else if (others.some((product) => product.sku.toUpperCase() === sku)) errors.sku = 'This SKU is already used by another product.';

  const barcode = values.barcode.trim();
  if (barcode) {
    if (!/^\d{8,14}$/.test(barcode)) errors.barcode = 'A barcode is 8 to 14 digits.';
    else if (others.some((product) => product.barcode === barcode)) errors.barcode = 'This barcode is already used by another product.';
  }


  if (values.description.length > 500) errors.description = 'Keep the description under 500 characters.';

  // Medicine information (Drug Store edition)
  if (profile.features.medicineFields) {
    if (values.dosageForm && !DOSAGE_FORMS.includes(values.dosageForm)) errors.dosageForm = 'Choose a dosage form from the list.';
    const unitsPerPack = parseWhole(values.unitsPerPack);
    if (unitsPerPack.error) errors.unitsPerPack = unitsPerPack.error;
    else if (unitsPerPack.value === 0) errors.unitsPerPack = 'Units per pack must be at least 1.';
  }

  // Agricultural information (Agro-Chemicals edition): fields depend on the product type.
  if (profile.features.agroFields) Object.assign(errors, validateAgroFields(values));
  if (!profile.units.includes(values.unit)) errors.unit = 'Choose a unit from the list.';

  // Pricing
  const cost = parseMoney(values.purchaseCost);
  const price = parseMoney(values.sellingPrice);
  const wholesale = parseMoney(values.wholesalePrice);
  const minimum = parseMoney(values.minimumSellingPrice);

  if (cost.error) errors.purchaseCost = cost.error;
  else if (cost.value === null) errors.purchaseCost = 'Enter the cost.';
  if (price.error) errors.sellingPrice = price.error;
  else if (price.value === null) errors.sellingPrice = 'Enter the selling price.';
  else if (price.value === 0) errors.sellingPrice = 'Must be more than GH₵0.00.';
  if (wholesale.error) errors.wholesalePrice = wholesale.error;
  if (minimum.error) errors.minimumSellingPrice = minimum.error;

  if (cost.value !== null && price.value !== null && price.value > 0 && price.value < cost.value) {
    warnings.sellingPrice = `Below cost: each sale loses ${formatGhc(cost.value - price.value)}.`;
  }
  if (minimum.value !== null && price.value !== null && minimum.value > price.value) {
    errors.minimumSellingPrice = 'Can’t be higher than the selling price.';
  }
  if (wholesale.value !== null && price.value !== null && wholesale.value > price.value) {
    warnings.wholesalePrice = 'Higher than the selling price.';
  }

  // Inventory configuration
  const reorder = parseWhole(values.reorderLevel);
  const minimumStock = parseWhole(values.minimumStockLevel);
  if (reorder.error) errors.reorderLevel = reorder.error;
  else if (reorder.value === null) errors.reorderLevel = 'Enter a reorder level.';
  if (minimumStock.error) errors.minimumStockLevel = minimumStock.error;
  if (reorder.value !== null && minimumStock.value !== null && minimumStock.value > reorder.value) {
    errors.minimumStockLevel = 'Can’t be higher than the reorder level.';
  }
  if (values.trackExpiry && !values.trackBatches) {
    errors.trackBatches = 'Batch tracking must be on to track expiry.';
  }

  return { errors, warnings };
}

export function hasErrors(validation: ProductValidation): boolean {
  return Object.keys(validation.errors).length > 0;
}

const optionalText = (value: string): string | null => (value.trim() === '' ? null : value.trim());
const optionalNumber = (value: string): number | null => (value.trim() === '' ? null : Number(value.trim().replace(/,/g, '')));

/** Builds the stored record from valid form values. Call only after validation passes. */
export function formToProduct(values: ProductFormValues, base: { id: string; createdAt: string }, savedAt: string, profile: EditionProfile = currentEdition): Product {
  // Each edition stores only its own fields; the other edition's fields are left empty.
  const medicine = profile.features.medicineFields;
  return {
    id: base.id,
    name: values.name.trim(),
    sku: normaliseSku(values.sku),
    barcode: optionalText(values.barcode),
    genericName: medicine ? optionalText(values.genericName) : null,
    manufacturer: optionalText(values.manufacturer),
    description: optionalText(values.description),
    imageUrl: values.imageUrl,
    thumbUrl: values.imageUrl,
    dosageStrength: medicine ? optionalText(values.dosageStrength) : null,
    dosageForm: medicine && values.dosageForm !== '' ? values.dosageForm : null,
    packSize: medicine ? optionalText(values.packSize) : null,
    unitsPerPack: medicine ? optionalNumber(values.unitsPerPack) : null,
    prescriptionClass: medicine ? values.prescriptionClass : 'not-applicable',
    purchaseCost: Number(values.purchaseCost.trim().replace(/,/g, '')),
    sellingPrice: Number(values.sellingPrice.trim().replace(/,/g, '')),
    wholesalePrice: optionalNumber(values.wholesalePrice),
    minimumSellingPrice: optionalNumber(values.minimumSellingPrice),
    taxSetting: values.taxSetting,
    unit: values.unit,
    reorderLevel: Number(values.reorderLevel.trim()),
    minimumStockLevel: optionalNumber(values.minimumStockLevel) ?? 0,
    trackExpiry: values.trackExpiry,
    trackBatches: values.trackBatches,
    status: values.status,
    createdAt: base.createdAt,
    updatedAt: savedAt,
    agro: profile.features.agroFields ? agroFormToDetails(values) : null,
  };
}

export function productToForm(product: Product): ProductFormValues {
  const text = (value: string | null) => value ?? '';
  const money = (value: number | null) => (value === null ? '' : value.toFixed(2));
  return {
    name: product.name,
    sku: product.sku,
    barcode: text(product.barcode),
    genericName: text(product.genericName),
    manufacturer: text(product.manufacturer),
    description: text(product.description),
    imageUrl: product.imageUrl,
    imageToken: null,
    dosageStrength: text(product.dosageStrength),
    dosageForm: product.dosageForm ?? '',
    packSize: text(product.packSize),
    unitsPerPack: product.unitsPerPack === null ? '' : String(product.unitsPerPack),
    prescriptionClass: product.prescriptionClass,
    purchaseCost: money(product.purchaseCost),
    sellingPrice: money(product.sellingPrice),
    wholesalePrice: money(product.wholesalePrice),
    minimumSellingPrice: money(product.minimumSellingPrice),
    taxSetting: product.taxSetting,
    unit: product.unit,
    reorderLevel: String(product.reorderLevel),
    minimumStockLevel: String(product.minimumStockLevel),
    trackExpiry: product.trackExpiry,
    trackBatches: product.trackBatches,
    status: product.status,
    ...agroDetailsToForm(product.agro),
  };
}

/** Lists which fields changed between two products, for the activity history. */
export function describeChanges(before: Product, after: Product): string {
  const labels: Partial<Record<keyof Product, string>> = {
    name: 'name', sku: 'SKU', barcode: 'barcode', sellingPrice: 'selling price',
    purchaseCost: 'purchase cost', wholesalePrice: 'wholesale price', reorderLevel: 'reorder level',
    dosageStrength: 'dosage strength', packSize: 'pack size', manufacturer: 'manufacturer', status: 'status',
    description: 'description', imageUrl: 'photo', trackExpiry: 'expiry tracking', trackBatches: 'batch tracking',
  };
  const changed = (Object.keys(labels) as Array<keyof Product>).filter((key) => before[key] !== after[key]).map((key) => labels[key]!);
  if (JSON.stringify(before.agro) !== JSON.stringify(after.agro)) changed.push('agricultural details');
  if (changed.length === 0) return 'Saved with no changes';
  if (before.sellingPrice !== after.sellingPrice && changed.length === 1) {
    return `Selling price changed from ${formatGhc(before.sellingPrice)} to ${formatGhc(after.sellingPrice)}`;
  }
  return `Updated ${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ` and ${changed.length - 3} more` : ''}`;
}
