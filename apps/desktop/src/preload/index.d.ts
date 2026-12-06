import type { AdjustResult, ApiFailure, AuthState, ChosenPhoto, DashboardSummaryDto, ExpiryReportDto as ReportExpiryDto, FinancialReportDto, InventoryReportDto, MovementReportDto, PaymentsReportDto, ProductPerformanceDto, ProductSalesDto, ProductSalesRowDto, SaleTransactionsDto, SalesOverviewDto, SalesReportDto, ReportRangeDto, CompleteSaleResult, SaleDto, SaleListResult, BatchDetailsResult, BatchListResult, BatchMovementsResult, BatchSettingsDto, BatchSummaryDto, ExpiryReportDto, FefoPlanDto, ProductBatchesDto, BackupHistoryDto, BackupStatusDto, BackupSummaryDto, CloudBackupDto, CloudStatusDto, RestoreJobDto, RestorePreflightDto, BatchDto, InventoryOverview, MovementDto, OwnerProfile, PageMeta, ProductDto, ProductListParams, ProductListResult, ProductStockDto, ReceiveResult, RuntimeStatus, ShopSettingsDto, StaffAccountDto, CreateStaffBody, UpdateStaffBody } from '@pos/shared-types';

type BridgeResult<T> = { success: true; message: string; data: T } | ApiFailure;
type SignedIn = { owner: OwnerProfile; expiresAt: string };
type ProductBody = Record<string, string | number | boolean | null | { amount: string | number; unit: string }>;
type QueryParams = Record<string, string | number | undefined>;
type BackupSettingsInput = { schedule?: { enabled?: boolean; time?: string }; retention?: { daily?: number; monthly?: number } };
type FlatBody = Record<string, string | number | boolean | null>;
type SaleBody = { clientRequestId: string; lines: Array<{ productId: string; quantity: number }>; payment: Record<string, string | boolean | null>; expectedTotal: string };
type ReceiveBody = Record<string, string | number | boolean | null | FlatBody[]> & { lines: FlatBody[] };

