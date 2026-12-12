import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from '@doks/shared';
import { DocManager } from '../../agent/src/storage/doc-manager.js';
import { StateStore } from '../../agent/src/storage/state-store.js';
import { PeerService } from '../../agent/src/peer/peer-service.js';
import { AgentHttpServer } from '../../agent/src/server/http-server.js';
import {
  isConstrainedMobileBrowser,
  computePdfRenderBudget,
  clampCanvasDimensions,
  releaseCanvasMemory,
  shouldInlineFileDataUrl
} from '../../web/src/utils/mobileMemory.js';

describe('v99 iOS WebKit Memory Safeguards & Persistent Auth Sessions', () => {
  describe('Mobile memory budgeting helpers', () => {
    it('identifies iPhone Safari, iPhone Chrome (CriOS), and iPadOS as constrained mobile browsers', () => {
      expect(
        isConstrainedMobileBrowser(
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1',
          5
        )
      ).toBe(true);
      expect(
        isConstrainedMobileBrowser(
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.35 Mobile/15E148 Safari/604.1',
          5
        )
      ).toBe(true);
      expect(
        isConstrainedMobileBrowser(
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15',
          5
        )
      ).toBe(true);
      expect(
        isConstrainedMobileBrowser(
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          0
        )
      ).toBe(false);
    });

    it('caps mobile PDF canvas size and disables offscreen double buffering', () => {
      const mobile = computePdfRenderBudget({
        isMobile: true,
        devicePixelRatio: 3,
        pageWidthCssPx: 700
      });
      expect(mobile.maxCanvasWidthPx).toBe(1024);
      expect(mobile.maxCanvasPixels).toBe(1_450_000);
      expect(mobile.initialRenderPages).toBe(1);
      expect(mobile.useOffscreenBuffer).toBe(false);
      expect(mobile.unloadOffscreenPages).toBe(true);

      const clamped = clampCanvasDimensions(2100, 2970, mobile.maxCanvasPixels);
      expect(clamped.width * clamped.height).toBeLessThanOrEqual(mobile.maxCanvasPixels);

      const canvas = { width: 1024, height: 1440 };
      releaseCanvasMemory(canvas);
      expect(canvas.width).toBe(0);
      expect(canvas.height).toBe(0);
    });

    it('prevents inlining server-hashed PDFs into Yjs documents', () => {
      expect(shouldInlineFileDataUrl(450_000, true, true)).toBe(false);
      expect(shouldInlineFileDataUrl(250_000, true, false)).toBe(true);
      expect(shouldInlineFileDataUrl(900_000, true, false)).toBe(false);
    });
  });

  describe('Persistent auth session tokens & cookies across restarts', () => {
    let tempDir: string;
    let docManager: DocManager;
    let peerService: PeerService;
    let server: AgentHttpServer;
    let savedPassword: string | undefined;
    let savedTeamPassword: string | undefined;

    const createServer = (statePath: string, vaultPath: string) => {
      const dm = new DocManager(new StateStore(statePath));
      const config: AgentConfig = {
        agentId: 'test-agent-ios-auth',
        memberName: 'Host',
        memberColor: '#6366f1',
        peerPort: 14950,
        webPort: 13950,
        teamKey: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
        peers: [],
        statePath,
        vaultPath
      };
      const ps = new PeerService(config, dm);
      const srv = new AgentHttpServer({ config, docManager: dm, peerService: ps });
      return { dm, ps, srv };
    };

    beforeEach(() => {
      savedPassword = process.env.DOKS_PASSWORD;
      savedTeamPassword = process.env.TEAM_PASSWORD;
      process.env.DOKS_PASSWORD = 'test-team-secret-2026';
      delete process.env.TEAM_PASSWORD;

      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doks-v99-auth-'));
      const statePath = path.join(tempDir, 'state');
      const vaultPath = path.join(tempDir, 'vault');
      fs.mkdirSync(statePath, { recursive: true });
      fs.mkdirSync(vaultPath, { recursive: true });

      const built = createServer(statePath, vaultPath);
      docManager = built.dm;
      peerService = built.ps;
      server = built.srv;
    });

    afterEach(async () => {
      if (savedPassword === undefined) {
        delete process.env.DOKS_PASSWORD;
      } else {
        process.env.DOKS_PASSWORD = savedPassword;
      }
      if (savedTeamPassword === undefined) {
        delete process.env.TEAM_PASSWORD;
      } else {
        process.env.TEAM_PASSWORD = savedTeamPassword;
      }

      if (server) await (server as any).fastify.close();
      if (peerService) await peerService.stop();
      if (docManager) docManager.destroy();
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {}
    });

    it('issues persistent 30-day Secure cookies on HTTPS login and rejects wrong passwords', async () => {
      const fastify = (server as any).fastify;

      const badRes = await fastify.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: {
          host: 'doks.onrender.com',
          'x-forwarded-proto': 'https',
          'content-type': 'application/json'
        },
        payload: JSON.stringify({ password: 'wrong-password' })
      });
      expect(badRes.statusCode).toBe(403);

      const okRes = await fastify.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: {
          host: 'doks.onrender.com',
          'x-forwarded-proto': 'https',
          'content-type': 'application/json'
        },
        payload: JSON.stringify({ password: 'test-team-secret-2026' })
      });
      expect(okRes.statusCode).toBe(200);
      const body = okRes.json();
      expect(body.ok).toBe(true);
      expect(typeof body.token).toBe('string');
      expect(body.token.length).toBe(64);

      const setCookies = ([] as string[]).concat(okRes.headers['set-cookie'] || []);
      const sessionCookie = setCookies.find((c) => c.startsWith('doks_session='));
      const peerCookie = setCookies.find((c) => c.startsWith('doks_peer='));
      expect(sessionCookie).toBeDefined();
      expect(peerCookie).toBeDefined();
      expect(sessionCookie).toContain('Max-Age=2592000');
      expect(sessionCookie).toContain('Secure');
      expect(sessionCookie).toContain('SameSite=Lax');
    });

    it('keeps session tokens valid across server restarts with the same password and invalidates them when password changes', async () => {
      const fastify1 = (server as any).fastify;
      const loginRes = await fastify1.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: {
          host: 'doks.onrender.com',
          'x-forwarded-proto': 'https',
          'content-type': 'application/json'
        },
        payload: JSON.stringify({ password: 'test-team-secret-2026' })
      });
      const token = loginRes.json().token as string;

      // Simulate server restart with identical DOKS_PASSWORD + teamKey
      const statePath2 = path.join(tempDir, 'state2');
      const vaultPath2 = path.join(tempDir, 'vault2');
      fs.mkdirSync(statePath2, { recursive: true });
      fs.mkdirSync(vaultPath2, { recursive: true });
      const restarted = createServer(statePath2, vaultPath2);

      try {
        const statusAfterRestart = await (restarted.srv as any).fastify.inject({
          method: 'GET',
          url: '/api/status',
          headers: {
            host: 'doks.onrender.com',
            'x-forwarded-proto': 'https',
            cookie: `doks_session=${token}`
          }
        });
        expect(statusAfterRestart.statusCode).toBe(200);
        expect(statusAfterRestart.json().authenticated).toBe(true);
      } finally {
        await (restarted.srv as any).fastify.close();
        await restarted.ps.stop();
        restarted.dm.destroy();
      }

      // Simulate password rotation -> previous token must no longer authenticate
      process.env.DOKS_PASSWORD = 'rotated-secret-9999';
      const statePath3 = path.join(tempDir, 'state3');
      const vaultPath3 = path.join(tempDir, 'vault3');
      fs.mkdirSync(statePath3, { recursive: true });
      fs.mkdirSync(vaultPath3, { recursive: true });
      const rotated = createServer(statePath3, vaultPath3);

      try {
        const statusAfterRotate = await (rotated.srv as any).fastify.inject({
          method: 'GET',
          url: '/api/status',
          headers: {
            host: 'doks.onrender.com',
            'x-forwarded-proto': 'https',
            cookie: `doks_session=${token}`
          }
        });
        expect(statusAfterRotate.statusCode).toBe(200);
        expect(statusAfterRotate.json().authenticated).toBe(false);
      } finally {
        await (rotated.srv as any).fastify.close();
        await rotated.ps.stop();
        rotated.dm.destroy();
      }
    });
  });

  describe('Frontend iOS & auth-gating invariants', () => {
    it('gates BoardCanvas while password-locked and triggers immediate WS reconnect after login', () => {
      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/src/app.tsx'), 'utf-8');
      const yjsSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/src/state/yjs-client.ts'), 'utf-8');
      expect(appSrc).toContain('isPasswordLocked');
      expect(appSrc).toContain('password-gate-backdrop');
      expect(appSrc).toContain('yjsClient.notifyAuthenticated');
      expect(yjsSrc).toContain('authBlocked');
      expect(yjsSrc).toContain('notifyAuthenticated');
    });

    it('releases PDF canvases on unmount/eviction and removes 10000px SVG surface & iOS backdrop blur bloat', () => {
      const pdfSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'web/src/components/board/pdf-document-viewer.tsx'),
        'utf-8'
      );
      const cssSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/src/style.css'), 'utf-8');

      expect(pdfSrc).toContain('releaseCanvasMemory');
      expect(pdfSrc).toContain('computePdfRenderBudget');
      expect(pdfSrc).toContain('unloadOffscreenPages');
      expect(pdfSrc).toContain('data-pdf-mobile-budget');

      expect(cssSrc).not.toMatch(/\.canvas-svg-layer\s*\{[^}]*10000px/);
      expect(cssSrc).toContain('@supports (-webkit-touch-callout: none)');
      expect(cssSrc).toContain('.doks-mobile-lite .board-node-box:not(.selected)');
    });

    it('enforces shared rate limiting on ?pwd= magic-link attempts and blocks passwordless LAN peer-to-host token escalation', async () => {
      const savedPwd = process.env.DOKS_PASSWORD;
      const savedTeamPwd = process.env.TEAM_PASSWORD;
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doks-v99-audit-'));
      const statePath = path.join(tmp, 'state');
      const vaultPath = path.join(tmp, 'vault');
      fs.mkdirSync(statePath, { recursive: true });
      fs.mkdirSync(vaultPath, { recursive: true });

      process.env.DOKS_PASSWORD = 'audit-secret-password';
      delete process.env.TEAM_PASSWORD;

      const dm = new DocManager(new StateStore(statePath));
      const config: AgentConfig = {
        agentId: 'audit-agent-1',
        memberName: 'Host',
        memberColor: '#6366f1',
        peerPort: 14955,
        webPort: 13955,
        teamKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        peers: [],
        statePath,
        vaultPath
      };
      const ps = new PeerService(config, dm);
      const srv = new AgentHttpServer({ config, docManager: dm, peerService: ps });
      const fastify = (srv as any).fastify;

      try {
        // 5 wrong magic-link attempts should trigger 429 on the 6th attempt
        for (let i = 0; i < 5; i++) {
          const res = await fastify.inject({
            method: 'GET',
            url: `/api/status?pwd=wrong-guess-${i}`,
            headers: { host: 'doks.onrender.com', 'x-forwarded-proto': 'https' }
          });
          expect(res.statusCode).toBe(200);
          expect(res.json().authenticated).toBe(false);
        }

        const throttled = await fastify.inject({
          method: 'GET',
          url: '/api/status?pwd=audit-secret-password',
          headers: { host: 'doks.onrender.com', 'x-forwarded-proto': 'https' }
        });
        expect(throttled.statusCode).toBe(429);

        // When password is unset, remote non-loopback POST /api/auth/login must NOT issue host sessionToken
        delete process.env.DOKS_PASSWORD;
        const dm2 = new DocManager(new StateStore(path.join(tmp, 'state2')));
        const ps2 = new PeerService({ ...config, peerPort: 14956, webPort: 13956, statePath: path.join(tmp, 'state2') }, dm2);
        const srv2 = new AgentHttpServer({ config: { ...config, peerPort: 14956, webPort: 13956, statePath: path.join(tmp, 'state2') }, docManager: dm2, peerService: ps2 });
        const fastify2 = (srv2 as any).fastify;

        try {
          const remoteLogin = await fastify2.inject({
            method: 'POST',
            url: '/api/auth/login',
            headers: { host: '192.168.1.50:3000', 'x-forwarded-for': '192.168.1.99' }
          });
          expect(remoteLogin.statusCode).toBe(200);
          const remoteToken = remoteLogin.json().token as string;
          expect(remoteToken).toBe((srv2 as any).peerSessionToken);
          expect(remoteToken).not.toBe((srv2 as any).sessionToken);

          const soloProbe = await fastify2.inject({
            method: 'GET',
            url: '/api/boards?scope=solo',
            headers: {
              host: '192.168.1.50:3000',
              'x-forwarded-for': '192.168.1.99',
              'x-doks-token': remoteToken
            }
          });
          expect(soloProbe.statusCode).toBe(403);
        } finally {
          await fastify2.close();
          await ps2.stop();
          dm2.destroy();
        }
      } finally {
        if (savedPwd === undefined) delete process.env.DOKS_PASSWORD;
        else process.env.DOKS_PASSWORD = savedPwd;
        if (savedTeamPwd === undefined) delete process.env.TEAM_PASSWORD;
        else process.env.TEAM_PASSWORD = savedTeamPwd;
        await fastify.close();
        await ps.stop();
        dm.destroy();
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
      }
    });
  });
});

