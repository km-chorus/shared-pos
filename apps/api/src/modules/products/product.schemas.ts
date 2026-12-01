import { z } from 'zod';
import type { BusinessEdition } from '@pos/shared-types';
import { PRODUCT_SORT_FIELDS } from '@pos/shared-types';
import { money, positiveMoney, wholeNumber } from '../../validation/common.js';

/**
 * Product input rules for every edition. They mirror the existing product forms (productValidation.ts and
 * agroProductFields.ts in the renderer) so the server never trusts the form alone:
 * - every body is strict: unknown fields, including id, timestamps and the other edition's fields, are refused;
 * - the schema is chosen by the edition this installation runs, never by anything in the request;
 * - Agro-Chemicals rules depend on the product type, and fields the type does not use are stored as null.
 */

export const DRUG_UNITS = ['Pack', 'Box', 'Bottle', 'Strip', 'Sachet', 'Tube', 'Piece', 'Vial'] as const;
export const AGRO_UNITS = ['Bottle', 'Jerrycan', 'Bag', 'Sachet', 'Packet', 'Tin', 'Carton', 'Drum', 'Piece'] as const;
/**
 * Supermarket (MartStock) units for Step 1: the unit stock is counted in. Selling units (packs, cartons) and
 * weighed goods (g, ml as base units) come with Supermarket Step 3.
 */
export const SUPERMARKET_UNITS = ['Piece', 'Pack', 'Bottle', 'Can', 'Box', 'Carton', 'Bag', 'Sachet', 'Packet', 'Tin', 'Jar', 'Tube', 'Roll', 'Loaf', 'Dozen'] as const;
export const DOSAGE_FORMS = ['Tablet', 'Capsule', 'Syrup', 'Suspension', 'Injection', 'Cream', 'Ointment', 'Drops', 'Sachet', 'Solution', 'Inhaler', 'Other'] as const;
export const PRESCRIPTION_CLASSES = ['not-applicable', 'otc', 'pharmacy-only', 'prescription-only'] as const;
export const TAX_SETTINGS = ['not-configured', 'exempt', 'taxable'] as const;
export const AGRO_PRODUCT_TYPES = ['Herbicide', 'Insecticide', 'Fungicide', 'Pesticide', 'Fertilizer', 'Seed', 'Other'] as const;
export const CROP_PROTECTION = ['Herbicide', 'Insecticide', 'Fungicide', 'Pesticide'] as const;
export const PESTICIDE_FORMULATIONS = ['EC', 'SC', 'SL', 'WP', 'WG', 'GR', 'OD', 'CS', 'ULV'] as const;
export const FERTILIZER_FORMS = ['Granular', 'Prilled', 'Liquid', 'Water-soluble'] as const;
export const PACKAGING_UNITS = ['ml', 'L', 'g', 'kg'] as const;

type AgroType = (typeof AGRO_PRODUCT_TYPES)[number];
type Need = 'required' | 'optional' | 'hidden';

/** Which agricultural fields a product type uses. Same plan as the renderer's agroFieldPlan(). */
export function agroFieldPlan(type: AgroType): { activeIngredient: Need; concentration: Need; formulation: Need; nutrientGrade: Need; packaging: Need; application: Need } {
  if ((CROP_PROTECTION as readonly string[]).includes(type)) {
    return { activeIngredient: 'required', concentration: 'required', formulation: 'required', nutrientGrade: 'hidden', packaging: 'required', application: 'optional' };
  }
  switch (type) {
    case 'Fertilizer': return { activeIngredient: 'hidden', concentration: 'hidden', formulation: 'optional', nutrientGrade: 'required', packaging: 'required', application: 'optional' };
    case 'Seed': return { activeIngredient: 'hidden', concentration: 'hidden', formulation: 'hidden', nutrientGrade: 'hidden', packaging: 'required', application: 'required' };
    default: return { activeIngredient: 'optional', concentration: 'hidden', formulation: 'hidden', nutrientGrade: 'hidden', packaging: 'optional', application: 'optional' };
  }
}

/** Optional text: trimmed; blank, missing or null all become null. */
const text = (max: number, label: string) =>
  z.string({ invalid_type_error: `${label} must be text.` }).trim().max(max, `Keep it under ${max} characters.`).nullish().transform((value) => (value ? value : null));

const nullable = <T extends z.ZodTypeAny>(schema: T) => schema.nullish().transform((value) => value ?? null);

