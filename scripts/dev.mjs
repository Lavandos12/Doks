import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sharedDist = path.join(rootDir, 'shared/dist/index.js');
const agentDist = path.join(rootDir, 'agent/dist/index.js');

if (!fs.existsSync(sharedDist)) {
  const res = spawnSync('npm', ['run', 'build', '--workspace=@doks/shared'], { cwd: rootDir, stdio: 'inherit' });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

if (!fs.existsSync(agentDist)) {
  const res = spawnSync('npm', ['run', 'build', '--workspace=@doks/agent'], { cwd: rootDir, stdio: 'inherit' });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

const agentPort = process.env.DOKS_WEB_PORT || '4780';
const agentArgs = [agentDist, '--port', agentPort];
if (process.env.DATA_DIR) {
  agentArgs.push('--dir', process.env.DATA_DIR);
}

const agentProc = spawn(process.execPath, agentArgs, {
  cwd: rootDir,
  stdio: 'inherit',
  env: { ...process.env }
});

const webProc = spawn('npm', ['run', 'dev:web'], {
  cwd: rootDir,
  stdio: 'inherit',
  env: { ...process.env, DOKS_WEB_PORT: agentPort }
});

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  try { agentProc.kill('SIGTERM'); } catch {}
  try { webProc.kill('SIGTERM'); } catch {}
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

agentProc.on('exit', (code) => {
  if (!shuttingDown) {
    console.error(`[dev] Agent exited with code ${code}`);
    shutdown(code ?? 1);
  }
});

webProc.on('exit', (code) => {
  if (!shuttingDown) {
    console.error(`[dev] Vite dev server exited with code ${code}`);
    shutdown(code ?? 1);
  }
});
