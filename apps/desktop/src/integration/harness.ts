import { expect } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { createDatabaseClient } from '@pos/database';
import { startServer } from '../../../api/src/server.js';
import { LocalApiClient } from '../main/api-client.js';
import { registerAuthIpc } from '../main/auth-ipc.js';
import { registerInventoryIpc } from '../main/inventory-ipc.js';
import { registerProductIpc } from '../main/product-ipc.js';
import { registerBatchIpc } from '../main/batch-ipc.js';
import { registerSalesIpc } from '../main/sales-ipc.js';
import { registerReportsIpc } from '../main/reports-ipc.js';

/**
 * The desktop path except Electron itself: renderer code → a window.pos shaped exactly like the preload's →
 * main's bridges (session held there) → the real local API → SQLite. For the *.integration.test.ts files.
 */
export const SECRET = 'integration-client-secret-0123456789abcdef';
/** A test database made for this test file (apps/api/src/test/sqlite-setup.ts): a file: URL whose name contains "test". */
export const usable = (url: string | undefined) => Boolean(url && url.startsWith('file:') && /test/i.test(url));

export async function wipe(url: string): Promise<void> {
  const prisma = createDatabaseClient(url);
  await prisma.auditLog.deleteMany();
  await prisma.inventoryMovement.deleteMany();
  await prisma.saleItemAllocation.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.saleItem.deleteMany();
  await prisma.sale.deleteMany();
  await prisma.productBatch.deleteMany();
  await prisma.product.deleteMany();
  await prisma.documentCounter.deleteMany();
  await prisma.session.deleteMany();
  await prisma.user.deleteMany();
  await prisma.businessSettings.deleteMany();
  await prisma.$disconnect();
}

export async function desktop(url: string, setting: 'drug_store' | 'agro_chemicals', port: number) {
  await wipe(url);
  const server = await startServer({ BUSINESS_EDITION: setting, API_PORT: String(port), API_CLIENT_SECRET: SECRET, LOG_LEVEL: 'silent', DATABASE_URL: url });
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
  const ipc = { handle: (channel: string, handler: never) => handlers.set(channel, handler) } as never;
  const api = new LocalApiClient({ port, clientSecret: SECRET });
  registerAuthIpc(ipc, api, () => true);
  registerProductIpc(ipc, api, () => true);
  registerInventoryIpc(ipc, api, () => true);
  registerBatchIpc(ipc, api, () => true);
  registerSalesIpc(ipc, api, () => true);
  registerReportsIpc(ipc, api, () => true);
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({} as IpcMainInvokeEvent, ...args) as Promise<never>;
  // Same shape as the preload's window.pos.
  (globalThis as { window?: unknown }).window = {
    pos: {
      auth: { setupOwner: (input: unknown) => invoke('auth:setup-owner', input), logout: () => invoke('auth:logout') },
      products: {
        list: (params: unknown) => invoke('products:list', params),
        get: (id: string) => invoke('products:get', id),
        create: (input: unknown) => invoke('products:create', input),
        update: (id: string, changes: unknown) => invoke('products:update', id, changes),
        setStatus: (id: string, status: string) => invoke('products:set-status', id, status),
      },
      inventory: {
        overview: (params: unknown) => invoke('inventory:overview', params),
        product: (id: string) => invoke('inventory:product', id),
        movements: (params: unknown) => invoke('inventory:movements', params),
        movement: (id: string) => invoke('inventory:movement', id),
        batches: (params: unknown) => invoke('inventory:batches', params),
        receive: (body: unknown) => invoke('inventory:receive', body),
        adjust: (body: unknown) => invoke('inventory:adjust', body),
      },
      reports: Object.fromEntries(["sales","transactions","products","payments","financial","inventory","movements","expiry","performance"].map((name) => [name, (params: unknown) => invoke(`reports:${name}`, params)])),
      dashboard: { summary: () => invoke('dashboard:summary', {}), overview: (params: unknown) => invoke('dashboard:overview', params), topProducts: (params: unknown) => invoke('dashboard:top-products', params) },
      sales: {
        complete: (body: unknown) => invoke('sales:complete', body),
        list: (params: unknown) => invoke('sales:list', params),
        get: (id: string) => invoke('sales:get', id),
      },
      batches: {
        list: (params: unknown) => invoke('batches:list', params),
        summary: () => invoke('batches:summary'),
        expiry: () => invoke('batches:expiry'),
        get: (id: string) => invoke('batches:get', id),
        movements: (id: string, params: unknown) => invoke('batches:movements', id, params),
        forProduct: (id: string) => invoke('batches:product', id),
        create: (body: unknown) => invoke('batches:create', body),
        update: (id: string, body: unknown) => invoke('batches:update', id, body),
        adjust: (id: string, body: unknown) => invoke('batches:adjust', id, body),
        allocate: (productId: string, quantity: number) => invoke('batches:allocate', { productId, quantity }),
        settings: () => invoke('batches:settings'),
        saveSettings: (warningDays: number[]) => invoke('batches:save-settings', { warningDays }),
      },
    },
  };
  const setup = await invoke('auth:setup-owner', { username: 'it.owner', displayName: 'Integration Owner', password: 'Owner-Pass-2026' }) as { success: boolean };
  expect(setup.success).toBe(true);
  return { api, invoke, close: async () => { await server.close(); await wipe(url); } };
}
