import type {
  WorkspaceScope,
  BoardSummary,
  BoardMeta,
  NoteMeta,
  BridgeTransferRequest,
  BridgeTransferResponse,
  AiExportOptions,
  AiExportResult
} from '@doks/shared';

import {
  safeGetDocumentCookie,
  safeGetLocal,
  safeGetSession,
  safeHeaderValue,
  safeSetSession
} from '../utils/safeStorage.js';

export interface AgentStatusResponse {
  agentId: string;
  memberName: string;
  memberColor: string;
  peerPort: number;
  webPort: number;
  effectiveIp: string;
  /** @deprecated Lingering legacy identifier; prefer tailscaleIp, lanIp, or publicUrl */
  radminFound?: boolean;
  /** @deprecated Lingering legacy identifier; prefer tailscaleIp, lanIp, or publicUrl */
  radminIp?: string | null;
  tailscaleIp?: string | null;
  lanIp?: string | null;
  publicUrl?: string | null;
  preferredMeshIp?: string | null;
  meshInterfaceKind?: string;
  interfaces?: any[];
  peers: any[];
  connectedCount: number;
  teamKey?: string;
  keyFingerprint?: string;
  inviteLink?: string;
  token?: string;
  isHost?: boolean;
  isPeer?: boolean;
  viewerMode?: boolean;
  allowSolo?: boolean;
  bridge?: any;
  passwordRequired?: boolean;
  authenticated?: boolean;
  restoring?: boolean;
}

export type StatusResponse = AgentStatusResponse;

