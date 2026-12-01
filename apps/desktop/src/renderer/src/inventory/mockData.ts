/**
 * Fictional demonstration catalogue for the Drug Store edition.
 * Manufacturers, barcodes and staff names are invented; prices are illustrative GH₵ values.
 * Dates are generated relative to "now" so expiry and low-stock states stay meaningful.
 */
import { buildMockInventory, daysFrom, type AdjustmentRow, type BatchRow, type ProductMockData } from './mockLedger.js';
import type { DosageForm, PrescriptionClass, Product, TaxSetting, UnitOfMeasure } from './types.js';

export type { ProductMockData } from './mockLedger.js';

type Row = [
  id: string,
  name: string,
  sku: string,
  barcode: string | null,
  genericName: string | null,
  manufacturer: string | null,
  dosageStrength: string | null,
  dosageForm: DosageForm | null,
  packSize: string | null,
  unitsPerPack: number | null,
  prescriptionClass: PrescriptionClass,
  purchaseCost: number,
  sellingPrice: number,
  wholesalePrice: number | null,
  unit: UnitOfMeasure,
  reorderLevel: number,
  minimumStockLevel: number,
  tracking: 'batch-expiry' | 'none',
  status: 'active' | 'inactive',
  createdDaysAgo: number,
];

const rows: Row[] = [
  ['prd-001', 'Paracetamol 500mg Tablets', 'PCM-500-T', '6034000120013', 'Paracetamol', 'Kumasi Generics Ltd', '500mg', 'Tablet', '10 × 10 tablets', 100, 'otc', 11.25, 18.5, 16, 'Box', 20, 8, 'batch-expiry', 'active', 160],
  ['prd-002', 'Ibuprofen 400mg Tablets', 'IBU-400-T', '6034000120020', 'Ibuprofen', 'Volta Laboratories', '400mg', 'Tablet', '2 × 10 tablets', 20, 'pharmacy-only', 6.8, 12, null, 'Pack', 15, 5, 'batch-expiry', 'active', 158],
  ['prd-003', 'Diclofenac Gel 1%', 'DCL-GEL-50', '6034000120037', 'Diclofenac sodium', 'Coastline Healthcare', '1%', 'Cream', '50 g tube', 1, 'pharmacy-only', 14, 24, null, 'Tube', 8, 3, 'batch-expiry', 'active', 150],
  ['prd-004', 'Amoxicillin 500mg Capsules', 'AMX-500-C', '6034000130012', 'Amoxicillin', 'Northgate Pharmaceuticals', '500mg', 'Capsule', '10 × 10 capsules', 100, 'prescription-only', 27, 42, 38, 'Box', 15, 6, 'batch-expiry', 'active', 160],
  ['prd-005', 'Amoxicillin 250mg/5ml Suspension', 'AMX-250-S', '6034000130029', 'Amoxicillin', 'Northgate Pharmaceuticals', '250mg/5ml', 'Suspension', '100 ml bottle', 1, 'prescription-only', 18, 30, null, 'Bottle', 10, 4, 'batch-expiry', 'active', 140],
  ['prd-006', 'Ciprofloxacin 500mg Tablets', 'CIP-500-T', null, 'Ciprofloxacin', null, '500mg', 'Tablet', '10 tablets', 10, 'prescription-only', 15, 26, null, 'Strip', 10, 4, 'batch-expiry', 'active', 90],
  ['prd-007', 'Metronidazole 400mg Tablets', 'MTZ-400-T', '6034000130043', 'Metronidazole', 'Kumasi Generics Ltd', '400mg', 'Tablet', '21 tablets', 21, 'prescription-only', 9.5, 16, null, 'Pack', 12, 5, 'batch-expiry', 'active', 132],
  ['prd-008', 'Vitamin C 1000mg Tablets', 'VTC-1000-T', '6034000140011', 'Ascorbic acid', 'Coastline Healthcare', '1000mg', 'Tablet', '30 tablets', 30, 'otc', 15, 25, 22, 'Bottle', 18, 6, 'batch-expiry', 'active', 155],
  ['prd-009', 'Multivitamin Tablets', 'MVT-30-T', '6034000140028', 'Multivitamin', 'Volta Laboratories', null, 'Tablet', '30 tablets', 30, 'otc', 22, 38, 34, 'Bottle', 15, 5, 'batch-expiry', 'active', 150],
  ['prd-010', 'Folic Acid 5mg Tablets', 'FOL-5-T', '6034000140035', 'Folic acid', 'Kumasi Generics Ltd', '5mg', 'Tablet', '100 tablets', 100, 'pharmacy-only', 5, 9, null, 'Bottle', 10, 4, 'batch-expiry', 'active', 120],
  ['prd-011', 'Zinc 20mg Dispersible Tablets', 'ZNC-20-T', '6034000140042', 'Zinc sulfate', null, '20mg', 'Tablet', '10 tablets', 10, 'otc', 4, 7.5, null, 'Strip', 20, 8, 'batch-expiry', 'inactive', 110],
  ['prd-012', 'Cough Syrup 100ml', 'CSY-100-S', '6034000150010', 'Dextromethorphan', 'Coastline Healthcare', '15mg/5ml', 'Syrup', '100 ml bottle', 1, 'pharmacy-only', 19, 32, 29, 'Bottle', 12, 4, 'batch-expiry', 'active', 145],
  ['prd-013', 'Paediatric Paracetamol Syrup', 'PCM-120-S', '6034000120044', 'Paracetamol', 'Kumasi Generics Ltd', '120mg/5ml', 'Syrup', '100 ml bottle', 1, 'otc', 8.5, 15, 13.5, 'Bottle', 15, 6, 'batch-expiry', 'active', 140],
  ['prd-014', 'Honey and Lemon Throat Lozenges', 'LOZ-24', '6034000150027', null, 'Volta Laboratories', null, 'Other', '24 lozenges', 24, 'otc', 6, 11, null, 'Pack', 10, 4, 'batch-expiry', 'active', 100],
  ['prd-015', 'Cetirizine 10mg Tablets', 'CTZ-10-T', '6034000160019', 'Cetirizine', 'Northgate Pharmaceuticals', '10mg', 'Tablet', '10 tablets', 10, 'otc', 7, 14, 12.5, 'Strip', 16, 6, 'batch-expiry', 'active', 152],
  ['prd-016', 'Loratadine 10mg Tablets', 'LOR-10-T', null, 'Loratadine', 'Northgate Pharmaceuticals', '10mg', 'Tablet', '10 tablets', 10, 'otc', 6.5, 12.5, null, 'Strip', 10, 4, 'batch-expiry', 'active', 60],
  ['prd-017', 'Antacid Suspension 200ml', 'ANT-200-S', '6034000170018', 'Magnesium and aluminium hydroxide', 'Coastline Healthcare', '400mg/5ml', 'Suspension', '200 ml bottle', 1, 'otc', 16, 27, 24, 'Bottle', 15, 5, 'batch-expiry', 'active', 148],
  ['prd-018', 'Omeprazole 20mg Capsules', 'OMP-20-C', '6034000170025', 'Omeprazole', 'Volta Laboratories', '20mg', 'Capsule', '14 capsules', 14, 'pharmacy-only', 12, 21, null, 'Pack', 10, 4, 'batch-expiry', 'active', 125],
  ['prd-019', 'ORS Sachets', 'ORS-SCH', '6034000180017', 'Oral rehydration salts', 'Kumasi Generics Ltd', '20.5g', 'Sachet', 'Single sachet', 1, 'otc', 4.2, 8.5, 7.5, 'Sachet', 24, 10, 'batch-expiry', 'active', 160],
  ['prd-020', 'Antiseptic Solution 500ml', 'ATS-500', '6034000190016', 'Chloroxylenol', 'Coastline Healthcare', '4.8% w/v', 'Solution', '500 ml bottle', 1, 'not-applicable', 21, 35, 31, 'Bottle', 8, 3, 'batch-expiry', 'active', 138],
  ['prd-021', 'Hydrogen Peroxide 6% Solution', 'HPX-200', '6034000190023', 'Hydrogen peroxide', null, '6%', 'Solution', '200 ml bottle', 1, 'not-applicable', 7, 12, null, 'Bottle', 6, 2, 'batch-expiry', 'active', 80],
  ['prd-022', 'Adhesive Bandages, Assorted', 'BND-ASST', '6034000190030', null, 'Volta Laboratories', null, null, 'Box of 100', 100, 'not-applicable', 9, 16, null, 'Box', 10, 4, 'none', 'active', 130],
  ['prd-023', 'Digital Thermometer', 'THM-DIG', '6034000200012', null, 'Northgate Medical', null, null, 'Single unit', 1, 'not-applicable', 28, 45, 40, 'Piece', 5, 2, 'none', 'active', 118],
  ['prd-024', 'Hand Sanitiser 250ml', 'HSN-250', '6034000210011', 'Ethanol 70% v/v', 'Coastline Healthcare', '70% v/v', 'Solution', '250 ml bottle', 1, 'not-applicable', 13, 22, null, 'Bottle', 10, 4, 'batch-expiry', 'active', 96],
  ['prd-025', 'Surgical Face Masks', 'MSK-50', null, null, null, null, null, 'Box of 50', 50, 'not-applicable', 18, 30, null, 'Box', 6, 2, 'none', 'inactive', 70],
];


