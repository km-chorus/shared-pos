/**
 * Inventory types shared by Products, Stock management and the Dashboard.
 *
 * A Product holds permanent, product-level information that applies to every unit of it.
 * A ProductBatch holds what belongs to one delivery: batch number, dates and quantity.
 * Batches are created by Stock receiving, never by the product form.
 * Every change to a batch quantity is recorded as a StockMovement; movements are never edited or deleted.
 */

export type ProductStatus = 'active' | 'inactive';

export const DOSAGE_FORMS = [
  'Tablet',
  'Capsule',
  'Syrup',
  'Suspension',
  'Injection',
  'Cream',
  'Ointment',
  'Drops',
  'Sachet',
  'Solution',
  'Inhaler',
  'Other',
] as const;
export type DosageForm = (typeof DOSAGE_FORMS)[number];

export const PRESCRIPTION_CLASSES = {
  'not-applicable': 'Not applicable',
  otc: 'Over the counter',
  'pharmacy-only': 'Pharmacy medicine',
  'prescription-only': 'Prescription only',
} as const;
export type PrescriptionClass = keyof typeof PRESCRIPTION_CLASSES;

/** No tax rate is assumed; rates are configured in Settings once the owner confirms them. */
export const TAX_SETTINGS = {
  'not-configured': 'Not configured',
  exempt: 'Exempt',
  taxable: 'Taxable (rate set in Settings)',
} as const;
export type TaxSetting = keyof typeof TAX_SETTINGS;

/** Units a Drug Store product is counted in. */
export const UNITS_OF_MEASURE = ['Pack', 'Box', 'Bottle', 'Strip', 'Sachet', 'Tube', 'Piece', 'Vial'] as const;
/** Units an Agro-Chemicals product is counted in: each is one package as sold. */
export const AGRO_UNITS_OF_MEASURE = ['Bottle', 'Jerrycan', 'Bag', 'Sachet', 'Packet', 'Tin', 'Carton', 'Drum', 'Piece'] as const;
/** Supermarket (MartStock): the unit stock is counted in. Same list as the API's SUPERMARKET_UNITS. */
export const SUPERMARKET_UNITS_OF_MEASURE = ['Piece', 'Pack', 'Bottle', 'Can', 'Box', 'Carton', 'Bag', 'Sachet', 'Packet', 'Tin', 'Jar', 'Tube', 'Roll', 'Loaf', 'Dozen'] as const;
export type UnitOfMeasure = (typeof UNITS_OF_MEASURE)[number] | (typeof AGRO_UNITS_OF_MEASURE)[number] | (typeof SUPERMARKET_UNITS_OF_MEASURE)[number];

export interface Product {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  genericName: string | null;
  manufacturer: string | null;
  description: string | null;
  /** The product photo (Supermarket edition): pos-image: addresses served by Electron main, or null. */
  imageUrl: string | null;
  thumbUrl: string | null;

  dosageStrength: string | null;
  dosageForm: DosageForm | null;
  packSize: string | null;
  unitsPerPack: number | null;
  prescriptionClass: PrescriptionClass;

  purchaseCost: number;
  sellingPrice: number;
  wholesalePrice: number | null;
  minimumSellingPrice: number | null;
  taxSetting: TaxSetting;

  unit: UnitOfMeasure;
  reorderLevel: number;
  minimumStockLevel: number;
  trackExpiry: boolean;
  trackBatches: boolean;

  status: ProductStatus;
  createdAt: string;
  updatedAt: string;
  /** Agricultural details; set for every Agro-Chemicals product and null in the Drug Store edition. */
  agro: AgroProductDetails | null;
}

/* ---------- Agro-Chemicals product details ---------- */

export const AGRO_PRODUCT_TYPES = ['Herbicide', 'Insecticide', 'Fungicide', 'Pesticide', 'Fertilizer', 'Seed', 'Other'] as const;
export type AgroProductType = (typeof AGRO_PRODUCT_TYPES)[number];

/** Crop-protection chemicals: these carry an active ingredient, its concentration and a formulation. */
export const CROP_PROTECTION_TYPES: readonly AgroProductType[] = ['Herbicide', 'Insecticide', 'Fungicide', 'Pesticide'];

