/** The two business editions. Kebab-case ids are used throughout the application code and the renderer URL. */
export type BusinessEdition = 'drug-store' | 'agro-chemicals';

/** How BUSINESS_EDITION is written in configuration files (.env). */
export type BusinessEditionSetting = 'drug_store' | 'agro_chemicals';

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
  timestamp: string;
}

export interface RuntimeStatus {
  edition: BusinessEdition;
  api: 'online' | 'offline';
  database: DatabaseHealth;
}

/** The signed-in owner as the API returns it. Never includes the password hash or session token. */
export interface OwnerProfile {
  id: string;
  username: string;
  displayName: string;
  lastLoginAt: string | null;
}

export interface AuthState {
  /** False until the one owner account has been created on this installation. */
  ownerExists: boolean;
  /** The signed-in owner, or null. */
  owner: OwnerProfile | null;
}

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
  costPrice: string;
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
  createdAt: string;
  updatedAt: string;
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
export interface BatchDto {
  id: string;
  productId: string;
  batchNumber: string | null;
  quantityReceived: number;
  quantityRemaining: number;
  manufactureDate: string | null;
  expiryDate: string | null;
  /** Average cost of the units in this record, "12.50". */
  unitCost: string;
  receivedAt: string;
  /** The receipt (GRN) that first created it, if it came from a delivery. */
  receiptReference: string | null;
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
  /** Available stock at each record's own cost, "1250.00". */
  value: string;
  /** Some stock left, at or below the reorder level. */
  lowStock: boolean;
  /** Nothing available to sell. */
  outOfStock: boolean;
}

export interface InventoryOverview {
  items: StockLevelDto[];
  meta: PageMeta;
  /** Active products only, across the whole catalogue (not just this page). */
  summary: { activeProducts: number; withStock: number; lowStock: number; outOfStock: number; value: string };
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

/* ---------- Backups ---------- */

export type BackupKindValue = 'daily' | 'monthly' | 'pre-restore';
export type VerificationLevel = 'created' | 'integrity-verified' | 'restore-tested' | 'failed';
export type UsbCopyStatus = 'not-configured' | 'pending' | 'copied' | 'failed';
export type CloudUploadStatus = 'not-configured' | 'pending' | 'uploading' | 'uploaded' | 'failed';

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
  /** mysqldump and mysql were found. */
  toolsFound: boolean;
  /** The scratch database (<db>_restore) can be used: restore-tests and restores are possible. */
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
  pending: number;
  failed: number;
  uploaded: number;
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
