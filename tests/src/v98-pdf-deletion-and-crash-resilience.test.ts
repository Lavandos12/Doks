import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import {
  installBrowserPolyfills,
  isPointerOnVerticalScrollbar,
  safeDisposeResource
} from '../../web/src/utils/browserPolyfills.js';
import { nodeMapToData } from '../../shared/src/schema.js';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');

describe('v98: PDF deletion & cross-browser black-screen crash resilience', () => {
  it('polyfills Promise.withResolvers when missing on target', async () => {
    class MockPromise<T> extends Promise<T> {}
    delete (MockPromise as any).withResolvers;
    const target = { Promise: MockPromise as unknown as typeof Promise };

    installBrowserPolyfills(target);
    expect(typeof (MockPromise as any).withResolvers).toBe('function');

    const { promise, resolve } = (MockPromise as any).withResolvers();
    resolve('ok-value');
    expect(await promise).toBe('ok-value');
  });

  it('polyfills Map.prototype.getOrInsertComputed and WeakMap.prototype.getOrInsertComputed', () => {
    class MockMap<K, V> extends Map<K, V> {}
    class MockWeakMap<K extends object, V> extends WeakMap<K, V> {}
    delete (MockMap.prototype as any).getOrInsertComputed;
    delete (MockWeakMap.prototype as any).getOrInsertComputed;

    installBrowserPolyfills({
      Map: MockMap as unknown as typeof Map,
      WeakMap: MockWeakMap as unknown as typeof WeakMap
    });

    const m = new MockMap<string, number>();
    let calls = 0;
    const first = (m as any).getOrInsertComputed('a', () => {
      calls++;
      return 42;
    });
    const second = (m as any).getOrInsertComputed('a', () => {
      calls++;
      return 99;
    });
    expect(first).toBe(42);
    expect(second).toBe(42);
    expect(calls).toBe(1);

    const wm = new MockWeakMap<object, string>();
    const key = {};
    let wmCalls = 0;
    const w1 = (wm as any).getOrInsertComputed(key, () => {
      wmCalls++;
      return 'cached';
    });
    const w2 = (wm as any).getOrInsertComputed(key, () => {
      wmCalls++;
      return 'other';
    });
    expect(w1).toBe('cached');
    expect(w2).toBe('cached');
    expect(wmCalls).toBe(1);
  });

  it('polyfills Uint8Array.fromBase64 and prototype.toBase64 when missing', () => {
    class MockUint8Array extends Uint8Array {}
    delete (MockUint8Array as any).fromBase64;
    delete (MockUint8Array.prototype as any).toBase64;

    installBrowserPolyfills({
      Uint8Array: MockUint8Array as unknown as typeof Uint8Array,
      atob: globalThis.atob,
      btoa: globalThis.btoa
    });

    const decoded: Uint8Array = (MockUint8Array as any).fromBase64('SGVsbG8gUERG');
    expect(new TextDecoder().decode(decoded)).toBe('Hello PDF');

    const sample = new MockUint8Array([72, 101, 108, 108, 111]);
    expect((sample as any).toBase64()).toBe('SGVsbG8=');
  });

  it('safeDisposeResource handles void, boolean, rejected promise, and sync throws', async () => {
    expect(() => safeDisposeResource(null)).not.toThrow();
    expect(() => safeDisposeResource(undefined)).not.toThrow();
    expect(() => safeDisposeResource(() => {})).not.toThrow();
    expect(() => safeDisposeResource(() => true)).not.toThrow();
    expect(() => safeDisposeResource(() => false)).not.toThrow();
    expect(() => safeDisposeResource(() => Promise.resolve('done'))).not.toThrow();
    expect(() => safeDisposeResource(() => Promise.reject(new Error('already destroyed')))).not.toThrow();
    expect(() =>
      safeDisposeResource(() => {
        throw new Error('sync cleanup failure');
      })
    ).not.toThrow();
    await new Promise((r) => setTimeout(r, 10));
  });

  it('isPointerOnVerticalScrollbar only matches clicks on scrollbar track', () => {
    const noScrollEl = {
      offsetWidth: 500,
      clientWidth: 500,
      getBoundingClientRect: () => ({ right: 600 } as DOMRect)
    };
    expect(isPointerOnVerticalScrollbar(noScrollEl, 595)).toBe(false);

    const withScrollEl = {
      offsetWidth: 500,
      clientWidth: 486,
      getBoundingClientRect: () => ({ right: 600 } as DOMRect)
    };
    expect(isPointerOnVerticalScrollbar(withScrollEl, 350)).toBe(false);
    expect(isPointerOnVerticalScrollbar(withScrollEl, 592)).toBe(true);
    expect(isPointerOnVerticalScrollbar(null, 592)).toBe(false);
  });

  it('nodeMapToData sanitizes null, plain objects, and non-finite coordinates from remote sync', () => {
    const fromNull = nodeMapToData('n-null', null);
    expect(fromNull.id).toBe('n-null');
    expect(fromNull.x).toBe(0);
    expect(fromNull.y).toBe(0);
    expect(fromNull.w).toBe(200);
    expect(fromNull.h).toBe(120);

    const doc = new Y.Doc();
    const yMap = doc.getMap('node');
    yMap.set('type', 'file');
    yMap.set('x', Number.NaN);
    yMap.set('y', Number.POSITIVE_INFINITY);
    yMap.set('w', -50);
    yMap.set('h', 0);
    yMap.set('text', { broken: true });
    yMap.set('fileName', 'report.pdf');

    const parsed = nodeMapToData('n-corrupt', yMap);
    expect(parsed.x).toBe(0);
    expect(parsed.y).toBe(0);
    expect(parsed.w).toBe(200);
    expect(parsed.h).toBe(120);
    expect(parsed.text).toBe('');
    expect(parsed.fileName).toBe('report.pdf');
  });

  it('enforces crash resilience and PDF deletion invariants across source files', () => {
    const mainSrc = fs.readFileSync(path.join(ROOT_DIR, 'web/src/main.tsx'), 'utf8');
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'web/src/app.tsx'), 'utf8');
    const pdfSrc = fs.readFileSync(path.join(ROOT_DIR, 'web/src/components/board/pdf-document-viewer.tsx'), 'utf8');
    const canvasSrc = fs.readFileSync(path.join(ROOT_DIR, 'web/src/components/board/board-canvas.tsx'), 'utf8');
    const idbSrc = fs.readFileSync(path.join(ROOT_DIR, 'web/src/state/indexeddb-cache.ts'), 'utf8');

    expect(mainSrc).toMatch(/^import '\.\/utils\/browserPolyfills\.js';/m);
    expect(mainSrc).toMatch(/<ErrorBoundary/);
    expect(appSrc).toMatch(/<ErrorBoundary/);

    expect(pdfSrc).toMatch(/import\('pdfjs-dist\/legacy\/build\/pdf\.mjs'\)/);
    expect(pdfSrc).not.toMatch(/^import \* as pdfjsLib from 'pdfjs-dist';/m);
    expect(pdfSrc).toMatch(/safeDisposeResource/);
    expect(pdfSrc).toMatch(/isPointerOnVerticalScrollbar/);
    expect(pdfSrc).not.toMatch(/onMouseDown=\{\(e\) => e\.stopPropagation\(\)\}/);

    expect(canvasSrc).toMatch(/data-testid="doc-card-delete-btn"/);
    expect(canvasSrc).toMatch(/<ErrorBoundary[\s\S]*?<PdfDocumentViewer/);
    expect(canvasSrc).toMatch(/const deleteSingleNode = \(id: string\) => \{[\s\S]*?if \(isLocked\)/);

    expect(idbSrc).toMatch(/try\s*\{\s*Y\.applyUpdate\(doc/);
  });
});
