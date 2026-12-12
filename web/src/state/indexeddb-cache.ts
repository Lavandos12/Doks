import * as Y from 'yjs';
import { isConstrainedMobileBrowser, shouldPersistDocToIndexedDb } from '../utils/mobileMemory.js';

const DB_NAME = 'doks_client_cache';
const STORE_NAME = 'yjs_docs';

let sharedDbPromise: Promise<IDBDatabase> | null = null;
let idbTraceSent = false;

function traceIdb(stage: string, detail?: string): void {
  if (typeof window !== 'undefined' && typeof (window as any).__DOKS_TRACE__ === 'function') {
    (window as any).__DOKS_TRACE__(stage, detail);
  }
}

function openDatabase(): Promise<IDBDatabase> {
  if (sharedDbPromise) return sharedDbPromise;
  const shouldTrace = !idbTraceSent;
  idbTraceSent = true;
  if (shouldTrace) traceIdb('08_idb_start');

  sharedDbPromise = new Promise((resolve, reject) => {
    let settled = false;
    const finishError = (err: unknown, traceStage = '08_idb_err') => {
      if (settled) return;
      settled = true;
      sharedDbPromise = null;
      const errObj = err instanceof Error ? err : new Error(String(err || 'IndexedDB error'));
      if (shouldTrace) traceIdb(traceStage, errObj.message);
      reject(errObj);
    };

    try {
      if (typeof window === 'undefined' || !window.indexedDB) {
        return finishError(new Error('IndexedDB not supported in this environment'));
      }
      const timeout = window.setTimeout(() => {
        finishError(new Error('IndexedDB open timed out'), '08_idb_timeout');
      }, 2000);

      const req = window.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        } catch {}
      };
      req.onsuccess = () => {
        window.clearTimeout(timeout);
        if (settled) {
          try { req.result.close(); } catch {}
          return;
        }
        settled = true;
        const db = req.result;
        db.onclose = () => {
          sharedDbPromise = null;
        };
        if (shouldTrace) traceIdb('08_idb_ok');
        resolve(db);
      };
      req.onerror = () => {
        window.clearTimeout(timeout);
        finishError(req.error || new Error('IndexedDB open failed'));
      };
      req.onblocked = () => {
        window.clearTimeout(timeout);
        finishError(new Error('IndexedDB open blocked'), '08_idb_blocked');
      };
    } catch (err) {
      finishError(err);
    }
  });
  return sharedDbPromise;
}

export async function loadDocFromIndexedDb(docName: string, doc: Y.Doc): Promise<boolean> {
  try {
    const db = await openDatabase();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(docName);
      req.onsuccess = () => {
        if (req.result && req.result instanceof Uint8Array && req.result.byteLength > 0) {
          try {
            Y.applyUpdate(doc, req.result, 'indexeddb');
            resolve(true);
          } catch (err) {
            console.warn('[indexeddb-cache] Ignoring corrupted cached snapshot for', docName, err);
            resolve(false);
          }
        } else {
          resolve(false);
        }
      };
      req.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}

export async function saveDocToIndexedDb(
  docName: string,
  doc: Y.Doc,
  options?: { isViewer?: boolean }
): Promise<void> {
  try {
    const isMobile = isConstrainedMobileBrowser();
    const isViewer = Boolean(options?.isViewer);
    // Avoid encoding huge Yjs state into RAM on mobile viewers at all
    if (isMobile && isViewer) return;

    const state = Y.encodeStateAsUpdate(doc);
    if (!shouldPersistDocToIndexedDb(isMobile, isViewer, state.byteLength)) {
      return;
    }
    const db = await openDatabase();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(state, docName);
  } catch {}
}

