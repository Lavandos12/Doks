import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from '@doks/shared';
import { DocManager } from '../../agent/src/storage/doc-manager.js';
import { StateStore } from '../../agent/src/storage/state-store.js';
import { PeerService } from '../../agent/src/peer/peer-service.js';
import { AgentHttpServer } from '../../agent/src/server/http-server.js';
import { installBrowserPolyfills } from '../../web/src/utils/browserPolyfills.js';
import {
  safeGetLocal,
  safeSetLocal,
  safeRemoveLocal,
  safeGetSession,
  safeSetSession,
  safeHeaderValue,
  safeCopyText
} from '../../web/src/utils/safeStorage.js';

describe('v101 iOS WebKit Site Loader, Polyfills, Storage & Server Compatibility', () => {
  it('installs Safari/iOS WebKit polyfills (crypto.randomUUID, Object.hasOwn, Array.at, String.replaceAll, structuredClone, Promise.withResolvers)', () => {
    const fakeCrypto: any = {
      getRandomValues(arr: Uint8Array) {
        for (let i = 0; i < arr.length; i++) arr[i] = (i * 17 + 5) & 0xff;
        return arr;
      }
    };
    const FakeObj: any = {};
    function FakeArr() {}
    FakeArr.prototype = {};
    function FakeStr() {}
    FakeStr.prototype = {};
    class FakePromise<T> extends Promise<T> {}
    delete (FakePromise as any).withResolvers;

    const target: any = {
      Object: FakeObj,
      Array: FakeArr,
      String: FakeStr,
      Promise: FakePromise,
      crypto: fakeCrypto,
      structuredClone: undefined
    };

    installBrowserPolyfills(target);

    expect(typeof target.Object.hasOwn).toBe('function');
    expect(target.Object.hasOwn({ a: 1 }, 'a')).toBe(true);
    expect(target.Object.hasOwn({ a: 1 }, 'b')).toBe(false);

    expect(typeof target.Array.prototype.at).toBe('function');
    expect(target.Array.prototype.at.call(['x', 'y', 'z'], -1)).toBe('z');
    expect(target.Array.prototype.at.call(['x', 'y', 'z'], 1)).toBe('y');
    expect(target.Array.prototype.at.call(['x', 'y', 'z'], 10)).toBeUndefined();

    expect(typeof target.String.prototype.replaceAll).toBe('function');
    expect(target.String.prototype.replaceAll.call('a-b-c', '-', '_')).toBe('a_b_c');

    expect(typeof target.crypto.randomUUID).toBe('function');
    const uuid = target.crypto.randomUUID();
    expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    expect(typeof target.structuredClone).toBe('function');
    const cloned = target.structuredClone({ nested: [1, 2, 3] });
    expect(cloned).toEqual({ nested: [1, 2, 3] });

    expect(typeof target.Promise.withResolvers).toBe('function');
  });

  it('survives SecurityError when localStorage/sessionStorage are blocked (iOS WKWebView / strict cookie mode)', () => {
    const origLocal = (globalThis as any).localStorage;
    const origSession = (globalThis as any).sessionStorage;
    const throwingStorage = {
      getItem() {
        throw new Error('SecurityError: The operation is insecure.');
      },
      setItem() {
        throw new Error('SecurityError: The operation is insecure.');
      },
      removeItem() {
        throw new Error('SecurityError: The operation is insecure.');
      }
    };
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: throwingStorage });
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: throwingStorage });

    try {
      expect(safeGetLocal('doks_scope')).toBeNull();
      expect(safeSetLocal('doks_scope', 'team')).toBe(false);
      expect(safeRemoveLocal('doks_theme')).toBe(false);
      expect(safeGetSession('doks_bridge_token')).toBeNull();
      expect(safeSetSession('doks_bridge_token', 'abc')).toBe(false);
    } finally {
      if (origLocal === undefined) {
        delete (globalThis as any).localStorage;
      } else {
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: origLocal });
      }
      if (origSession === undefined) {
        delete (globalThis as any).sessionStorage;
      } else {
        Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: origSession });
      }
    }
  });

  it('sanitizes Cyrillic / non-ISO-8859-1 header values so Fetch Headers.set never throws TypeError', () => {
    const encoded = safeHeaderValue('Иван Петров');
    expect(encoded).toBe(encodeURIComponent('Иван Петров'));
    expect(() => {
      const h = new Headers();
      h.set('X-Doks-Member-Name', encoded);
    }).not.toThrow();

    expect(safeHeaderValue('Alex_Dev')).toBe('Alex_Dev');
    expect(safeHeaderValue('line1\r\nline2')).toBe('line1 line2');
  });

  it('serves iOS WebKit-friendly static headers, CSP, and allows opaque Origin: null only on read-only static assets', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doks-v101-ios-'));
    const statePath = path.join(tmp, 'state');
    const vaultPath = path.join(tmp, 'vault');
    const webDist = path.join(tmp, 'web-dist');
    const assetsDir = path.join(webDist, 'assets');
    fs.mkdirSync(statePath, { recursive: true });
    fs.mkdirSync(vaultPath, { recursive: true });
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(webDist, 'index.html'), '<!doctype html><html><body>ok</body></html>');
    fs.writeFileSync(path.join(assetsDir, 'index-test.js'), 'console.log("ok");');

    const dm = new DocManager(new StateStore(statePath));
    const config: AgentConfig = {
      agentId: 'ios-loader-agent',
      memberName: 'Host',
      memberColor: '#6366f1',
      peerPort: 14970,
      webPort: 13970,
      teamKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      peers: [],
      statePath,
      vaultPath
    };
    const ps = new PeerService(config, dm);
    const srv = new AgentHttpServer({ config, docManager: dm, peerService: ps, webDistPath: webDist });
    const fastify = (srv as any).fastify;

    try {
      // 1. iOS WKWebView opaque Origin: null on GET /assets/*.js must succeed and receive immutable Cache-Control without Set-Cookie
      const assetRes = await fastify.inject({
        method: 'GET',
        url: '/assets/index-test.js',
        headers: {
          host: 'doks.onrender.com',
          origin: 'null'
        }
      });
      expect(assetRes.statusCode).toBe(200);
      expect(String(assetRes.headers['cache-control'] || '')).toContain('immutable');
      expect(assetRes.headers['set-cookie']).toBeUndefined();

      // 2. CSP includes WebKit-compatible child-src, blob: script-src, font-src, and blob:/data: connect-src
      const csp = String(assetRes.headers['content-security-policy'] || '');
      expect(csp).toContain("script-src 'self' 'unsafe-inline' blob:");
      expect(csp).toContain("child-src 'self' blob: data:");
      expect(csp).toContain("connect-src 'self' ws: wss: blob: data:");

      // 3. Opaque Origin: null on API mutations must still be rejected with 403
      const apiPostRes = await fastify.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: {
          host: 'doks.onrender.com',
          origin: 'null',
          'content-type': 'application/json'
        },
        payload: JSON.stringify({ password: 'test' })
      });
      expect(apiPostRes.statusCode).toBe(403);

      // 4. Reverse-proxy x-forwarded-host matching Origin must succeed
      const forwardedRes = await fastify.inject({
        method: 'GET',
        url: '/api/status',
        headers: {
          host: '127.0.0.1:10000',
          'x-forwarded-host': 'doks.onrender.com',
          'x-forwarded-proto': 'https',
          origin: 'https://doks.onrender.com'
        }
      });
      expect(forwardedRes.statusCode).toBe(200);

      // 5. Tailscale CGNAT (100.64.0.0/10) Host header must be accepted
      const tailscaleRes = await fastify.inject({
        method: 'GET',
        url: '/api/status',
        headers: {
          host: '100.88.12.34:4780'
        }
      });
      expect(tailscaleRes.statusCode).toBe(200);

      // 6. Active Phone Bridge *.trycloudflare.com Host header must be accepted when bridge is enabled
      const origBridgeStatus = (srv as any).bridgeService.getStatus.bind((srv as any).bridgeService);
      (srv as any).bridgeService.getStatus = () => ({ ...origBridgeStatus(), enabled: true });
      try {
        const tunnelRes = await fastify.inject({
          method: 'GET',
          url: '/api/status',
          headers: {
            host: 'demo-iphone-bridge.trycloudflare.com'
          }
        });
        expect(tunnelRes.statusCode).toBe(200);
      } finally {
        (srv as any).bridgeService.getStatus = origBridgeStatus;
      }

      // 7. Custom DOKS_ALLOWED_HOSTS hostname must be accepted
      const prevAllowedHosts = process.env.DOKS_ALLOWED_HOSTS;
      process.env.DOKS_ALLOWED_HOSTS = 'notes.myteam.example';
      try {
        const customHostRes = await fastify.inject({
          method: 'GET',
          url: '/api/status',
          headers: {
            host: 'notes.myteam.example'
          }
        });
        expect(customHostRes.statusCode).toBe(200);
      } finally {
        if (prevAllowedHosts === undefined) {
          delete process.env.DOKS_ALLOWED_HOSTS;
        } else {
          process.env.DOKS_ALLOWED_HOSTS = prevAllowedHosts;
        }
      }

      // 8. Missing hashed JS/CSS assets must return 404 text/plain (never 200 index.html under nosniff)
      const missingAssetRes = await fastify.inject({
        method: 'GET',
        url: '/assets/index-stale-hash.js',
        headers: {
          host: 'doks.onrender.com'
        }
      });
      expect(missingAssetRes.statusCode).toBe(404);
      expect(String(missingAssetRes.headers['content-type'] || '')).toContain('text/plain');
      expect(missingAssetRes.body).not.toContain('<!doctype html>');

      // 9. /reset endpoint sends Clear-Site-Data and wipes client storage before redirecting
      const resetRes = await fastify.inject({
        method: 'GET',
        url: '/reset',
        headers: {
          host: 'doks.onrender.com'
        }
      });
      expect(resetRes.statusCode).toBe(200);
      expect(String(resetRes.headers['clear-site-data'] || '')).toContain('"cache"');
      expect(String(resetRes.headers['clear-site-data'] || '')).toContain('"storage"');
      expect(String(resetRes.headers['cache-control'] || '')).toContain('no-store');
      expect(resetRes.body).toContain('doks_client_cache');

      // 10. Pre-auth /api/diag and /api/diag.gif beacons succeed (even with iOS WKWebView Origin: null)
      const diagPostRes = await fastify.inject({
        method: 'POST',
        url: '/api/diag',
        headers: {
          host: 'doks.onrender.com',
          origin: 'null',
          'content-type': 'application/json'
        },
        payload: JSON.stringify({ s: '01_head', t: 12, e: 'test' })
      });
      expect(diagPostRes.statusCode).toBe(204);

      const diagGifRes = await fastify.inject({
        method: 'GET',
        url: '/api/diag.gif?s=01_head&t=12',
        headers: {
          host: 'doks.onrender.com',
          origin: 'null'
        }
      });
      expect(diagGifRes.statusCode).toBe(200);
      expect(String(diagGifRes.headers['content-type'] || '')).toContain('image/gif');
      expect(String(diagGifRes.headers['cache-control'] || '')).toContain('no-store');
    } finally {
      await fastify.close();
      await ps.stop();
      dm.destroy();
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {}
    }
  });

  it('ships Safari/iOS WebKit loader, CSS viewport lock, Render proxy/WS hardening, IndexedDB timeout, Yjs sleep-resume, and safeCopyText safeguards', () => {
    const htmlSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/index.html'), 'utf-8');
    const viteSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/vite.config.ts'), 'utf-8');
    const styleSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/src/style.css'), 'utf-8');
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/src/app.tsx'), 'utf-8');
    const idbSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/src/state/indexeddb-cache.ts'), 'utf-8');
    const yjsSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/src/state/yjs-client.ts'), 'utf-8');
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'agent/src/server/http-server.ts'), 'utf-8');

    expect(htmlSrc).toContain('__DOKS_BOOTED__');
    expect(htmlSrc).toContain('__DOKS_SHOW_BOOT_ERROR__');
    expect(htmlSrc).toContain('__DOKS_TRACE__');
    expect(htmlSrc).toContain('securitypolicyviolation');
    expect(htmlSrc).toContain('bfcache_restore');
    expect(htmlSrc).toContain('}, true);');
    expect(htmlSrc).toContain('crypto.randomUUID');
    expect(htmlSrc).toContain('Promise.withResolvers');
    expect(htmlSrc).toContain('AbortSignal.any');
    expect(htmlSrc).toContain("'/reset'");

    expect(viteSrc).toContain("safari15");
    expect(viteSrc).toContain('iosWebKitHtmlLoaderPlugin');
    expect(viteSrc).toContain('vendor-editor');
    expect(viteSrc).toContain('modulePreload: false');
    expect(viteSrc).toContain("dedupe: ['yjs'");

    expect(styleSrc).not.toContain('-webkit-fill-available');
    expect(styleSrc).toContain('@supports (height: 100dvh)');

    expect(serverSrc).toContain('trustProxy: true');
    expect(serverSrc).toContain('perMessageDeflate: false');

    expect(appSrc).toContain('LazyNoteEditor');
    expect(appSrc).toContain('retryStatusBootstrap');
    expect(appSrc).toContain('password-gate-backdrop');

    expect(idbSrc).toContain('onblocked');
    expect(idbSrc).toContain('setTimeout');

    expect(yjsSrc).toContain('pageshow');
    expect(yjsSrc).toContain('visibilitychange');
    expect(yjsSrc).toContain('lastWsActivityAt');

    // safeCopyText never throws when navigator.clipboard is unavailable (iOS Safari on HTTP LAN)
    expect(() => safeCopyText('http://192.168.1.5:4780/b/default')).not.toThrow();
  });
});
