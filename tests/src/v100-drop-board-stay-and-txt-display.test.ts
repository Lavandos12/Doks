import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeTextBuffer, decodeTextFromDataUrl, isPlainTextFileName, type AgentConfig, type BoardMeta } from '@doks/shared';
import { AttachmentManager } from '../../agent/src/storage/attachments.js';
import { DocManager } from '../../agent/src/storage/doc-manager.js';
import { StateStore } from '../../agent/src/storage/state-store.js';
import { PeerService } from '../../agent/src/peer/peer-service.js';
import { AgentHttpServer } from '../../agent/src/server/http-server.js';
import { resolveActiveBoardId, resolveSplitBoardTab } from '../../web/src/utils/boardSelection.js';

describe('v100 Board Retention on File Drop & .txt Content Display', () => {
  describe('resolveActiveBoardId & resolveSplitBoardTab', () => {
    const teamBoards: BoardMeta[] = [
      {
        id: 'team-main',
        title: 'Shared Team Canvas',
        folder: null,
        deleted: false,
        createdAt: 1000,
        updatedAt: 5000,
        scope: 'team'
      },
      {
        id: 'custom-board-1',
        title: 'My Project Board',
        folder: null,
        deleted: false,
        createdAt: 2000,
        updatedAt: 3000,
        scope: 'team'
      }
    ];

    it('keeps selectedBoardId active when activeTab switches to a note tab instead of jumping to Shared Team Canvas', () => {
      const resolved = resolveActiveBoardId({
        activeTab: { id: 'note-123', type: 'note', title: 'Dropped Note' },
        selectedBoardId: 'custom-board-1',
        allBoards: teamBoards,
        deletedBoardIds: new Set(),
        currentScope: 'team',
        isCloudHost: true,
        teamMainBoardId: 'team-main',
        soloMainBoardId: 'solo-main'
      });

      expect(resolved).toBe('custom-board-1');
    });

    it('keeps explicitly selected custom board during reload before remote allBoards hydrates', () => {
      const resolved = resolveActiveBoardId({
        activeTab: { id: 'custom-board-99', type: 'board', title: 'Shared Board' },
        selectedBoardId: 'custom-board-99',
        allBoards: [teamBoards[0]],
        deletedBoardIds: new Set(),
        currentScope: 'team',
        isCloudHost: true,
        teamMainBoardId: 'team-main',
        soloMainBoardId: 'solo-main'
      });

      expect(resolved).toBe('custom-board-99');
    });

    it('falls back to scope board when the selected board is explicitly deleted', () => {
      const resolved = resolveActiveBoardId({
        activeTab: { id: 'custom-board-1', type: 'board', title: 'My Project Board' },
        selectedBoardId: 'custom-board-1',
        allBoards: teamBoards,
        deletedBoardIds: new Set(['custom-board-1']),
        currentScope: 'team',
        isCloudHost: true,
        teamMainBoardId: 'team-main',
        soloMainBoardId: 'solo-main'
      });

      expect(resolved).toBe('team-main');
    });

    it('prefers selectedBoardId over index-0 Shared Team Canvas when opening split view', () => {
      const openTabs = [
        { id: 'team-main', type: 'board' as const, title: 'Shared Team Canvas' },
        { id: 'custom-board-1', type: 'board' as const, title: 'My Project Board' },
        { id: 'note-1', type: 'note' as const, title: 'Notes' }
      ];

      const splitBoard = resolveSplitBoardTab(openTabs, 'custom-board-1');
      expect(splitBoard?.id).toBe('custom-board-1');
    });
  });

  describe('decodeTextBuffer & isPlainTextFileName', () => {
    it('decodes UTF-8 Cyrillic and Latin text with CRLF normalization', () => {
      const buf = Buffer.from('Привет мир!\r\nSecond line\rThird line', 'utf8');
      expect(decodeTextBuffer(buf)).toBe('Привет мир!\nSecond line\nThird line');
    });

    it('strips UTF-8 BOM cleanly', () => {
      const bom = Buffer.from([0xef, 0xbb, 0xbf]);
      const body = Buffer.from('Hello BOM\nСтрока 2', 'utf8');
      expect(decodeTextBuffer(Buffer.concat([bom, body]))).toBe('Hello BOM\nСтрока 2');
    });

    it('decodes UTF-16LE with BOM (Windows Notepad Unicode)', () => {
      const bom = Buffer.from([0xff, 0xfe]);
      const body = Buffer.from('Привет UTF-16!', 'utf16le');
      expect(decodeTextBuffer(Buffer.concat([bom, body]))).toBe('Привет UTF-16!');
    });

    it('decodes Windows-1251 (CP1251) Cyrillic .txt files without garbled characters', () => {
      // "Привет" in Windows-1251: П=0xCF, р=0xF0, и=0xE8, в=0xE2, е=0xE5, т=0xF2
      const cp1251Bytes = new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);
      expect(decodeTextBuffer(cp1251Bytes)).toBe('Привет');
    });

    it('recognizes .txt and common text/log filenames regardless of case', () => {
      expect(isPlainTextFileName('notes.txt')).toBe(true);
      expect(isPlainTextFileName('README.TXT')).toBe(true);
      expect(isPlainTextFileName('server.log')).toBe(true);
      expect(isPlainTextFileName('unknown.bin', 'text/plain')).toBe(true);
      expect(isPlainTextFileName('photo.png', 'image/png')).toBe(false);
    });
  });

  describe('AttachmentManager .txt text extraction', () => {
    let tmpDir: string;
    let manager: AttachmentManager;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doks-v100-att-'));
      manager = new AttachmentManager(path.join(tmpDir, 'vault'), path.join(tmpDir, '.doks'));
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('extracts UTF-8, UTF-16LE, and Windows-1251 .txt files cleanly', () => {
      const utf8Info = manager.saveAttachment(Buffer.from('Line 1\nСтрока 2', 'utf8'), 'utf8.txt');
      expect(utf8Info.extractedText).toBe('Line 1\nСтрока 2');

      const cp1251Buf = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x20, 0xec, 0xe8, 0xf0]);
      const cp1251Info = manager.saveAttachment(cp1251Buf, 'russian-notepad.txt');
      expect(cp1251Info.extractedText).toBe('Привет мир');

      const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Unicode TXT', 'utf16le')]);
      const utf16Info = manager.saveAttachment(utf16Buf, 'unicode.TXT');
      expect(utf16Info.extractedText).toBe('Unicode TXT');
    });
  });

  describe('Source wiring regression guards', () => {
    it('routes .txt drops through onUploadAndCreateMediaCard and never opens a note tab on canvas drop', () => {
      const dropZoneSrc = fs.readFileSync(path.resolve('web/src/hooks/useCanvasDropZone.ts'), 'utf8');
      expect(dropZoneSrc).toContain("lower.endsWith('.md') || lower.endsWith('.markdown')");
      expect(dropZoneSrc).not.toContain("lower.endsWith('.txt')");

      const canvasSrc = fs.readFileSync(path.resolve('web/src/components/board/board-canvas.tsx'), 'utf8');
      expect(canvasSrc).toContain('shouldOpenTab: false');
      expect(canvasSrc).toContain('decodeTextFromDataUrl');
      expect(canvasSrc).toContain('handleUploadFileToBoardRef.current(file, x, y)');

      const yjsSrc = fs.readFileSync(path.resolve('web/src/state/yjs-client.ts'), 'utf8');
      expect(yjsSrc).toContain('this.attachDocPersistenceAndSync(docName, doc)');
    });
  });

  describe('decodeTextFromDataUrl & Render S3 ephemeral-disk .txt recovery', () => {
    it('recovers UTF-8, UTF-16LE, and Windows-1251 text directly from inline Yjs fileDataUrl', () => {
      const utf8DataUrl = `data:text/plain;base64,${Buffer.from('Привет из AISTUDIO!\r\nLine 2', 'utf8').toString('base64')}`;
      expect(decodeTextFromDataUrl(utf8DataUrl)).toBe('Привет из AISTUDIO!\nLine 2');

      const cp1251Bytes = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);
      const cp1251DataUrl = `data:application/octet-stream;base64,${cp1251Bytes.toString('base64')}`;
      expect(decodeTextFromDataUrl(cp1251DataUrl)).toBe('Привет');

      const utf16Bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Notepad TXT', 'utf16le')]);
      const utf16DataUrl = `data:text/plain;base64,${utf16Bytes.toString('base64')}`;
      expect(decodeTextFromDataUrl(utf16DataUrl)).toBe('Notepad TXT');

      expect(decodeTextFromDataUrl('data:text/plain;charset=utf-8,Hello%20World')).toBe('Hello World');
      expect(decodeTextFromDataUrl('')).toBe('');
      expect(decodeTextFromDataUrl(undefined)).toBe('');
    });

    it('persists team .txt attachment blobs to S3 and restores content after ephemeral disk wipe', async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doks-v100-s3-txt-'));
      const statePath = path.join(tmp, 'state');
      const vaultPath = path.join(tmp, 'vault');
      const blobsDir = path.join(tmp, '.doks', 'blobs');
      fs.mkdirSync(statePath, { recursive: true });
      fs.mkdirSync(vaultPath, { recursive: true });

      const fakeS3Store = new Map<string, Buffer>();
      const fakeS3Storage = {
        isConfigured: () => true,
        uploadFile: async (remoteKey: string, localFilePath: string) => {
          fakeS3Store.set(remoteKey, fs.readFileSync(localFilePath));
          return true;
        },
        downloadFile: async (remoteKey: string, targetLocalPath: string) => {
          const data = fakeS3Store.get(remoteKey);
          if (!data) return false;
          fs.mkdirSync(path.dirname(targetLocalPath), { recursive: true });
          fs.writeFileSync(targetLocalPath, data);
          return true;
        }
      };

      const dm = new DocManager(new StateStore(statePath));
      const attMgr = new AttachmentManager(vaultPath, blobsDir);
      const config: AgentConfig = {
        agentId: 's3-txt-agent',
        memberName: 'Host',
        memberColor: '#6366f1',
        peerPort: 14981,
        webPort: 13981,
        teamKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        peers: [],
        statePath,
        vaultPath
      };
      const ps = new PeerService(config, dm, attMgr);
      const srv = new AgentHttpServer({
        config,
        docManager: dm,
        peerService: ps,
        attachmentManager: attMgr,
        s3Storage: fakeS3Storage as any
      });
      const fastify = (srv as any).fastify;
      const token = (srv as any).sessionToken;

      try {
        const payloadText = 'Текст внутри AISTUDIO .txt\nВторая строка';
        const uploadRes = await fastify.inject({
          method: 'POST',
          url: '/api/attachments?scope=team',
          headers: {
            host: '127.0.0.1:13981',
            'x-doks-token': token,
            'content-type': 'application/octet-stream',
            'x-file-name': encodeURIComponent('AISTUDIO .txt')
          },
          payload: Buffer.from(payloadText, 'utf8')
        });
        expect(uploadRes.statusCode).toBe(200);
        const uploaded = uploadRes.json();
        expect(uploaded.extractedText).toBe(payloadText);

        // Wait a tick for background S3 upload
        await new Promise((r) => setTimeout(r, 30));
        expect(fakeS3Store.has(`blobs/${uploaded.hash}`)).toBe(true);

        // Simulate Render ephemeral disk wipe: remove local blob, mirror, extracted cache, and metadata
        fs.rmSync(blobsDir, { recursive: true, force: true });
        fs.rmSync(path.join(tmp, '.doks', 'extracted'), { recursive: true, force: true });
        fs.rmSync(path.join(vaultPath, 'attachments'), { recursive: true, force: true });
        fs.mkdirSync(blobsDir, { recursive: true });
        fs.mkdirSync(path.join(tmp, '.doks', 'extracted'), { recursive: true });
        fs.mkdirSync(path.join(vaultPath, 'attachments'), { recursive: true });
        (attMgr as any).metadata.clear();
        (attMgr as any).extractedCache.clear();

        // Request /content after disk wipe -> must auto-restore from S3 and return full text!
        const contentRes = await fastify.inject({
          method: 'GET',
          url: `/api/attachments/${uploaded.hash}/content?name=${encodeURIComponent('AISTUDIO .txt')}`,
          headers: {
            host: '127.0.0.1:13981',
            'x-doks-token': token
          }
        });
        expect(contentRes.statusCode).toBe(200);
        expect(contentRes.json().extractedText).toBe(payloadText);
      } finally {
        await fastify.close();
        await ps.stop();
        dm.destroy();
        try {
          fs.rmSync(tmp, { recursive: true, force: true });
        } catch {}
      }
    });
  });
});
