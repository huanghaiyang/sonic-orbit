// 可选：通过无头 Edge/Chrome（需 GPU）为三个场景截图，便于视觉回归与 README 素材更新
// 用法：npm run shot -- [tag] [query] [waitMs] [width] [height] [url]
// 依赖 playwright-core（npm i -D playwright-core，或通过 PLAYWRIGHT_CORE 指定已安装路径）
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const tag = args[0] || 'orbit';
const query = args[1] ?? '?scene=orbit';
const waitMs = Number(args[2] || 4200);
const width = Number(args[3] || 1600);
const height = Number(args[4] || 1000);
const url = args[5] || process.env.SONIC_URL || 'http://127.0.0.1:8765/';

async function loadPlaywright() {
  const tries = [];
  if (process.env.PLAYWRIGHT_CORE) tries.push(path.join(process.env.PLAYWRIGHT_CORE, 'index.mjs'), process.env.PLAYWRIGHT_CORE);
  try {
    return require('playwright-core');
  } catch {
    /* try global / sibling installs */
  }
  for (const p of tries) {
    if (p && fs.existsSync(p)) {
      const mod = await import(pathToFileURL(p).href);
      return mod.default || mod;
    }
  }
  return null;
}

function findBrowser() {
  const env = process.env;
  const list = [];
  if (process.platform === 'win32') {
    if (env['ProgramFiles(x86)']) list.push(path.join(env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'));
    if (env.ProgramFiles) list.push(path.join(env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'), path.join(env.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'));
    if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'));
  } else if (process.platform === 'darwin') {
    list.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else {
    list.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
  }
  return list.find((p) => fs.existsSync(p)) || null;
}

const pw = await loadPlaywright();
if (!pw) {
  console.error('未找到 playwright-core。请执行：npm i -D playwright-core，或设置环境变量 PLAYWRIGHT_CORE 指向已安装目录。');
  process.exit(1);
}
const browserPath = process.env.BROWSER_PATH || findBrowser();
if (!browserPath) {
  console.error('未找到 Edge / Chrome，可通过环境变量 BROWSER_PATH 指定浏览器可执行文件。');
  process.exit(1);
}

const tmpDir = path.join(root, '.tmp');
fs.mkdirSync(tmpDir, { recursive: true });
process.env.TEMP = process.env.TEMP || tmpDir;
process.env.TMP = process.env.TMP || tmpDir;
const profileDir = path.join(tmpDir, `shot-profile-${tag}`);
const outPath = process.env.OUT || path.join(tmpDir, `shot-${tag}.png`);

const gpu = process.env.GPU !== '0';
const context = await pw.chromium.launchPersistentContext(profileDir, {
  executablePath: browserPath,
  headless: process.env.HEADFUL === '1' ? false : true,
  viewport: { width, height },
  deviceScaleFactor: 1,
  args: [
    ...(gpu
      ? ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-gpu-rasterization', '--use-angle=d3d11', '--disable-software-rasterizer']
      : ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader']),
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
  ],
});
const page = context.pages()[0] || (await context.newPage());
const logs = [];
page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message));
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`);
});

try {
  await page.goto(url + query, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(waitMs);
  if (process.env.EVAL) await page.evaluate(process.env.EVAL);
  if (process.env.EVAL) await page.waitForTimeout(350);
  const info = await page.evaluate(() => {
    const s = window.__SONIC__;
    const gl = document.getElementById('stage')?.getContext('webgl2');
    let renderer = '';
    try {
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '';
    } catch {}
    return {
      wsOnline: s?.state?.wsOnline,
      mode: s?.state?.status?.mode,
      scene: s?.state?.modeKey,
      level: +(s?.engine?.level ?? 0).toFixed(3),
      rmsDb: +(s?.engine?.rmsDb ?? -90).toFixed(1),
      renderFps: +(s?.state?.renderFps ?? 0).toFixed(1),
      wsFps: +(s?.engine?.fps ?? 0).toFixed(1),
      renderer,
    };
  });
  await page.screenshot({ path: outPath, type: 'png' });
  console.log(JSON.stringify(info, null, 2));
  if (logs.length) console.log('LOGS:\n' + logs.slice(0, 20).join('\n'));
  console.log('SHOT: ' + outPath);
} finally {
  await context.close();
}