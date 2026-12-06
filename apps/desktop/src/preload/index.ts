import { contextBridge, ipcRenderer } from 'electron';
import type { AdjustResult, AuthState, ChosenPhoto, DashboardSummaryDto, ExpiryReportDto as ReportExpiryDto, FinancialReportDto, InventoryReportDto, MovementReportDto, PaymentsReportDto, ProductPerformanceDto, ProductSalesDto, ProductSalesRowDto, SaleTransactionsDto, SalesOverviewDto, SalesReportDto, ReportRangeDto, CompleteSaleResult, SaleDto, SaleListResult, BatchDetailsResult, BatchListResult, BatchMovementsResult, BatchSettingsDto, BatchSummaryDto, ExpiryReportDto, FefoPlanDto, ProductBatchesDto, BackupHistoryDto, BackupStatusDto, BackupSummaryDto, CloudBackupDto, CloudStatusDto, RestoreJobDto, RestorePreflightDto, BatchDto, InventoryOverview, MovementDto, OwnerProfile, PageMeta, ProductDto, ProductListParams, ProductListResult, ProductStockDto, ReceiveResult, RuntimeStatus, ShopSettingsDto, StaffAccountDto, CreateStaffBody, UpdateStaffBody } from '@pos/shared-types';
import type { BridgeResult } from '../main/auth-ipc';

/** A product body as the API takes it; plain values only. */
type ProductBody = Record<string, string | number | boolean | null | { amount: string | number; unit: string }>;
type QueryParams = Record<string, string | number | undefined>;
type BackupSettingsInput = { schedule?: { enabled?: boolean; time?: string }; retention?: { daily?: number; monthly?: number } };
type FlatBody = Record<string, string | number | boolean | null>;
type SaleBody = { clientRequestId: string; lines: Array<{ productId: string; quantity: number }>; payment: Record<string, string | boolean | null>; expectedTotal: string };
type ReceiveBody = Record<string, string | number | boolean | null | FlatBody[]> & { lines: FlatBody[] };

/**
 * The renderer's whole view of the system: a few named functions, each mapped to one fixed IPC channel.
 * ipcRenderer itself is never exposed, so the page cannot send arbitrary messages. Session tokens stay in
 * the main process; these calls return the owner's profile, never a token.
 */