const batchRows: BatchRow[] = [
  ['prd-001', 'PCM-24A08', 8, 400, 18, 150],
  ['prd-001', 'PCM-24C15', 10, 200, 520, 30],
  ['prd-002', 'IBU-24B02', 22, 300, 410, 90],
  ['prd-003', 'DCL-24A11', 9, 380, 260, 120],
  ['prd-004', 'AMX-24B11', 6, 320, 42, 140],
  ['prd-004', 'AMX-24D02', 6, 120, 610, 20],
  ['prd-005', 'AMS-24C05', 4, 150, 75, 60],
  ['prd-006', 'CIP-24D19', 0, 90, 540, 45],
  ['prd-007', 'MTZ-24B27', 17, 260, 330, 100],
  ['prd-008', 'VTC-24C03', 11, 280, 76, 110],
  ['prd-008', 'VTC-24E10', 20, 60, 700, 14],
  ['prd-009', 'MVT-24E02', 7, 700, -6, 150],
  ['prd-009', 'MVT-25A01', 27, 90, 640, 25],
  ['prd-010', 'FOL-24A20', 34, 300, 480, 115],
  ['prd-011', 'ZNC-23K04', 12, 600, 120, 105],
  ['prd-012', 'CSY-24D07', 4, 500, 9, 140],
  ['prd-012', 'CSY-25A12', 5, 70, 690, 10],
  ['prd-013', 'PCS-24C30', 14, 210, 300, 90],
  ['prd-014', 'LOZ-24D18', 26, 120, 560, 60],
  ['prd-015', 'CTZ-24B09', 42, 240, 450, 120],
  ['prd-016', 'LOR-25A03', 18, 50, 700, 30],
  ['prd-017', 'ANT-24C21', 15, 220, 190, 95],
  ['prd-018', 'OMP-24D11', 3, 150, 380, 70],
  ['prd-019', 'ORS-24B14', 40, 260, 88, 130],
  ['prd-019', 'ORS-24E01', 24, 40, 820, 12],
  ['prd-020', 'ATS-24A30', 9, 330, 400, 100],
  ['prd-021', 'HPX-24C08', 5, 200, 26, 70],
  ['prd-022', null, 14, null, null, 110],
  ['prd-023', null, 6, null, null, 100],
  ['prd-024', 'HSN-24D25', 19, 120, 500, 50],
  ['prd-025', null, 0, null, null, 65],
  // Appended so earlier batch ids stay stable: an older Cetirizine lot that has expired on the shelf.
  ['prd-015', 'CTZ-23K14', 6, 760, -12, 150],
];

