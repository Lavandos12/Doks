import path from 'node:path';
import fs from 'node:fs';
import type { AgentConfig } from '@doks/shared';
import { loadOrCreateConfig, type ConfigOptions } from './config.js';
import { StateStore } from './storage/state-store.js';
import { DocManager } from './storage/doc-manager.js';
import { FileMirror } from './storage/file-mirror.js';
import { FileWatcher } from './storage/file-watcher.js';
import { SnapshotManager } from './storage/snapshots.js';
import { AttachmentManager } from './storage/attachments.js';
import { R2Storage } from './storage/r2-storage.js';
import { PeerService } from './peer/peer-service.js';
import { AgentHttpServer } from './server/http-server.js';

export class Agent {
  public config: AgentConfig;
  public stateStore: StateStore;
  public docManager: DocManager;
  public fileMirror: FileMirror;
  public fileWatcher: FileWatcher;
  public snapshotManager: SnapshotManager;
  public attachmentManager: AttachmentManager;
  public r2Storage: R2Storage;
  public peerService: PeerService;
  public httpServer: AgentHttpServer;
  private memoryGovernorInterval?: NodeJS.Timeout;

  constructor(options: ConfigOptions = {}) {
    this.config = loadOrCreateConfig(options);
    this.stateStore = new StateStore(this.config.statePath);
    this.docManager = new DocManager(this.stateStore);
    this.fileMirror = new FileMirror(this.config.vaultPath, this.docManager);
    this.fileWatcher = new FileWatcher(this.config.vaultPath, this.docManager, this.fileMirror);
    const blobsDir = path.join(path.dirname(this.config.vaultPath), '.doks', 'blobs');
    this.attachmentManager = new AttachmentManager(this.config.vaultPath, blobsDir);
    this.r2Storage = new R2Storage();
    
    const snapshotsDir = path.join(path.dirname(this.config.statePath), 'snapshots');
    this.snapshotManager = new SnapshotManager(snapshotsDir, this.docManager, 600000, this.r2Storage);

    this.peerService = new PeerService(this.config, this.docManager, this.attachmentManager);
    this.httpServer = new AgentHttpServer({
      config: this.config,
      docManager: this.docManager,
      peerService: this.peerService,
      snapshotManager: this.snapshotManager,
      attachmentManager: this.attachmentManager,
      s3Storage: this.r2Storage
    });

    // Proactive memory governor for cloud deployments (Render 512MB threshold)
    this.memoryGovernorInterval = setInterval(() => {
      this.checkMemoryHealth();
    }, 30000);
    if (this.memoryGovernorInterval.unref) {
      this.memoryGovernorInterval.unref();
    }
  }

  public checkMemoryHealth(): { heapUsedMb: number; rssMb: number; gcTriggered: boolean } {
    const mem = process.memoryUsage();
    const heapUsedMb = Math.round(mem.heapUsed / (1024 * 1024));
    const rssMb = Math.round(mem.rss / (1024 * 1024));
    let gcTriggered = false;

    // Trigger GC if heap exceeds 180MB or RSS exceeds 320MB (staying safely below 512MB Render free tier)
    if (heapUsedMb > 180 || rssMb > 320) {
      if (typeof (global as any).gc === 'function') {
        (global as any).gc();
        gcTriggered = true;
        const afterMem = process.memoryUsage();
        const afterHeap = Math.round(afterMem.heapUsed / (1024 * 1024));
        const afterRss = Math.round(afterMem.rss / (1024 * 1024));
        console.log(`[MemoryGovernor] Cleaned memory: Heap ${heapUsedMb}MB -> ${afterHeap}MB, RSS ${rssMb}MB -> ${afterRss}MB`);
      }
    }
    return { heapUsedMb, rssMb, gcTriggered };
  }

  private async restoreFromR2(): Promise<void> {
    if (!this.r2Storage.isConfigured()) return;
    const targetPath = path.join(path.dirname(this.config.statePath), 'r2-restore.json');
    try {
      const latestKey = 'doks-latest-snapshot.json';
      const downloaded = await this.r2Storage.downloadFile(latestKey, targetPath);
      if (downloaded && fs.existsSync(targetPath)) {
        const content = fs.readFileSync(targetPath, 'utf8');
        const data = JSON.parse(content) as Record<string, unknown>;
        if (data && typeof data === 'object') {
          let restoredCount = 0;
          const entries = Object.entries(data);
          for (let i = 0; i < entries.length; i++) {
            const [docName, b64Update] = entries[i];
            delete data[docName];
            if (typeof b64Update !== 'string' || !b64Update) continue;
            if (docName.startsWith('solo:') || docName.includes(':solo:')) continue;
            const update = Buffer.from(b64Update, 'base64');
            if (update.byteLength > 0) {
              this.docManager.applyUpdate(docName, new Uint8Array(update), 'r2-restore');
              restoredCount++;
            }
          }
          if (restoredCount > 0) {
            console.log(`[R2Storage] Successfully restored ${restoredCount} documents from remote R2/S3 snapshot.`);
          }
        }
      }
    } catch (err) {
      console.error('[R2Storage] Error restoring from R2:', err);
    } finally {
      try {
        if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
      } catch {}
      this.checkMemoryHealth();
    }
  }

  public async start(): Promise<void> {
    // Launch remote S3/R2 snapshot restore without blocking Render port binding.
    // AgentHttpServer awaits this promise before serving initial WS sync so clients never see an empty board,
    // while /healthz, index.html, static assets, and /api/auth/login respond immediately during cold starts.
    const restorePromise = this.restoreFromR2();
    this.httpServer.setRestorePromise(restorePromise);

    await this.peerService.start();
    await this.httpServer.start();
  }

  public async stop(): Promise<void> {
    if (this.memoryGovernorInterval) {
      clearInterval(this.memoryGovernorInterval);
      this.memoryGovernorInterval = undefined;
    }
    try {
      this.httpServer.getBridgeService().disableBridge();
    } catch {}
    await this.httpServer.stop();
    await this.peerService.stop();
    await this.fileWatcher.stop();
    this.snapshotManager.destroy();
    this.fileMirror.destroy();
    this.docManager.destroy();
    this.stateStore.destroy();
  }
}
