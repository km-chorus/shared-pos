import { contextBridge, ipcRenderer } from 'electron';
import type { AdjustResult, AuthState, BackupHistoryDto, BackupStatusDto, BackupSummaryDto, RestoreJobDto, RestorePreflightDto, BatchDto, InventoryOverview, MovementDto, OwnerProfile, PageMeta, ProductDto, ProductListParams, ProductListResult, ProductStockDto, ReceiveResult, RuntimeStatus } from '@pos/shared-types';
import type { BridgeResult } from '../main/auth-ipc';

/** A product body as the API takes it; plain values only. */
type ProductBody = Record<string, string | number | boolean | null | { amount: string | number; unit: string }>;
type QueryParams = Record<string, string | number | undefined>;
type BackupSettingsInput = { schedule?: { enabled?: boolean; time?: string }; retention?: { daily?: number; monthly?: number } };
type FlatBody = Record<string, string | number | boolean | null>;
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
  },
  products: {
    list: (params: ProductListParams): Promise<BridgeResult<ProductListResult>> => ipcRenderer.invoke('products:list', { ...params }),
    get: (id: string): Promise<BridgeResult<ProductDto>> => ipcRenderer.invoke('products:get', String(id)),
    create: (input: ProductBody): Promise<BridgeResult<ProductDto>> => ipcRenderer.invoke('products:create', { ...input }),
    update: (id: string, changes: ProductBody): Promise<BridgeResult<ProductDto>> => ipcRenderer.invoke('products:update', String(id), { ...changes }),
    setStatus: (id: string, status: 'active' | 'inactive'): Promise<BridgeResult<ProductDto>> => ipcRenderer.invoke('products:set-status', String(id), status),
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
});
