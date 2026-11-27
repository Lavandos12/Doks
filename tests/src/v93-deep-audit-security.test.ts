import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import WebSocket from 'ws';
import { isSafeUrl, getIndexMaps, getScopedIndexDocName } from '@doks/shared';
import { Agent, StateStore } from '@doks/agent';
import {
  extractTextFromDocxBuffer,
  extractTextFromXlsx
} from '../../agent/src/storage/office-extractor.js';

describe('v93 Deep Audit Security & Correctness Regression Suite', () => {
  let tmpDir: string;
  let agent: Agent;
  let baseUrl: string;
  let wsPort: number;
  let hostCookie: string;
  let peerCookie: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doks-v93-audit-'));
    agent = new Agent({
      baseDir: tmpDir,
      webPort: 14930,
      peerPort: 14931
    });
    await agent.start();
    wsPort = agent.config.webPort;
    baseUrl = `http://127.0.0.1:${wsPort}`;

    // Obtain host session cookie (loopback)
    const hostRes = await fetch(`${baseUrl}/`);
    const hostSetCookie = hostRes.headers.get('set-cookie') || '';
    const hostMatch = hostSetCookie.match(/doks_session=([^;]+)/);
    expect(hostMatch).toBeTruthy();
    hostCookie = `doks_session=${hostMatch![1]}`;

    // Obtain remote peer session cookie (simulated via X-Forwarded-For + private host)
    const peerRes = await fetch(`${baseUrl}/`, {
      headers: {
        'x-forwarded-for': '192.168.1.42'
      }
    });
    const peerSetCookie = peerRes.headers.get('set-cookie') || '';
    const peerMatch = peerSetCookie.match(/doks_peer=([^;]+)/);
    expect(peerMatch).toBeTruthy();
    peerCookie = `doks_peer=${peerMatch![1]}`;
  });

  afterAll(async () => {
    if (agent) {
      await agent.stop();
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  it('1. Rejects client-supplied x-doks-superuser header bypass on board deletion', async () => {
    // Create a team board owned by Bob
    const createRes = await fetch(`${baseUrl}/api/boards`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: hostCookie,
        'x-doks-account-id': 'usr_bob',
        'x-doks-member-name': 'Bob'
      },
      body: JSON.stringify({ title: 'Bob Private Team Board', scope: 'team' })
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: string };

    // Alice attempts to delete Bob's board by forging x-doks-superuser: true
    const forgedDelete = await fetch(`${baseUrl}/api/boards/${created.id}?scope=team`, {
      method: 'DELETE',
      headers: {
        cookie: peerCookie,
        'x-doks-account-id': 'usr_alice',
        'x-doks-superuser': 'true'
      }
    });
    expect(forgedDelete.status).toBe(403);

    // Attempt to delete canonical team-main by forging x-doks-superuser: true
    const mainDelete = await fetch(`${baseUrl}/api/boards/team-main?scope=team`, {
      method: 'DELETE',
      headers: {
        cookie: hostCookie,
        'x-doks-account-id': 'usr_bob',
        'x-doks-superuser': 'true'
      }
    });
    expect(mainDelete.status).toBe(403);

    // Legitimate creator Bob can still delete his own board
    const validDelete = await fetch(`${baseUrl}/api/boards/${created.id}?scope=team`, {
      method: 'DELETE',
      headers: {
        cookie: hostCookie,
        'x-doks-account-id': 'usr_bob'
      }
    });
    expect(validDelete.status).toBe(200);
  });

  it('2. Blocks path traversal in SnapshotManager.restoreSnapshot and HTTP endpoint', async () => {
    const outsideDir = path.join(agent.config.statePath, 'outside-snap-escape');
    fs.mkdirSync(outsideDir, { recursive: true });
    const fakeDoc = new Y.Doc();
    fakeDoc.getText('text').insert(0, 'PWNED');
    fs.writeFileSync(
      path.join(outsideDir, `${Buffer.from('team:note:pwn', 'utf8').toString('hex')}.bin`),
      Buffer.from(Y.encodeStateAsUpdate(fakeDoc))
    );

    const res = await fetch(`${baseUrl}/api/snapshots/restore`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: hostCookie
      },
      body: JSON.stringify({ snapshotId: '../outside-snap-escape' })
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { success: boolean };
    expect(json.success).toBe(false);

    // Direct call with traversal must also fail
    expect(agent.snapshotManager.restoreSnapshot('../outside-snap-escape')).toBe(false);
    expect(agent.snapshotManager.restoreSnapshot('foo/../../bar')).toBe(false);
  });

  it('3. Enforces strict solo isolation for peer sessions across attachments and bridge transfer', async () => {
    // Peer cannot upload directly into solo scope
    const peerUpload = await fetch(`${baseUrl}/api/attachments?scope=solo`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: peerCookie
      },
      body: JSON.stringify({
        fileName: 'injected.txt',
        data: Buffer.from('peer injection').toString('base64')
      })
    });
    expect(peerUpload.status).toBe(403);

    // Host uploads a secret solo attachment
    const hostUpload = await fetch(`${baseUrl}/api/attachments?scope=solo`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: hostCookie
      },
      body: JSON.stringify({
        fileName: 'solo-secret.txt',
        data: Buffer.from('TOP_SECRET_SOLO_DATA').toString('base64')
      })
    });
    expect(hostUpload.status).toBe(200);
    const { hash } = (await hostUpload.json()) as { hash: string };

    // Verify solo index has it and team index does not
    const soloIdx = agent.docManager.getDoc(getScopedIndexDocName('solo'));
    expect(soloIdx && getIndexMaps(soloIdx).attachments.has(hash)).toBe(true);

    // Peer cannot download raw solo attachment
    const peerGet = await fetch(`${baseUrl}/api/attachments/${hash}`, {
      headers: { cookie: peerCookie }
    });
    expect(peerGet.status).toBe(403);

    // Unauthenticated cannot download raw solo attachment
    const anonGet = await fetch(`${baseUrl}/api/attachments/${hash}`);
    expect(anonGet.status).toBe(401);

    // Peer cannot read extracted text of solo attachment
    const peerContent = await fetch(`${baseUrl}/api/attachments/${hash}/content`, {
      headers: { cookie: peerCookie }
    });
    expect(peerContent.status).toBe(403);

    // Host CAN access solo attachment and response must NOT have wildcard CORS
    const hostGet = await fetch(`${baseUrl}/api/attachments/${hash}`, {
      headers: { cookie: hostCookie }
    });
    expect(hostGet.status).toBe(200);
    expect(hostGet.headers.get('access-control-allow-origin')).toBeNull();

    // Peer cannot exfiltrate solo board via /api/bridge/transfer
    const peerTransfer = await fetch(`${baseUrl}/api/bridge/transfer`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: peerCookie
      },
      body: JSON.stringify({
        fromScope: 'solo',
        toScope: 'team',
        boardId: 'solo-main',
        targetBoardId: 'team-main',
        nodeIds: ['n1']
      })
    });
    expect(peerTransfer.status).toBe(403);
  });

  it('4. Restricts POST /api/network/toggle and DELETE /api/peers to host sessions only', async () => {
    const peerToggle = await fetch(`${baseUrl}/api/network/toggle`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: peerCookie
      },
      body: JSON.stringify({ enabled: false })
    });
    expect(peerToggle.status).toBe(403);

    const peerDelete = await fetch(`${baseUrl}/api/peers`, {
      method: 'DELETE',
      headers: {
        'content-type': 'application/json',
        cookie: peerCookie
      },
      body: JSON.stringify({ address: '10.0.0.5:4747' })
    });
    expect(peerDelete.status).toBe(403);

    const hostToggle = await fetch(`${baseUrl}/api/network/toggle`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: hostCookie
      },
      body: JSON.stringify({ enabled: true })
    });
    expect(hostToggle.status).toBe(200);
  });

  it('5. Rejects unauthenticated remote WebSocket connections while allowing authenticated peers', async () => {
    const remoteRejectStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/ws`, {
        headers: {
          'x-forwarded-for': '192.168.1.99'
        }
      });
      ws.on('unexpected-response', (_req, res) => {
        resolve(res.statusCode || 0);
        ws.terminate();
      });
      ws.on('open', () => {
        ws.close();
        resolve(101);
      });
      ws.on('error', (err) => {
        // If unexpected-response didn't fire, fail
        reject(err);
      });
    });
    expect(remoteRejectStatus).toBe(401);

    const authenticatedPeerConnected = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/ws`, {
        headers: {
          'x-forwarded-for': '192.168.1.99',
          cookie: peerCookie
        }
      });
      ws.on('open', () => {
        ws.close();
        resolve(true);
      });
      ws.on('unexpected-response', () => resolve(false));
      ws.on('error', () => resolve(false));
    });
    expect(authenticatedPeerConnected).toBe(true);
  });

  it('6. Returns 400 (not 500) on malformed JSON buffers in /api/profile and /api/export/ai', async () => {
    const badProfile = await fetch(`${baseUrl}/api/profile`, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        cookie: hostCookie
      },
      body: '{invalid-json'
    });
    expect(badProfile.status).toBe(400);

    const badAiExport = await fetch(`${baseUrl}/api/export/ai`, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        cookie: hostCookie
      },
      body: '{invalid-json'
    });
    expect(badAiExport.status).toBe(400);
  });

  it('7. Hardened isSafeUrl blocks protocol-relative URLs and control character smuggling', () => {
    expect(isSafeUrl('//evil.example/payload')).toBe(false);
    expect(isSafeUrl('///evil.example/payload')).toBe(false);
    expect(isSafeUrl('\x00javascript:alert(1)')).toBe(false);
    expect(isSafeUrl('java\tscript:alert(1)')).toBe(false);
    expect(isSafeUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeUrl('/api/attachments/deadbeef')).toBe(true);
    expect(isSafeUrl('https://doks.app/docs')).toBe(true);
    expect(isSafeUrl('#heading-1')).toBe(true);
  });

  it('8. StateStore accurately round-trips multi-byte UTF-8 document names', () => {
    const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doks-v93-state-'));
    try {
      const store = new StateStore(storeDir);
      const docName = 'team:note:Заметка-тест';
      const doc = new Y.Doc();
      doc.getText('text').insert(0, 'Hello UTF-8');
      store.saveUpdate(docName, Y.encodeStateAsUpdate(doc));

      const listed = store.listSavedDocs();
      expect(listed).toContain(docName);

      const loaded = new Y.Doc();
      expect(store.loadDoc(docName, loaded)).toBe(true);
      expect(loaded.getText('text').toString()).toBe('Hello UTF-8');
      store.destroy();
    } finally {
      fs.rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it('9. ZIP office/docx extractors safely reject malformed out-of-bounds archives without crashing', () => {
    // Craft a bogus EOCD with out-of-bounds cdOffset and huge cdEntries
    const badZip = Buffer.alloc(64, 0);
    badZip.writeUInt32LE(0x06054b50, 42); // EOCD signature
    badZip.writeUInt16LE(65535, 52); // cdEntries
    badZip.writeUInt32LE(999999, 58); // out-of-bounds cdOffset

    expect(extractTextFromDocxBuffer(badZip)).toBe('');
    expect(extractTextFromXlsx(badZip)).toBe('');
  });
});
