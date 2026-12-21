// 开发模式：同时启动 Rust 后端（8765）与 Vite 前端（5173，带 API/WS 代理）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = path.join(root, '.tmp');
const cacheDir = path.join(root, '.cache');
fs.mkdirSync(tmpDir, { recursive: true });
fs.mkdirSync(path.join(cacheDir, 'npm'), { recursive: true });

const env = {
  ...process.env,
  TEMP: tmpDir,
  TMP: tmpDir,
  npm_config_cache: path.join(cacheDir, 'npm'),
  CARGO_TARGET_DIR: path.join(root, 'server', 'target'),
};

const cargoBin = path.join(os.homedir(), '.cargo', 'bin');
if (fs.existsSync(cargoBin)) env.Path = `${cargoBin};${env.Path || ''}`;

const exe = process.platform === 'win32' ? '.exe' : '';
const cargo = path.join(cargoBin, `cargo${exe}`);
const cargoCmd = fs.existsSync(cargo) ? cargo : 'cargo';
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');

const procs = [];
let shuttingDown = false;

function run(label, cmd, args, color) {
  const child = spawn(cmd, args, {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const prefix = `\x1b[${color}m[${label}]\x1b[0m `;
  const pipe = (stream, out) => {
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) if (line.trim()) out.write(prefix + line + '\n');
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (shuttingDown) return;
    console.log(prefix + `进程已退出 (code ${code ?? 'null'})`);
    shutdown(code ?? 0);
  });
  procs.push(child);
  return child;
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const p of procs) {
    try {
      if (!p.killed) p.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
  setTimeout(() => process.exit(code), 350);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log('\n  声域 SONIC ORBIT · 开发模式');
console.log('  后端  http://127.0.0.1:8765  (Rust · FFT · WASAPI 回环)');
console.log('  前端  http://127.0.0.1:5173  (Vite · Three.js)\n');

const server = run('server', cargoCmd, ['run', '--manifest-path', 'server/Cargo.toml', '--', '--no-open'], '36');

// 等待后端端口就绪后再启动 Vite（Vite 代理会在请求时重试，这里仅让日志更清晰）
async function waitPort(port, timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (shuttingDown) return false;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return true;
    } catch {
      /* not ready */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

const ready = await waitPort(8765);
if (ready) console.log('\x1b[32m[server]\x1b[0m 音频后端已就绪，正在启动 Vite…');
else console.log('\x1b[33m[server]\x1b[0m 等待后端超时，仍将启动 Vite（可查看上方后端日志）');

const web = run('web', process.execPath, [viteBin, '--host', '127.0.0.1', '--port', '5173', '--strictPort'], '35');
web.on('exit', () => {
  if (!shuttingDown) shutdown(0);
});
void server;