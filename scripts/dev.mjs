// 开发模式：起 Vite（界面热更新），再起 Electron 指向它。任一退出，另一个也退出。
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5173;
const isWin = process.platform === 'win32';
const npx = isWin ? 'npx.cmd' : 'npx';

const vite = spawn(npx, ['vite', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'inherit', shell: isWin });
let electron = null;

const waitPort = (port, timeoutMs = 30_000) => new Promise((resolve, reject) => {
  const start = Date.now();
  const tryOnce = () => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => { s.end(); resolve(); });
    s.once('error', () => {
      if (Date.now() - start > timeoutMs) return reject(new Error(`Vite 没在 ${timeoutMs}ms 内起来`));
      setTimeout(tryOnce, 300);
    });
  };
  tryOnce();
});

const shutdown = () => {
  vite.kill();
  electron?.kill();
};

try {
  await waitPort(PORT);
  electron = spawn(npx, ['electron', '.'], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: isWin,
    env: { ...process.env, VITE_DEV_SERVER_URL: `http://127.0.0.1:${PORT}` },
  });
  electron.on('exit', shutdown);
  vite.on('exit', shutdown);
} catch (e) {
  console.error(e);
  shutdown();
  process.exit(1);
}