const packagingSchema = z
  .object({
    amount: z
      .union([z.string(), z.number()])
      .transform((value) => String(value).trim())
      .refine((value) => /^\d{1,7}(\.\d{1,3})?$/.test(value) && Number(value) > 0 && Number(value) <= 100_000, 'Enter a package size above zero, for example 2.5.')
      .transform((value) => Number(value).toFixed(3)),
    unit: z.enum(PACKAGING_UNITS, { errorMap: () => ({ message: 'Choose ml, L, g or kg.' }) }),
  })
  .strict();

const sharedFields = {
  name: z.string({ required_error: 'Enter a name.', invalid_type_error: 'Enter a name.' }).trim().min(1, 'Enter a name.').max(120, 'Keep the name under 120 characters.'),
  sku: z
    .string({ required_error: 'Enter a SKU.', invalid_type_error: 'Enter a SKU.' })
    .transform((value) => value.trim().toUpperCase().replace(/\s+/g, '-'))
    .pipe(z.string().min(1, 'Enter a SKU.').regex(/^[A-Z0-9][A-Z0-9-]{1,23}$/, 'Use letters, numbers and dashes only.')),
  barcode: nullable(z.string().trim().refine((value) => value === '' || /^\d{8,14}$/.test(value), 'A barcode is 8 to 14 digits.')).transform((value) => (value ? value : null)),
  brand: text(80, 'Brand'),
  manufacturer: text(120, 'Manufacturer'),
  description: text(500, 'Description'),
  costPrice: money('Cost price'),
  sellingPrice: positiveMoney('Selling price'),
  wholesalePrice: nullable(z.union([z.string(), z.number()])).transform((value) => (value === null || String(value).trim() === '' ? null : value)).pipe(nullable(money('Wholesale price'))),
  minimumSellingPrice: nullable(z.union([z.string(), z.number()])).transform((value) => (value === null || String(value).trim() === '' ? null : value)).pipe(nullable(money('Lowest price allowed'))),
  taxSetting: z.enum(TAX_SETTINGS).default('not-configured'),
  unit: z.string({ required_error: 'Choose a unit.' }).trim(),
  reorderLevel: wholeNumber('Reorder level'),
  minimumStockLevel: wholeNumber('Minimum stock').default(0),
  trackBatches: z.boolean({ required_error: 'Say whether batches are tracked.' }),
  trackExpiry: z.boolean({ required_error: 'Say whether expiry is tracked.' }),
};

const drugFields = {
  genericName: text(120, 'Generic name'),
  dosageForm: nullable(z.union([z.enum(DOSAGE_FORMS), z.literal('')])).transform((value) => (value ? value : null)),
  dosageStrength: text(40, 'Dosage strength'),
  packSize: text(60, 'Pack size'),
  unitsPerPack: nullable(z.coerce.number({ invalid_type_error: 'Units per pack must be a whole number.' }).int('Units per pack must be a whole number.').min(1, 'Units per pack must be at least 1.').max(100_000)),
  prescriptionClass: z.enum(PRESCRIPTION_CLASSES).default('not-applicable'),
};

const agroFields = {
  productType: z.enum(AGRO_PRODUCT_TYPES, { errorMap: () => ({ message: 'Choose the product type.' }) }),
  activeIngredient: text(80, 'Active ingredient'),
  concentration: text(40, 'Concentration'),
  formulation: text(20, 'Formulation'),
  nutrientGrade: text(40, 'Nutrient grade'),
  application: text(120, 'Use'),
  packaging: nullable(packagingSchema),
};

/** Fields a client may set when creating a product. Status may be chosen at creation; afterwards it changes only through the status endpoint. */
const statusField = { status: z.enum(['active', 'inactive']).default('active') };

const drugObject = z.object({ ...sharedFields, ...drugFields, ...statusField }).strict();
const agroObject = z.object({ ...sharedFields, ...agroFields, ...statusField }).strict();
/** Supermarket: the shared fields only (categories, units and images are added in later Supermarket steps). */
const supermarketObject = z.object({ ...sharedFields, ...statusField }).strict();

type Issue = { path: string; message: string };
const report = (context: z.RefinementCtx, issues: Issue[]) => {
  for (const issue of issues) context.addIssue({ code: z.ZodIssueCode.custom, path: [issue.path], message: issue.message });
};

