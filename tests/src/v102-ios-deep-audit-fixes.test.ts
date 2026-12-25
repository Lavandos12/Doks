import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from '@doks/shared';
import { uint8ArrayToBase64, base64ToUint8Array } from '@doks/shared';
import { DocManager } from '../../agent/src/storage/doc-manager.js';
import { StateStore } from '../../agent/src/storage/state-store.js';
import { PeerService } from '../../agent/src/peer/peer-service.js';
import { AgentHttpServer } from '../../agent/src/server/http-server.js';
import { AttachmentManager } from '../../agent/src/storage/attachments.js';
import {
  shouldMountHeavyPdfOnMobile,
  shouldMountImageOnMobile,
  selectMobileDecodedImageIds,
  shouldUseMobileWidgetLod,
  shouldRenderStaticTextNode,
  shouldUseMobileCanvasOverview,
  computeMobileOverviewCanvasSize,
  hitTestOverviewNode
} from '../../web/src/utils/mobileMemory.js';

describe('v102 iOS Deep Audit & Render Cloud Fixes', () => {
  describe('Mobile GPU/CALayer & LOD budgeting', () => {
    it('never auto-mounts oversized PDFs or images during 9-10% overview zoom on iOS', () => {
      // Giant 2400x3000 PDF card at 10% zoom must stay deferred until tapped or zoomed >= 40%
      expect(shouldMountHeavyPdfOnMobile(true, 2400, 3000, 0.1, false)).toBe(false);
      expect(shouldMountHeavyPdfOnMobile(true, 2400, 3000, 0.1, true)).toBe(true);
      expect(shouldMountHeavyPdfOnMobile(true, 420, 540, 0.5, false)).toBe(true);

      // Giant 2000x1200 image at 10% zoom must stay deferred; at 35% zoom it mounts
      expect(shouldMountImageOnMobile(true, 2000, 1200, 0.1)).toBe(false);
      expect(shouldMountImageOnMobile(true, 300, 200, 0.35)).toBe(true);
    });

    it('caps concurrent decoded images on mobile to the closest N near viewport center', () => {
      const nodes = Array.from({ length: 20 }, (_, i) => ({
        id: `img-${i}`,
        type: 'image',
        x: i * 400,
        y: 0,
        w: 320,
        h: 220
      }));

      expect(selectMobileDecodedImageIds(false, nodes, 0, 0, 0.5, 10)).toBeNull();

      const allowed = selectMobileDecodedImageIds(true, nodes, 2000, 100, 0.5, 6);
      expect(allowed).not.toBeNull();
      expect(allowed!.size).toBe(6);
      // Node 5 is at x=2000 (center 2160), so it must be selected; far node 19 (x=7600) must not
      expect(allowed!.has('img-5')).toBe(true);
      expect(allowed!.has('img-19')).toBe(false);
    });

    it('applies universal widget LOD below 26% zoom on mobile and static text for non-editing mobile/viewer nodes', () => {
      expect(shouldUseMobileWidgetLod(true, 0.1, false)).toBe(true);
      expect(shouldUseMobileWidgetLod(true, 0.1, true)).toBe(false);
      expect(shouldUseMobileWidgetLod(true, 0.35, false)).toBe(false);
      expect(shouldUseMobileWidgetLod(false, 0.1, false)).toBe(false);

      expect(shouldRenderStaticTextNode(true, false, false, false)).toBe(true);
      expect(shouldRenderStaticTextNode(false, true, false, false)).toBe(true);
      expect(shouldRenderStaticTextNode(false, false, false, true)).toBe(true);
      expect(shouldRenderStaticTextNode(true, true, true, false)).toBe(false);
      expect(shouldRenderStaticTextNode(false, false, false, false)).toBe(false);
    });

    it('switches mobile overview (< 35% zoom) to a strictly bounded <=8MB 2D canvas and hit-tests cards over frames', () => {
      expect(shouldUseMobileCanvasOverview(true, 0.05)).toBe(true);
      expect(shouldUseMobileCanvasOverview(true, 0.1)).toBe(true);
      expect(shouldUseMobileCanvasOverview(true, 0.34)).toBe(true);
      expect(shouldUseMobileCanvasOverview(true, 0.35)).toBe(false);
      expect(shouldUseMobileCanvasOverview(true, 0.8)).toBe(false);
      expect(shouldUseMobileCanvasOverview(false, 0.05)).toBe(false);

      // iPhone 13 Pro Max 428x926 @ 3x DPR must stay capped <= 2M pixels (~8 MB RGBA)
      const backing = computeMobileOverviewCanvasSize(428, 926, 3);
      expect(backing.width * backing.height).toBeLessThanOrEqual(2_000_000);
      expect(backing.dpr).toBeLessThanOrEqual(2);

      // Tapping inside a card sitting on top of a giant frame picks the card, not the frame
      const sampleNodes = [
        { id: 'big-frame', type: 'frame', x: 0, y: 0, w: 3000, h: 2000, z: 1 },
        { id: 'card-1', type: 'file', x: 100, y: 100, w: 500, h: 600, z: 10 },
        { id: 'draw-1', type: 'drawing', x: 120, y: 120, w: 200, h: 200, z: 25 }
      ];
      expect(hitTestOverviewNode(sampleNodes, 250, 250)?.id).toBe('card-1');
      expect(hitTestOverviewNode(sampleNodes, 2000, 1500)?.id).toBe('big-frame');
      expect(hitTestOverviewNode(sampleNodes, 5000, 5000)).toBeNull();
    });
  });

  describe('Chunked base64 protocol encoding', () => {
    it('round-trips large binary payloads in browser path without call-stack overflow', () => {
      const size = 256 * 1024 + 17;
      const sample = new Uint8Array(size);
      for (let i = 0; i < size; i++) sample[i] = (i * 31 + 7) & 0xff;

      const origBuffer = (globalThis as any).Buffer;
      try {
        (globalThis as any).Buffer = undefined;
        const encoded = uint8ArrayToBase64(sample);
        const decoded = base64ToUint8Array(encoded);
        expect(decoded.byteLength).toBe(sample.byteLength);
        expect(decoded[0]).toBe(sample[0]);
        expect(decoded[12345]).toBe(sample[12345]);
        expect(decoded[size - 1]).toBe(sample[size - 1]);
      } finally {
        (globalThis as any).Buffer = origBuffer;
      }
    });
  });

  describe('Server Render Free, CSP, Attachment Range/Cache, Healthz & Text Diag', () => {
    it('serves /healthz without Set-Cookie, includes wasm-unsafe-eval CSP, sends Accept-Ranges + Cache-Control on 200 attachments, and accepts text/plain /api/diag', async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doks-v102-srv-'));
      const statePath = path.join(tmp, 'state');
      const vaultPath = path.join(tmp, 'vault');
      const blobsDir = path.join(tmp, 'blobs');
      fs.mkdirSync(statePath, { recursive: true });
      fs.mkdirSync(vaultPath, { recursive: true });
      fs.mkdirSync(blobsDir, { recursive: true });

      const dm = new DocManager(new StateStore(statePath));
      const am = new AttachmentManager(vaultPath, blobsDir);
      const savedAtt = am.saveAttachment(Buffer.from('%PDF-1.4\nhello world\n%%EOF'), 'sample.pdf');

      const config: AgentConfig = {
        agentId: 'v102-agent',
        memberName: 'Host',
        memberColor: '#6366f1',
        peerPort: 14980,
        webPort: 13980,
        teamKey: '1111111111111111111111111111111111111111111111111111111111111111',
        peers: [],
        statePath,
        vaultPath
      };
      const ps = new PeerService(config, dm, am);
      const srv = new AgentHttpServer({ config, docManager: dm, peerService: ps, attachmentManager: am });
      const fastify = (srv as any).fastify;

      try {
        // 1. /healthz responds 200 JSON without Set-Cookie and includes wasm-unsafe-eval in CSP
        const healthRes = await fastify.inject({
          method: 'GET',
          url: '/healthz',
          headers: { host: 'doks.onrender.com' }
        });
        expect(healthRes.statusCode).toBe(200);
        expect(healthRes.json()).toEqual({ ok: true, restoring: false });
        expect(healthRes.headers['set-cookie']).toBeUndefined();
        expect(String(healthRes.headers['content-security-policy'] || '')).toContain("'wasm-unsafe-eval'");

        // 2. GET /api/attachments/:hash 200 OK advertises Accept-Ranges: bytes and immutable private Cache-Control
        const attRes = await fastify.inject({
          method: 'GET',
          url: `/api/attachments/${savedAtt.hash}`,
          headers: { host: 'doks.onrender.com' }
        });
        expect(attRes.statusCode).toBe(200);
        expect(attRes.headers['accept-ranges']).toBe('bytes');
        expect(String(attRes.headers['cache-control'] || '')).toContain('immutable');

        // 3. POST /api/diag accepts text/plain Blob beacons (iOS Safari CORS-safe)
        const diagRes = await fastify.inject({
          method: 'POST',
          url: '/api/diag',
          headers: {
            host: 'doks.onrender.com',
            origin: 'null',
            'content-type': 'text/plain;charset=UTF-8'
          },
          payload: JSON.stringify({ s: '12_board_nodes', t: 420, e: 'n=45,z=0.10' })
        });
        expect(diagRes.statusCode).toBe(204);

        // 4. GET /api/docs/:docName/snapshot requires auth, serves gzipped binary Yjs state & blocks solo docs for non-host
        const teamDoc = dm.getOrCreateDoc('team:doks-board-snaptest');
        const nodesMap = teamDoc.getMap('nodes');
        nodesMap.set('n1', { id: 'n1', text: 'hello '.repeat(200) });

        const unauthSnapRes = await fastify.inject({
          method: 'GET',
          url: `/api/docs/${encodeURIComponent('team:doks-board-snaptest')}/snapshot`,
          headers: { host: 'doks.onrender.com' }
        });
        expect(unauthSnapRes.statusCode).toBe(401);

        const peerCookie = `doks_peer=${(srv as any).peerSessionToken}`;
        const snapRes = await fastify.inject({
          method: 'GET',
          url: `/api/docs/${encodeURIComponent('team:doks-board-snaptest')}/snapshot`,
          headers: {
            host: 'doks.onrender.com',
            'accept-encoding': 'gzip',
            cookie: peerCookie
          }
        });
        expect(snapRes.statusCode).toBe(200);
        expect(snapRes.headers['content-encoding']).toBe('gzip');
        expect(Number(snapRes.headers['x-doks-raw-bytes'])).toBeGreaterThan(256);

        const soloSnapRes = await fastify.inject({
          method: 'GET',
          url: `/api/docs/${encodeURIComponent('solo:doks-board-secret')}/snapshot`,
          headers: {
            host: 'doks.onrender.com',
            'x-forwarded-for': '203.0.113.5',
            cookie: peerCookie
          }
        });
        expect(soloSnapRes.statusCode).toBe(403);
      } finally {
        await fastify.close();
        await ps.stop();
        dm.destroy();
        try {
          fs.rmSync(tmp, { recursive: true, force: true });
        } catch {}
      }
    });

    it('keeps 30-day session cookies valid across Render Free ephemeral restarts even when teamKey regenerates', async () => {
      const prevPwd = process.env.DOKS_PASSWORD;
      const prevRender = process.env.RENDER;
      process.env.DOKS_PASSWORD = 'render-cloud-password-2026';
      process.env.RENDER = 'true';

      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doks-v102-render-'));
      const buildInstance = (suffix: string, randomTeamKey: string, portOffset: number) => {
        const statePath = path.join(tmp, `state-${suffix}`);
        const vaultPath = path.join(tmp, `vault-${suffix}`);
        fs.mkdirSync(statePath, { recursive: true });
        fs.mkdirSync(vaultPath, { recursive: true });
        const dm = new DocManager(new StateStore(statePath));
        const cfg: AgentConfig = {
          agentId: `render-agent-${suffix}`,
          memberName: 'Host',
          memberColor: '#6366f1',
          peerPort: 14985 + portOffset,
          webPort: 13985 + portOffset,
          teamKey: randomTeamKey,
          peers: [],
          statePath,
          vaultPath
        };
        const ps = new PeerService(cfg, dm);
        const srv = new AgentHttpServer({ config: cfg, docManager: dm, peerService: ps });
        return { dm, ps, srv };
      };

      const inst1 = buildInstance('1', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 0);
      const inst2 = buildInstance('2', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 1);

      try {
        const loginRes = await (inst1.srv as any).fastify.inject({
          method: 'POST',
          url: '/api/auth/login',
          headers: {
            host: 'doks.onrender.com',
            'x-forwarded-proto': 'https',
            'content-type': 'application/json'
          },
          payload: JSON.stringify({ password: 'render-cloud-password-2026' })
        });
        expect(loginRes.statusCode).toBe(200);
        const token = loginRes.json().token as string;

        // Second instance with brand-new ephemeral teamKey must still accept the cookie
        const statusRes = await (inst2.srv as any).fastify.inject({
          method: 'GET',
          url: '/api/status',
          headers: {
            host: 'doks.onrender.com',
            'x-forwarded-proto': 'https',
            cookie: `doks_session=${token}`
          }
        });
        expect(statusRes.statusCode).toBe(200);
        expect(statusRes.json().authenticated).toBe(true);
      } finally {
        if (prevPwd === undefined) delete process.env.DOKS_PASSWORD;
        else process.env.DOKS_PASSWORD = prevPwd;
        if (prevRender === undefined) delete process.env.RENDER;
        else process.env.RENDER = prevRender;
        await (inst1.srv as any).fastify.close();
        await inst1.ps.stop();
        inst1.dm.destroy();
        await (inst2.srv as any).fastify.close();
        await inst2.ps.stop();
        inst2.dm.destroy();
        try {
          fs.rmSync(tmp, { recursive: true, force: true });
        } catch {}
      }
    });
  });

  describe('Frontend, CSS, PDF Worker & Render Config Invariants', () => {
    it('enforces all deep-audit iOS fixes in source files', () => {
      const htmlSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/index.html'), 'utf-8');
      const cssSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/src/style.css'), 'utf-8');
      const canvasSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/src/components/board/board-canvas.tsx'), 'utf-8');
      const edgesSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/src/components/CanvasEdgesLayer.tsx'), 'utf-8');
      const pdfSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/src/components/board/pdf-document-viewer.tsx'), 'utf-8');
      const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'agent/src/server/http-server.ts'), 'utf-8');
      const renderYaml = fs.readFileSync(path.resolve(process.cwd(), 'render.yaml'), 'utf-8');

      // index.html uses text/plain sendBeacon and 35s Render cold-start timeout
      expect(htmlSrc).toContain('text/plain;charset=UTF-8');
      expect(htmlSrc).toContain('35s_unbooted');
      expect(htmlSrc).toContain('pagehide');

      // style.css fixes specificity and missing scrollable selectors
      expect(cssSrc).toContain('.node-inline-textarea');
      expect(cssSrc).toContain('.node-table-grid');
      expect(cssSrc).toContain('.checklist-items-scroll');
      expect(cssSrc).toContain('.kanban-cards-area');
      expect(cssSrc).toContain('.chart-data-editor');
      expect(cssSrc).toContain('html.doks-mobile-lite .board-node-box.type-image');
      expect(cssSrc).toContain('html.doks-mobile-lite .liquid-glass-surface');
      expect(cssSrc).not.toMatch(/#app\s*\{\s*height:\s*100dvh;/);

      // board-canvas uses static text, CSS grid, native passive:false touch, and image cap
      expect(canvasSrc).toContain('canvas-grid-css-layer');
      expect(canvasSrc).toContain('shouldRenderStaticTextNode');
      expect(canvasSrc).toContain('selectMobileDecodedImageIds');
      expect(canvasSrc).toContain("el.addEventListener('touchmove', onTouchMove, { passive: false })");
      expect(canvasSrc).toContain('12_board_nodes');

      // CanvasEdgesLayer drops unused <marker> defs, uses bounded viewBox, and supports strict screen-space mode on mobile
      expect(edgesSrc).not.toContain('<marker');
      expect(edgesSrc).toContain('bounded-svg-layer');
      expect(edgesSrc).toContain('allowForeignObjectLabels');
      expect(edgesSrc).toContain('screenSpaceViewport');
      expect(canvasSrc).toContain('MobileCanvasOverview');

      // PDF viewer polyfills Promise.withResolvers inside worker Blob
      expect(pdfSrc).toContain('Promise.withResolvers');
      expect(pdfSrc).toContain('mobile-page-');

      // Server drops wildcard board broadcast and adds WS protocol ping
      expect(serverSrc).not.toContain("docName.includes('doks-board-')");
      expect(serverSrc).toContain('socket.ping()');
      expect(renderYaml).toContain('healthCheckPath: /healthz');
    });
  });
});
