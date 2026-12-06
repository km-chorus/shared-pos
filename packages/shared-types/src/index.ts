/** The business editions. Kebab-case ids are used throughout the application code and the renderer URL. */
export type BusinessEdition = 'drug-store' | 'agro-chemicals' | 'supermarket';

/** How BUSINESS_EDITION is written in configuration files (.env). */
export type BusinessEditionSetting = 'drug_store' | 'agro_chemicals' | 'supermarket';

/**
 * Database state as reported by the health check. Never contains connection details.
 * `edition-mismatch` means the database belongs to the other business and is refused.
 */
export type DatabaseHealth = 'connected' | 'unavailable' | 'not-configured' | 'edition-mismatch';

/** Every API response uses this envelope. */
export interface ApiSuccess<T> {
  success: true;
  message: string;
  data: T;
}

export interface ApiFieldError {
  /** Dotted path of the field, for example "password" or "lines.0.quantity". */
  path: string;
  message: string;
}

export interface ApiFailure {
  success: false;
  message: string;
  /** Stable machine-readable code, for example VALIDATION_ERROR or UNAUTHENTICATED. */
  code: string;
  /** Field-level problems for VALIDATION_ERROR responses. */
  errors?: ApiFieldError[];
  /** Matches the x-request-id header and the server log entry. */
  requestId?: string;
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

export interface HealthData {
  status: 'ok' | 'degraded';
  edition: BusinessEdition;
  database: DatabaseHealth;
  /** Free space on the drive holding the database (absent when no database is configured). */
  storage?: StorageHealth;
  timestamp: string;
}

/** Free space where the records are kept: low under 1 GB, critical under 200 MB (saving may soon fail). */
export interface StorageHealth {
  level: 'ok' | 'low' | 'critical' | 'unknown';
  freeMb: number | null;
}

/** The shop's settings as the API keeps them (GET/PUT /api/v1/settings). */
export interface ShopSettingsDto {
  business: { name: string; address: string; phone: string; email: string; gpsAddress: string; logoDataUrl: string | null };
  /** The Settings page's other sections, or null when none have been saved yet. */
  app: {
    display: { dateFormat: 'd MMM yyyy' | 'dd/MM/yyyy' | 'yyyy-MM-dd'; timeFormat: '24h' | '12h' };
    receipt: { header: string; address: string; phone: string; showLogo: boolean; footer: string; paperWidth: '58mm' | '80mm'; showReference: boolean; showPaymentMethod: boolean; showAmountReceived: boolean; showChange: boolean };
    sales: { defaultPaymentMethod: 'Cash' | 'Mobile Money'; confirmBeforeComplete: boolean; printPreference: 'preview' | 'auto' };
    inventory: { defaultReorderLevel: number; lowStockAlerts: boolean; expiryWarningDays: { critical: number; first: number; second: number; third: number }; defaultTrackBatches: boolean; defaultUnit: string };
    backup: { frequency: 'daily' | 'weekly' };
  } | null;
  expiryWarningDays: number[];
  updatedAt: string;
}

export interface RuntimeStatus {
  edition: BusinessEdition;
  api: 'online' | 'offline';
  database: DatabaseHealth;
  /** The internet as the API's network monitor last found it; null when the API is not answering. */
  internet: NetworkStatusDto | null;
  /** Free space where the records are kept; absent when unknown. */
  storage?: StorageHealth | null;
}

/**
 * Internet access, checked by the local API (GET /api/v1/network/status), never by the page.
 * online: Google's check addresses answer. offline: no network adapter is connected.
 * connection-error: an adapter is connected but the internet is not reachable (no-internet) or a sign-in page is
 * in the way (captive-portal). checking: before the first result.
 */
export interface NetworkStatusDto {
  state: 'online' | 'offline' | 'checking' | 'connection-error';
  reason: 'no-network' | 'no-internet' | 'captive-portal' | null;
  checkedAt: string | null;
  changedAt: string | null;
}

/** The signed-in owner as the API returns it. Never includes the password hash or session token. */
/**
 * Who may do what. The owner does everything and manages the staff accounts. An attendant sells at the till, sees
 * stock levels (no cost prices or profit) and their own sales, and nothing else.
 */
export type AccountRole = 'owner' | 'attendant';

/** The signed-in account (the owner or an attendant). The name is historical: it was the owner only. */
export interface OwnerProfile {
  id: string;
  username: string;
  displayName: string;
  lastLoginAt: string | null;
  role: AccountRole;
  /** The owner set this password: it must be changed before anything else is done. */
  mustChangePassword: boolean;
}

export interface AuthState {
  /** False until the one owner account has been created on this installation. */
  ownerExists: boolean;
  /** The signed-in account (owner or attendant), or null. */
  owner: OwnerProfile | null;
}

/** A staff account, as the owner sees it in Settings › Staff accounts. Never a password or its hash. */
export interface StaffAccountDto {
  id: string;
  username: string;
  displayName: string;
  role: AccountRole;
  status: 'active' | 'disabled';
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface CreateStaffBody { username: string; displayName: string; password: string }
export interface UpdateStaffBody { displayName?: string; status?: 'active' | 'disabled' }
export interface ResetStaffPasswordBody { password: string }
export interface ChangePasswordBody { currentPassword: string; newPassword: string }

/* ---------- Products ---------- */

export type ProductStatusValue = 'active' | 'inactive';

/**
 * A product as the API returns it. Money is a string with two decimals ("12.50"), exactly as stored in
 * DECIMAL(12,2), so no floating-point rounding happens on the way. Fields of the other edition are null.
 */
export interface ProductDto {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  brand: string | null;
  manufacturer: string | null;
  description: string | null;
  /** null when the signed-in account is an attendant (attendants never see what things cost). */
  costPrice: string | null;
  sellingPrice: string;
  wholesalePrice: string | null;
  minimumSellingPrice: string | null;
  taxSetting: string;
  unit: string;
  reorderLevel: number;
  minimumStockLevel: number;
  trackBatches: boolean;
  trackExpiry: boolean;
  status: ProductStatusValue;
  /** Agro-Chemicals: what one package holds, for example 1 L. */
  packaging: { amount: string; unit: string } | null;
  // Drug Store
  genericName: string | null;
  dosageForm: string | null;
  dosageStrength: string | null;
  packSize: string | null;
  unitsPerPack: number | null;
  prescriptionClass: string | null;
  // Agro-Chemicals
  productType: string | null;
  activeIngredient: string | null;
  concentration: string | null;
  formulation: string | null;
  nutrientGrade: string | null;
  application: string | null;
  /**
   * The product photo, or null. Only file names: the window shows them through Electron main's
   * pos-image: address, which serves nothing but the app's own product-images folder.
   */
  image: ProductImageDto | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProductImageDto {
  /** <sha256>.jpg, .png or .webp, at most 1200 px on the longest side. */
  fileName: string;
  /** <sha256>-thumb.<same extension>, at most 320 px. */
  thumbFileName: string;
  mimeType: string;
  width: number;
  height: number;
  updatedAt: string;
}

/** A photo the owner just chose: a one-time token for saving it with a product, and addresses to preview it. */
export interface ChosenPhoto {
  token: string;
  url: string;
  thumbUrl: string;
  width: number;
  height: number;
}

/** What Electron main sends after storing a photo (PUT /api/v1/products/:id/image). */
export interface ProductImageInput {
  sha256: string;
  fileName: string;
  thumbFileName: string;
  mimeType: string;
  width: number;
  height: number;
  bytes: number;
}

export const PRODUCT_SORT_FIELDS = ['name', 'sku', 'sellingPrice', 'createdAt', 'updatedAt'] as const;
export type ProductSortField = (typeof PRODUCT_SORT_FIELDS)[number];

export interface ProductListParams {
  search?: string;
  status?: ProductStatusValue | 'all';
  /** Agro-Chemicals product type, for example Herbicide. */
  productType?: string;
  /** Drug Store classification, for example prescription-only. */
  classification?: string;
  sort?: ProductSortField;
  direction?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ProductListResult {
  items: ProductDto[];
  meta: PageMeta;
  /** Catalogue counts by status, for the list tabs (independent of the search and filters). */
  counts: { all: number; active: number; inactive: number };
}

/* ---------- Inventory ---------- */

export const MOVEMENT_TYPES = ['STOCK_RECEIVED', 'STOCK_ADJUSTMENT_INCREASE', 'STOCK_ADJUSTMENT_DECREASE', 'SALE', 'REVERSAL'] as const;
export type MovementTypeValue = (typeof MOVEMENT_TYPES)[number];
export const ADJUSTMENT_CATEGORIES = ['damaged', 'expired', 'lost', 'correction', 'returned', 'other'] as const;
export type AdjustmentCategory = (typeof ADJUSTMENT_CATEGORIES)[number];

/** One stock record: a batch, or the single untracked record of a product without batch tracking. */
/** Set by the owner. Expiry is separate and worked out from the expiry date. */
export type BatchStatusValue = 'active' | 'quarantined' | 'recalled';
export const BATCH_STATUSES: readonly BatchStatusValue[] = ['active', 'quarantined', 'recalled'];

export interface BatchDto {
  id: string;
  productId: string;
  batchNumber: string | null;
  /** Units on the delivery that created the batch. */
  initialQuantity: number;
  quantityReceived: number;
  quantityRemaining: number;
  manufactureDate: string | null;
  expiryDate: string | null;
  /** Average cost of the units in this record, "12.50"; null for an attendant. */
  unitCost: string | null;
  /** Batch-specific selling price; null means the product's price. */
  sellingPrice: string | null;
  supplierName: string | null;
  status: BatchStatusValue;
  receivedAt: string;
  /** The receipt (GRN) that first created it, if it came from a delivery. */
  receiptReference: string | null;
  /** Changes on every update; edits send it back so a stale screen can't overwrite newer data. */
  version: number;
}

/* ---------- Batch management and expiry (Task 17) ---------- */

/** expired: before today. expiring: today up to the longest warning period. in-date: beyond it. */
export type ExpiryState = 'expired' | 'expiring' | 'in-date' | 'no-expiry';
export const EXPIRY_STATES: readonly ExpiryState[] = ['expired', 'expiring', 'in-date', 'no-expiry'];

/** Why a batch can't be sold, or null when it can. */
export type BatchUnavailableReason = 'empty' | 'expired' | 'quarantined' | 'recalled' | 'product-inactive';

export interface BatchProductDto {
  id: string;
  name: string;
  sku: string;
  unit: string;
  status: 'active' | 'inactive';
  trackBatches: boolean;
  trackExpiry: boolean;
  reorderLevel: number;
  sellingPrice: string;
  /** Drug Store */
  genericName: string | null;
  dosageForm: string | null;
  dosageStrength: string | null;
  /** Agro-Chemicals */
  productType: string | null;
  packagingAmount: string | null;
  packagingUnit: string | null;
}

/** A batch with everything the server worked out for today's business date. */
export interface BatchDetailDto extends BatchDto {
  product: BatchProductDto;
  expiry: {
    state: ExpiryState;
    /** Whole days from the business date to the expiry date; negative once expired; null without a date. */
    daysRemaining: number | null;
    /** The shortest warning period the batch falls within (7, 30, 60, 90 by default), null if none. */
    warningDays: number | null;
  };
  sellable: boolean;
  unavailableReason: BatchUnavailableReason | null;
  /** Remaining quantity × unit cost. */
  value: string;
}

export interface BatchListResult {
  items: BatchDetailDto[];
  meta: PageMeta;
  /** The business date every expiry figure was worked out for (YYYY-MM-DD). */
  today: string;
  warningDays: number[];
}

export interface ExpiryBandDto {
  /** Upper end of the band in days (inclusive). */
  withinDays: number;
  /** Lower end in days (inclusive): bands don't overlap, each batch appears once. */
  fromDays: number;
  batches: number;
  units: number;
  value: string;
}

export interface BatchSummaryDto {
  today: string;
  warningDays: number[];
  /** Batches still holding stock. */
  withStock: { batches: number; units: number; value: string };
  /** Units that can be sold now (active, in date or without expiry, product active). */
  sellable: { batches: number; units: number; value: string };
  expired: { batches: number; units: number; value: string };
  /** Quarantined or recalled, still holding stock. */
  restricted: { batches: number; units: number; value: string };
  byState: Record<ExpiryState, number>;
  bands: ExpiryBandDto[];
  /** Cumulative "expiring within N days" counts, one per warning period. */
  within: Array<{ days: number; batches: number; units: number }>;
  /** Active products whose sellable stock is at or below the reorder level (out of stock included). */
  lowStockProducts: number;
}

export interface ExpiryReportDto {
  today: string;
  warningDays: number[];
  expired: BatchDetailDto[];
  bands: Array<ExpiryBandDto & { items: BatchDetailDto[] }>;
  noExpiry: { batches: number; units: number };
}

export interface BatchLedgerEntryDto {
  movement: MovementDto;
  /** Signed change to this batch. */
  change: number;
  /** The batch's quantity after this movement. */
  balance: number;
}

export interface BatchMovementsResult {
  items: BatchLedgerEntryDto[];
  meta: PageMeta;
  totals: { received: number; addedByAdjustment: number; removed: number; ledgerBalance: number; reconciles: boolean };
}

export interface BatchDetailsResult {
  batch: BatchDetailDto;
  /** 1-based place in the product's selling order (FEFO), null when the batch can't be sold. */
  fefoPosition: number | null;
  /** Every batch of the product: sellable ones in selling order, then the rest. */
  siblings: BatchDetailDto[];
}

export interface FefoAllocationDto {
  batchId: string;
  batchNumber: string | null;
  expiryDate: string | null;
  quantity: number;
  unitCost: string;
}

export interface FefoPlanDto {
  productId: string;
  requested: number;
  /** Sellable units of the product right now. */
  available: number;
  allocations: FefoAllocationDto[];
}

export interface ProductBatchesDto {
  product: BatchProductDto;
  today: string;
  warningDays: number[];
  /** Sellable units now. */
  available: number;
  /** Sellable batches in selling order (FEFO) first, then the rest by expiry. */
  items: BatchDetailDto[];
}

export interface BatchSettingsDto {
  /** Expiry warning periods in days, ascending (default 7, 30, 60, 90). */
  warningDays: number[];
  timeZone: string;
}

export interface MovementDto {
  id: string;
  type: MovementTypeValue;
  adjustmentType: AdjustmentCategory | null;
  product: { id: string; name: string; sku: string; unit: string };
  batch: { id: string; batchNumber: string | null; expiryDate: string | null } | null;
  quantityIn: number;
  quantityOut: number;
  /** The product's total on hand before and after (all its stock records). */
  previousStock: number;
  newStock: number;
  reference: string;
  supplierName: string | null;
  invoiceReference: string | null;
  /** Receiving only: what one unit of this delivery cost. */
  unitCost: string | null;
  /** The adjustment reason or the delivery notes. */
  reason: string | null;
  actor: { id: string; displayName: string } | null;
  occurredAt: string;
  recordedAt: string;
}

export interface StockLevelDto {
  productId: string;
  name: string;
  sku: string;
  unit: string;
  status: ProductStatusValue;
  reorderLevel: number;
  /** Everything held, expired stock included. */
  onHand: number;
  /** What can be sold: stock that has not expired. */
  available: number;
  expired: number;
  /** Available stock at each record's own cost, "1250.00"; null for an attendant. */
  value: string | null;
  /** Some stock left, at or below the reorder level. */
  lowStock: boolean;
  /** Nothing available to sell. */
  outOfStock: boolean;
}

export interface InventoryOverview {
  items: StockLevelDto[];
  meta: PageMeta;
  /** Active products only, across the whole catalogue (not just this page). */
  summary: { activeProducts: number; withStock: number; lowStock: number; outOfStock: number; value: string | null };
}

export interface ProductStockDto {
  stock: StockLevelDto;
  batches: BatchDto[];
  recentMovements: MovementDto[];
  /** Sum of all movements (in − out). Always equal to onHand; a difference would mean the records disagree. */
  ledgerBalance: number;
}

export interface ReceiveResult {
  reference: string;
  movements: MovementDto[];
  batches: BatchDto[];
}

export interface AdjustResult {
  reference: string;
  movement: MovementDto;
  batch: BatchDto;
}

/* ---------- Sales (Task 18) ---------- */

/** Cash or Mobile Money only. */
export type SalePaymentMethod = 'cash' | 'momo';
export type SaleStatusValue = 'completed' | 'pending' | 'cancelled' | 'refunded';

export interface SaleAllocationDto {
  batchId: string;
  batchNumber: string | null;
  expiryDate: string | null;
  quantity: number;
  /** The batch's cost per unit when sold: cost of goods sold uses it. null for an attendant. */
  unitCost: string | null;
}

/** One product at one price on a sale, with name, SKU and package as they were when sold. */
export interface SaleItemDto {
  id: string;
  productId: string;
  productName: string;
  sku: string;
  packaging: string | null;
  quantity: number;
  unitPrice: string;
  /** Average cost per unit across the batches the units came from. null for an attendant. */
  unitCost: string | null;
  lineTotal: string;
  allocations: SaleAllocationDto[];
}

export interface SaleDto {
  id: string;
  receiptNumber: string;
  status: SaleStatusValue;
  soldAt: string;
  subtotal: string;
  discountTotal: string;
  totalAmount: string;
  amountReceived: string;
  changeGiven: string;
  payment: { method: SalePaymentMethod; amount: string; reference: string | null; status: 'confirmed' | 'reversed' } | null;
  cashier: { id: string; displayName: string } | null;
  items: SaleItemDto[];
}

export interface SaleListResult {
  items: SaleDto[];
  meta: PageMeta;
  /** Completed sales matching the filters (all pages). */
  totals: { sales: number; amount: string };
}

export interface CompleteSaleResult {
  sale: SaleDto;
  /** True when this request repeated one already completed: the original sale is returned, nothing is recorded twice. */
  replayed: boolean;
  /** The batches the sale took stock from, as they are now. */
  batches: BatchDto[];
  movements: MovementDto[];
}

/* ---------- Reports and dashboard (Task 19) ---------- */

export type ReportPreset = 'today' | 'yesterday' | 'last7' | 'last30' | 'thisWeek' | 'lastWeek' | 'thisMonth' | 'lastMonth' | 'thisYear' | 'custom';
export const REPORT_PRESETS: readonly ReportPreset[] = ['today', 'yesterday', 'last7', 'last30', 'thisWeek', 'lastWeek', 'thisMonth', 'lastMonth', 'thisYear', 'custom'];

/** The business dates a report covers (inclusive), resolved by the service. */
export interface ReportRangeDto {
  preset: ReportPreset;
  from: string;
  to: string;
  /** The business date "today" was worked out for. */
  today: string;
  timeZone: string;
}

/**
 * Money figures for completed sales.
 * grossSales = before discounts; netSales = grossSales − discounts (what customers paid for);
 * collected = confirmed payments; outstanding = netSales − collected; cogs = units × the cost of the batch
 * each unit came from; grossProfit = netSales − cogs (never revenue itself).
 */
export interface SalesFiguresDto {
  transactions: number;
  units: number;
  grossSales: string;
  discounts: string;
  netSales: string;
  collected: string;
  outstanding: string;
  cogs: string;
  grossProfit: string;
  /** grossProfit ÷ netSales × 100, one decimal; null without sales. */
  margin: number | null;
  /** netSales ÷ transactions; null without sales. */
  averageSale: string | null;
}

export interface SalesPeriodRowDto extends SalesFiguresDto {
  /** YYYY-MM-DD (day), the Monday YYYY-MM-DD (week) or YYYY-MM (month). */
  period: string;
}

export interface SalesReportDto {
  range: ReportRangeDto;
  groupBy: 'day' | 'week' | 'month';
  summary: SalesFiguresDto;
  /** Every period in the range, quiet ones included. */
  periods: SalesPeriodRowDto[];
}

export interface SaleTransactionRowDto {
  id: string;
  receiptNumber: string;
  soldAt: string;
  method: SalePaymentMethod | null;
  units: number;
  grossSales: string;
  discounts: string;
  netSales: string;
  cogs: string;
  grossProfit: string;
}

export interface SaleTransactionsDto {
  range: ReportRangeDto;
  items: SaleTransactionRowDto[];
  meta: PageMeta;
}

export interface ProductSalesRowDto {
  productId: string;
  name: string;
  sku: string;
  packaging: string | null;
  /** Current status: products sold earlier stay reportable after being deactivated. */
  status: 'active' | 'inactive';
  transactions: number;
  units: number;
  netSales: string;
  cogs: string;
  grossProfit: string;
  margin: number | null;
  /** Share of the period's net sales, percent. */
  share: number;
}

export interface ProductSalesDto {
  range: ReportRangeDto;
  totals: { units: number; netSales: string };
  items: ProductSalesRowDto[];
  meta: PageMeta;
}

export interface PaymentMethodRowDto {
  method: SalePaymentMethod;
  transactions: number;
  amount: string;
  /** Share of collected amount, percent. */
  share: number;
}

export interface PaymentsReportDto {
  range: ReportRangeDto;
  methods: PaymentMethodRowDto[];
  totals: { transactions: number; amount: string };
  days: Array<{ day: string; cash: string; momo: string; cashTransactions: number; momoTransactions: number }>;
}

export interface FinancialReportDto {
  range: ReportRangeDto;
  current: SalesFiguresDto;
  /** The same length of time immediately before, for comparison. */
  previous: SalesFiguresDto;
  previousRange: { from: string; to: string };
  stock: { valuationMethod: string; sellableValue: string; expiredValue: string; restrictedValue: string };
}

export interface InventoryProductRowDto {
  productId: string;
  name: string;
  sku: string;
  unit: string;
  status: 'active' | 'inactive';
  reorderLevel: number;
  onHand: number;
  available: number;
  expired: number;
  /** Quarantined or recalled, not expired. */
  restricted: number;
  /** Sellable units at each batch's own cost. */
  value: string;
  expiredValue: string;
  stockStatus: 'in-stock' | 'low-stock' | 'out-of-stock';
}

export interface InventoryReportDto {
  valuationMethod: string;
  summary: { products: number; onHand: number; available: number; value: string; expiredValue: string; restrictedValue: string; lowStock: number; outOfStock: number };
  items: InventoryProductRowDto[];
  meta: PageMeta;
}

export interface MovementReportRowDto {
  productId: string;
  name: string;
  sku: string;
  unit: string;
  received: number;
  adjustedIn: number;
  adjustedOut: number;
  sold: number;
  net: number;
  movements: number;
}

export interface MovementReportDto {
  range: ReportRangeDto;
  totals: { received: number; adjustedIn: number; adjustedOut: number; sold: number; net: number; movements: number; receivedValue: string };
  items: MovementReportRowDto[];
  meta: PageMeta;
}

export interface ProductPerformanceDto {
  range: ReportRangeDto;
  topByQuantity: ProductSalesRowDto[];
  topByRevenue: ProductSalesRowDto[];
  topByProfit: ProductSalesRowDto[];
  /** Sold in the period, fewest units first, with stock still on hand. */
  slowMoving: Array<ProductSalesRowDto & { available: number }>;
  /** Active products with stock and no completed sale in the period. */
  noSales: { items: Array<{ productId: string; name: string; sku: string; available: number; value: string; lastSoldAt: string | null }>; total: number };
  /** Daily units and net sales for one product, when asked for. */
  trend: Array<{ day: string; units: number; netSales: string }> | null;
}

export interface DashboardFigureDto {
  netSales: string;
  transactions: number;
  grossProfit: string;
  units: number;
}

export interface DashboardSummaryDto {
  today: string;
  asOf: string;
  sales: Record<'today' | 'yesterday' | 'thisWeek' | 'lastWeek' | 'thisMonth' | 'lastMonth', DashboardFigureDto>;
  todayByMethod: { cash: string; momo: string };
  /** Completed sales not fully paid, all time (0 while every sale is paid in full). */
  outstanding: string;
  lastSale: { id: string; receiptNumber: string; soldAt: string; totalAmount: string } | null;
  inventory: { totalProducts: number; inStock: number; onHand: number; available: number; value: string; lowStock: number; outOfStock: number; expiredBatches: number; expiringBatches: number; expiringProducts: number; horizonDays: number };
  lowStock: Array<{ productId: string; name: string; sku: string; available: number; reorderLevel: number }>;
  expiring: Array<{ batchId: string; productName: string; batchNumber: string | null; quantity: number; expiryDate: string; daysRemaining: number }>;
}

export interface SalesOverviewDto {
  range: ReportRangeDto;
  days: Array<{ day: string; netSales: string; grossProfit: string; transactions: number }>;
}

/* ---------- Backups ---------- */

export type BackupKindValue = 'daily' | 'monthly' | 'pre-restore';
export type VerificationLevel = 'created' | 'integrity-verified' | 'restore-tested' | 'failed';
export type UsbCopyStatus = 'not-configured' | 'pending' | 'copied' | 'failed';
/**
 * A backup's Google Drive upload. pending: waiting its turn; uploading: in progress; paused: interrupted because the
 * internet went away (resumes from where it stopped); failed: will be retried automatically unless the message says
 * otherwise; auth-required: waiting for Google Drive to be connected again; uploaded: in Drive and checked.
 */
export type CloudUploadStatus = 'not-configured' | 'pending' | 'uploading' | 'paused' | 'uploaded' | 'failed' | 'auth-required';

export interface BackupSummaryDto {
  id: string;
  kind: BackupKindValue;
  trigger: 'scheduled' | 'manual' | 'pre-restore';
  createdAt: string;
  scheduledFor: string | null;
  appVersion: string;
  /** Latest applied migration: the schema version. */
  schemaVersion: string | null;
  size: number;
  sha256: string;
  tables: number;
  verification: { level: VerificationLevel; checkedAt: string | null; message: string | null };
  usb: { status: UsbCopyStatus; copiedAt: string | null; message: string | null };
  cloud: { status: CloudUploadStatus; uploadedAt: string | null; message: string | null };
}

export interface BackupHistoryDto {
  at: string;
  type: string;
  outcome: 'success' | 'failure' | 'info';
  backupId?: string;
  message: string;
}

export interface BackupStatusDto {
  edition: BusinessEdition;
  /** A recovery password has been set and its key is loaded: backups can run. */
  keyReady: boolean;
  keyId: string | null;
  /** Backups can read the database file (always true with SQLite, which is built in; kept for the screens). */
  toolsFound: boolean;
  /** Test restores and restores can run (always true with SQLite: each uses a file of its own). */
  scratchAvailable: boolean | null;
  storage: { folder: string; freeBytes: number | null };
  schedule: { enabled: boolean; time: string; nextAt: string | null; lastScheduledDate: string | null };
  retention: { daily: number; monthly: number };
  usb: { configured: boolean; available: boolean; folder: string | null; pending: number };
  lastSuccess: BackupSummaryDto | null;
  lastVerified: BackupSummaryDto | null;
  lastFailure: { at: string; message: string } | null;
  counts: { total: number; daily: number; monthly: number; preRestore: number };
  running: { operation: 'backup' | 'restore' | 'verify' | 'usb-copy'; startedAt: string; step: string | null } | null;
  maintenance: boolean;
  /** Set by the desktop app: how the backup key is kept on this computer. */
  keyStorage?: 'windows' | 'session-only' | 'none';
  interruptedRestore: { startedAt: string; safetyBackupId: string } | null;
}

export interface RestorePreflightDto {
  token: string;
  expiresAt: string;
  backup: { id: string; createdAt: string; appVersion: string; edition: BusinessEdition; size: number; source: 'internal' | 'usb' | 'file' | 'cloud'; fileName: string };
  schema: { status: 'same' | 'older'; backupVersion: string | null; appVersion: string | null; migrationsToApply: number };
  checks: string[];
  /** Newer backups exist: restoring this one loses what was recorded after it. */
  newerBackups: number;
  warnings: string[];
}

export interface RestoreJobDto {
  id: string;
  state: 'running' | 'succeeded' | 'failed-unchanged' | 'failed-rolled-back' | 'failed-needs-recovery';
  step: string;
  steps: Array<{ name: string; state: 'pending' | 'running' | 'done' | 'failed'; message: string | null }>;
  startedAt: string;
  finishedAt: string | null;
  message: string | null;
  safetyBackupId: string | null;
}


/* ---------- Google Drive cloud backups ---------- */

export interface CloudStatusDto {
  /** not-configured: no OAuth client in the configuration; disconnected: never connected or signed out;
   *  reconnect-needed: Google refused the stored access (revoked or expired); connected: ready. */
  state: 'not-configured' | 'disconnected' | 'reconnect-needed' | 'connected';
  account: { email: string | null; name: string | null } | null;
  folder: { ready: boolean; path: string };
  quota: { limit: number | null; usage: number | null } | null;
  lastUploadAt: string | null;
  lastError: { at: string; message: string; kind: string } | null;
  /** Waiting to upload: pending, uploading or paused by a lost connection. */
  pending: number;
  failed: number;
  uploaded: number;
  /** Waiting for Google Drive to be connected again. */
  authRequired: number;
  /** Whether Google Drive itself answered the last time it was asked (separate from the internet). */
  drive: { state: 'unknown' | 'available' | 'unavailable' | 'auth-required' | 'quota-exceeded'; checkedAt: string | null; message: string | null };
  /** The internet, as the network monitor last found it. */
  network: NetworkStatusDto;
  /** The upload in progress, if any. */
  progress: { backupId: string; sentBytes: number; totalBytes: number } | null;
  nextAttemptAt: string | null;
}

export interface CloudBackupDto {
  fileId: string;
  name: string;
  backupId: string | null;
  createdAt: string | null;
  size: number | null;
  /** In this installation's own folder and marked with this edition. */
  edition: string | null;
}
