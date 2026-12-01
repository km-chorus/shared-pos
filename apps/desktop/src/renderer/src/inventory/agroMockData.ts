/**
 * Fictional demonstration catalogue for the Agro-Chemicals edition. Brands, manufacturers, barcodes and staff
 * are invented; prices are illustrative GH₵ values. It is built by the same ledger builder as the Drug Store
 * catalogue, so receipts, adjustments and movements reconcile the same way.
 *
 * It covers what the shop sells: crop-protection chemicals in several package sizes, fertilizers by the bag,
 * seeds, and other inputs without batches or expiry. Batches include active, near-expiry, expired and
 * depleted lots, and fertilizers with batch numbers but no expiry date.
 */
import { buildMockInventory, daysFrom, type AdjustmentRow, type BatchRow, type ProductMockData } from './mockLedger.js';
import type { SaleLinePattern } from './salesMockData.js';
import type { AgroProductDetails, AgroProductType, Formulation, PackagingSize, Product, UnitOfMeasure } from './types.js';

type Tracking = 'batch-expiry' | 'batch-only' | 'none';

interface AgroRow {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  type: AgroProductType;
  brand: string | null;
  manufacturer: string | null;
  activeIngredient?: string;
  concentration?: string;
  formulation?: Formulation;
  strength?: string;
  packaging: PackagingSize | null;
  application?: string;
  cost: number;
  price: number;
  wholesale?: number;
  unit: UnitOfMeasure;
  reorder: number;
  tracking: Tracking;
  status?: 'active' | 'inactive';
  createdDaysAgo: number;
}

const L = (amount: number): PackagingSize => ({ amount, unit: 'L' });
const ml = (amount: number): PackagingSize => ({ amount, unit: 'ml' });
const kg = (amount: number): PackagingSize => ({ amount, unit: 'kg' });
const g = (amount: number): PackagingSize => ({ amount, unit: 'g' });

