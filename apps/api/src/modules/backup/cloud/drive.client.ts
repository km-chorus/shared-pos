import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * A small client for the official Google Drive v3 REST API and Google's OAuth token endpoint, covering
 * only what backups need. It never logs or returns tokens.
 *
 * Scope: https://www.googleapis.com/auth/drive.file, so the app can only see files and folders it created
 * itself. Nothing else in the owner's Drive is visible to it.
 */

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export interface DriveEndpoints {
  drive: string;
  upload: string;
  token: string;
}

/** Google's real endpoints, or a local fake server in tests (base URL validated by the configuration). */
export function driveEndpoints(baseUrl?: string): DriveEndpoints {
  if (!baseUrl) return { drive: 'https://www.googleapis.com/drive/v3', upload: 'https://www.googleapis.com/upload/drive/v3', token: 'https://oauth2.googleapis.com/token' };
  const base = baseUrl.replace(/\/$/, '');
  return { drive: `${base}/drive/v3`, upload: `${base}/upload/drive/v3`, token: `${base}/token` };
}

export type DriveErrorKind = 'revoked' | 'auth' | 'quota' | 'rate' | 'server' | 'network' | 'not-found' | 'permission' | 'bad-request';

export class DriveError extends Error {
  constructor(readonly kind: DriveErrorKind, message: string, readonly status: number | null = null) {
    super(message);
  }
}

async function errorFrom(response: Response, what: string): Promise<DriveError> {
  const body = (await response.json().catch(() => null)) as { error?: { errors?: Array<{ reason?: string }>; message?: string } | string; error_description?: string } | null;
  const reasons = typeof body?.error === 'object' ? (body.error.errors ?? []).map((item) => item.reason ?? '') : [];
  const status = response.status;
  if (typeof body?.error === 'string' && body.error === 'invalid_grant') return new DriveError('revoked', 'Google Drive access was revoked or has expired. Connect Google Drive again.', status);
  if (status === 401) return new DriveError('auth', `${what}: not authorised`, status);
  if (reasons.includes('storageQuotaExceeded') || reasons.includes('quotaExceeded')) return new DriveError('quota', 'Your Google Drive is full. Free some space or upgrade the storage plan; uploads will be retried.', status);
  if (status === 429 || reasons.includes('userRateLimitExceeded') || reasons.includes('rateLimitExceeded')) return new DriveError('rate', `${what}: Google asked to slow down`, status);
  if (status === 403) return new DriveError('permission', `${what}: Google Drive refused access`, status);
  if (status === 404) return new DriveError('not-found', `${what}: not found`, status);
  if (status >= 500) return new DriveError('server', `${what}: Google Drive is temporarily unavailable (${status})`, status);
  return new DriveError('bad-request', `${what}: request refused (${status})`, status);
}

/** Holds the refresh token and hands out short-lived access tokens, refreshing them when needed. */
export class TokenManager {
  private access: { token: string; expiresAt: number } | null = null;

  constructor(private readonly options: { endpoints: DriveEndpoints; clientId: string; clientSecret?: string | undefined; refreshToken: string; now?: () => number }) {}

  invalidate(): void {
    this.access = null;
  }

  async accessToken(): Promise<string> {
    const now = (this.options.now ?? Date.now)();
    if (this.access && this.access.expiresAt - 60_000 > now) return this.access.token;
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.options.refreshToken, client_id: this.options.clientId });
    if (this.options.clientSecret) body.set('client_secret', this.options.clientSecret);
    let response: Response;
    try {
      response = await fetch(this.options.endpoints.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new DriveError('network', 'No connection to Google. Uploads will continue when the internet is back.');
    }
    if (!response.ok) throw await errorFrom(response, 'Refreshing Google access');
    const data = (await response.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) throw new DriveError('auth', 'Google did not return an access token.');
    this.access = { token: data.access_token, expiresAt: now + (data.expires_in ?? 3600) * 1000 };
    return this.access.token;
  }
}

export interface DriveFile {
  id: string;
  name: string;
  size?: string;
  md5Checksum?: string;
  sha256Checksum?: string;
  createdTime?: string;
  parents?: string[];
  trashed?: boolean;
  appProperties?: Record<string, string>;
}

const FILE_FIELDS = 'id,name,size,md5Checksum,sha256Checksum,createdTime,parents,trashed,appProperties';

