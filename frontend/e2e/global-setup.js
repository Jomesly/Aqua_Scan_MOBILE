import { request } from '@playwright/test';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { apiJSON, demoPhotos, demoPort, demoURL, loginDemo } from './fixtures.js';

const run = promisify(execFile);
const frontend = fileURLToPath(new URL('..', import.meta.url));
const repo = resolve(frontend, '..');
// Python: TILAPIERS_PYTHON, else this repo's backend venv, else the sibling Aqua_Scan venv used on the dev machine, else PATH.
const venvPython = (root) => join(root, 'backend', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const python = process.env.TILAPIERS_PYTHON
  || [venvPython(repo), venvPython(resolve(repo, '..', 'Aqua_Scan'))].find((p) => existsSync(p))
  || 'python';
// Windows' own bsdtar handles drive-letter paths; Git Bash's GNU tar reads 'C:' as a remote host.
const tarBin = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
const vite = join(frontend, 'node_modules', 'vite', 'bin', 'vite.js');

async function buildBaseline(temp) {
  const archive = join(temp, 'frontend.tar');
  await run('git', ['archive', '--output', archive, '55a0a16', 'frontend'], { cwd: repo });
  await run(tarBin, ['-xf', archive, '-C', temp]);
  const baseline = join(temp, 'frontend');
  await symlink(join(frontend, 'node_modules'), join(baseline, 'node_modules'), 'junction');
  await run(process.execPath, [vite, 'build'], { cwd: baseline });
  return join(baseline, 'dist');
}

async function startServer(temp, port, demo, servers, password) {
  const child = spawn(python, ['-m', 'uvicorn', 'tilapiers.main:app', '--host', '127.0.0.1', '--port', String(port), '--no-use-colors'], {
    cwd: join(repo, 'backend'),
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      TILAPIERS_DEMO: demo ? '1' : '0',
      TILAPIERS_DATA_DIR: join(temp, demo ? 'demo-data' : 'non-demo-data'),
      TILAPIERS_SECRET_KEY: randomBytes(32).toString('hex'),
      TILAPIERS_OPERATOR_PASSWORD: password,
    },
  });
  servers.push(child);

  // Uvicorn announces the bound port only once the application has started.
  // Read the announced port for the isolated non-demo instance, which uses port 0.
  let url;
  let startupError;
  let milestone = 'Python process spawned';
  let log = '';
  child.once('error', (error) => { startupError = error.code; });
  child.once('exit', (code, signal) => { startupError = code ?? signal; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    if (url) return;
    log = (log + chunk).slice(-4000);
    for (const step of ['Started server process', 'Waiting for application startup', 'Application startup complete']) {
      if (log.includes(step)) milestone = step;
    }
    url = log.match(/Uvicorn running on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
  });
  const deadline = Date.now() + 60_000;
  while (!url && Date.now() < deadline) {
    if (startupError !== undefined) throw new Error(`Uvicorn startup failed (${startupError}) on requested port ${port}: ${milestone}`);
    await delay(100);
  }
  if (!url) throw new Error(`Uvicorn did not start on requested port ${port} within 60 seconds: ${milestone}`);
  return url;
}

async function stopServer(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise((done) => child.once('close', done));
  if (process.platform === 'win32') {
    // Windows' venv redirector starts a Python child. Stop the whole tree.
    await run('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  } else {
    child.kill('SIGTERM');
  }
  await closed;
}

async function seedDraft() {
  const api = await request.newContext({ baseURL: demoURL });
  try {
    await loginDemo(api);
    const { id } = await apiJSON(api, 'post', '/rounds', { data: { pond_id: 1, capture_mode: 'single' } });
    const fish = await apiJSON(api, 'post', `/rounds/${id}/fish`, { data: {} });
    await apiJSON(api, 'post', `/fish/${fish.id}/photos/A`, {
      multipart: { file: { name: 'fish1-skin-erosion-sideA.jpg', mimeType: 'image/jpeg', buffer: await readFile(demoPhotos.A) } },
    });

    const preferred = await api.get('/api/rounds/5');
    let completedId = preferred.ok() && (await preferred.json()).status === 'completed' ? 5 : null;
    if (!completedId) {
      const ponds = await apiJSON(api, 'get', '/ponds');
      for (const pond of ponds) {
        const overview = await apiJSON(api, 'get', `/ponds/${pond.id}`);
        completedId = overview.rounds.find((round) => round.status === 'completed')?.id;
        if (completedId) break;
      }
    }
    if (!completedId) throw new Error('Demo fixture has no completed round');
    process.env.TILAPIERS_E2E_DRAFT = `/rounds/${id}`;
    process.env.TILAPIERS_E2E_COMPLETED = `/rounds/${completedId}`;
  } finally {
    await api.dispose();
  }
}

export default async function globalSetup() {
  const temp = await mkdtemp(join(tmpdir(), 'tilapiers-e2e-'));
  const servers = [];
  const cleanup = async () => {
    try {
      await Promise.all(servers.map(stopServer));
    } finally {
      await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  };
  try {
    const password = randomBytes(24).toString('hex');
    process.env.TILAPIERS_E2E_NON_DEMO_PASSWORD = password;
    process.env.TILAPIERS_E2E_TEMP = temp;
    await run(process.execPath, [vite, 'build'], { cwd: frontend });
    process.env.TILAPIERS_E2E_BASELINE = await buildBaseline(temp);
    await startServer(temp, demoPort, true, servers, password);
    process.env.TILAPIERS_E2E_NON_DEMO = await startServer(temp, 0, false, servers, password);
    await seedDraft();
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}
