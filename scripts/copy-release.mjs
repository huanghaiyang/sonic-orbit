// 将 release 可执行文件复制到项目根目录，便于双击启动（profile 与日志会落在 exe 同目录）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exe = process.platform === 'win32' ? 'sonic-orbit.exe' : 'sonic-orbit';
const src = path.join(root, 'server', 'target', 'release', exe);
const dst = path.join(root, exe);

if (!fs.existsSync(src)) {
  console.error(`未找到 release 构建产物：${src}`);
  process.exit(1);
}
fs.copyFileSync(src, dst);
const mb = (fs.statSync(dst).size / 1024 / 1024).toFixed(2);
console.log(`已复制 ${exe} → 项目根目录 (${mb} MB)`);