const rows: AgroRow[] = [
  // Herbicides: one product, three package sizes, each its own SKU and price.
  { id: 'agr-001', name: 'Weedkill 480 SL Herbicide', sku: 'WKL-480-500', barcode: '6037100110016', type: 'Herbicide', brand: 'Weedkill', manufacturer: 'Savanna CropCare Ltd', activeIngredient: 'Glyphosate (isopropylamine salt)', concentration: '480 g/L', formulation: 'SL', packaging: ml(500), application: 'Non-selective; annual and perennial weeds before planting', cost: 28, price: 38, unit: 'Bottle', reorder: 12, tracking: 'batch-expiry', createdDaysAgo: 170 },
  { id: 'agr-002', name: 'Weedkill 480 SL Herbicide', sku: 'WKL-480-1L', barcode: '6037100110023', type: 'Herbicide', brand: 'Weedkill', manufacturer: 'Savanna CropCare Ltd', activeIngredient: 'Glyphosate (isopropylamine salt)', concentration: '480 g/L', formulation: 'SL', packaging: L(1), application: 'Non-selective; annual and perennial weeds before planting', cost: 52, price: 70, wholesale: 64, unit: 'Bottle', reorder: 20, tracking: 'batch-expiry', createdDaysAgo: 170 },
  { id: 'agr-003', name: 'Weedkill 480 SL Herbicide', sku: 'WKL-480-5L', barcode: '6037100110030', type: 'Herbicide', brand: 'Weedkill', manufacturer: 'Savanna CropCare Ltd', activeIngredient: 'Glyphosate (isopropylamine salt)', concentration: '480 g/L', formulation: 'SL', packaging: L(5), application: 'Non-selective; annual and perennial weeds before planting', cost: 235, price: 310, wholesale: 290, unit: 'Jerrycan', reorder: 6, tracking: 'batch-expiry', createdDaysAgo: 170 },
  { id: 'agr-004', name: 'Weedkill 480 SL Herbicide', sku: 'WKL-480-20L', barcode: '6037100110047', type: 'Herbicide', brand: 'Weedkill', manufacturer: 'Savanna CropCare Ltd', activeIngredient: 'Glyphosate (isopropylamine salt)', concentration: '480 g/L', formulation: 'SL', packaging: L(20), application: 'Non-selective; annual and perennial weeds before planting', cost: 880, price: 1150, unit: 'Jerrycan', reorder: 2, tracking: 'batch-expiry', createdDaysAgo: 120 },
  { id: 'agr-005', name: 'Maizeguard 720 SL Selective Herbicide', sku: 'MZG-720-1L', barcode: '6037100110054', type: 'Herbicide', brand: 'Maizeguard', manufacturer: 'Volta Agro Products', activeIngredient: '2,4-D amine salt', concentration: '720 g/L', formulation: 'SL', packaging: L(1), application: 'Broadleaf weeds in maize and rice, after emergence', cost: 45, price: 62, unit: 'Bottle', reorder: 10, tracking: 'batch-expiry', createdDaysAgo: 160 },
  { id: 'agr-006', name: 'Pre-Max 500 SC Pre-emergence Herbicide', sku: 'PRM-500-1L', barcode: '6037100110061', type: 'Herbicide', brand: 'Pre-Max', manufacturer: 'Northern Fields Chemicals', activeIngredient: 'Atrazine', concentration: '500 g/L', formulation: 'SC', packaging: L(1), application: 'Pre-emergence weed control in maize', cost: 58, price: 78, unit: 'Bottle', reorder: 8, tracking: 'batch-expiry', createdDaysAgo: 140 },
  // Insecticides.
  { id: 'agr-007', name: 'Armyworm Shield 50 EC Insecticide', sku: 'AWS-050-250', barcode: '6037100120015', type: 'Insecticide', brand: 'Armyworm Shield', manufacturer: 'Savanna CropCare Ltd', activeIngredient: 'Emamectin benzoate', concentration: '50 g/L', formulation: 'EC', packaging: ml(250), application: 'Fall armyworm on maize; caterpillars on vegetables', cost: 34, price: 48, unit: 'Bottle', reorder: 15, tracking: 'batch-expiry', createdDaysAgo: 150 },
  { id: 'agr-008', name: 'Cypermex 10 EC Insecticide', sku: 'CYP-100-1L', barcode: '6037100120022', type: 'Insecticide', brand: 'Cypermex', manufacturer: 'Volta Agro Products', activeIngredient: 'Cypermethrin', concentration: '100 g/L', formulation: 'EC', packaging: L(1), application: 'Sucking and chewing insects on vegetables and cowpea', cost: 40, price: 55, unit: 'Bottle', reorder: 10, tracking: 'batch-expiry', createdDaysAgo: 165 },
  { id: 'agr-009', name: 'Cocoashield 200 SC Insecticide', sku: 'CCS-200-250', barcode: '6037100120039', type: 'Insecticide', brand: 'Cocoashield', manufacturer: 'Northern Fields Chemicals', activeIngredient: 'Imidacloprid', concentration: '200 g/L', formulation: 'SC', packaging: ml(250), application: 'Capsids (mirids) on cocoa', cost: 46, price: 64, unit: 'Bottle', reorder: 10, tracking: 'batch-expiry', createdDaysAgo: 130 },
  { id: 'agr-010', name: 'Cypermex 10 EC Insecticide', sku: 'CYP-100-10L', barcode: '6037100120046', type: 'Insecticide', brand: 'Cypermex', manufacturer: 'Volta Agro Products', activeIngredient: 'Cypermethrin', concentration: '100 g/L', formulation: 'EC', packaging: L(10), application: 'Sucking and chewing insects on vegetables and cowpea', cost: 360, price: 470, unit: 'Jerrycan', reorder: 2, tracking: 'batch-expiry', createdDaysAgo: 90 },
  // Fungicides: one sold in a custom 1 kg packet.
  { id: 'agr-011', name: 'Mancozeb 80 WP Fungicide', sku: 'MCZ-800-1KG', barcode: '6037100130014', type: 'Fungicide', brand: 'Agrozeb', manufacturer: 'Coastal Agro Inputs', activeIngredient: 'Mancozeb', concentration: '800 g/kg', formulation: 'WP', packaging: kg(1), application: 'Blights and leaf spots on tomato, pepper and potato', cost: 38, price: 52, unit: 'Packet', reorder: 12, tracking: 'batch-expiry', createdDaysAgo: 155 },
  { id: 'agr-012', name: 'Blightstop 72 WP Fungicide', sku: 'BLS-072-250G', barcode: '6037100130021', type: 'Fungicide', brand: 'Blightstop', manufacturer: 'Coastal Agro Inputs', activeIngredient: 'Metalaxyl + Mancozeb', concentration: '80 g/kg + 640 g/kg', formulation: 'WP', packaging: g(250), application: 'Black pod on cocoa; late blight on tomato', cost: 24, price: 34, unit: 'Sachet', reorder: 20, tracking: 'batch-expiry', createdDaysAgo: 145 },
  // Pesticide.
  { id: 'agr-013', name: 'Snailkill 5 GR Molluscicide', sku: 'SNK-050-500G', barcode: '6037100140013', type: 'Pesticide', brand: 'Snailkill', manufacturer: 'Northern Fields Chemicals', activeIngredient: 'Metaldehyde', concentration: '50 g/kg', formulation: 'GR', packaging: g(500), application: 'Snails and slugs in vegetable beds', cost: 18, price: 27, unit: 'Packet', reorder: 10, tracking: 'batch-expiry', createdDaysAgo: 100 },
  // Fertilizers: batch numbers, no expiry date.
  { id: 'agr-014', name: 'NPK 15-15-15 Compound Fertilizer', sku: 'NPK-151515-50', barcode: '6037100150012', type: 'Fertilizer', brand: 'Harvest Gold', manufacturer: 'Tema Fertilizer Company', strength: 'NPK 15-15-15', formulation: 'Granular', packaging: kg(50), application: 'Basal application for maize, rice and vegetables', cost: 390, price: 460, wholesale: 445, unit: 'Bag', reorder: 15, tracking: 'batch-only', createdDaysAgo: 170 },
  { id: 'agr-015', name: 'NPK 15-15-15 Compound Fertilizer', sku: 'NPK-151515-25', barcode: '6037100150029', type: 'Fertilizer', brand: 'Harvest Gold', manufacturer: 'Tema Fertilizer Company', strength: 'NPK 15-15-15', formulation: 'Granular', packaging: kg(25), application: 'Basal application for maize, rice and vegetables', cost: 205, price: 245, unit: 'Bag', reorder: 10, tracking: 'batch-only', createdDaysAgo: 170 },
  { id: 'agr-016', name: 'Urea 46% Nitrogen Fertilizer', sku: 'URE-46-50', barcode: '6037100150036', type: 'Fertilizer', brand: 'Harvest Gold', manufacturer: 'Tema Fertilizer Company', strength: 'N 46%', formulation: 'Prilled', packaging: kg(50), application: 'Top dressing for cereals', cost: 360, price: 425, unit: 'Bag', reorder: 12, tracking: 'batch-only', createdDaysAgo: 168 },
  { id: 'agr-017', name: 'Sulphate of Ammonia Fertilizer', sku: 'SOA-21-50', barcode: '6037100150043', type: 'Fertilizer', brand: 'Greenleaf', manufacturer: 'Coastal Agro Inputs', strength: 'N 21% + S 24%', formulation: 'Granular', packaging: kg(50), application: 'Top dressing; sulphur-demanding crops', cost: 280, price: 335, unit: 'Bag', reorder: 8, tracking: 'batch-only', createdDaysAgo: 150 },
  { id: 'agr-018', name: 'Boost 20-20-20 Foliar Fertilizer', sku: 'BST-202020-1L', barcode: '6037100150050', type: 'Fertilizer', brand: 'Boost', manufacturer: 'Volta Agro Products', strength: 'NPK 20-20-20 + trace elements', formulation: 'Liquid', packaging: L(1), application: 'Foliar feed for vegetables and fruit trees', cost: 42, price: 58, unit: 'Bottle', reorder: 10, tracking: 'batch-expiry', createdDaysAgo: 110 },
  // Seeds: germination falls with age, so they carry expiry dates.
  { id: 'agr-019', name: 'Obatanpa Maize Seed', sku: 'SDM-OBT-25', barcode: '6037100160011', type: 'Seed', brand: null, manufacturer: 'Akuapem Seed Company', packaging: kg(25), application: 'Maize, Obatanpa (open-pollinated, quality protein)', cost: 320, price: 390, unit: 'Bag', reorder: 6, tracking: 'batch-expiry', createdDaysAgo: 140 },
  { id: 'agr-020', name: 'Clemson Spineless Okra Seed', sku: 'SDO-CLS-100G', barcode: '6037100160028', type: 'Seed', brand: null, manufacturer: 'Akuapem Seed Company', packaging: g(100), application: 'Okra, Clemson Spineless', cost: 14, price: 22, unit: 'Packet', reorder: 20, tracking: 'batch-expiry', createdDaysAgo: 120 },
  { id: 'agr-021', name: 'Rano F1 Hybrid Tomato Seed', sku: 'SDT-RAN-10G', barcode: '6037100160035', type: 'Seed', brand: 'Rano', manufacturer: 'Coastal Agro Inputs', packaging: g(10), application: 'Tomato, Rano F1 hybrid', cost: 48, price: 68, unit: 'Packet', reorder: 10, tracking: 'batch-expiry', createdDaysAgo: 95 },
  // Other inputs: no batches, no expiry, no package size.
  { id: 'agr-022', name: 'Knapsack Sprayer 16 L', sku: 'EQP-KSP-16', barcode: '6037100170010', type: 'Other', brand: 'FieldPro', manufacturer: 'FieldPro Equipment', packaging: null, application: 'Manual pressure sprayer, 16 litres', cost: 165, price: 220, unit: 'Piece', reorder: 3, tracking: 'none', createdDaysAgo: 160 },
  { id: 'agr-023', name: 'Nitrile Chemical-Resistant Gloves', sku: 'PPE-GLV-NIT', barcode: '6037100170027', type: 'Other', brand: 'FieldPro', manufacturer: 'FieldPro Equipment', packaging: null, application: 'Protective gloves for mixing and spraying, one pair', cost: 12, price: 20, unit: 'Piece', reorder: 15, tracking: 'none', createdDaysAgo: 160 },
  // Withdrawn from sale: kept for history, never sold again.
  { id: 'agr-024', name: 'Endosulfan 35 EC Insecticide', sku: 'END-350-1L', barcode: null, type: 'Insecticide', brand: null, manufacturer: 'Volta Agro Products', activeIngredient: 'Endosulfan', concentration: '350 g/L', formulation: 'EC', packaging: L(1), application: 'Withdrawn: active ingredient banned', cost: 0, price: 1, unit: 'Bottle', reorder: 0, tracking: 'batch-expiry', status: 'inactive', createdDaysAgo: 175 },
];

