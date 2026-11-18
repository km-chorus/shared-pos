import { PACKAGING_PRESETS, packagingKey } from '../../../inventory/packaging.js';
import {
  AGRO_PRODUCT_TYPES,
  CROP_PROTECTION_TYPES,
  FERTILIZER_FORMS,
  PACKAGING_UNITS,
  PESTICIDE_FORMULATIONS,
  type AgroProductDetails,
  type AgroProductType,
  type Formulation,
  type PackagingUnit,
  type UnitOfMeasure,
} from '../../../inventory/types.js';

/**
 * Agricultural product fields for the Agro-Chemicals edition. Which fields a product shows, and which it
 * must have, depend on its type: a herbicide needs its active ingredient and formulation, a fertilizer its
 * nutrient grade, a seed its crop. Nothing irrelevant is asked for or stored.
 */

/** The form's agricultural values, as typed. */
export interface AgroFormValues {
  productType: AgroProductType | '';
  brand: string;
  activeIngredient: string;
  concentration: string;
  formulation: Formulation | '';
  strength: string;
  /** A preset key such as "1 L", "other" for a custom size, or '' when none is chosen. */
  packagingPreset: string;
  packagingAmount: string;
  packagingUnit: PackagingUnit;
  application: string;
}

export type AgroField = keyof AgroFormValues;

export const EMPTY_AGRO_FORM: AgroFormValues = {
  productType: '', brand: '', activeIngredient: '', concentration: '', formulation: '', strength: '',
  packagingPreset: '', packagingAmount: '', packagingUnit: 'L', application: '',
};

export const OTHER_PACKAGING = 'other';

export type FieldNeed = 'required' | 'optional' | 'hidden';

export interface AgroFieldPlan {
  activeIngredient: FieldNeed;
  concentration: FieldNeed;
  formulation: FieldNeed;
  strength: FieldNeed;
  packaging: FieldNeed;
  application: FieldNeed;
  /** The formulation list that applies, if any. */
  formulations: Record<string, string> | null;
  /** How the application field is labelled for this type. */
  applicationLabel: string;
  applicationPlaceholder: string;
}

const isCropProtection = (type: AgroProductType | '') => type !== '' && CROP_PROTECTION_TYPES.includes(type);

/** Which agricultural fields a product of this type shows and needs. */
export function agroFieldPlan(type: AgroProductType | ''): AgroFieldPlan {
  if (isCropProtection(type)) {
    return {
      activeIngredient: 'required', concentration: 'required', formulation: 'required', strength: 'hidden', packaging: 'required', application: 'optional',
      formulations: PESTICIDE_FORMULATIONS, applicationLabel: 'Use / target', applicationPlaceholder: type === 'Herbicide' ? 'e.g. Broadleaf weeds and grasses, pre-planting' : 'e.g. Fall armyworm on maize',
    };
  }
  switch (type) {
    case 'Fertilizer':
      return {
        activeIngredient: 'hidden', concentration: 'hidden', formulation: 'optional', strength: 'required', packaging: 'required', application: 'optional',
        formulations: FERTILIZER_FORMS, applicationLabel: 'Crops / use', applicationPlaceholder: 'e.g. Basal application for maize and vegetables',
      };
    case 'Seed':
      return {
        activeIngredient: 'hidden', concentration: 'hidden', formulation: 'hidden', strength: 'hidden', packaging: 'required', application: 'required',
        formulations: null, applicationLabel: 'Crop and variety', applicationPlaceholder: 'e.g. Maize, Obatanpa (open-pollinated)',
      };
    case 'Other':
      return {
        activeIngredient: 'optional', concentration: 'hidden', formulation: 'hidden', strength: 'hidden', packaging: 'optional', application: 'optional',
        formulations: null, applicationLabel: 'Use', applicationPlaceholder: 'e.g. Knapsack sprayer, 16 litres',
      };
    default:
      return {
        activeIngredient: 'hidden', concentration: 'hidden', formulation: 'hidden', strength: 'hidden', packaging: 'hidden', application: 'hidden',
        formulations: null, applicationLabel: 'Use', applicationPlaceholder: '',
      };
  }
}

/**
 * Sensible starting values when a type is chosen: chemicals and seeds track batches and expiry, fertilizers
 * track batches only, other inputs neither; and a usual counting unit. The owner can change any of them.
 */
export function agroTypeDefaults(type: AgroProductType): { trackBatches: boolean; trackExpiry: boolean; unit: UnitOfMeasure } {
  if (isCropProtection(type)) return { trackBatches: true, trackExpiry: true, unit: 'Bottle' };
  if (type === 'Fertilizer') return { trackBatches: true, trackExpiry: false, unit: 'Bag' };
  if (type === 'Seed') return { trackBatches: true, trackExpiry: true, unit: 'Packet' };
  return { trackBatches: false, trackExpiry: false, unit: 'Piece' };
}