function sharedRules(value: z.infer<typeof drugObject> | z.infer<typeof agroObject> | z.infer<typeof supermarketObject>, units: readonly string[], issues: Issue[]) {
  if (!units.includes(value.unit)) issues.push({ path: 'unit', message: 'Choose a unit from the list.' });
  if (value.trackExpiry && !value.trackBatches) issues.push({ path: 'trackBatches', message: 'Batch tracking must be on to track expiry.' });
  // Compare in pesewas as integers, never as floating-point cedis.
  const pesewas = (amount: string) => Math.round(Number(amount) * 100);
  if (value.minimumSellingPrice !== null && pesewas(value.minimumSellingPrice) > pesewas(value.sellingPrice)) {
    issues.push({ path: 'minimumSellingPrice', message: 'Can’t be higher than the selling price.' });
  }
  if (value.minimumStockLevel > value.reorderLevel) issues.push({ path: 'minimumStockLevel', message: 'Can’t be higher than the reorder level.' });
}

const drugProductSchema = drugObject.superRefine((value, context) => {
  const issues: Issue[] = [];
  sharedRules(value, DRUG_UNITS, issues);
  report(context, issues);
});

const supermarketProductSchema = supermarketObject.superRefine((value, context) => {
  const issues: Issue[] = [];
  sharedRules(value, SUPERMARKET_UNITS, issues);
  report(context, issues);
});

const agroProductSchema = agroObject
  .superRefine((value, context) => {
    const issues: Issue[] = [];
    sharedRules(value, AGRO_UNITS, issues);
    const plan = agroFieldPlan(value.productType);
    const missing = (need: Need, present: unknown) => need === 'required' && !present;
    if (missing(plan.activeIngredient, value.activeIngredient)) issues.push({ path: 'activeIngredient', message: 'Enter the active ingredient, as printed on the label.' });
    if (missing(plan.concentration, value.concentration)) issues.push({ path: 'concentration', message: 'Enter the concentration, for example 480 g/L.' });
    if (missing(plan.nutrientGrade, value.nutrientGrade)) issues.push({ path: 'nutrientGrade', message: 'Enter the nutrient grade, for example NPK 15-15-15.' });
    if (missing(plan.application, value.application)) issues.push({ path: 'application', message: value.productType === 'Seed' ? 'Enter the crop and variety.' : 'Describe the use.' });
    if (missing(plan.packaging, value.packaging)) issues.push({ path: 'packaging', message: 'Choose the package size.' });
    if (plan.formulation !== 'hidden') {
      const allowed: readonly string[] = (CROP_PROTECTION as readonly string[]).includes(value.productType) ? PESTICIDE_FORMULATIONS : FERTILIZER_FORMS;
      if (value.formulation && !allowed.includes(value.formulation)) issues.push({ path: 'formulation', message: 'Choose a formulation from the list.' });
      else if (!value.formulation && plan.formulation === 'required') issues.push({ path: 'formulation', message: 'Choose the formulation printed on the label.' });
    }
    report(context, issues);
  })
  // Nothing irrelevant is stored: fields the type does not use become null, as the form does.
  .transform((value) => {
    const plan = agroFieldPlan(value.productType);
    const keep = <T>(need: Need, field: T) => (need === 'hidden' ? null : field);
    return {
      ...value,
      activeIngredient: keep(plan.activeIngredient, value.activeIngredient),
      concentration: keep(plan.concentration, value.concentration),
      formulation: keep(plan.formulation, value.formulation),
      nutrientGrade: keep(plan.nutrientGrade, value.nutrientGrade),
      packaging: keep(plan.packaging, value.packaging),
      application: keep(plan.application, value.application),
    };
  });

export type DrugProductInput = z.infer<typeof drugProductSchema>;
export type AgroProductInput = z.infer<typeof agroProductSchema>;
export type SupermarketProductInput = z.infer<typeof supermarketProductSchema>;
export type ProductInput = DrugProductInput | AgroProductInput | SupermarketProductInput;

/** Every edition's rules and editable fields, looked up by edition (never a two-way choice). */
const PRODUCT_SCHEMAS = { 'drug-store': drugProductSchema, 'agro-chemicals': agroProductSchema, supermarket: supermarketProductSchema } as const;
const PRODUCT_OBJECTS: Record<BusinessEdition, z.AnyZodObject> = { 'drug-store': drugObject, 'agro-chemicals': agroObject, supermarket: supermarketObject };

/** Full product rules for this installation's edition. Fields of other editions are rejected as unknown. */
export function productInputSchema(edition: 'drug-store'): typeof drugProductSchema;
export function productInputSchema(edition: 'agro-chemicals'): typeof agroProductSchema;
export function productInputSchema(edition: 'supermarket'): typeof supermarketProductSchema;
export function productInputSchema(edition: BusinessEdition): typeof drugProductSchema | typeof agroProductSchema | typeof supermarketProductSchema;
export function productInputSchema(edition: BusinessEdition) {
  return PRODUCT_SCHEMAS[edition];
}

