import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A local stand-in for Google's OAuth token endpoint and the parts of the Drive v3 API the backups use,
 * faithful to the real protocol (resumable sessions, 308 + Range, appProperties searches, invalid_grant,
 * storageQuotaExceeded). It lets tests simulate what can't be done safely against a real account:
 * dropped connections mid-upload, an offline period, expired and revoked tokens, a full Drive and
 * corrupted files. No real Google account or credentials are involved.
 */

interface StoredFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  appProperties: Record<string, string>;
  trashed: boolean;
  createdTime: string;
  content: Buffer;
}

interface Session { id: string; metadata: Omit<StoredFile, 'id' | 'content' | 'createdTime' | 'trashed'>; total: number; received: Buffer }

export class FakeGoogle {
  server: Server;
  port = 0;
  files = new Map<string, StoredFile>();
  sessions = new Map<string, Session>();
  validRefreshTokens = new Set<string>(['refresh-token-1']);
  accessTokens = new Set<string>();
  /** Authorization codes: code → { challenge, redirectUri } (for the OAuth flow tests). */
  codes = new Map<string, { challenge: string; redirectUri: string; refreshToken: string }>();
  counters = { tokenRequests: 0, sessionsStarted: 0, chunkRequests: 0, chunkStarts: [] as number[] };
  faults = { dropChunkNumber: 0, quota: false, corruptUpload: false, corruptDownload: false, omitSha256: false, unavailable: false, chunkDelayMs: 0 };
  account = { emailAddress: 'owner.test@example.com', displayName: 'Shop Owner' };

  constructor() {
    this.server = createServer((request, response) => { void this.handle(request, response); });
  }

  async start(port = 0): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(port, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
    return this.baseUrl;
  }

  get baseUrl() { return `http://127.0.0.1:${this.port}`; }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** Restarts on the same port (the "internet came back"). */
  async restart(): Promise<void> {
    const port = this.port;
    this.server = createServer((request, response) => { void this.handle(request, response); });
    await this.start(port);
  }

  expireAccessTokens(): void { this.accessTokens.clear(); }
  revoke(token: string): void { this.validRefreshTokens.delete(token); this.accessTokens.clear(); }

  addFile(file: Partial<StoredFile> & { name: string; parents: string[]; content: Buffer; appProperties: Record<string, string> }): StoredFile {
    const stored: StoredFile = { id: randomBytes(12).toString('hex'), mimeType: 'application/octet-stream', trashed: false, createdTime: new Date().toISOString(), ...file };
    this.files.set(stored.id, stored);
    return stored;
  }

  private meta(file: StoredFile) {
    return {
      id: file.id, name: file.name, mimeType: file.mimeType, parents: file.parents, trashed: file.trashed, createdTime: file.createdTime, appProperties: file.appProperties,
      ...(file.mimeType.endsWith('folder') ? {} : {
        size: String(file.content.length),
        md5Checksum: createHash('md5').update(file.content).digest('hex'),
        ...(this.faults.omitSha256 ? {} : { sha256Checksum: createHash('sha256').update(file.content).digest('hex') }),
      }),
    };
  }

  private async body(request: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }

  private send(response: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) {
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(body === undefined ? '' : JSON.stringify(body));
  }

  private authorised(request: IncomingMessage): boolean {
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    return Boolean(token && this.accessTokens.has(token));
  }

