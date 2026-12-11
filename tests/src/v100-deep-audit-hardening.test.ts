import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import { getIndexMaps, getScopedIndexDocName } from '@doks/shared';
import { Agent } from '@doks/agent';
import {
  escapeSvgXml,
  sanitizeSvgColor,
  sanitizeSvgPathData,
  sanitizeSvgNumber,
} from '../../web/src/utils/svgExport.js';

describe('v100 Deep Audit Security & Reliability Hardening Suite', () => {
  let tmpDir: string;
  let agent: Agent;
  let baseUrl: string;
  let hostCookie: string;
  let peerCookie: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doks-v100-audit-'));
    agent = new Agent({
      baseDir: tmpDir,
      webPort: 14950,
      peerPort: 14951,
    });
    await agent.start();
    baseUrl = `http://127.0.0.1:${agent.config.webPort}`;

    // Enable bridge so bridge URLs exist for host vs non-host redaction checks
    const hostInit = await fetch(`${baseUrl}/`);
    const hostMatch = (hostInit.headers.get('set-cookie') || '').match(/doks_session=([^;]+)/);
    expect(hostMatch).toBeTruthy();
    hostCookie = `doks_session=${hostMatch![1]}`;

    const peerInit = await fetch(`${baseUrl}/`, {
      headers: { 'x-forwarded-for': '192.168.1.77' },
    });
    const peerMatch = (peerInit.headers.get('set-cookie') || '').match(/doks_peer=([^;]+)/);
    expect(peerMatch).toBeTruthy();
    peerCookie = `doks_peer=${peerMatch![1]}`;

    await fetch(`${baseUrl}/api/bridge/enable`, {
      method: 'POST',
      headers: { cookie: hostCookie },
    });
  });

  afterAll(async () => {
    if (agent) {
      await agent.stop();
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  it('1. Redacts tokenized bridge URLs on /api/status and /api/bridge/status for unauthenticated and non-host callers', async () => {
    // Unauthenticated caller hits public bootstrap /api/status
    const anonRes = await fetch(`${baseUrl}/api/status`, {
      headers: { 'x-forwarded-for': '203.0.113.10' },
    });
    expect(anonRes.status).toBe(200);
    const anonData = (await anonRes.json()) as any;
    expect(anonData.bridge?.localUrl).toBeNull();
    expect(anonData.bridge?.publicUrl).toBeNull();
    expect(anonData.bridge?.primaryUrl).toBeNull();

    // Non-host peer caller hits /api/status and /api/bridge/status
    const peerStatusRes = await fetch(`${baseUrl}/api/status`, {
      headers: { cookie: peerCookie, 'x-forwarded-for': '192.168.1.77' },
    });
    expect(peerStatusRes.status).toBe(200);
    const peerStatus = (await peerStatusRes.json()) as any;
    expect(peerStatus.bridge?.localUrl).toBeNull();
    expect(peerStatus.bridge?.publicUrl).toBeNull();
    expect(peerStatus.bridge?.primaryUrl).toBeNull();

    const peerBridgeRes = await fetch(`${baseUrl}/api/bridge/status`, {
      headers: { cookie: peerCookie, 'x-forwarded-for': '192.168.1.77' },
    });
    expect(peerBridgeRes.status).toBe(200);
    const peerBridge = (await peerBridgeRes.json()) as any;
    expect(peerBridge.localUrl).toBeNull();
    expect(peerBridge.publicUrl).toBeNull();
    expect(peerBridge.primaryUrl).toBeNull();

    // Host session continues to receive tokenized bridge URLs
    const hostBridgeRes = await fetch(`${baseUrl}/api/bridge/status`, {
      headers: { cookie: hostCookie },
    });
    expect(hostBridgeRes.status).toBe(200);
    const hostBridge = (await hostBridgeRes.json()) as any;
    expect(hostBridge.enabled).toBe(true);
    expect(typeof hostBridge.localUrl).toBe('string');
    expect(hostBridge.localUrl).toContain('?b=');
  });

  it('2. Restricts POST /api/peers, GET /api/snapshots, and POST /api/snapshots to host sessions only', async () => {
    const peerAddRes = await fetch(`${baseUrl}/api/peers`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: peerCookie,
        'x-forwarded-for': '192.168.1.77',
      },
      body: JSON.stringify({ address: '192.168.1.99:7778' }),
    });
    expect(peerAddRes.status).toBe(403);

    const peerSnapList = await fetch(`${baseUrl}/api/snapshots`, {
      headers: {
        cookie: peerCookie,
        'x-forwarded-for': '192.168.1.77',
      },
    });
    expect(peerSnapList.status).toBe(403);

    const peerSnapCreate = await fetch(`${baseUrl}/api/snapshots`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: peerCookie,
        'x-forwarded-for': '192.168.1.77',
      },
      body: JSON.stringify({ label: 'unprivileged' }),
    });
    expect(peerSnapCreate.status).toBe(403);

    // Host can still list snapshots
    const hostSnapList = await fetch(`${baseUrl}/api/snapshots`, {
      headers: { cookie: hostCookie },
    });
    expect(hostSnapList.status).toBe(200);
  });

  it('3. Enforces strict 64-character hex validation on POST /api/team-key', async () => {
    const nonHexKey = 'z'.repeat(64);
    const badRes = await fetch(`${baseUrl}/api/team-key`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: hostCookie,
      },
      body: JSON.stringify({ teamKey: nonHexKey }),
    });
    expect(badRes.status).toBe(400);

    const shortRes = await fetch(`${baseUrl}/api/team-key`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: hostCookie,
      },
      body: JSON.stringify({ teamKey: 'abcd' }),
    });
    expect(shortRes.status).toBe(400);
  });

  it('4. Blocks cloud metadata and invalid peer addresses in PeerService.addPeer', () => {
    const disallowed = [
      '169.254.169.254:80',
      'metadata.google.internal:80',
      '0.0.0.0:7778',
      'bad host!name:7778',
      '192.168.1.50:99999',
    ];
    for (const addr of disallowed) {
      agent.peerService.addPeer(addr);
    }
    const configured = agent.peerService.getPeersStatus().map((p) => p.address);
    for (const addr of disallowed) {
      expect(configured).not.toContain(addr);
      expect((agent.peerService as any).isAllowedPeerAddress(addr)).toBe(false);
    }
  });

  it('5. Prevents solo-only attachments from leaking to team peers', () => {
    const soloHash = 'a'.repeat(64);
    const teamHash = 'b'.repeat(64);
    const sharedHash = 'c'.repeat(64);

    const soloDoc = agent.docManager.getOrCreateDoc(getScopedIndexDocName('solo'));
    const teamDoc = agent.docManager.getOrCreateDoc(getScopedIndexDocName('team'));
    const soloMaps = getIndexMaps(soloDoc);
    const teamMaps = getIndexMaps(teamDoc);

    soloMaps.attachments.set(soloHash, {
      hash: soloHash,
      name: 'private-solo.pdf',
      mime: 'application/pdf',
      size: 1024,
      addedBy: 'tester',
      addedAt: Date.now(),
      deleted: false,
    });
    teamMaps.attachments.set(teamHash, {
      hash: teamHash,
      name: 'shared-team.pdf',
      mime: 'application/pdf',
      size: 2048,
      addedBy: 'tester',
      addedAt: Date.now(),
      deleted: false,
    });
    soloMaps.attachments.set(sharedHash, {
      hash: sharedHash,
      name: 'both.pdf',
      mime: 'application/pdf',
      size: 512,
      addedBy: 'tester',
      addedAt: Date.now(),
      deleted: false,
    });
    teamMaps.attachments.set(sharedHash, {
      hash: sharedHash,
      name: 'both.pdf',
      mime: 'application/pdf',
      size: 512,
      addedBy: 'tester',
      addedAt: Date.now(),
      deleted: false,
    });

    const isSoloOnly = (agent.peerService as any).isSoloOnlyAttachment.bind(agent.peerService);
    expect(isSoloOnly(soloHash)).toBe(true);
    expect(isSoloOnly(teamHash)).toBe(false);
    expect(isSoloOnly(sharedHash)).toBe(false);
  });

  it('6. Validates AttachmentManager.getChunk bounds and prevents out-of-range reads', () => {
    const payload = Buffer.from('hello-doks-audit-chunk-test');
    const saved = agent.attachmentManager.saveAttachment(payload, 'test.txt');

    expect(agent.attachmentManager.getChunk(saved.hash, -1)).toBeNull();
    expect(agent.attachmentManager.getChunk(saved.hash, 999)).toBeNull();
    expect(agent.attachmentManager.getChunk(saved.hash, 0, 0)).toBeNull();
    expect(agent.attachmentManager.getChunk(saved.hash, 0, 10 * 1024 * 1024)).toBeNull();

    const validChunk = agent.attachmentManager.getChunk(saved.hash, 0, 64 * 1024);
    expect(validChunk).not.toBeNull();
    expect(validChunk!.totalChunks).toBe(1);
    expect(Buffer.from(validChunk!.data).toString('utf8')).toBe('hello-doks-audit-chunk-test');
  });

  it('7. Restores remote R2/S3 snapshot directly into live Y.Docs on Agent.start() and skips solo docs', async () => {
    const restoreTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doks-v100-r2-'));
    const restoreAgent = new Agent({
      baseDir: restoreTmp,
      webPort: 14954,
      peerPort: 14955,
    });

    // Build a realistic snapshot payload containing both a team doc and a solo doc
    const teamSrc = new Y.Doc();
    teamSrc.getMap('meta').set('restoredFlag', 'r2-ok');
    const soloSrc = new Y.Doc();
    soloSrc.getMap('meta').set('secret', 'should-not-restore');

    const snapshotJson = JSON.stringify({
      'team:doks-index': Buffer.from(Y.encodeStateAsUpdate(teamSrc)).toString('base64'),
      'solo:doks-index': Buffer.from(Y.encodeStateAsUpdate(soloSrc)).toString('base64'),
    });

    // Stub r2Storage to simulate remote R2 download
    (restoreAgent.r2Storage as any).isConfigured = () => true;
    (restoreAgent.r2Storage as any).downloadFile = async (_key: string, destPath: string) => {
      fs.writeFileSync(destPath, snapshotJson, 'utf8');
      return true;
    };

    try {
      await restoreAgent.start();

      // Verify team doc is hydrated in live DocManager
      const liveTeamDoc = restoreAgent.docManager.getOrCreateDoc('team:doks-index');
      expect(liveTeamDoc.getMap('meta').get('restoredFlag')).toBe('r2-ok');

      // Verify solo doc was skipped during remote restore
      const liveSoloDoc = restoreAgent.docManager.getOrCreateDoc('solo:doks-index');
      expect(liveSoloDoc.getMap('meta').get('secret')).toBeUndefined();

      // Verify temporary restore file was cleaned up
      const tempRestorePath = path.join(path.dirname(restoreAgent.config.statePath), 'r2-restore.json');
      expect(fs.existsSync(tempRestorePath)).toBe(false);
    } finally {
      await restoreAgent.stop();
      try {
        fs.rmSync(restoreTmp, { recursive: true, force: true });
      } catch {}
    }
  });

  it('8. Neutralizes SVG XSS payloads in color, svgPath, text, and numeric attributes', () => {
    expect(sanitizeSvgColor('"><script>alert(1)</script>', '#6366f1')).toBe('#6366f1');
    expect(sanitizeSvgColor('red" onload="alert(1)', '#6366f1')).toBe('#6366f1');
    expect(sanitizeSvgColor('#10b981', '#6366f1')).toBe('#10b981');

    const cleanPath = sanitizeSvgPathData('M 0 0" onload="alert(1)"/><script>alert(1)</script>');
    expect(cleanPath).not.toContain('"');
    expect(cleanPath).not.toContain('<');
    expect(cleanPath).not.toContain('>');

    const escapedText = escapeSvgXml('<script>alert("x")</script>');
    expect(escapedText).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');

    expect(sanitizeSvgNumber(NaN, 12)).toBe(12);
    expect(sanitizeSvgNumber(Infinity, 12)).toBe(12);
  });
});