/** Standard pesticide formulation codes, as printed on the label. */
export const PESTICIDE_FORMULATIONS = {
  EC: 'EC · Emulsifiable concentrate',
  SC: 'SC · Suspension concentrate',
  SL: 'SL · Soluble liquid',
  WP: 'WP · Wettable powder',
  WG: 'WG · Water-dispersible granules',
  GR: 'GR · Granules',
  OD: 'OD · Oil dispersion',
  CS: 'CS · Capsule suspension',
  ULV: 'ULV · Ultra-low volume liquid',
} as const;
export const FERTILIZER_FORMS = {
  Granular: 'Granular',
  Prilled: 'Prilled',
  Liquid: 'Liquid',
  'Water-soluble': 'Water-soluble powder',
} as const;
export type Formulation = keyof typeof PESTICIDE_FORMULATIONS | keyof typeof FERTILIZER_FORMS;

export const PACKAGING_UNITS = ['ml', 'L', 'g', 'kg'] as const;
export type PackagingUnit = (typeof PACKAGING_UNITS)[number];

/** What one package holds, for example 1 L or 50 kg. Stock is counted in packages, never in litres or kilograms. */
export interface PackagingSize {
  amount: number;
  unit: PackagingUnit;
}

export interface AgroProductDetails {
  productType: AgroProductType;
  brand: string | null;
  /** Crop protection only, for example Glyphosate. */
  activeIngredient: string | null;
  /** Crop protection only, for example 480 g/L. */
  concentration: string | null;
  formulation: Formulation | null;
  /** Fertilizer nutrient grade, for example NPK 15-15-15. */
  strength: string | null;
  /** Null only for Other inputs sold without a stated size. */
  packaging: PackagingSize | null;
  /** What it is used for: target pests or weeds, crops, or a seed variety. */
  application: string | null;
}

/** One received lot of a product. Quantity is in the product's unit of measure. */
export interface ProductBatch {
  id: string;
  productId: string;
  /** Null for stock of a product that does not track batches. */
  batchNumber: string | null;
  quantity: number;
  manufactureDate: string | null;
  /** Date only (YYYY-MM-DD). Null when the product does not track expiry. */
  expiryDate: string | null;
  /** Cost per unit actually paid for this batch; inventory value uses it, not the product's current cost. */
  unitCost: number;
  receivedAt: string;
  /** The receipt that created the batch. */
  receiptId: string;
  /** Set by the owner: quarantined and recalled batches are never sold. Missing means active. */
  status?: 'active' | 'quarantined' | 'recalled';
  /** Batch-specific selling price; null or missing means the product's price. */
  sellingPrice?: number | null;
  supplierName?: string | null;
  initialQuantity?: number;
  /** Sent back with edits so a stale screen can't overwrite newer data. */
  version?: number;
}

/** Changes to the product record itself. Stock changes are StockMovements. */
export type ProductActivityType = 'created' | 'updated' | 'activated' | 'deactivated';

export interface ProductActivity {
  id: string;
  productId: string;
  type: ProductActivityType;
  at: string;
  actor: string;
  summary: string;
}

/** One goods-received record: a delivery of one or more products. */
export interface StockReceipt {
  id: string;
  /** Human-readable number, for example GRN-0007. */
  reference: string;
  /** Date only (YYYY-MM-DD): when the goods arrived. */
  receivedDate: string;
  /** Plain text; there are no supplier profiles. */
  supplierName: string | null;
  purchaseReference: string | null;
  notes: string | null;
  recordedAt: string;
  actor: string;
  lines: StockReceiptLine[];
}

export interface StockReceiptLine {
  productId: string;
  batchId: string;
  quantity: number;
  unitCost: number;
}

export const ADJUSTMENT_TYPES = {
  damaged: 'Damaged stock',
  expired: 'Expired stock',
  lost: 'Lost stock',
  correction: 'Stock correction',
  returned: 'Returned stock',
  other: 'Other',
} as const;
export type AdjustmentType = keyof typeof ADJUSTMENT_TYPES;
export type AdjustmentDirection = 'increase' | 'decrease';

export const MOVEMENT_TYPES = {
  received: 'Stock received',
  adjustment: 'Stock adjustment',
  damaged: 'Damaged stock',
  expired: 'Expired stock',
  returned: 'Returned stock',
  other: 'Other',
  sold: 'Sale',
} as const;
export type MovementType = keyof typeof MOVEMENT_TYPES;