  /** The search clauses the app uses: mimeType, trashed, appProperties has {...}, 'id' in parents. */
  private matches(file: StoredFile, query: string): boolean {
    for (const clause of query.split(/\s+and\s+(?![^{]*})/)) {
      const text = clause.trim();
      let match: RegExpExecArray | null;
      if ((match = /^mimeType = '(.+)'$/.exec(text))) { if (file.mimeType !== match[1]) return false; continue; }
      if ((match = /^trashed = (true|false)$/.exec(text))) { if (String(file.trashed) !== match[1]) return false; continue; }
      if ((match = /^appProperties has \{ key='(.+)' and value='(.+)' \}$/.exec(text))) { if (file.appProperties[match[1]!] !== match[2]!.replace(/\\'/g, "'")) return false; continue; }
      if ((match = /^'(.+)' in parents$/.exec(text))) { if (!file.parents.includes(match[1]!)) return false; continue; }
      throw new Error(`fake Drive: unsupported query clause: ${text}`);
    }
    return true;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', this.baseUrl);
    try {
      if (url.pathname === '/token' && request.method === 'POST') {
        this.counters.tokenRequests += 1;
        const form = new URLSearchParams((await this.body(request)).toString());
        if (form.get('grant_type') === 'authorization_code') {
          const code = this.codes.get(form.get('code') ?? '');
          const verifier = form.get('code_verifier') ?? '';
          const challenge = createHash('sha256').update(verifier).digest('base64url');
          if (!code || code.challenge !== challenge || code.redirectUri !== form.get('redirect_uri')) return this.send(response, 400, { error: 'invalid_grant' });
          this.codes.delete(form.get('code')!);
          this.validRefreshTokens.add(code.refreshToken);
          const access = `access-${randomBytes(6).toString('hex')}`;
          this.accessTokens.add(access);
          return this.send(response, 200, { access_token: access, refresh_token: code.refreshToken, expires_in: 3599, scope: 'https://www.googleapis.com/auth/drive.file', token_type: 'Bearer' });
        }
        if (!this.validRefreshTokens.has(form.get('refresh_token') ?? '')) return this.send(response, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
        const access = `access-${randomBytes(6).toString('hex')}`;
        this.accessTokens.add(access);
        return this.send(response, 200, { access_token: access, expires_in: 3599, token_type: 'Bearer' });
      }
      if (url.pathname === '/revoke') {
        const form = new URLSearchParams((await this.body(request)).toString());
        this.revoke(form.get('token') ?? url.searchParams.get('token') ?? '');
        return this.send(response, 200, {});
      }
      // Google's sign-in works but the Drive API itself is down (503 on every Drive call).
      if (this.faults.unavailable) return this.send(response, 503, { error: { code: 503, message: 'Service Unavailable', errors: [{ reason: 'backendError' }] } });
      if (!this.authorised(request)) return this.send(response, 401, { error: { code: 401, message: 'Invalid Credentials', errors: [{ reason: 'authError' }] } });

      if (url.pathname === '/drive/v3/about') return this.send(response, 200, { user: this.account, storageQuota: { limit: '16106127360', usage: '1048576' } });

      if (url.pathname === '/drive/v3/files' && request.method === 'GET') {
        const query = url.searchParams.get('q') ?? '';
        return this.send(response, 200, { files: [...this.files.values()].filter((file) => this.matches(file, query)).map((file) => this.meta(file)) });
      }
      if (url.pathname === '/drive/v3/files' && request.method === 'POST') {
        const body = JSON.parse((await this.body(request)).toString()) as { name: string; mimeType: string; parents?: string[]; appProperties?: Record<string, string> };
        const file = this.addFile({ name: body.name, mimeType: body.mimeType, parents: body.parents ?? ['root'], appProperties: body.appProperties ?? {}, content: Buffer.alloc(0) });
        return this.send(response, 200, this.meta(file));
      }
      const fileMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
      if (fileMatch) {
        const file = this.files.get(decodeURIComponent(fileMatch[1]!));
        if (!file) return this.send(response, 404, { error: { code: 404, message: 'File not found', errors: [{ reason: 'notFound' }] } });
        if (request.method === 'DELETE') { this.files.delete(file.id); return this.send(response, 204); }
        if (url.searchParams.get('alt') === 'media') {
          const content = Buffer.from(file.content);
          if (this.faults.corruptDownload && content.length > 100) content[content.length - 50] = content[content.length - 50]! ^ 0xff;
          response.writeHead(200, { 'content-type': 'application/octet-stream' });
          return void response.end(content);
        }
        return this.send(response, 200, this.meta(file));
      }

      if (url.pathname === '/upload/drive/v3/files' && request.method === 'POST' && url.searchParams.get('uploadType') === 'resumable') {
        if (this.faults.quota) return this.send(response, 403, { error: { code: 403, message: 'The user\'s Drive storage quota has been exceeded.', errors: [{ reason: 'storageQuotaExceeded' }] } });
        const metadata = JSON.parse((await this.body(request)).toString()) as Session['metadata'];
        const id = randomBytes(8).toString('hex');
        this.sessions.set(id, { id, metadata, total: Number(request.headers['x-upload-content-length']), received: Buffer.alloc(0) });
        this.counters.sessionsStarted += 1;
        return this.send(response, 200, {}, { location: `${this.baseUrl}/upload/drive/v3/files?uploadType=resumable&upload_id=${id}` });
      }
      if (url.pathname === '/upload/drive/v3/files' && request.method === 'PUT') {
        const session = this.sessions.get(url.searchParams.get('upload_id') ?? '');
        if (!session) return this.send(response, 404, { error: { code: 404, message: 'Upload session not found' } });
        const range = request.headers['content-range'] ?? '';
        const status = /^bytes \*\/(\d+)$/.exec(range);
        const data = await this.body(request);
        if (!status) {
          this.counters.chunkRequests += 1;
          const part = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
          if (!part) return this.send(response, 400, { error: { code: 400, message: 'Bad Content-Range' } });
          this.counters.chunkStarts.push(Number(part[1]));
          if (this.faults.chunkDelayMs) await new Promise((resolve) => setTimeout(resolve, this.faults.chunkDelayMs));
          if (this.faults.dropChunkNumber && this.counters.chunkRequests === this.faults.dropChunkNumber) {
            // The connection drops before Google stores this chunk.
            request.socket.destroy();
            return;
          }
          if (Number(part[1]) === session.received.length) session.received = Buffer.concat([session.received, data]);
        }
        if (session.received.length < session.total) {
          return this.send(response, 308, undefined, session.received.length > 0 ? { range: `bytes=0-${session.received.length - 1}` } : {});
        }
        const content = Buffer.from(session.received);
        if (this.faults.corruptUpload) content[10] = content[10]! ^ 0xff;
        const file = this.addFile({ ...session.metadata, content });
        this.sessions.delete(session.id);
        return this.send(response, 200, this.meta(file));
      }
      return this.send(response, 404, { error: { code: 404, message: 'Not found' } });
    } catch (error) {
      this.send(response, 500, { error: { code: 500, message: (error as Error).message } });
    }
  }
}