/** Batches bought at a different price from the product's current cost, so valuation uses real batch costs. */
const batchCostOverrides: Record<string, number> = {
  'bat-001': 10.8,
  'bat-005': 26,
  'bat-010': 14.2,
  'bat-024': 4,
};

/**
 * Adjustments made after the batches arrived. Received quantities are worked out backwards
 * from today's batch quantities, so the replayed ledger always ends at current stock.
 * [batchId, adjustment type, signed quantity, days ago, reason]
 */
const adjustmentRows: AdjustmentRow[] = [
  ['bat-002', 'damaged', -2, 12, 'Packs crushed in the storeroom'],
  ['bat-015', 'correction', -3, 20, 'Count corrected after stock take'],
  ['bat-008', 'lost', -6, 18, 'Missing at stock count'],
  ['bat-017', 'damaged', -1, 8, 'Bottle broken on the shelf'],
  ['bat-020', 'returned', 2, 6, 'Unopened strips returned by a customer'],
  ['bat-031', 'correction', -12, 40, 'Opening count corrected'],
];

const staff = ['Store owner', 'Ama Mensah', 'Kojo Asare'];

export function createProductMockData(now = new Date()): ProductMockData {
  const products: Product[] = rows.map((row) => {
    const [id, name, sku, barcode, genericName, manufacturer, dosageStrength, dosageForm, packSize, unitsPerPack,
      prescriptionClass, purchaseCost, sellingPrice, wholesalePrice, unit, reorderLevel, minimumStockLevel, tracking, status, createdDaysAgo] = row;
    const createdAt = daysFrom(now, -createdDaysAgo, 10).toISOString();
    const taxSetting: TaxSetting = 'not-configured';
    return {
      id, name, sku, barcode, genericName, manufacturer,
      description: genericName ? `${genericName}${dosageStrength ? ` ${dosageStrength}` : ''}${dosageForm ? ` ${dosageForm.toLowerCase()}` : ''}. Demonstration product record.` : null,
      imageUrl: null,
      thumbUrl: null,
      dosageStrength, dosageForm, packSize, unitsPerPack, prescriptionClass,
      purchaseCost, sellingPrice, wholesalePrice, minimumSellingPrice: null, taxSetting,
      unit, reorderLevel, minimumStockLevel,
      trackExpiry: tracking === 'batch-expiry',
      trackBatches: tracking === 'batch-expiry',
      status, createdAt, updatedAt: createdAt,
      agro: null,
    };
  });
  return buildMockInventory({
    products,
    batchRows,
    batchCostOverrides,
    adjustmentRows,
    staff,
    extraActivity: [
      { id: 'act-upd-001', productId: 'prd-001', type: 'updated', at: daysFrom(now, -40, 15).toISOString(), actor: 'Store owner', summary: 'Selling price changed from GH₵17.50 to GH₵18.50' },
      { id: 'act-upd-002', productId: 'prd-004', type: 'updated', at: daysFrom(now, -25, 12).toISOString(), actor: 'Store owner', summary: 'Wholesale price set to GH₵38.00' },
      { id: 'act-deact-011', productId: 'prd-011', type: 'deactivated', at: daysFrom(now, -15, 10).toISOString(), actor: 'Store owner', summary: 'Deactivated: discontinued by the manufacturer' },
      { id: 'act-deact-025', productId: 'prd-025', type: 'deactivated', at: daysFrom(now, -5, 10).toISOString(), actor: 'Store owner', summary: 'Deactivated: no longer stocked' },
    ],
  }, now);
}