/** [productId, batchNumber, quantity, manufacturedDaysAgo, expiresInDays, receivedDaysAgo] */
const batchRows: BatchRow[] = [
  ['agr-001', 'WK-24G03', 14, 210, 520, 120],
  ['agr-002', 'WK-24E18', 0, 300, 380, 160],     // sold through: depleted
  ['agr-002', 'WK-25A07', 26, 90, 640, 30],
  ['agr-003', 'WK-24F22', 5, 240, 470, 120],
  ['agr-004', 'WK-25A07', 3, 90, 640, 30],
  ['agr-005', 'MZ-24H09', 9, 190, 410, 100],
  ['agr-006', 'PM-24C14', 4, 400, 47, 140],      // within 60 days
  ['agr-006', 'PM-25B02', 6, 60, 690, 20],
  ['agr-007', 'AS-24D30', 7, 520, 12, 150],      // within 30 days
  ['agr-007', 'AS-25A21', 24, 70, 660, 25],
  ['agr-008', 'CX-23K15', 4, 760, -20, 165],     // expired on the shelf
  ['agr-008', 'CX-24J02', 11, 160, 560, 90],
  ['agr-009', 'CS-24G17', 13, 220, 500, 110],
  ['agr-010', 'CX-24J02', 2, 160, 560, 90],
  ['agr-011', 'MZ-24B26', 16, 330, 80, 155],     // within 90 days
  ['agr-012', 'BS-24E05', 9, 280, 52, 145],      // within 60 days
  ['agr-012', 'BS-25A15', 30, 50, 700, 18],
  ['agr-013', 'SK-24I11', 12, 180, 610, 100],
  ['agr-014', 'TFC-2408-115', 22, 120, null, 120],
  ['agr-014', 'TFC-2501-022', 30, 30, null, 18],
  ['agr-015', 'TFC-2408-116', 8, 120, null, 120],
  ['agr-016', 'TFC-2407-094', 9, 150, null, 160],
  ['agr-017', 'CAI-2409-301', 11, 110, null, 100],
  ['agr-018', 'BT-24F09', 6, 200, 25, 110],      // within 30 days
  ['agr-019', 'AKS-2024-M17', 4, 150, 60, 140],  // within 60 days
  ['agr-020', 'AKS-2024-O05', 18, 120, 75, 120], // within 90 days
  ['agr-020', 'AKS-2025-O01', 25, 30, 400, 18],
  ['agr-021', 'RN-24L03', 9, 100, 300, 95],
  ['agr-022', null, 7, null, null, 160],
  ['agr-023', null, 40, null, null, 160],
  ['agr-024', 'EN-22C04', 0, 980, -400, 175],    // withdrawn and disposed of
];