/** Escapes a value for a Drive search query string literal. */
const q = (value: string) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export class DriveClient {
  constructor(readonly endpoints: DriveEndpoints, private readonly tokens: TokenManager) {}

  /** Sends an authorised request; on 401 refreshes the access token once and tries again. */
  private async send(url: string, init: RequestInit & { timeoutMs?: number }, what: string, retryAuth = true): Promise<Response> {
    const token = await this.tokens.accessToken();
    let response: Response;
    try {
      response = await fetch(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(init.timeoutMs ?? 60_000) });
    } catch {
      throw new DriveError('network', 'No connection to Google Drive. Uploads will continue when the internet is back.');
    }
    if (response.status === 401 && retryAuth) {
      this.tokens.invalidate();
      return this.send(url, init, what, false);
    }
    return response;
  }

  private async json<T>(url: string, init: RequestInit, what: string): Promise<T> {
    const response = await this.send(url, init, what);
    if (!response.ok) throw await errorFrom(response, what);
    return (await response.json()) as T;
  }

  async about(): Promise<{ email: string | null; name: string | null; quota: { limit: number | null; usage: number | null } }> {
    const data = await this.json<{ user?: { emailAddress?: string; displayName?: string }; storageQuota?: { limit?: string; usage?: string } }>(
      `${this.endpoints.drive}/about?fields=user(displayName,emailAddress),storageQuota(limit,usage)`, { method: 'GET' }, 'Reading the Google account');
    return {
      email: data.user?.emailAddress ?? null,
      name: data.user?.displayName ?? null,
      quota: { limit: data.storageQuota?.limit ? Number(data.storageQuota.limit) : null, usage: data.storageQuota?.usage ? Number(data.storageQuota.usage) : null },
    };
  }

  /** Files the app created that match a search, never anything else (drive.file scope). */
  async search(query: string, pageToken?: string): Promise<{ files: DriveFile[]; nextPageToken?: string }> {
    const params = new URLSearchParams({ q: query, fields: `nextPageToken,files(${FILE_FIELDS})`, pageSize: '100', spaces: 'drive' });
    if (pageToken) params.set('pageToken', pageToken);
    return this.json(`${this.endpoints.drive}/files?${params}`, { method: 'GET' }, 'Listing Google Drive');
  }

  async findFolder(tag: string, parent: string | null): Promise<DriveFile | null> {
    const query = `mimeType = '${FOLDER_MIME}' and trashed = false and appProperties has { key='posFolder' and value=${q(tag)} }${parent ? ` and ${q(parent)} in parents` : ''}`;
    return (await this.search(query)).files[0] ?? null;
  }

  async createFolder(name: string, parent: string | null, tag: string): Promise<DriveFile> {
    return this.json(`${this.endpoints.drive}/files?fields=${FILE_FIELDS}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parent ? { parents: [parent] } : {}), appProperties: { posFolder: tag } }),
    }, 'Creating the backup folder');
  }

  async getFile(id: string): Promise<DriveFile> {
    return this.json(`${this.endpoints.drive}/files/${encodeURIComponent(id)}?fields=${FILE_FIELDS}`, { method: 'GET' }, 'Reading a cloud backup');
  }

  async deleteFile(id: string): Promise<void> {
    const response = await this.send(`${this.endpoints.drive}/files/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'Removing a broken upload');
    if (!response.ok && response.status !== 404) throw await errorFrom(response, 'Removing a broken upload');
  }

  /** Starts a resumable upload session and returns its URI (valid for about a week). */
  async startUpload(metadata: { name: string; parents: string[]; appProperties: Record<string, string>; description?: string }, size: number): Promise<string> {
    const response = await this.send(`${this.endpoints.upload}/files?uploadType=resumable&fields=${FILE_FIELDS}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'application/octet-stream', 'x-upload-content-length': String(size) },
      body: JSON.stringify({ ...metadata, mimeType: 'application/octet-stream' }),
    }, 'Starting the upload');
    if (!response.ok) throw await errorFrom(response, 'Starting the upload');
    const location = response.headers.get('location');
    if (!location) throw new DriveError('server', 'Google Drive did not return an upload session.');
    this.assertSessionUri(location);
    return location;
  }

  /** A session URI must point at the Drive upload endpoint; anything else (a tampered queue file) is refused. */
  assertSessionUri(uri: string): void {
    const expected = new URL(this.endpoints.upload);
    const actual = new URL(uri);
    if (actual.origin !== expected.origin || !actual.pathname.startsWith(expected.pathname)) throw new DriveError('bad-request', 'Unexpected upload session address.');
  }

  /** Where an interrupted upload stands: how many bytes Google has, or the finished file. */
  async uploadStatus(sessionUri: string, total: number): Promise<{ done: DriveFile } | { next: number } | { expired: true }> {
    this.assertSessionUri(sessionUri);
    const response = await this.send(sessionUri, { method: 'PUT', headers: { 'content-range': `bytes */${total}` } }, 'Resuming the upload');
    return this.chunkResult(response, 'Resuming the upload');
  }

  async uploadChunk(sessionUri: string, chunk: Buffer, start: number, total: number): Promise<{ done: DriveFile } | { next: number } | { expired: true }> {
    this.assertSessionUri(sessionUri);
    const end = start + chunk.length - 1;
    const response = await this.send(sessionUri, { method: 'PUT', headers: { 'content-range': `bytes ${start}-${end}/${total}`, 'content-length': String(chunk.length) }, body: chunk as unknown as BodyInit, timeoutMs: 120_000 }, 'Uploading');
    return this.chunkResult(response, 'Uploading');
  }

  private async chunkResult(response: Response, what: string): Promise<{ done: DriveFile } | { next: number } | { expired: true }> {
    if (response.status === 200 || response.status === 201) return { done: (await response.json()) as DriveFile };
    if (response.status === 308) {
      const range = response.headers.get('range');
      const match = range ? /bytes=0-(\d+)/.exec(range) : null;
      return { next: match ? Number(match[1]) + 1 : 0 };
    }
    if (response.status === 404 || response.status === 410) return { expired: true };
    throw await errorFrom(response, what);
  }

  async download(id: string, target: string): Promise<void> {
    const response = await this.send(`${this.endpoints.drive}/files/${encodeURIComponent(id)}?alt=media`, { method: 'GET', timeoutMs: 30 * 60_000 }, 'Downloading the backup');
    if (!response.ok || !response.body) throw await errorFrom(response, 'Downloading the backup');
    await pipeline(Readable.fromWeb(response.body as never), createWriteStream(target, { flags: 'wx', mode: 0o600 }));
  }
}