/**
 * PATCH body: any subset of the editable fields, plus the updatedAt the client last saw. Status is not
 * editable here (it has its own endpoint). The merged result is validated with the full rules in the service.
 */
export function productPatchSchema(edition: BusinessEdition) {
  // Only the edition's editable fields may appear: this is the mass-assignment whitelist. Values are
  // checked after merging with the stored product, so cross-field rules always see the whole record.
  const editable = editableProductFields(edition);
  return z
    .record(z.unknown())
    .superRefine((value, context) => {
      const keys = Object.keys(value).filter((key) => key !== 'expectedUpdatedAt');
      if (keys.length === 0) context.addIssue({ code: z.ZodIssueCode.custom, path: [], message: 'Change at least one field.' });
      for (const key of keys) {
        if (!editable.has(key)) context.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: key === 'status' ? 'Change the status with the status action.' : 'This field cannot be changed.' });
      }
      const expected = value.expectedUpdatedAt;
      if (expected !== undefined && (typeof expected !== 'string' || Number.isNaN(Date.parse(expected)))) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['expectedUpdatedAt'], message: 'Not a valid timestamp.' });
      }
    })
    .transform((value) => {
      const { expectedUpdatedAt, ...changes } = value;
      return { changes, expectedUpdatedAt: typeof expectedUpdatedAt === 'string' ? expectedUpdatedAt : undefined };
    });
}

/** The fields a client may edit in this edition (status excluded: it has its own endpoint). */
export function editableProductFields(edition: BusinessEdition): ReadonlySet<string> {
  return new Set(Object.keys(PRODUCT_OBJECTS[edition].shape).filter((key) => key !== 'status'));
}

export const productStatusSchema = z.object({ status: z.enum(['active', 'inactive']) }).strict();

/** Photo types and the extension each is stored under (decided by the picture's content, never its name). */
export const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;

/**
 * A stored product photo, as Electron main reports it after writing the files. The names must be exactly the
 * SHA-256 of the picture with the extension of its type ("<sha256>.webp", "<sha256>-thumb.webp"), so a name can
 * never point anywhere but the photo folder, and the type always matches the name.
 */
export const productImageSchema = z
  .object({
    sha256: z.string().regex(/^[a-f0-9]{64}$/, 'Not a valid image checksum.'),
    fileName: z.string().max(80),
    thumbFileName: z.string().max(80),
    mimeType: z.enum(Object.keys(IMAGE_TYPES) as [keyof typeof IMAGE_TYPES, ...Array<keyof typeof IMAGE_TYPES>], { errorMap: () => ({ message: 'Photos must be JPEG, PNG or WebP.' }) }),
    width: z.number().int().min(1).max(1200),
    height: z.number().int().min(1).max(1200),
    bytes: z.number().int().min(1).max(5 * 1024 * 1024),
  })
  .strict()
  .refine((value) => {
    const ext = IMAGE_TYPES[value.mimeType];
    return value.fileName === `${value.sha256}.${ext}` && value.thumbFileName === `${value.sha256}-thumb.${ext}`;
  }, { message: 'The image file names do not match the image.', path: ['fileName'] });
export type ProductImageBody = z.infer<typeof productImageSchema>;
export const productIdParams = z.object({ id: z.string().uuid('Not a valid product id.') }).strict();

export const MAX_PAGE_SIZE = 100;

export function productListQuerySchema(edition: BusinessEdition) {
  return z
    .object({
      search: z.string().trim().max(100, 'Keep the search under 100 characters.').optional(),
      status: z.enum(['active', 'inactive', 'all']).default('all'),
      productType: edition === 'agro-chemicals' ? z.enum(AGRO_PRODUCT_TYPES).optional() : z.never({ invalid_type_error: 'Not used in this edition.' }).optional(),
      classification: edition === 'drug-store' ? z.enum(PRESCRIPTION_CLASSES).optional() : z.never({ invalid_type_error: 'Not used in this edition.' }).optional(),
      sort: z.enum(PRODUCT_SORT_FIELDS).default('name'),
      direction: z.enum(['asc', 'desc']).default('asc'),
      page: z.coerce.number().int().min(1).max(100_000).default(1),
      pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE, `At most ${MAX_PAGE_SIZE} per page.`).default(20),
    })
    .strict();
}
export type ProductListQuery = z.infer<ReturnType<typeof productListQuerySchema>>;

/** Active products for other modules (the point of sale): a short search, never the whole catalogue. */
export const sellableQuerySchema = z
  .object({
    search: z.string().trim().min(1, 'Type part of a name, SKU or barcode.').max(100),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();
