/**
 * Start the vite dev server for a harness run, and guarantee it dies with us.
 *
 * These tools used to spawn `npx.cmd vite` with `shell: true`, which puts a
 * cmd.exe between the tool and vite. `server.kill()` then kills the wrapper and
 * leaves vite running — every harness run leaked a dev server, and they
 * accumulated across sessions.
 *
 * That is not just untidy. An orphaned vite holds rolldown's native binding
 * loaded as a mapped DLL, and Windows refuses to unlink a mapped image, so the
 * next `npm install` cannot replace it. Run from WSL against /mnt/d, that
 * refusal surfaces as `EIO: i/o error, unlink ... rolldown-binding...node`,
 * which reads like disk corruption rather than a lock.
 *
 * Spawning node directly gives one process, no shell, and a kill() that lands.
 * The exit hooks cover the other half: a tool killed from outside still takes
 * its server with it.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const VITE = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url));

/**
 * @param {number} port
 * @param {{ onStderr?: (chunk: Buffer) => void }} [opts]
 * @returns {{ server: import('node:child_process').ChildProcess, stop: () => void, url: string }}
 */
export function startVite(port, { onStderr } = {}) {
  const server = spawn(
    process.execPath,
    [VITE, '--port', String(port), '--host', '127.0.0.1', '--strictPort'],
    { stdio: 'pipe' },
  );
  server.stdout.on('data', () => {});
  server.stderr.on('data', (d) => onStderr?.(d));

  const stop = () => {
    if (server.exitCode === null && !server.killed) server.kill();
  };
  process.on('exit', stop);
  process.on('SIGINT', () => { stop(); process.exit(130); });
  process.on('SIGTERM', () => { stop(); process.exit(143); });

  return { server, stop, url: `http://127.0.0.1:${port}/` };
}

/** Poll until vite answers, or give up loudly. */
export async function waitForServer(url, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`dev server never came up at ${url}`);
}
