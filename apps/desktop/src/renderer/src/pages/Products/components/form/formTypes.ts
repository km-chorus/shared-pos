import type { FieldMessages, ProductField, ProductFormValues } from '../../utils/productValidation.js';

export interface SectionProps {
  values: ProductFormValues;
  /** Only messages the user should see now: touched fields, or every field after a save attempt. */
  errors: FieldMessages;
  warnings: FieldMessages;
  onChange: <K extends ProductField>(field: K, value: ProductFormValues[K]) => void;
  /** Several fields in one update; separate onChange calls in one handler would overwrite each other. */
  onPatch: (patch: Partial<ProductFormValues>) => void;
  onBlur: (field: ProductField) => void;
}

export const fieldId = (field: ProductField): string => `product-${field}`;

export const FIELD_LABELS: Record<ProductField, string> = {
  name: 'Product name',
  sku: 'SKU / product code',
  barcode: 'Barcode',
  genericName: 'Generic name',
  manufacturer: 'Brand or manufacturer',
  description: 'Description',
  imageUrl: 'Product photo',
  imageToken: 'Product photo',
  dosageStrength: 'Dosage strength',
  dosageForm: 'Dosage form',
  packSize: 'Pack size',
  unitsPerPack: 'Units per pack',
  prescriptionClass: 'Classification',
  purchaseCost: 'Purchase cost',
  sellingPrice: 'Selling price',
  wholesalePrice: 'Wholesale price',
  minimumSellingPrice: 'Minimum selling price',
  taxSetting: 'Tax',
  unit: 'Unit of measure',
  reorderLevel: 'Reorder level',
  minimumStockLevel: 'Minimum stock level',
  trackExpiry: 'Track expiry dates',
  trackBatches: 'Track batches',
  status: 'Product status',
  productType: 'Product type',
  brand: 'Brand',
  activeIngredient: 'Active ingredient',
  concentration: 'Concentration',
  formulation: 'Formulation',
  strength: 'Nutrient grade',
  packagingPreset: 'Package size',
  packagingAmount: 'Package amount',
  packagingUnit: 'Package unit',
  application: 'Use',
};