const AMOUNT = /^\d+(\.\d{1,3})?$/;

export function validateAgroFields(values: AgroFormValues): Partial<Record<AgroField, string>> {
  const errors: Partial<Record<AgroField, string>> = {};
  if (!values.productType) { errors.productType = 'Choose the product type.'; return errors; }
  if (!AGRO_PRODUCT_TYPES.includes(values.productType)) { errors.productType = 'Choose a product type from the list.'; return errors; }
  const plan = agroFieldPlan(values.productType);
  const need = (field: 'activeIngredient' | 'concentration' | 'strength' | 'application', text: string, message: string, max: number) => {
    if (plan[field] === 'hidden') return;
    if (plan[field] === 'required' && !text.trim()) errors[field] = message;
    else if (text.trim().length > max) errors[field] = `Keep it under ${max} characters.`;
  };
  need('activeIngredient', values.activeIngredient, 'Enter the active ingredient, as printed on the label.', 80);
  need('concentration', values.concentration, 'Enter the concentration, for example 480 g/L.', 40);
  need('strength', values.strength, 'Enter the nutrient grade, for example NPK 15-15-15.', 40);
  need('application', values.application, plan.applicationLabel === 'Crop and variety' ? 'Enter the crop and variety.' : 'Describe the use.', 120);
  if (plan.formulation !== 'hidden') {
    if (values.formulation && !(plan.formulations && values.formulation in plan.formulations)) errors.formulation = 'Choose a formulation from the list.';
    else if (!values.formulation && plan.formulation === 'required') errors.formulation = 'Choose the formulation printed on the label.';
  }
  if (values.brand.trim().length > 80) errors.brand = 'Keep it under 80 characters.';

  if (plan.packaging !== 'hidden') {
    if (values.packagingPreset === OTHER_PACKAGING) {
      const amount = values.packagingAmount.trim();
      if (!amount) errors.packagingAmount = 'Enter how much one package holds.';
      else if (!AMOUNT.test(amount) || Number(amount) <= 0) errors.packagingAmount = 'Enter a number above zero, for example 2.5.';
      else if (Number(amount) > 100_000) errors.packagingAmount = 'That is more than any package holds.';
      if (!PACKAGING_UNITS.includes(values.packagingUnit)) errors.packagingUnit = 'Choose ml, L, g or kg.';
    } else if (values.packagingPreset) {
      if (!PACKAGING_PRESETS.some((preset) => packagingKey(preset) === values.packagingPreset)) errors.packagingPreset = 'Choose a package size from the list.';
    } else if (plan.packaging === 'required') {
      errors.packagingPreset = 'Choose the package size.';
    }
  }
  return errors;
}

const text = (value: string) => (value.trim() === '' ? null : value.trim());

/** The stored details for valid form values. Fields the type does not use are stored as null. */
export function agroFormToDetails(values: AgroFormValues): AgroProductDetails {
  const type = values.productType as AgroProductType;
  const plan = agroFieldPlan(type);
  const keep = (need: FieldNeed, value: string) => (need === 'hidden' ? null : text(value));
  const preset = PACKAGING_PRESETS.find((size) => packagingKey(size) === values.packagingPreset);
  return {
    productType: type,
    brand: text(values.brand),
    activeIngredient: keep(plan.activeIngredient, values.activeIngredient),
    concentration: keep(plan.concentration, values.concentration),
    formulation: plan.formulation === 'hidden' || !values.formulation ? null : values.formulation,
    strength: keep(plan.strength, values.strength),
    packaging: plan.packaging === 'hidden' ? null
      : preset ? { ...preset }
        : values.packagingPreset === OTHER_PACKAGING ? { amount: Number(values.packagingAmount.trim()), unit: values.packagingUnit } : null,
    application: keep(plan.application, values.application),
  };
}

export function agroDetailsToForm(details: AgroProductDetails | null): AgroFormValues {
  if (!details) return { ...EMPTY_AGRO_FORM };
  const preset = details.packaging ? PACKAGING_PRESETS.find((size) => size.amount === details.packaging!.amount && size.unit === details.packaging!.unit) : undefined;
  return {
    productType: details.productType,
    brand: details.brand ?? '',
    activeIngredient: details.activeIngredient ?? '',
    concentration: details.concentration ?? '',
    formulation: details.formulation ?? '',
    strength: details.strength ?? '',
    packagingPreset: !details.packaging ? '' : preset ? packagingKey(preset) : OTHER_PACKAGING,
    packagingAmount: details.packaging && !preset ? String(details.packaging.amount) : '',
    packagingUnit: details.packaging?.unit ?? 'L',
    application: details.application ?? '',
  };
}
