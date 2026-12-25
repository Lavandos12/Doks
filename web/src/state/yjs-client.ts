import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { signal } from '@preact/signals';
import {
  type PeerMessage,
  encodeMessage,
  decodeMessage,
  uint8ArrayToBase64,
  base64ToUint8Array,
  DOC_INDEX,
  type WorkspaceScope,
  getScopedIndexDocName
} from '@doks/shared';
import { api, type AgentStatusResponse } from '../api/client.js';
import { loadDocFromIndexedDb, saveDocToIndexedDb } from './indexeddb-cache.js';
import { isConstrainedMobileBrowser } from '../utils/mobileMemory.js';
import { safeGetLocal } from '../utils/safeStorage.js';

export type AgentStatusInfo = AgentStatusResponse;

export const connectionState = signal<'connected' | 'connecting' | 'disconnected'>('connecting');
export const agentStatus = signal<AgentStatusInfo | null>(null);
export const statusError = signal<string | null>(null);
export const docSyncStatus = signal<Record<string, 'loading' | 'synced'>>({});

export class YjsClient {
  private socket?: WebSocket;
  private docs = new Map<string, Y.Doc>();
  private awarenessMap = new Map<string, awarenessProtocol.Awareness>();
  private activeSubscriptions = new Set<string>([DOC_INDEX]);
  private hydratedDocs = new Set<string>();
  private hydratingDocs = new Map<string, Promise<void>>();
  private isConnected = false;
  private reconnectTimer?: number;
  private statusPollTimer?: number;
  private pingInterval?: number;
  private lastWsActivityAt = 0;
  private currentScope: WorkspaceScope = 'team';
  private authBlocked = false;
  private fetchStatusNow?: () => Promise<void>;
  private tracedMilestones = new Set<string>();

  private traceOnce(stage: string, detail?: string): void {
    if (this.tracedMilestones.has(stage)) return;
    this.tracedMilestones.add(stage);
    if (typeof window !== 'undefined' && typeof (window as any).__DOKS_TRACE__ === 'function') {
      (window as any).__DOKS_TRACE__(stage, detail);
    }
  }

  constructor() {
    const saved = safeGetLocal('doks_scope') as WorkspaceScope | null;
    if (saved === 'solo' || saved === 'team') {
      this.currentScope = saved;
    }
    this.initSocket();
    this.startStatusPolling();
    this.attachResumeListeners();
  }

