// 启动已构建的桌面应用（release exe 会自动以无边框 Edge/Chrome 应用窗口打开）
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exeName = process.platform === 'win32' ? 'sonic-orbit.exe' : 'sonic-orbit';
const candidates = [
  path.join(root, exeName),
  path.join(root, 'server', 'target', 'release', exeName),
  path.join(root, 'server', 'target', 'debug', exeName),
];
const exe = candidates.find((p) => fs.existsSync(p));
const passthrough = process.argv.slice(2);

const tmpDir = path.join(root, '.tmp');
fs.mkdirSync(tmpDir, { recursive: true });
const env = { ...process.env, TEMP: tmpDir, TMP: tmpDir };

if (!exe) {
  console.error('未找到 sonic-orbit 可执行文件。请先在项目根目录执行：');
  console.error('  npm install && npm run build');
  process.exit(1);
}

if (exe.includes(`${path.sep}debug${path.sep}`)) {
  console.warn('提示：当前只有 debug 构建，完整体验建议执行 npm run build 生成 release 版本。');
}

if (exe.includes(`${path.sep}target${path.sep}`) && passthrough.length === 0) {
  // 直接运行 target 下的 exe 也能工作；传参原样转发（--no-open / --port 等）
}

const child = spawn(exe, passthrough, { cwd: path.dirname(exe), env, stdio: 'inherit', windowsHide: false });
child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (err) => {
  console.error('启动失败：', err.message);
  process.exit(1);
});
void spawnSync;