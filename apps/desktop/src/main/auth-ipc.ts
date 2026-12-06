import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import type { ApiFailure, ApiResponse, AuthState, OwnerProfile } from '@pos/shared-types';
import type { LocalApiClient } from './api-client.js';

/**
 * The renderer's authentication bridge (the owner and the attendants). Each channel is fixed; there is no generic "send" or
 * "request" channel. Main checks the sender, checks the shape of the arguments, then calls the API.
 * Session tokens returned by the API are kept here and stripped from every result the renderer gets.
 */
export const AUTH_CHANNELS = ['auth:get-state', 'auth:setup-owner', 'auth:login', 'auth:logout', 'auth:me', 'auth:change-password'] as const;

/** A result the renderer can show: no tokens, no secrets. */
export type BridgeResult<T> = { success: true; message: string; data: T } | ApiFailure;

// Shape and size only; the API applies the full rules (and is the authority on them).
const text = (max: number) => z.string().max(max);
const setupInput = z.object({ username: text(64), displayName: text(120), password: text(128) }).strict();
const loginInput = z.object({ username: text(64), password: text(128) }).strict();
const changePasswordInput = z.object({ currentPassword: text(128), newPassword: text(128) }).strict();

const refused = (message = 'This request was not accepted.'): ApiFailure => ({ success: false, code: 'BAD_REQUEST', message });

type SessionResult = { owner: OwnerProfile; session: { token: string; expiresAt: string } };

export function registerAuthIpc(ipc: Pick<IpcMain, 'handle'>, api: LocalApiClient, isTrustedSender: (event: IpcMainInvokeEvent) => boolean): void {
  const handle = <T>(channel: (typeof AUTH_CHANNELS)[number], handler: (input: unknown) => Promise<BridgeResult<T>>) => {
    ipc.handle(channel, async (event, input: unknown) => {
      if (!isTrustedSender(event)) return refused();
      return handler(input);
    });
  };

  const keepSession = (result: ApiResponse<SessionResult>): BridgeResult<{ owner: OwnerProfile; expiresAt: string }> => {
    if (!result.success) return result;
    api.setSession(result.data.session.token);
    return { success: true, message: result.message, data: { owner: result.data.owner, expiresAt: result.data.session.expiresAt } };
  };

  const dropSessionIfEnded = <T>(result: ApiResponse<T>): ApiResponse<T> => {
    if (!result.success && result.code === 'UNAUTHENTICATED') api.setSession(null);
    return result;
  };

  handle<AuthState>('auth:get-state', async () => {
    const result = await api.request<AuthState>('/auth/state', { withSession: true });
    // The API no longer recognises the session (expired, idle, revoked): forget the token.
    if (result.success && result.data.owner === null) api.setSession(null);
    return result;
  });

  handle('auth:setup-owner', async (input) => {
    const parsed = setupInput.safeParse(input);
    if (!parsed.success) return refused('Fill in the username, full name and password.');
    return keepSession(await api.request<SessionResult>('/auth/setup', { method: 'POST', body: parsed.data }));
  });

  handle('auth:login', async (input) => {
    const parsed = loginInput.safeParse(input);
    if (!parsed.success) return refused('Enter your username and password.');
    return keepSession(await api.request<SessionResult>('/auth/login', { method: 'POST', body: parsed.data }));
  });

  handle<null>('auth:logout', async () => {
    if (!api.hasSession()) return { success: true, message: 'Signed out', data: null };
    const result = await api.request<null>('/auth/logout', { method: 'POST', withSession: true });
    // Forget the token whatever the API said: signing out must always work on this side.
    api.setSession(null);
    return result.success || result.code === 'UNAUTHENTICATED' ? { success: true, message: 'Signed out', data: null } : result;
  });

  // The signed-in account changes its own password (an attendant must, when the owner chose it).
  handle<OwnerProfile>('auth:change-password', async (input) => {
    const parsed = changePasswordInput.safeParse(input);
    if (!parsed.success) return refused('Enter your current password and a new one.');
    if (!api.hasSession()) return { success: false, code: 'UNAUTHENTICATED', message: 'Sign in to continue.' };
    return dropSessionIfEnded(await api.request<OwnerProfile>('/auth/password', { method: 'POST', body: parsed.data, withSession: true }));
  });

  handle<OwnerProfile>('auth:me', async () => {
    if (!api.hasSession()) return { success: false, code: 'UNAUTHENTICATED', message: 'Sign in to continue.' };
    return dropSessionIfEnded(await api.request<OwnerProfile>('/auth/me', { withSession: true }));
  });
}
