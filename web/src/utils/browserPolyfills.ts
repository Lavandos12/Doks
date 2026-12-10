/**
 * Cross-browser runtime polyfills & resilient resource helpers.
 * Ensures modern ES2024–ES2026 APIs (used by PDF.js and modern libraries)
 * never crash older Chrome, Edge, Yandex, Opera, Safari, or Firefox browsers.
 */

export interface PolyfillTarget {
  Promise?: typeof Promise;
  Map?: typeof Map;
  WeakMap?: typeof WeakMap;
  Uint8Array?: typeof Uint8Array;
  atob?: typeof atob;
  btoa?: typeof btoa;
}

function decodeBase64ToBytes(base64: string, atobFn?: typeof atob): Uint8Array {
  const cleaned = String(base64 || '')
    .replace(/[\t\n\f\r ]+/g, '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const padLen = (4 - (cleaned.length % 4)) % 4;
  const padded = cleaned + '='.repeat(padLen);

  if (typeof atobFn === 'function') {
    const binary = atobFn(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(padded, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  throw new Error('Base64 decoding is unavailable in this environment');
}

function encodeBytesToBase64(bytes: Uint8Array, btoaFn?: typeof btoa): string {
  if (typeof btoaFn === 'function') {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
      binary += String.fromCharCode.apply(null, Array.from(slice));
    }
    return btoaFn(binary);
  }

  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }

  throw new Error('Base64 encoding is unavailable in this environment');
}

/**
 * Installs missing ES2024/ES2026 built-ins on the given global target without
 * overwriting native implementations.
 */
export function installBrowserPolyfills(target: PolyfillTarget = globalThis as unknown as PolyfillTarget): void {
  const PromiseCtor = target.Promise as any;
  if (PromiseCtor && typeof PromiseCtor.withResolvers !== 'function') {
    Object.defineProperty(PromiseCtor, 'withResolvers', {
      configurable: true,
      writable: true,
      value: function withResolvers<T>() {
        let resolve!: (value: T | PromiseLike<T>) => void;
        let reject!: (reason?: unknown) => void;
        const promise = new this((res: (value: T | PromiseLike<T>) => void, rej: (reason?: unknown) => void) => {
          resolve = res;
          reject = rej;
        });
        return { promise, resolve, reject };
      }
    });
  }

  const MapCtor = target.Map as any;
  if (MapCtor?.prototype && typeof MapCtor.prototype.getOrInsertComputed !== 'function') {
    Object.defineProperty(MapCtor.prototype, 'getOrInsertComputed', {
      configurable: true,
      writable: true,
      value: function getOrInsertComputed<K, V>(this: Map<K, V>, key: K, callbackFn: (k: K) => V): V {
        if (this.has(key)) {
          return this.get(key) as V;
        }
        const computed = callbackFn(key);
        this.set(key, computed);
        return computed;
      }
    });
  }

  const WeakMapCtor = target.WeakMap as any;
  if (WeakMapCtor?.prototype && typeof WeakMapCtor.prototype.getOrInsertComputed !== 'function') {
    Object.defineProperty(WeakMapCtor.prototype, 'getOrInsertComputed', {
      configurable: true,
      writable: true,
      value: function getOrInsertComputed<K extends object, V>(
        this: WeakMap<K, V>,
        key: K,
        callbackFn: (k: K) => V
      ): V {
        if (this.has(key)) {
          return this.get(key) as V;
        }
        const computed = callbackFn(key);
        this.set(key, computed);
        return computed;
      }
    });
  }

  const Uint8Ctor = target.Uint8Array as any;
  if (Uint8Ctor && typeof Uint8Ctor.fromBase64 !== 'function') {
    Object.defineProperty(Uint8Ctor, 'fromBase64', {
      configurable: true,
      writable: true,
      value: function fromBase64(str: string): Uint8Array {
        return decodeBase64ToBytes(str, target.atob);
      }
    });
  }
  if (Uint8Ctor?.prototype && typeof Uint8Ctor.prototype.toBase64 !== 'function') {
    Object.defineProperty(Uint8Ctor.prototype, 'toBase64', {
      configurable: true,
      writable: true,
      value: function toBase64(this: Uint8Array): string {
        return encodeBytesToBase64(this, target.btoa);
      }
    });
  }
}

/**
 * Safely invokes a cleanup/destroy method that may return void, boolean,
 * a rejected Promise, or throw synchronously during component unmount.
 */
export function safeDisposeResource(disposeFn: (() => unknown) | null | undefined): void {
  if (typeof disposeFn !== 'function') return;
  try {
    const result = disposeFn();
    if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
      Promise.resolve(result).catch(() => {});
    }
  } catch {
    // Never let resource disposal crash component unmount or node deletion
  }
}

/**
 * Returns true if the pointer click landed on an element's visible vertical scrollbar track
 * (so dragging the scrollbar does not drag or deselect the parent canvas card).
 */
export function isPointerOnVerticalScrollbar(
  el: Pick<HTMLElement, 'offsetWidth' | 'clientWidth' | 'getBoundingClientRect'> | null | undefined,
  clientX: number
): boolean {
  if (!el || !Number.isFinite(clientX)) return false;
  const scrollbarWidth = el.offsetWidth - el.clientWidth;
  if (scrollbarWidth <= 0) return false;
  const rect = el.getBoundingClientRect();
  return clientX >= rect.right - scrollbarWidth - 2;
}

// Automatically install polyfills when imported at application startup
installBrowserPolyfills();