  private attachResumeListeners(): void {
    if (typeof window === 'undefined') return;
    const handleResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (this.fetchStatusNow) {
        void this.fetchStatusNow();
      }
      if (!this.authBlocked && (!this.socket || this.socket.readyState !== WebSocket.OPEN)) {
        this.reconnect();
      }
    };
    window.addEventListener('online', handleResume);
    window.addEventListener('pageshow', (ev: any) => {
      if (ev?.persisted || !this.isConnected) {
        handleResume();
      }
    });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          handleResume();
        }
      });
    }
  }

  private lastStatusJson = '';

  private startStatusPolling(): void {
    if (typeof window === 'undefined') return;
    const steadyPollMs = isConstrainedMobileBrowser() ? 12000 : 4000;
    const scheduleNext = (delayMs: number) => {
      if (this.statusPollTimer) {
        window.clearTimeout(this.statusPollTimer);
      }
      this.statusPollTimer = window.setTimeout(() => {
        void fetchStatus();
      }, delayMs);
    };

    const fetchStatus = async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && agentStatus.value !== null) {
        scheduleNext(steadyPollMs);
        return;
      }
      try {
        this.traceOnce('09_api_start');
        const data = await api.getStatus();
        this.traceOnce('09_api_ok', `auth=${data.authenticated ? 1 : 0},pwd=${data.passwordRequired ? 1 : 0}`);
        statusError.value = null;
        const wasBlocked = this.authBlocked;
        this.authBlocked = Boolean(data.passwordRequired && !data.authenticated);
        const serialized = JSON.stringify(data);
        if (serialized !== this.lastStatusJson) {
          this.lastStatusJson = serialized;
          agentStatus.value = data;
        }
        if (wasBlocked && !this.authBlocked && !this.isConnected) {
          this.reconnect();
        }
        scheduleNext(steadyPollMs);
      } catch (err: any) {
        this.traceOnce('09_api_err', err?.message || 'status_failed');
        if (agentStatus.value === null) {
          statusError.value = err?.message || 'Unable to connect to Doks server';
          scheduleNext(2500);
        } else {
          scheduleNext(steadyPollMs);
        }
      }
    };

    this.fetchStatusNow = fetchStatus;
    void fetchStatus();
  }

  public retryStatusBootstrap(): void {
    statusError.value = null;
    if (this.fetchStatusNow) {
      void this.fetchStatusNow();
    }
    if (!this.isConnected) {
      this.reconnect();
    }
  }

  public notifyAuthenticated(token?: string): void {
    if (token) {
      api.setSessionToken(token);
    }
    this.authBlocked = false;
    statusError.value = null;
    this.hydratedDocs.clear();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.reconnect();
  }

  private setDocSyncState(docName: string, state: 'loading' | 'synced'): void {
    if (docSyncStatus.value[docName] === state) return;
    docSyncStatus.value = { ...docSyncStatus.value, [docName]: state };
  }

  private isSnapshotCandidateDoc(docName: string): boolean {
    if (typeof window === 'undefined') return false;
    const isCloud =
      window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1';
    if (!isCloud) return false;
    return (
      docName.includes('doks-board-') ||
      docName.includes(':board:') ||
      docName.includes('doks-note-') ||
      docName.includes(':note:')
    );
  }

  private httpHydrateDoc(docName: string, doc: Y.Doc): Promise<void> {
    const existing = this.hydratingDocs.get(docName);
    if (existing) return existing;
    if (this.hydratedDocs.has(docName)) return Promise.resolve();

    this.setDocSyncState(docName, 'loading');
    const startedAt = Date.now();
    const task = (async () => {
      try {
        const controller =
          typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller
          ? window.setTimeout(() => {
              try {
                controller.abort();
              } catch {}
            }, 25000)
          : null;
        try {
          const res = await api.fetch(
            `/api/docs/${encodeURIComponent(docName)}/snapshot`,
            {
              cache: 'no-store',
              signal: controller ? controller.signal : undefined
            }
          );
          if (res.status === 200) {
            const buf = await res.arrayBuffer();
            const bytes = new Uint8Array(buf);
            if (bytes.byteLength > 0) {
              Y.applyUpdate(doc, bytes, 'agent');
            }
            this.hydratedDocs.add(docName);
            this.setDocSyncState(docName, 'synced');
            this.traceOnce(
              '11_http_snap',
              `${docName}:${bytes.byteLength}b/${Date.now() - startedAt}ms`
            );
          } else if (res.status === 204) {
            this.hydratedDocs.add(docName);
            this.setDocSyncState(docName, 'synced');
          }
        } finally {
          if (timer !== null) window.clearTimeout(timer);
        }
      } catch (err: any) {
        this.traceOnce('11_http_snap_err', err?.message || 'failed');
      } finally {
        this.hydratingDocs.delete(docName);
      }
    })();

    this.hydratingDocs.set(docName, task);
    return task;
  }

  public switchScope(newScope: WorkspaceScope): void {
    if (this.currentScope === newScope) return;
    this.currentScope = newScope;
    // Zero-reconnect dual-scope: keep socket open and ensure the new scope's index is subscribed
    const indexDocName = getScopedIndexDocName(newScope);
    this.subscribeDoc(indexDocName);
  }

  public reconnect(): void {
    if (this.socket) {
      try {
        this.socket.close();
      } catch {}
    }
    this.initSocket();
  }

  private async initSocket(): Promise<void> {
    if (typeof window === 'undefined') return;
    if (this.authBlocked) {
      connectionState.value = 'disconnected';
      return;
    }
    connectionState.value = 'connecting';

    try {
      await api.ensureAuthenticated();
      const latestStatus = agentStatus.value || api.getLastStatus();
      if (latestStatus && !agentStatus.value) {
        agentStatus.value = latestStatus;
      }
      if (this.authBlocked || (latestStatus?.passwordRequired && !latestStatus.authenticated && !api.getSessionToken())) {
        this.authBlocked = true;
        connectionState.value = 'disconnected';
        return;
      }
      const wsUrl = api.getWsUrl(this.currentScope);
      this.traceOnce('10_ws_init', wsUrl.split('?')[0]);

      let openedOnce = false;
      this.socket = new WebSocket(wsUrl);

      this.socket.onopen = () => {
        openedOnce = true;
        this.isConnected = true;
        this.lastWsActivityAt = Date.now();
        connectionState.value = 'connected';
        this.traceOnce('10_ws_open');
        if (this.pingInterval) clearInterval(this.pingInterval);
        this.pingInterval = window.setInterval(() => {
          if (this.socket && this.socket.readyState === WebSocket.OPEN) {
            // Allow up to 90s silence so slow mobile/VPN initial sync downloads never self-abort
            if (this.lastWsActivityAt > 0 && Date.now() - this.lastWsActivityAt > 90000) {
              try {
                this.socket.close();
              } catch {}
              return;
            }
            this.socket.send(JSON.stringify({ type: 'ping' }));
          }
        }, 15000);

        for (const docName of this.activeSubscriptions) {
          this.subscribeDoc(docName);
        }
      };

      this.socket.onmessage = (event) => {
        this.lastWsActivityAt = Date.now();
        try {
          const msg = decodeMessage(event.data);
          if (msg.type === 'pong') {
            return;
          }
          if (msg.type === 'sync') {
            const doc = this.getOrCreateDoc(msg.docName);
            const data = base64ToUint8Array(msg.data);
            const decoder = decoding.createDecoder(data);
            const encoder = encoding.createEncoder();

            const syncMsgType = data[0];
            syncProtocol.readSyncMessage(decoder, encoder, doc, 'agent');
            this.traceOnce('11_yjs_synced', `${msg.docName}:${data.byteLength}b`);
            if (syncMsgType === 1 || syncMsgType === 2) {
              this.hydratedDocs.add(msg.docName);
              this.setDocSyncState(msg.docName, 'synced');
            }

            if (encoding.length(encoder) > 0) {
              this.sendSync(msg.docName, encoding.toUint8Array(encoder));
            }
          } else if (msg.type === 'awareness') {
            const awareness = this.getOrCreateAwareness(msg.docName);
            const data = base64ToUint8Array(msg.data);
            awarenessProtocol.applyAwarenessUpdate(awareness, data, 'agent');
          }
        } catch (err) {
          console.error('[YjsClient] WS message error:', err);
        }
      };

      this.socket.onclose = (ev) => {
        this.isConnected = false;
        connectionState.value = 'disconnected';
        this.traceOnce('10_ws_close', `code=${ev?.code || 0}`);
        if (this.pingInterval) {
          clearInterval(this.pingInterval);
          this.pingInterval = undefined;
        }
        // If handshake failed before ever opening (e.g. 401 from stale cookie after Render cold restart),
        // immediately re-verify /api/status so PasswordModal appears instead of hammering /ws.
        if (!openedOnce && !this.authBlocked && this.fetchStatusNow) {
          api.clearSessionToken();
          void this.fetchStatusNow();
        }
        this.scheduleReconnect();
      };

      this.socket.onerror = () => {
        this.traceOnce('10_ws_err');
        // Error triggers onclose
      };
    } catch (err) {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.authBlocked) return;
    if (this.reconnectTimer) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.authBlocked) {
        this.initSocket();
      }
    }, 1500);
  }

  private wiredDocs = new WeakSet<Y.Doc>();

  private attachDocPersistenceAndSync(docName: string, doc: Y.Doc): void {
    if (this.wiredDocs.has(doc)) return;
    this.wiredDocs.add(doc);
    this.activeSubscriptions.add(docName);

    const isMobile = isConstrainedMobileBrowser();
    const isCloudHost =
      typeof window !== 'undefined' &&
      window.location.hostname !== 'localhost' &&
      window.location.hostname !== '127.0.0.1';

    // On constrained mobile browsers accessing a live cloud board, skip pre-hydrating
    // stale IndexedDB board blobs so we never flash outdated state or double memory
    // before the live WebSocket sync arrives.
    const skipMobileCloudBoardCache =
      isMobile && isCloudHost && (docName.includes(':board:') || docName.includes('doks-board-'));
    if (!skipMobileCloudBoardCache) {
      loadDocFromIndexedDb(docName, doc);
    }

    // Save on updates with debounce (longer on mobile to avoid post-sync RAM spikes)
    let saveTimeout: any = null;
    const saveDelayMs = isMobile ? 3500 : 500;
    doc.on('update', (update: Uint8Array, origin: any) => {
      if (origin !== 'indexeddb' && !skipMobileCloudBoardCache) {
        clearTimeout(saveTimeout);
        saveTimeout = setTimeout(() => {
          const viewer = Boolean(agentStatus.value?.viewerMode || isMobile);
          saveDocToIndexedDb(docName, doc, { isViewer: viewer && origin === 'agent' });
        }, saveDelayMs);
      }
      if (origin !== 'agent') {
        const encoder = encoding.createEncoder();
        syncProtocol.writeUpdate(encoder, update);
        this.sendSync(docName, encoding.toUint8Array(encoder));
      }
    });
  }

  public registerDoc(docName: string, doc: Y.Doc): void {
    if (!this.docs.has(docName)) {
      this.docs.set(docName, doc);
    }
    this.attachDocPersistenceAndSync(docName, doc);
  }

  public getDoc(docName: string): Y.Doc | undefined {
    return this.docs.get(docName);
  }

  public getOrCreateDoc(docName: string): Y.Doc {
    let doc = this.docs.get(docName);
    if (!doc) {
      doc = new Y.Doc();
      this.docs.set(docName, doc);
      this.attachDocPersistenceAndSync(docName, doc);
      this.subscribeDoc(docName);
    }
    return doc;
  }

  public getOrCreateAwareness(docName: string): awarenessProtocol.Awareness {
    let aw = this.awarenessMap.get(docName);
    if (!aw) {
      const doc = this.getOrCreateDoc(docName);
      aw = new awarenessProtocol.Awareness(doc);
      this.awarenessMap.set(docName, aw);

      aw.on('update', ({ added, updated, removed }: any, origin: any) => {
        if (origin !== 'agent') {
          const changedClients = added.concat(updated).concat(removed);
          const update = awarenessProtocol.encodeAwarenessUpdate(aw!, changedClients);
          this.sendAwareness(docName, update);
        }
      });
    }
    return aw;
  }

  public subscribeDoc(docName: string): void {
    this.activeSubscriptions.add(docName);
    const doc = this.getOrCreateDoc(docName);

    const sendWsSubscribeAndStep1 = () => {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        this.socket.send(encodeMessage({ type: 'subscribe', docName }));
        const encoder = encoding.createEncoder();
        syncProtocol.writeSyncStep1(encoder, doc);
        this.sendSync(docName, encoding.toUint8Array(encoder));
      }
    };

    // On cloud hosts (e.g. Render), fetch gzipped binary snapshot over HTTP first so large
    // boards hydrate 5-12x faster than uncompressed base64 over WebSocket, then finish with
    // a tiny WS SyncStep1 delta.
    if (this.isSnapshotCandidateDoc(docName) && !this.hydratedDocs.has(docName) && !this.authBlocked) {
      void this.httpHydrateDoc(docName, doc).then(() => {
        if (this.activeSubscriptions.has(docName)) {
          sendWsSubscribeAndStep1();
        }
      });
      return;
    }

    sendWsSubscribeAndStep1();
  }

  public unsubscribeDoc(docName: string): void {
    if (docName === DOC_INDEX) return; // Keep index subscribed
    this.activeSubscriptions.delete(docName);
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(encodeMessage({ type: 'unsubscribe', docName }));
    }
  }

  public requestSync(docName: string): void {
    this.subscribeDoc(docName);
  }

  private sendSync(docName: string, data: Uint8Array): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      const msg: PeerMessage = {
        type: 'sync',
        docName,
        data: uint8ArrayToBase64(data)
      };
      this.socket.send(encodeMessage(msg));
    }
  }

  private sendAwareness(docName: string, data: Uint8Array): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      const msg: PeerMessage = {
        type: 'awareness',
        docName,
        data: uint8ArrayToBase64(data)
      };
      this.socket.send(encodeMessage(msg));
    }
  }

  public getIndexDoc(): Y.Doc {
    return this.getOrCreateDoc(DOC_INDEX);
  }
}

export const yjsClient = new YjsClient();
