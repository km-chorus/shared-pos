import type { ApiFailure, ApiResponse } from '@pos/shared-types';

/**
 * The only way the app talks to the local API. It lives in the Electron main process, so the client
 * secret and the owner's session token stay in main-process memory: the renderer never sees either,
 * and nothing is written to localStorage or disk.
 */
export class LocalApiClient {
  private sessionToken: string | null = null;

  constructor(private readonly options: { port: number; clientSecret: string; timeoutMs?: number }) {}

  get baseUrl(): string {
    return `http://127.0.0.1:${this.options.port}/api/v1`;
  }

  hasSession(): boolean {
    return this.sessionToken !== null;
  }

  setSession(token: string | null): void {
    this.sessionToken = token;
  }

  async request<T>(path: string, init: { method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; body?: unknown; withSession?: boolean } = {}): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = { accept: 'application/json', 'x-pos-client': this.options.clientSecret };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (init.withSession && this.sessionToken) headers.authorization = `Bearer ${this.sessionToken}`;
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
        redirect: 'error',
      });
      const body = (await response.json().catch(() => null)) as ApiResponse<T> | null;
      if (body && typeof body === 'object' && 'success' in body) return body;
      return offline('The local API sent an unexpected response.');
    } catch {
      return offline('The local API is not running. Restart the app.');
    }
  }
}

function offline(message: string): ApiFailure {
  return { success: false, code: 'API_OFFLINE', message };
}