contextBridge.exposeInMainWorld('pos', {
  getRuntimeStatus: (): Promise<RuntimeStatus | null> => ipcRenderer.invoke('runtime:get-status'),
  auth: {
    getState: (): Promise<BridgeResult<AuthState>> => ipcRenderer.invoke('auth:get-state'),
    setupOwner: (input: { username: string; displayName: string; password: string }): Promise<BridgeResult<{ owner: OwnerProfile; expiresAt: string }>> =>
      ipcRenderer.invoke('auth:setup-owner', { username: input.username, displayName: input.displayName, password: input.password }),
    login: (input: { username: string; password: string }): Promise<BridgeResult<{ owner: OwnerProfile; expiresAt: string }>> =>
      ipcRenderer.invoke('auth:login', { username: input.username, password: input.password }),
    logout: (): Promise<BridgeResult<null>> => ipcRenderer.invoke('auth:logout'),
    me: (): Promise<BridgeResult<OwnerProfile>> => ipcRenderer.invoke('auth:me'),
    changePassword: (input: { currentPassword: string; newPassword: string }): Promise<BridgeResult<OwnerProfile>> =>
      ipcRenderer.invoke('auth:change-password', { currentPassword: input.currentPassword, newPassword: input.newPassword }),
  },
  /** Staff accounts: the owner only (the local service refuses anyone else). */
  staff: {
    list: (): Promise<BridgeResult<StaffAccountDto[]>> => ipcRenderer.invoke('staff:list'),
    create: (input: CreateStaffBody): Promise<BridgeResult<StaffAccountDto>> =>
      ipcRenderer.invoke('staff:create', { username: input.username, displayName: input.displayName, password: input.password }),
    update: (id: string, changes: UpdateStaffBody): Promise<BridgeResult<StaffAccountDto>> =>
      ipcRenderer.invoke('staff:update', { id, changes: { ...(changes.displayName !== undefined ? { displayName: changes.displayName } : {}), ...(changes.status !== undefined ? { status: changes.status } : {}) } }),
    resetPassword: (id: string, password: string): Promise<BridgeResult<StaffAccountDto>> => ipcRenderer.invoke('staff:reset-password', { id, password }),
  },
  products: {
    list: (params: ProductListParams): Promise<BridgeResult<ProductListResult>> => ipcRenderer.invoke('products:list', { ...params }),
    get: (id: string): Promise<BridgeResult<ProductDto>> => ipcRenderer.invoke('products:get', String(id)),
    create: (input: ProductBody): Promise<BridgeResult<ProductDto>> => ipcRenderer.invoke('products:create', { ...input }),
    update: (id: string, changes: ProductBody): Promise<BridgeResult<ProductDto>> => ipcRenderer.invoke('products:update', String(id), { ...changes }),
    setStatus: (id: string, status: 'active' | 'inactive'): Promise<BridgeResult<ProductDto>> => ipcRenderer.invoke('products:set-status', String(id), status),
    /** Supermarket edition: opens the native picker; returns a one-time token and preview address, never a path. */
    chooseImage: (): Promise<BridgeResult<ChosenPhoto>> => ipcRenderer.invoke('products:choose-image'),
    setImage: (id: string, token: string): Promise<BridgeResult<ProductDto>> => ipcRenderer.invoke('products:set-image', String(id), String(token)),
    removeImage: (id: string): Promise<BridgeResult<ProductDto>> => ipcRenderer.invoke('products:remove-image', String(id)),
  },
  inventory: {
    overview: (params: QueryParams): Promise<BridgeResult<InventoryOverview>> => ipcRenderer.invoke('inventory:overview', { ...params }),
    product: (productId: string): Promise<BridgeResult<ProductStockDto>> => ipcRenderer.invoke('inventory:product', String(productId)),
    movements: (params: QueryParams): Promise<BridgeResult<{ items: MovementDto[]; meta: PageMeta }>> => ipcRenderer.invoke('inventory:movements', { ...params }),
    movement: (id: string): Promise<BridgeResult<MovementDto>> => ipcRenderer.invoke('inventory:movement', String(id)),
    batches: (params: QueryParams): Promise<BridgeResult<{ items: BatchDto[]; meta: PageMeta }>> => ipcRenderer.invoke('inventory:batches', { ...params }),
    receive: (body: ReceiveBody): Promise<BridgeResult<ReceiveResult>> => ipcRenderer.invoke('inventory:receive', { ...body, lines: body.lines.map((line) => ({ ...line })) }),
    adjust: (body: FlatBody): Promise<BridgeResult<AdjustResult>> => ipcRenderer.invoke('inventory:adjust', { ...body }),
  },
  /** Reports and dashboard: read-only figures worked out by the API from the database. */
  reports: {
    sales: (params: QueryParams): Promise<BridgeResult<SalesReportDto>> => ipcRenderer.invoke('reports:sales', { ...params }),
    transactions: (params: QueryParams): Promise<BridgeResult<SaleTransactionsDto>> => ipcRenderer.invoke('reports:transactions', { ...params }),
    products: (params: QueryParams): Promise<BridgeResult<ProductSalesDto>> => ipcRenderer.invoke('reports:products', { ...params }),
    payments: (params: QueryParams): Promise<BridgeResult<PaymentsReportDto>> => ipcRenderer.invoke('reports:payments', { ...params }),
    financial: (params: QueryParams): Promise<BridgeResult<FinancialReportDto>> => ipcRenderer.invoke('reports:financial', { ...params }),
    inventory: (params: QueryParams): Promise<BridgeResult<InventoryReportDto>> => ipcRenderer.invoke('reports:inventory', { ...params }),
    movements: (params: QueryParams): Promise<BridgeResult<MovementReportDto>> => ipcRenderer.invoke('reports:movements', { ...params }),
    expiry: (params: QueryParams): Promise<BridgeResult<ReportExpiryDto>> => ipcRenderer.invoke('reports:expiry', { ...params }),
    performance: (params: QueryParams): Promise<BridgeResult<ProductPerformanceDto>> => ipcRenderer.invoke('reports:performance', { ...params }),
  },
  dashboard: {
    summary: (): Promise<BridgeResult<DashboardSummaryDto>> => ipcRenderer.invoke('dashboard:summary', {}),
    overview: (params: QueryParams): Promise<BridgeResult<SalesOverviewDto>> => ipcRenderer.invoke('dashboard:overview', { ...params }),
    topProducts: (params: QueryParams): Promise<BridgeResult<{ range: ReportRangeDto; items: ProductSalesRowDto[] }>> => ipcRenderer.invoke('dashboard:top-products', { ...params }),
  },
  /** The shop's settings, kept in the database so they are part of every backup. */
  settings: {
    get: (): Promise<BridgeResult<ShopSettingsDto>> => ipcRenderer.invoke('settings:get'),
    save: (body: { business: Record<string, unknown>; app: Record<string, unknown> }): Promise<BridgeResult<ShopSettingsDto>> => ipcRenderer.invoke('settings:save', JSON.parse(JSON.stringify(body)) as typeof body),
  },
  /** Sales: the API prices, allocates and records; the page sends what is sold and how it was paid. */
  sales: {
    complete: (body: SaleBody): Promise<BridgeResult<CompleteSaleResult>> => ipcRenderer.invoke('sales:complete', JSON.parse(JSON.stringify(body)) as SaleBody),
    list: (params: QueryParams): Promise<BridgeResult<SaleListResult>> => ipcRenderer.invoke('sales:list', { ...params }),
    get: (id: string): Promise<BridgeResult<SaleDto>> => ipcRenderer.invoke('sales:get', String(id)),
  },
  /** Batch and expiry: lists and figures worked out by the service for the business date. */
  batches: {
    list: (params: QueryParams): Promise<BridgeResult<BatchListResult>> => ipcRenderer.invoke('batches:list', { ...params }),
    summary: (): Promise<BridgeResult<BatchSummaryDto>> => ipcRenderer.invoke('batches:summary'),
    expiry: (): Promise<BridgeResult<ExpiryReportDto>> => ipcRenderer.invoke('batches:expiry'),
    get: (id: string): Promise<BridgeResult<BatchDetailsResult>> => ipcRenderer.invoke('batches:get', String(id)),
    movements: (id: string, params: QueryParams): Promise<BridgeResult<BatchMovementsResult>> => ipcRenderer.invoke('batches:movements', String(id), { ...params }),
    forProduct: (productId: string): Promise<BridgeResult<ProductBatchesDto>> => ipcRenderer.invoke('batches:product', String(productId)),
    create: (body: FlatBody): Promise<BridgeResult<BatchDetailsResult>> => ipcRenderer.invoke('batches:create', { ...body }),
    update: (id: string, body: FlatBody): Promise<BridgeResult<BatchDetailsResult>> => ipcRenderer.invoke('batches:update', String(id), { ...body }),
    adjust: (id: string, body: FlatBody): Promise<BridgeResult<AdjustResult>> => ipcRenderer.invoke('batches:adjust', String(id), { ...body }),
    allocate: (productId: string, quantity: number): Promise<BridgeResult<FefoPlanDto>> => ipcRenderer.invoke('batches:allocate', { productId: String(productId), quantity: Number(quantity) }),
    settings: (): Promise<BridgeResult<BatchSettingsDto>> => ipcRenderer.invoke('batches:settings'),
    saveSettings: (warningDays: number[]): Promise<BridgeResult<BatchSettingsDto>> => ipcRenderer.invoke('batches:save-settings', { warningDays: warningDays.map(Number) }),
  },
  backup: {
    status: (): Promise<BridgeResult<BackupStatusDto>> => ipcRenderer.invoke('backup:status'),
    list: (): Promise<BridgeResult<BackupSummaryDto[]>> => ipcRenderer.invoke('backup:list'),
    history: (): Promise<BridgeResult<BackupHistoryDto[]>> => ipcRenderer.invoke('backup:history'),
    run: (): Promise<BridgeResult<BackupSummaryDto>> => ipcRenderer.invoke('backup:run'),
    verify: (id: string, level: 'integrity' | 'restore-test'): Promise<BridgeResult<BackupSummaryDto>> => ipcRenderer.invoke('backup:verify', String(id), level),
    saveSettings: (settings: BackupSettingsInput): Promise<BridgeResult<unknown>> => ipcRenderer.invoke('backup:settings', JSON.parse(JSON.stringify(settings)) as BackupSettingsInput),
    setRecoveryPassword: (password: string, confirm: string): Promise<BridgeResult<{ keyId: string; keyStorage: string }>> => ipcRenderer.invoke('backup:set-recovery-password', String(password), String(confirm)),
    chooseUsbFolder: (): Promise<BridgeResult<{ folder: string } | null>> => ipcRenderer.invoke('backup:choose-usb'),
    clearUsbFolder: (): Promise<BridgeResult<unknown>> => ipcRenderer.invoke('backup:clear-usb'),
    copyToUsb: (): Promise<BridgeResult<{ copied: number; pending: number; available: boolean }>> => ipcRenderer.invoke('backup:copy-usb'),
    chooseFile: (): Promise<BridgeResult<{ handle: string; fileName: string } | null>> => ipcRenderer.invoke('backup:choose-file'),
    preflight: (source: { backupId: string } | { handle: string }, password?: string): Promise<BridgeResult<RestorePreflightDto>> => ipcRenderer.invoke('backup:preflight', { ...source, ...(password ? { password: String(password) } : {}) }),
    restore: (token: string, confirmation: string): Promise<BridgeResult<RestoreJobDto>> => ipcRenderer.invoke('backup:restore', String(token), String(confirmation)),
    restoreJob: (): Promise<BridgeResult<RestoreJobDto | null>> => ipcRenderer.invoke('backup:restore-job'),
    recover: (): Promise<BridgeResult<unknown>> => ipcRenderer.invoke('backup:recover'),
  },
  /** Google Drive copies of the encrypted backups. Sign-in happens in the owner's browser; no token ever reaches the page. */
  cloud: {
    status: (): Promise<BridgeResult<CloudStatusDto>> => ipcRenderer.invoke('cloud:status'),
    connect: (): Promise<BridgeResult<CloudStatusDto>> => ipcRenderer.invoke('cloud:connect'),
    cancelConnect: (): Promise<BridgeResult<null>> => ipcRenderer.invoke('cloud:cancel-connect'),
    disconnect: (): Promise<BridgeResult<null>> => ipcRenderer.invoke('cloud:disconnect'),
    upload: (backupId?: string): Promise<BridgeResult<CloudStatusDto>> => ipcRenderer.invoke('cloud:upload', backupId === undefined ? undefined : String(backupId)),
    retry: (): Promise<BridgeResult<CloudStatusDto>> => ipcRenderer.invoke('cloud:retry'),
    list: (): Promise<BridgeResult<CloudBackupDto[]>> => ipcRenderer.invoke('cloud:list'),
    preflight: (fileId: string, password?: string): Promise<BridgeResult<RestorePreflightDto>> => ipcRenderer.invoke('cloud:preflight', String(fileId), password ? String(password) : undefined),
  },
});
