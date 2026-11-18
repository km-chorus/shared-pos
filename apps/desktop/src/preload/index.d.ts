import type { AdjustResult, ApiFailure, AuthState, BackupHistoryDto, BackupStatusDto, BackupSummaryDto, RestoreJobDto, RestorePreflightDto, BatchDto, InventoryOverview, MovementDto, OwnerProfile, PageMeta, ProductDto, ProductListParams, ProductListResult, ProductStockDto, ReceiveResult, RuntimeStatus } from '@pos/shared-types';

type BridgeResult<T> = { success: true; message: string; data: T } | ApiFailure;
type SignedIn = { owner: OwnerProfile; expiresAt: string };
type ProductBody = Record<string, string | number | boolean | null | { amount: string | number; unit: string }>;
type QueryParams = Record<string, string | number | undefined>;
type BackupSettingsInput = { schedule?: { enabled?: boolean; time?: string }; retention?: { daily?: number; monthly?: number } };
type FlatBody = Record<string, string | number | boolean | null>;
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
      };
      /** Products in this installation's database. Every call needs a signed-in owner. */
      products: {
        list(params: ProductListParams): Promise<BridgeResult<ProductListResult>>;
        get(id: string): Promise<BridgeResult<ProductDto>>;
        create(input: ProductBody): Promise<BridgeResult<ProductDto>>;
        update(id: string, changes: ProductBody): Promise<BridgeResult<ProductDto>>;
        setStatus(id: string, status: 'active' | 'inactive'): Promise<BridgeResult<ProductDto>>;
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
    };
  }
}

export {};