/**
 * A read-only entry in the stock ledger. Quantities are in the product's unit;
 * previous and new stock are the product's total on hand (all batches, expired included).
 */
export interface StockMovement {
  id: string;
  at: string;
  productId: string;
  batchId: string | null;
  type: MovementType;
  /** Set for adjustments, so "Lost stock" stays visible under the "Stock adjustment" movement type. */
  adjustmentType: AdjustmentType | null;
  quantityIn: number;
  quantityOut: number;
  previousStock: number;
  newStock: number;
  /** GRN-0007 for receipts, ADJ-0003 for adjustments. */
  reference: string;
  notes: string | null;
  actor: string;
}

/* ---------- Sales ---------- */

/**
 * The only ways a customer can pay: cash, or Mobile Money (MoMo) that the owner confirms by hand.
 * Payment is recorded, never processed: the app never contacts a bank or the Mobile Money network.
 */
export const PAYMENT_METHODS = ['Cash', 'Mobile Money'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * Methods the store no longer accepts. No new sale can use them. A record that already carries one
 * keeps it exactly as recorded (it is never converted) and is labelled as no longer accepted.
 * The current data contains none.
 */
export const RETIRED_PAYMENT_METHODS = ['Card', 'Other'] as const;
export type RetiredPaymentMethod = (typeof RETIRED_PAYMENT_METHODS)[number];
/** Any method a stored sale may carry. */
export type RecordedPaymentMethod = PaymentMethod | RetiredPaymentMethod;

export function isPaymentMethod(value: unknown): value is PaymentMethod {
  return (PAYMENT_METHODS as readonly unknown[]).includes(value);
}

export function isRecordedPaymentMethod(value: unknown): value is RecordedPaymentMethod {
  return isPaymentMethod(value) || (RETIRED_PAYMENT_METHODS as readonly unknown[]).includes(value);
}

/** How a payment method is shown everywhere: on screen, on receipts and in exports. */
export function paymentMethodLabel(method: RecordedPaymentMethod, note: string | null = null): string {
  if (isPaymentMethod(method)) return method;
  return `${method}${method === 'Other' && note ? `: ${note}` : ''} (no longer accepted)`;
}

/** Units of one sale line taken from one batch, chosen first expired, first out. */
export interface SaleAllocation {
  batchId: string;
  batchNumber: string | null;
  expiryDate: string | null;
  quantity: number;
  /** What the batch cost per unit, so profit uses the real cost of what was sold. */
  unitCost: number;
}

export interface SaleLine {
  productId: string;
  /** Name and SKU as they were at the time of sale, so receipts never change afterwards. */
  productName: string;
  sku: string;
  /** Package size as sold, for example 1 L; null when the product has none (all Drug Store products). */
  packaging: string | null;
  quantity: number;
  unitPrice: number;
  /** Average cost per unit across the allocated batches. */
  unitCost: number;
  lineTotal: number;
  /** Empty only for the demonstration sales that predate stock tracking. */
  allocations: SaleAllocation[];
}

/**
 * Only "Completed" is ever recorded today: the POS saves a sale once payment is taken, and nothing
 * cancels or refunds one yet. The other values are reserved so Sales History, the dashboard and
 * exports already treat them correctly (only Completed sales count towards takings) when those
 * workflows are built. A sale record is never deleted and its amounts are never edited.
 */
export const SALE_STATUSES = ['Completed', 'Pending', 'Cancelled', 'Refunded'] as const;
export type SaleStatus = (typeof SALE_STATUSES)[number];

export interface SaleRecord {
  id: string;
  /** Printed on the receipt, for example DS-026028. */
  receiptNumber: string;
  soldAt: string;
  lines: SaleLine[];
  subtotal: number;
  /** Always 0 until a discount policy exists; kept so receipts and reports already have the field. */
  discount: number;
  totalAmount: number;
  /** Cash or Mobile Money for every sale made now; a retired method only on a record that already had one. */
  paymentMethod: RecordedPaymentMethod;
  amountReceived: number;
  changeGiven: number;
  /** Optional Mobile Money transaction ID the cashier typed in; never verified by the app. */
  paymentReference: string | null;
  /** Only on retired "Other" records, which described how the customer paid. Always null for new sales. */
  paymentNote: string | null;
  cashier: string;
  status: SaleStatus;
}