declare global {
  interface Window {
    pos: {
      getRuntimeStatus(): Promise<RuntimeStatus | null>;
      /** Owner sign-in. The session token is held by the main process and never reaches the page. */
      auth: {
        getState(): Promise<BridgeResult<AuthState>>;
        setupOwner(input: { username: string; displayName: string; password: string }): Promise<BridgeResult<SignedIn>>;
        login(input: { username: string; password: string }): Promise<BridgeResult<SignedIn>>;
        logout(): Promise<BridgeResult<null>>;
        me(): Promise<BridgeResult<OwnerProfile>>;
        changePassword(input: { currentPassword: string; newPassword: string }): Promise<BridgeResult<OwnerProfile>>;
      };
      /** Staff accounts: the owner only (the local service refuses anyone else). */
      staff: {
        list(): Promise<BridgeResult<StaffAccountDto[]>>;
        create(input: CreateStaffBody): Promise<BridgeResult<StaffAccountDto>>;
        update(id: string, changes: UpdateStaffBody): Promise<BridgeResult<StaffAccountDto>>;
        resetPassword(id: string, password: string): Promise<BridgeResult<StaffAccountDto>>;
      };
      /** Products in this installation's database. Every call needs a signed-in owner. */
      products: {
        list(params: ProductListParams): Promise<BridgeResult<ProductListResult>>;
        get(id: string): Promise<BridgeResult<ProductDto>>;
        create(input: ProductBody): Promise<BridgeResult<ProductDto>>;
        update(id: string, changes: ProductBody): Promise<BridgeResult<ProductDto>>;
        setStatus(id: string, status: 'active' | 'inactive'): Promise<BridgeResult<ProductDto>>;
        /** Supermarket edition only: a native picker; returns a one-time token and preview address, never a path. */
        chooseImage(): Promise<BridgeResult<ChosenPhoto>>;
        setImage(id: string, token: string): Promise<BridgeResult<ProductDto>>;
        removeImage(id: string): Promise<BridgeResult<ProductDto>>;
      };
      /** Stock in this installation's database. Only receive and adjust change it. */
      inventory: {
        overview(params: QueryParams): Promise<BridgeResult<InventoryOverview>>;
        product(productId: string): Promise<BridgeResult<ProductStockDto>>;
        movements(params: QueryParams): Promise<BridgeResult<{ items: MovementDto[]; meta: PageMeta }>>;
        movement(id: string): Promise<BridgeResult<MovementDto>>;
        batches(params: QueryParams): Promise<BridgeResult<{ items: BatchDto[]; meta: PageMeta }>>;
        receive(body: ReceiveBody): Promise<BridgeResult<ReceiveResult>>;
        adjust(body: FlatBody): Promise<BridgeResult<AdjustResult>>;
      };
      /** Reports and dashboard: read-only figures worked out by the API from the database. */
      reports: {
        sales(params: QueryParams): Promise<BridgeResult<SalesReportDto>>;
        transactions(params: QueryParams): Promise<BridgeResult<SaleTransactionsDto>>;
        products(params: QueryParams): Promise<BridgeResult<ProductSalesDto>>;
        payments(params: QueryParams): Promise<BridgeResult<PaymentsReportDto>>;
        financial(params: QueryParams): Promise<BridgeResult<FinancialReportDto>>;
        inventory(params: QueryParams): Promise<BridgeResult<InventoryReportDto>>;
        movements(params: QueryParams): Promise<BridgeResult<MovementReportDto>>;
        expiry(params: QueryParams): Promise<BridgeResult<ReportExpiryDto>>;
        performance(params: QueryParams): Promise<BridgeResult<ProductPerformanceDto>>;
      };
      dashboard: {
        summary(): Promise<BridgeResult<DashboardSummaryDto>>;
        overview(params: QueryParams): Promise<BridgeResult<SalesOverviewDto>>;
        topProducts(params: QueryParams): Promise<BridgeResult<{ range: ReportRangeDto; items: ProductSalesRowDto[] }>>;
      };
      /** The shop's settings, kept in the database (part of every backup). */
      settings: {
        get(): Promise<BridgeResult<ShopSettingsDto>>;
        save(body: { business: Record<string, unknown>; app: Record<string, unknown> }): Promise<BridgeResult<ShopSettingsDto>>;
      };
      /** Sales: completed by the API in one transaction; the page never sends prices, costs or batches. */
      sales: {
        complete(body: SaleBody): Promise<BridgeResult<CompleteSaleResult>>;
        list(params: QueryParams): Promise<BridgeResult<SaleListResult>>;
        get(id: string): Promise<BridgeResult<SaleDto>>;
      };
      /** Batch and expiry: everything worked out by the service for the business date. */
      batches: {
        list(params: QueryParams): Promise<BridgeResult<BatchListResult>>;
        summary(): Promise<BridgeResult<BatchSummaryDto>>;
        expiry(): Promise<BridgeResult<ExpiryReportDto>>;
        get(id: string): Promise<BridgeResult<BatchDetailsResult>>;
        movements(id: string, params: QueryParams): Promise<BridgeResult<BatchMovementsResult>>;
        forProduct(productId: string): Promise<BridgeResult<ProductBatchesDto>>;
        create(body: FlatBody): Promise<BridgeResult<BatchDetailsResult>>;
        update(id: string, body: FlatBody): Promise<BridgeResult<BatchDetailsResult>>;
        adjust(id: string, body: FlatBody): Promise<BridgeResult<AdjustResult>>;
        allocate(productId: string, quantity: number): Promise<BridgeResult<FefoPlanDto>>;
        settings(): Promise<BridgeResult<BatchSettingsDto>>;
        saveSettings(warningDays: number[]): Promise<BridgeResult<BatchSettingsDto>>;
      };
      /** Backups of this installation's database. Paths are chosen in native dialogs, never typed in the page. */
      backup: {
        status(): Promise<BridgeResult<BackupStatusDto>>;
        list(): Promise<BridgeResult<BackupSummaryDto[]>>;
        history(): Promise<BridgeResult<BackupHistoryDto[]>>;
        run(): Promise<BridgeResult<BackupSummaryDto>>;
        verify(id: string, level: 'integrity' | 'restore-test'): Promise<BridgeResult<BackupSummaryDto>>;
        saveSettings(settings: BackupSettingsInput): Promise<BridgeResult<unknown>>;
        setRecoveryPassword(password: string, confirm: string): Promise<BridgeResult<{ keyId: string; keyStorage: string }>>;
        chooseUsbFolder(): Promise<BridgeResult<{ folder: string } | null>>;
        clearUsbFolder(): Promise<BridgeResult<unknown>>;
        copyToUsb(): Promise<BridgeResult<{ copied: number; pending: number; available: boolean }>>;
        chooseFile(): Promise<BridgeResult<{ handle: string; fileName: string } | null>>;
        preflight(source: { backupId: string } | { handle: string }, password?: string): Promise<BridgeResult<RestorePreflightDto>>;
        restore(token: string, confirmation: string): Promise<BridgeResult<RestoreJobDto>>;
        restoreJob(): Promise<BridgeResult<RestoreJobDto | null>>;
        recover(): Promise<BridgeResult<unknown>>;
      };
      /** Google Drive copies of the encrypted backups. The page never sees a token or a Drive address. */
      cloud: {
        status(): Promise<BridgeResult<CloudStatusDto>>;
        /** Opens Google's sign-in in the owner's browser and waits (up to 5 minutes) for the answer. */
        connect(): Promise<BridgeResult<CloudStatusDto>>;
        cancelConnect(): Promise<BridgeResult<null>>;
        disconnect(): Promise<BridgeResult<null>>;
        upload(backupId?: string): Promise<BridgeResult<CloudStatusDto>>;
        retry(): Promise<BridgeResult<CloudStatusDto>>;
        list(): Promise<BridgeResult<CloudBackupDto[]>>;
        preflight(fileId: string, password?: string): Promise<BridgeResult<RestorePreflightDto>>;
      };
    };
  }
}

export {};