async function fetchWithOptionalTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  if (typeof AbortController === 'undefined' || init.signal || timeoutMs <= 0) {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch {}
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

class ApiClient {
  private sessionToken: string = '';
  private bridgeToken: string = '';
  private tokenPromise: Promise<string> | null = null;
  private lastStatus: AgentStatusResponse | null = null;

  constructor() {
    this.extractCookieToken();
  }

  private extractCookieToken(): void {
    const cookieStr = safeGetDocumentCookie();
    if (cookieStr) {
      const match = cookieStr.match(/(?:^|;\s*)doks_session=([^;]+)/);
      if (match && match[1]) {
        try { this.sessionToken = decodeURIComponent(match[1]); } catch { this.sessionToken = match[1]; }
      }
      const peerMatch = cookieStr.match(/(?:^|;\s*)doks_peer=([^;]+)/);
      if (peerMatch && peerMatch[1] && !this.sessionToken) {
        try { this.sessionToken = decodeURIComponent(peerMatch[1]); } catch { this.sessionToken = peerMatch[1]; }
      }
      const bridgeMatch = cookieStr.match(/(?:^|;\s*)doks_bridge=([^;]+)/);
      if (bridgeMatch && bridgeMatch[1] && !this.bridgeToken) {
        try { this.bridgeToken = decodeURIComponent(bridgeMatch[1]); } catch { this.bridgeToken = bridgeMatch[1]; }
      }
    }

    if (typeof window !== 'undefined') {
      try {
        const sp = new URLSearchParams(window.location.search);
        const bt = sp.get('b') || sp.get('bridge') || safeGetSession('doks_bridge_token') || '';
        if (bt) {
          this.bridgeToken = bt;
          safeSetSession('doks_bridge_token', bt);
        }
      } catch {
        // Ignore malformed URL query or storage SecurityError on iOS WKWebView
      }
    }
  }

  public async ensureAuthenticated(): Promise<string> {
    if (this.sessionToken && this.lastStatus) return this.sessionToken;
    if (this.tokenPromise) return this.tokenPromise;

    this.tokenPromise = (async () => {
      try {
        this.extractCookieToken();

        const headers: Record<string, string> = {};
        if (this.sessionToken) headers['X-Doks-Token'] = this.sessionToken;
        if (this.bridgeToken) headers['X-Doks-Bridge'] = this.bridgeToken;

        const res = await fetchWithOptionalTimeout(
          '/api/status',
          {
            credentials: 'include',
            cache: 'no-store',
            headers
          },
          25000
        );

        if (res.ok) {
          const data: AgentStatusResponse = await res.json();
          this.lastStatus = data;
          if (data.passwordRequired && !data.authenticated) {
            // Drop stale cookie token (e.g. after Render Free cold restart or password rotation)
            this.sessionToken = '';
          } else if (data.token) {
            this.sessionToken = data.token;
          }
        }
        if (!this.lastStatus || this.lastStatus.authenticated || !this.lastStatus.passwordRequired) {
          this.extractCookieToken();
        }
      } catch (err) {
        console.warn('[ApiClient] Failed to bootstrap session token:', err);
      } finally {
        this.tokenPromise = null;
      }
      return this.sessionToken;
    })();

    return this.tokenPromise;
  }

  public clearSessionToken(): void {
    this.sessionToken = '';
    this.lastStatus = null;
  }

  public getLastStatus(): AgentStatusResponse | null {
    return this.lastStatus;
  }

  public getSessionToken(): string {
    if (!this.sessionToken) this.extractCookieToken();
    return this.sessionToken;
  }

  public getBridgeToken(): string {
    if (!this.bridgeToken) this.extractCookieToken();
    return this.bridgeToken;
  }

  public setSessionToken(token: string): void {
    this.sessionToken = token;
  }

  public async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    await this.ensureAuthenticated();

    const headers = new Headers(init.headers || {});
    const safeSetHeader = (name: string, rawVal: string | null | undefined) => {
      if (!rawVal || headers.has(name)) return;
      const safe = safeHeaderValue(rawVal);
      if (!safe) return;
      try {
        headers.set(name, safe);
      } catch {
        // Never allow invalid header characters to break fetch on iOS WebKit
      }
    };

    safeSetHeader('X-Doks-Token', this.sessionToken);
    safeSetHeader('X-Doks-Bridge', this.bridgeToken);

    const accId =
      safeGetSession('doks_session_account_id') ||
      safeGetLocal('doks_account_id') ||
      safeGetSession('doks_session_member_id') ||
      safeGetLocal('doks_member_id') ||
      '';
    const accName =
      safeGetLocal('doks_account_name') ||
      safeGetSession('doks_display_name') ||
      safeGetLocal('doks_display_name') ||
      safeGetLocal('doks_member_name') ||
      '';
    const accSecret = safeGetLocal('doks_account_secret') || '';

    if (accId) {
      safeSetHeader('X-Doks-Account-Id', accId);
      safeSetHeader('X-Doks-Member-Id', accId);
    }
    safeSetHeader('X-Doks-Member-Name', accName);
    safeSetHeader('X-Doks-Account-Secret', accSecret);

    const response = await fetch(url, {
      ...init,
      headers,
      credentials: 'include'
    });

    return response;
  }

  public getWsUrl(scope: WorkspaceScope): string {
    if (typeof window === 'undefined') return '';
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = window.location.host || '127.0.0.1:4780';
    const token = this.getSessionToken();
    const tokenParam = token ? `&token=${encodeURIComponent(token)}` : '';
    const bridgeParam = this.bridgeToken ? `&b=${encodeURIComponent(this.bridgeToken)}` : '';
    return `${protocol}//${host}/ws?scope=${encodeURIComponent(scope)}${tokenParam}${bridgeParam}`;
  }

  // --- API Methods ---

  public async getStatus(): Promise<AgentStatusResponse> {
    const headers: Record<string, string> = {};
    const tok = this.getSessionToken();
    const bt = this.getBridgeToken();
    if (tok) headers['X-Doks-Token'] = tok;
    if (bt) headers['X-Doks-Bridge'] = bt;
    const res = await fetchWithOptionalTimeout(
      '/api/status',
      {
        credentials: 'include',
        cache: 'no-store',
        headers
      },
      25000
    );
    if (!res.ok) throw new Error(`Status request failed (${res.status} ${res.statusText || 'Error'})`);
    const data: AgentStatusResponse = await res.json();
    this.lastStatus = data;
    if (data.passwordRequired && !data.authenticated) {
      this.sessionToken = '';
    } else if (data.token) {
      this.sessionToken = data.token;
    }
    return data;
  }

  public async getBoards(scope: WorkspaceScope = 'team'): Promise<BoardSummary[]> {
    const res = await this.fetch(`/api/boards?scope=${encodeURIComponent(scope)}`);
    if (!res.ok) throw new Error(`Failed to list boards: ${res.statusText}`);
    return res.json();
  }

  public async createBoard(title: string, scope: WorkspaceScope = 'team', folder?: string | null): Promise<BoardMeta> {
    const res = await this.fetch('/api/boards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, scope, folder })
    });
    if (!res.ok) throw new Error(`Failed to create board: ${res.statusText}`);
    return res.json();
  }

  public async renameBoard(id: string, title: string, scope: WorkspaceScope = 'team'): Promise<void> {
    const res = await this.fetch(`/api/boards/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, scope })
    });
    if (!res.ok) throw new Error(`Failed to rename board: ${res.statusText}`);
  }

  public async deleteBoard(id: string, scope: WorkspaceScope = 'team', permanent = false): Promise<void> {
    const res = await this.fetch(`/api/boards/${encodeURIComponent(id)}?scope=${encodeURIComponent(scope)}${permanent ? '&permanent=true' : ''}`, {
      method: 'DELETE'
    });
    if (!res.ok) {
      let errMsg = res.statusText;
      try {
        const body = await res.json();
        if (body.error) errMsg = body.error;
      } catch {}
      throw new Error(errMsg);
    }
  }

  public async getNotes(scope: WorkspaceScope = 'team'): Promise<NoteMeta[]> {
    const res = await this.fetch(`/api/notes?scope=${encodeURIComponent(scope)}`);
    if (!res.ok) throw new Error(`Failed to list notes: ${res.statusText}`);
    return res.json();
  }

  public async createNote(title: string, folder?: string | null, scope: WorkspaceScope = 'team'): Promise<NoteMeta> {
    const res = await this.fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, folder, scope })
    });
    if (!res.ok) throw new Error(`Failed to create note: ${res.statusText}`);
    return res.json();
  }

  public async updateNote(id: string, updates: Partial<NoteMeta>, scope: WorkspaceScope = 'team'): Promise<void> {
    const res = await this.fetch(`/api/notes/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...updates, scope })
    });
    if (!res.ok) throw new Error(`Failed to update note: ${res.statusText}`);
  }

  public async deleteNote(id: string, scope: WorkspaceScope = 'team'): Promise<void> {
    const res = await this.fetch(`/api/notes/${encodeURIComponent(id)}?scope=${encodeURIComponent(scope)}`, {
      method: 'DELETE'
    });
    if (!res.ok) throw new Error(`Failed to delete note: ${res.statusText}`);
  }

  public async uploadAttachment(
    file: File | Blob,
    fileName: string,
    scope: WorkspaceScope = 'team'
  ): Promise<{ success: boolean; hash: string; fileName: string; size: number; mimeType: string }> {
    const buffer = await file.arrayBuffer();
    const res = await this.fetch(`/api/attachments?scope=${encodeURIComponent(scope)}`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'x-file-name': encodeURIComponent(fileName)
      },
      body: buffer
    });
    if (!res.ok) throw new Error(`Failed to upload attachment: ${res.statusText}`);
    return res.json();
  }

  public async getSnapshots(scope?: WorkspaceScope): Promise<any[]> {
    const query = scope ? `?scope=${encodeURIComponent(scope)}` : '';
    const res = await this.fetch(`/api/snapshots${query}`);
    if (!res.ok) throw new Error(`Failed to list snapshots: ${res.statusText}`);
    return res.json();
  }

  public async createSnapshot(description?: string, scope: WorkspaceScope = 'team'): Promise<any> {
    const res = await this.fetch('/api/snapshots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description, scope })
    });
    if (!res.ok) throw new Error(`Failed to create snapshot: ${res.statusText}`);
    return res.json();
  }

  public async restoreSnapshot(snapshotId: string, docName?: string, scope: WorkspaceScope = 'team'): Promise<boolean> {
    const res = await this.fetch('/api/snapshots/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshotId, docName, scope })
    });
    if (!res.ok) throw new Error(`Failed to restore snapshot: ${res.statusText}`);
    const data = await res.json();
    return Boolean(data.success);
  }

  public async transferNodes(req: BridgeTransferRequest): Promise<BridgeTransferResponse> {
    const res = await this.fetch('/api/bridge/transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req)
    });
    if (!res.ok) throw new Error(`Cross-scope transfer failed: ${res.statusText}`);
    return res.json();
  }

  public async exportAi(options: AiExportOptions): Promise<AiExportResult> {
    const res = await this.fetch('/api/export/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options)
    });
    if (!res.ok) throw new Error(`AI context export failed: ${res.statusText}`);
    return res.json();
  }

  public async exportVaultZip(scope?: WorkspaceScope): Promise<Blob> {
    const query = scope ? `?scope=${encodeURIComponent(scope)}` : '';
    const res = await this.fetch(`/api/export/vault${query}`);
    if (!res.ok) throw new Error(`Vault ZIP export failed: ${res.statusText}`);
    return res.blob();
  }

  public async importFile(
    file: File,
    options: { asBoard?: boolean; scope?: WorkspaceScope } = {}
  ): Promise<any> {
    const buffer = await file.arrayBuffer();
    const query = options.scope ? `?scope=${encodeURIComponent(options.scope)}` : '';
    const res = await this.fetch(`/api/import/file${query}`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'x-file-name': encodeURIComponent(file.name)
      },
      body: buffer
    });
    if (!res.ok) throw new Error(`File import failed: ${res.statusText}`);
    return res.json();
  }
}

export const api = new ApiClient();
export default api;