/** Lots bought at a different price from the product's current cost (older Weedkill, earlier NPK and urea deliveries). */
const batchCostOverrides: Record<string, number> = {
  'bat-001': 26.5,
  'bat-019': 375,
  'bat-022': 345,
};

/** Adjustments after delivery; received quantities are worked back from today's batch quantities. */
const adjustmentRows: AdjustmentRow[] = [
  ['bat-019', 'damaged', -1, 40, 'Bag torn during offloading'],
  ['bat-009', 'damaged', -1, 22, 'Bottle leaking at the cap'],
  ['bat-031', 'other', -6, 160, 'Returned to the distributor after the active ingredient was banned'],
  ['bat-024', 'returned', 1, 9, 'Unopened bottle returned by a farmer'],
  ['bat-029', 'correction', -2, 14, 'Count corrected after stock take'],
];

const staff = ['Shop owner', 'Kwabena Owusu', 'Abena Darko'];

export function createAgroMockData(now = new Date()): ProductMockData {
  const products: Product[] = rows.map((row) => {
    const createdAt = daysFrom(now, -row.createdDaysAgo, 10).toISOString();
    const agro: AgroProductDetails = {
      productType: row.type,
      brand: row.brand,
      activeIngredient: row.activeIngredient ?? null,
      concentration: row.concentration ?? null,
      formulation: row.formulation ?? null,
      strength: row.strength ?? null,
      packaging: row.packaging,
      application: row.application ?? null,
    };
    return {
      id: row.id,
      name: row.name,
      sku: row.sku,
      barcode: row.barcode,
      genericName: null,
      manufacturer: row.manufacturer,
      description: 'Demonstration product record.',
      imageUrl: null,
      thumbUrl: null,
      dosageStrength: null,
      dosageForm: null,
      packSize: null,
      unitsPerPack: null,
      prescriptionClass: 'not-applicable',
      purchaseCost: row.cost,
      sellingPrice: row.price,
      wholesalePrice: row.wholesale ?? null,
      minimumSellingPrice: null,
      taxSetting: 'not-configured',
      unit: row.unit,
      reorderLevel: row.reorder,
      minimumStockLevel: 0,
      trackExpiry: row.tracking === 'batch-expiry',
      trackBatches: row.tracking !== 'none',
      status: row.status ?? 'active',
      createdAt,
      updatedAt: createdAt,
      agro,
    };
  });

  return buildMockInventory({
    products,
    batchRows,
    batchCostOverrides,
    adjustmentRows,
    staff,
    extraActivity: [
      { id: 'act-upd-a01', productId: 'agr-014', type: 'updated', at: daysFrom(now, -35, 15).toISOString(), actor: 'Shop owner', summary: 'Selling price changed from GH₵445.00 to GH₵460.00' },
      { id: 'act-deact-a24', productId: 'agr-024', type: 'deactivated', at: daysFrom(now, -160, 10).toISOString(), actor: 'Shop owner', summary: 'Deactivated: active ingredient banned; remaining stock returned' },
    ],
  }, now);
}

/** What the demonstration sales contain, cycled through: [productId, packages sold]. */
export const AGRO_SALE_PATTERNS: SaleLinePattern[] = [
  [['agr-002', 2], ['agr-023', 1]],
  [['agr-014', 2]],
  [['agr-007', 3], ['agr-011', 1]],
  [['agr-016', 1], ['agr-005', 1]],
  [['agr-020', 4]],
  [['agr-003', 1], ['agr-022', 1]],
  [['agr-012', 5], ['agr-009', 1]],
  [['agr-019', 1], ['agr-015', 2]],
];
