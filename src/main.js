import './style.css';
import { AudioEngine } from './audio.js';
import { AudioScene } from './scene.js';
import { MODES, MODE_ORDER } from './palette.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const TAU = Math.PI * 2;
const params = new URLSearchParams(location.search);

const engine = new AudioEngine();
const bootStart = performance.now();

const readNum = (key, fallback, min, max) => {
  try {
    const v = parseFloat(localStorage.getItem(key));
    return Number.isFinite(v) ? clamp(v, min, max) : fallback;
  } catch {
    return fallback;
  }
};
const writeStore = (key, value) => {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* ignore */
  }
};

const urlScene = params.get('scene');
const savedScene = (() => {
  try {
    return localStorage.getItem('sonic-orbit-scene');
  } catch {
    return null;
  }
})();
const initialMode = MODE_ORDER.includes(urlScene) ? urlScene : MODE_ORDER.includes(savedScene) ? savedScene : 'orbit';

const gParam = parseFloat(params.get('gain'));
if (Number.isFinite(gParam)) engine.setGain(clamp(gParam, 0.5, 3));
const bParam = parseFloat(params.get('bloom'));
const settings = {
  gain: engine.gain,
  bloom: Number.isFinite(bParam) ? clamp(bParam, 0.4, 1.8) : readNum('sonic-orbit-bloom', 1, 0.4, 1.8),
  autoOrbit: params.get('orbit') === '0' ? false : readNum('sonic-orbit-autoorbit', 1, 0, 1) !== 0,
};

const state = {
  ready: false,
  bootDone: false,
  wsOnline: false,
  everConnected: false,
  busy: false,
  busyLabel: '',
  toneBusy: false,
  status: { mode: 'idle' },
  statusMode: 'idle',
  devices: [],
  defaultDeviceId: null,
  selectedDeviceId: null,
  initialHelloDone: false,
  intentionalIdle: params.get('autostart') === '0',
  modeKey: initialMode,
  heroTimer: 0,
  pipIndex: 0,
  pipTimer: 0,
  liveSince: 0,
  lowSince: 0,
  lastLowNotice: -1e9,
  lastHudAt: 0,
  renderFrames: 0,
  renderFpsAt: performance.now(),
  renderFps: 0,
  lastDockPaint: 0,
  lastMetaText: '',
  tickStart: 0,
  mini: false,
  miniNative: false,
  miniChain: Promise.resolve(),
  uiWasHidden: false,
};

try {
  state.selectedDeviceId = localStorage.getItem('sonic-orbit-device') || null;
} catch {
  state.selectedDeviceId = null;
}
if (params.get('autostart') === '0') state.intentionalIdle = true;

/* =========================================================================
 * 启动画面
 * ========================================================================= */
const bootEl = $('boot');
const bootBarEl = $('bootBar');
const bootPctEl = $('bootPct');
const bootStepEl = $('bootStep');
const bootSubEl = $('bootSub');
let bootPercent = 0;

function setBoot(percent, step) {
  bootPercent = Math.max(bootPercent, clamp(percent, 0, 100));
  bootBarEl.style.width = `${bootPercent}%`;
  bootPctEl.textContent = `${Math.round(bootPercent)}%`;
  if (step) bootStepEl.textContent = step;
}

function finishBoot() {
  if (state.bootDone) return;
  state.bootDone = true;
  setBoot(100, 'READY');
  const wait = Math.max(0, 680 - (performance.now() - bootStart));
  setTimeout(() => {
    document.body.classList.add('ready');
    state.ready = true;
    if (params.get('ui') === '0' && !state.mini) {
      document.body.classList.add('ui-hidden');
      if (state.modeKey !== 'orbit') {
        // 场景已在初始化时切换，无需再做任何事
      }
    }
    setTimeout(() => {
      bootEl.style.display = 'none';
    }, 900);
  }, wait);
}

function failBoot(message) {
  bootEl.classList.add('error');
  bootSubEl.textContent = message;
  bootStepEl.textContent = 'FAILED';
  bootPctEl.textContent = '!';
}

/* =========================================================================
 * 场景初始化
 * ========================================================================= */
setBoot(14, 'LOADING CORE');
applyModeUi(initialMode, true);

let scene = null;
try {
  scene = new AudioScene($('stage'), engine, { initialMode });
  scene.setBloomScale(settings.bloom);
  scene.setAutoOrbit(settings.autoOrbit);
} catch (err) {
  console.error('[sonic-orbit] WebGL init failed', err);
  failBoot('无法初始化 WebGL 渲染环境。请确认显卡驱动正常，或使用最新版 Edge / Chrome 浏览器。');
  throw err;
}

setBoot(48, 'BUILDING GRAVITY FIELD');

/* =========================================================================
 * 工具函数
 * ========================================================================= */
function trimName(name, max = 22) {
  if (!name) return '默认输出设备';
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

function findDevice(id) {
  return state.devices.find((d) => d.id === id) || null;
}

function currentDeviceLabel() {
  const live = state.status?.mode === 'live' ? findDevice(state.status.device_id) || null : null;
  if (live) return live.name;
  if (state.status?.mode === 'live' && state.status.device_name) return state.status.device_name;
  const selected = findDevice(state.selectedDeviceId) || findDevice(state.defaultDeviceId);
  return selected ? selected.name : '默认输出设备';
}

function persistSelected() {
  if (state.selectedDeviceId) writeStore('sonic-orbit-device', state.selectedDeviceId);
}

/* =========================================================================
 * 提示条
 * ========================================================================= */
let toastTimer = 0;
function toast(text, type = 'info', duration = 3400) {
  const el = $('toast');
  $('toastText').textContent = text;
  el.dataset.type = type;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), duration);
}

/* =========================================================================
 * 模式与主题
 * ========================================================================= */
function applyModeUi(key, instant = false) {
  const cfg = MODES[key];
  if (!cfg) return;
  const root = document.documentElement.style;
  root.setProperty('--acc-a', cfg.colors.a);
  root.setProperty('--acc-b', cfg.colors.b);
  root.setProperty('--acc-c', cfg.colors.c);
  root.setProperty('--acc-warm', cfg.colors.warm);

  document.querySelectorAll('.mode-btn, .mini-mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === key);
  });
  const sw = $('modeSwitch');
  sw.style.setProperty('--mode-index', String(Math.max(0, MODE_ORDER.indexOf(key))));

  const writeHero = () => {
    $('heroIndex').textContent = cfg.index;
    $('heroEyebrow').textContent = cfg.eyebrow;
    $('heroCn').textContent = cfg.cn;
    $('heroEn').textContent = cfg.en;
    $('heroTagline').textContent = cfg.tagline;
    $('heroDesc').textContent = cfg.desc;
  };

  const hero = $('hero');
  clearTimeout(state.heroTimer);
  if (instant) {
    writeHero();
    hero.classList.remove('switching');
  } else {
    hero.classList.add('switching');
    state.heroTimer = setTimeout(() => {
      writeHero();
      hero.classList.remove('switching');
    }, 190);
  }
}

function setMode(key, opts = {}) {
  if (!MODES[key]) return;
  if (key === state.modeKey && !opts.force) return;
  state.modeKey = key;
  scene.setMode(key);
  applyModeUi(key, !!opts.instant);
  writeStore('sonic-orbit-scene', key);
}

$('modeSwitch').addEventListener('click', (e) => {
  const btn = e.target.closest('.mode-btn');
  if (!btn) return;
  setMode(btn.dataset.mode);
});

/* =========================================================================
 * 状态与按钮渲染
 * ========================================================================= */
function renderStatus() {
  const pill = $('statusPill');
  const main = $('statusMain');
  const meta = $('statusMeta');
  const mode = state.status?.mode || 'idle';
  pill.classList.toggle('is-busy', state.busy);

  if (!state.wsOnline) {
    pill.dataset.state = state.everConnected ? 'error' : 'idle';
    main.textContent = state.busy ? state.busyLabel || '正在连接…' : state.everConnected ? '音频服务已断开' : '正在连接音频服务';
    meta.textContent = state.everConnected ? '自动重连中…' : '127.0.0.1:8765';
  } else if (state.busy) {
    pill.dataset.state = 'starting';
    main.textContent = state.busyLabel || '正在连接…';
    meta.textContent = 'WASAPI 共享回环';
  } else if (mode === 'live') {
    pill.dataset.state = 'live';
    main.textContent = '正在聆听系统音频';
    meta.textContent = `${trimName(state.status.device_name || currentDeviceLabel(), 20)} · 48 kHz`;
  } else if (mode === 'demo') {
    pill.dataset.state = 'demo';
    main.textContent = '演示信号 · 合成声源';
    const bpm = Math.round(engine.bpm || 122);
    meta.textContent = `${bpm} BPM · 48 kHz`;
  } else if (mode === 'error') {
    pill.dataset.state = 'error';
    main.textContent = '音频采集中断';
    meta.textContent = trimName(state.status.error || '设备不可用', 24);
  } else {
    pill.dataset.state = 'idle';
    main.textContent = '待机';
    meta.textContent = '点击恢复演示信号';
  }
  state.lastMetaText = meta.textContent;

  pill.title = mode === 'idle' || mode === 'error' ? '点击恢复内置演示信号' : mode === 'demo' ? '当前为内置演示信号' : '实时捕捉系统音频输出';

  // 捕捉按钮
  const capture = $('btnCapture');
  const activeLive = state.wsOnline && mode === 'live';
  capture.classList.toggle('is-live', activeLive);
  capture.classList.toggle('is-busy', state.busy);
  let label;
  let sub;
  if (state.busy) {
    label = state.busyLabel || '正在连接…';
    sub = 'WASAPI 共享回环 · 48 kHz';
  } else if (activeLive) {
    label = '正在捕捉 · 点击停止';
    sub = `${trimName(state.status.device_name || currentDeviceLabel(), 18)} · 48 kHz`;
  } else {
    label = '捕捉系统音频';
    sub = 'WASAPI 回环 · 48 kHz';
  }
  $('captureLabel').textContent = label;
  $('captureSub').textContent = sub;
  capture.setAttribute('aria-pressed', activeLive ? 'true' : 'false');
  capture.title = activeLive ? '停止捕捉系统音频（空格）' : '开始捕捉系统音频输出（空格）';

  // 小屏播放模式面板
  const miniUi = $('miniUi');
  if (miniUi) {
    let miniKey = 'idle';
    let miniLabel = '待机';
    if (!state.wsOnline) {
      miniKey = state.everConnected ? 'error' : 'idle';
      miniLabel = state.busy ? state.busyLabel || '正在连接…' : state.everConnected ? '音频服务已断开' : '正在连接声场…';
    } else if (state.busy) {
      miniKey = 'starting';
      miniLabel = state.busyLabel || '正在连接…';
    } else if (mode === 'live') {
      miniKey = 'live';
      miniLabel = '正在聆听系统音频';
    } else if (mode === 'demo') {
      miniKey = 'demo';
      miniLabel = '演示信号 · 合成声源';
    } else if (mode === 'error') {
      miniKey = 'error';
      miniLabel = '音频采集中断';
    } else {
      miniKey = 'idle';
      miniLabel = '待机 · 点击恢复演示';
    }
    miniUi.dataset.state = miniKey;
    $('miniState').textContent = miniLabel;
    const miniCap = $('btnMiniCapture');
    miniCap.classList.toggle('is-live', activeLive);
    miniCap.classList.toggle('is-busy', state.busy);
    miniCap.setAttribute('aria-pressed', activeLive ? 'true' : 'false');
    miniCap.title = activeLive ? '停止捕捉系统音频（空格）' : '开始捕捉系统音频输出（空格）';
  }

  updateDeviceButton();
}

function updateDeviceButton() {
  const mode = state.status?.mode || 'idle';
  const live = state.wsOnline && mode === 'live';
  const name = currentDeviceLabel();
  const devBtn = $('btnDevice');
  devBtn.classList.toggle('live', live);
  const labelEl = $('deviceLabel');
  labelEl.textContent = name;
  devBtn.title = live ? `正在捕捉：${name}` : `音频输出设备：${name}（点击切换）`;
}

function applyStatus(status) {
  if (!status) return;
  state.status = status;
  const mode = status.mode || 'idle';
  state.statusMode = mode;
  if (mode === 'live' && status.device_id) {
    if (state.selectedDeviceId !== status.device_id) {
      state.selectedDeviceId = status.device_id;
      persistSelected();
    }
  }
  const live = mode === 'live' && state.wsOnline;
  engine.setLive(live);
  renderStatus();
  renderDeviceList();
}

function setDevices(devices, defaultId) {
  state.devices = Array.isArray(devices) ? devices : [];
  state.defaultDeviceId = defaultId || state.devices.find((d) => d.is_default)?.id || state.devices[0]?.id || null;
  const liveId = state.status?.mode === 'live' ? state.status.device_id : null;
  const validSelected = state.selectedDeviceId && state.devices.some((d) => d.id === state.selectedDeviceId);
  if (liveId && state.devices.some((d) => d.id === liveId)) state.selectedDeviceId = liveId;
  else if (!validSelected) state.selectedDeviceId = state.defaultDeviceId;
  persistSelected();
  renderDeviceList();
  updateDeviceButton();
}

function renderDeviceList() {
  const list = $('deviceList');
  if (!list) return;
  list.textContent = '';
  const liveId = state.status?.mode === 'live' ? state.status.device_id : null;
  if (!state.devices.length) {
    const empty = document.createElement('div');
    empty.className = 'device-empty';
    empty.textContent = state.wsOnline ? '未找到可用的音频输出设备。请连接扬声器或耳机后点击「刷新」。' : '正在等待本地音频服务返回设备列表…';
    list.appendChild(empty);
    return;
  }
  for (const d of state.devices) {
    const selected = d.id === state.selectedDeviceId || d.id === liveId;
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `device-item${selected ? ' selected' : ''}`;
    item.dataset.id = d.id;

    const radio = document.createElement('span');
    radio.className = 'dev-radio';
    radio.setAttribute('aria-hidden', 'true');

    const info = document.createElement('span');
    info.className = 'dev-info';
    const title = document.createElement('span');
    title.className = 'dev-title';
    title.textContent = d.name;
    const tags = document.createElement('span');
    tags.className = 'dev-tags';
    if (d.is_default) {
      const badge = document.createElement('span');
      badge.className = 'dev-badge';
      badge.textContent = '系统默认';
      tags.appendChild(badge);
    }
    if (liveId && d.id === liveId) {
      const badge = document.createElement('span');
      badge.className = 'dev-badge live';
      badge.textContent = '正在捕捉';
      tags.appendChild(badge);
    }
    const code = document.createElement('span');
    code.textContent = `WASAPI · ${String(d.id).slice(0, 6).toUpperCase()}`;
    tags.appendChild(code);
    info.append(title, tags);
    item.append(radio, info);
    item.addEventListener('click', () => selectDevice(d.id));
    list.appendChild(item);
  }
}

function selectDevice(id) {
  if (!id) return;
  const changed = id !== state.selectedDeviceId;
  state.selectedDeviceId = id;
  persistSelected();
  renderDeviceList();
  updateDeviceButton();
  if (state.status?.mode === 'live' && state.wsOnline) {
    if (id === state.status.device_id) return;
    openPanel(false);
    startLive({ deviceId: id, busyLabel: '切换输出设备…' });
  } else if (changed) {
    const d = findDevice(id);
    if (d) toast(`已选择输出设备：${trimName(d.name, 28)}`, 'info', 2200);
  }
}

/* =========================================================================
 * 设备面板
 * ========================================================================= */
function openPanel(open) {
  const panel = $('devicePanel');
  const btn = $('btnDevice');
  const next = open === undefined ? !panel.classList.contains('open') : !!open;
  panel.classList.toggle('open', next);
  panel.setAttribute('aria-hidden', next ? 'false' : 'true');
  btn.setAttribute('aria-expanded', next ? 'true' : 'false');
  if (next) {
    renderDeviceList();
    refreshDevices({ silent: true });
  }
}

async function refreshDevices(opts = {}) {
  const btn = $('btnRefreshDevices');
  btn.classList.add('spinning');
  try {
    const r = await api('/api/devices');
    if (r.ok) setDevices(r.devices, r.default_id);
    else if (!opts.silent) toast(r.error || '无法枚举音频输出设备', 'error', 3600);
  } catch {
    if (!opts.silent) toast('无法连接本地音频服务，设备列表刷新失败', 'error', 3600);
  } finally {
    btn.classList.remove('spinning');
  }
}

$('btnDevice').addEventListener('click', () => openPanel());
$('btnSettings').addEventListener('click', () => openPanel());
$('btnClosePanel').addEventListener('click', () => openPanel(false));
$('btnRefreshDevices').addEventListener('click', () => refreshDevices({ silent: false }));

document.addEventListener('pointerdown', (e) => {
  const panel = $('devicePanel');
  if (!panel.classList.contains('open')) return;
  if (panel.contains(e.target) || $('btnDevice').contains(e.target) || $('btnSettings').contains(e.target)) return;
  openPanel(false);
});

/* =========================================================================
 * API 与采集控制
 * ========================================================================= */
async function api(path, body) {
  const init = { method: body === undefined ? 'GET' : 'POST' };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
    init.signal = AbortSignal.timeout(16000);
  }
  const res = await fetch(path, init);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function startDemo(opts = {}) {
  if (state.busy) return false;
  state.busy = true;
  state.busyLabel = opts.busyLabel || '载入演示信号…';
  renderStatus();
  let ok = false;
  try {
    const r = await api('/api/start', { mode: 'demo' });
    if (r.ok && r.status) {
      state.busy = false;
      state.intentionalIdle = false;
      applyStatus(r.status);
      ok = true;
    } else {
      state.busy = false;
      if (r.status) state.status = r.status;
      if (!opts.silent) toast(r.error || '演示信号启动失败', 'error', 3600);
    }
  } catch {
    state.busy = false;
    if (!opts.silent) toast('无法连接本地音频服务，请确认 sonic-orbit 正在运行。', 'error', 4200);
  }
  renderStatus();
  return ok;
}

async function startLive(opts = {}) {
  if (state.busy) return false;
  state.busy = true;
  state.busyLabel = opts.busyLabel || '正在接入音频输出…';
  renderStatus();
  let ok = false;
  try {
    const body = { mode: 'live' };
    const devId = opts.deviceId ?? state.selectedDeviceId;
    if (devId) body.device_id = devId;
    const r = await api('/api/start', body);
    if (r.ok && r.status) {
      if (r.status.device_id) {
        state.selectedDeviceId = r.status.device_id;
        persistSelected();
      }
      state.liveSince = performance.now();
      state.lowSince = 0;
      state.lastLowNotice = -1e9;
      state.busy = false;
      state.intentionalIdle = false;
      applyStatus(r.status);
      ok = true;
      if (!opts.silent) {
        toast(`已接入「${trimName(r.status.device_name || currentDeviceLabel(), 28)}」，正在捕捉实时音频。`, 'ok', 2800);
      }
    } else {
      const err = r.error || '无法启动系统音频回环采集';
      state.busy = false;
      if (opts.fallbackDemo === false) {
        const st = r.status || { mode: 'error', error: err };
        applyStatus(st.mode === 'idle' ? { ...st, mode: 'error', error: err } : st);
        toast(err, 'error', 4400);
      } else {
        toast(`${err}。已恢复内置演示信号。`, 'error', 4800);
        await startDemo({ silent: true, busyLabel: '恢复演示信号…' });
      }
    }
  } catch {
    state.busy = false;
    toast('无法连接本地音频服务，请确认 sonic-orbit 正在运行。', 'error', 4200);
  }
  state.busy = false;
  renderStatus();
  return ok;
}

async function stopLive(opts = {}) {
  if (state.busy) return;
  state.busy = true;
  state.busyLabel = '正在停止采集…';
  renderStatus();
  try {
    const r = await api('/api/stop', {});
    state.intentionalIdle = true;
    state.busy = false;
    if (r.status) applyStatus(r.status);
    if (!opts.silent) toast('已停止捕捉，声场回到静默待机。点击状态栏可恢复演示信号。', 'info', 3400);
  } catch {
    state.busy = false;
    toast('停止失败：无法连接本地音频服务。', 'error', 3600);
  }
  state.busy = false;
  renderStatus();
}

function toggleCapture() {
  if (state.busy) return;
  if (state.status?.mode === 'live' && state.wsOnline) stopLive();
  else startLive();
}

$('btnCapture').addEventListener('click', toggleCapture);

$('statusPill').addEventListener('click', () => {
  if (state.busy) return;
  if (state.status?.mode === 'idle' || state.status?.mode === 'error') {
    if (!state.wsOnline) {
      toast('音频服务尚未连接，正在尝试自动重连…', 'warn', 2600);
      return;
    }
    startDemo({ silent: true }).then((ok) => {
      if (ok) toast('已恢复内置演示信号。', 'info', 2000);
    });
  } else if (state.status?.mode === 'live') {
    toast('正在实时捕捉系统音频输出。', 'info', 1800);
  } else {
    toast('当前为内置演示信号，点击右下角「捕捉系统音频」聆听你的设备。', 'info', 2800);
  }
});

/* =========================================================================
 * 测试音
 * ========================================================================= */
function setToneBusy(busy) {
  state.toneBusy = busy;
  for (const el of [$('btnTone'), $('btnTonePanel')]) {
    el.disabled = busy;
    el.classList.toggle('is-busy', busy);
  }
}

async function playTestTone() {
  if (state.toneBusy) return;
  setToneBusy(true);
  try {
    if (state.status?.mode !== 'live' || !state.wsOnline) {
      const ok = await startLive({ silent: true, busyLabel: '接入回环，准备测试音…' });
      if (!ok) return;
    }
    const body = {};
    if (state.selectedDeviceId) body.device_id = state.selectedDeviceId;
    const r = await api('/api/test-tone', body);
    if (r.ok) {
      state.lowSince = 0;
      toast(
        `正在播放 ${r.duration_sec || 8} 秒合成测试音。若画面变化不明显，请调高系统音量，或在「声场设置」中提升视觉增益。`,
        'info',
        5600,
      );
    } else if ((r.error || '').includes('正在播放')) {
      toast(r.error || '测试音正在播放中', 'info', 2600);
    } else {
      toast(r.error || '测试音播放失败', 'error', 3600);
    }
  } catch {
    toast('无法播放测试音：本地音频服务未连接。', 'error', 3600);
  } finally {
    setToneBusy(false);
  }
}

$('btnTone').addEventListener('click', playTestTone);
$('btnTonePanel').addEventListener('click', playTestTone);

/* =========================================================================
 * 视觉设置
 * ========================================================================= */
function syncRange(input, value) {
  const min = Number(input.min);
  const max = Number(input.max);
  const pct = ((clamp(value, min, max) - min) / (max - min)) * 100;
  input.value = String(value);
  input.style.setProperty('--fill', `${pct.toFixed(1)}%`);
}

const rangeGain = $('rangeGain');
const rangeBloom = $('rangeBloom');
const chkOrbit = $('chkOrbit');

function applyGain(value) {
  engine.setGain(value);
  settings.gain = engine.gain;
  syncRange(rangeGain, settings.gain);
  $('valGain').textContent = `${settings.gain.toFixed(1)}×`;
}

function applyBloom(value, persist = true) {
  settings.bloom = clamp(Number(value) || 1, 0.4, 1.8);
  scene.setBloomScale(settings.bloom);
  syncRange(rangeBloom, settings.bloom);
  $('valBloom').textContent = `${settings.bloom.toFixed(2)}×`;
  if (persist) writeStore('sonic-orbit-bloom', settings.bloom);
}

function applyAutoOrbit(enabled, persist = true) {
  settings.autoOrbit = !!enabled;
  scene.setAutoOrbit(settings.autoOrbit);
  chkOrbit.checked = settings.autoOrbit;
  if (persist) writeStore('sonic-orbit-autoorbit', settings.autoOrbit ? 1 : 0);
}

rangeGain.addEventListener('input', () => applyGain(parseFloat(rangeGain.value)));
rangeBloom.addEventListener('input', () => applyBloom(parseFloat(rangeBloom.value)));
chkOrbit.addEventListener('change', () => applyAutoOrbit(chkOrbit.checked));

applyGain(settings.gain);
applyBloom(settings.bloom, false);
applyAutoOrbit(settings.autoOrbit, false);

/* =========================================================================
 * 全屏、隐藏界面与快捷键
 * ========================================================================= */
const ICON_EXPAND =
  '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4 7.5V4h3.5M16 7.5V4h-3.5M4 12.5V16h3.5M16 12.5V16h-3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_COLLAPSE =
  '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M8 4v4H4M12 4v4h4M8 16v-4H4M12 16v-4h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

async function toggleFullscreen() {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
    else await document.exitFullscreen();
  } catch {
    toast('当前环境不支持全屏显示。', 'warn', 2200);
  }
}

document.addEventListener('fullscreenchange', () => {
  const fs = !!document.fullscreenElement;
  const btn = $('btnFullscreen');
  btn.innerHTML = fs ? ICON_COLLAPSE : ICON_EXPAND;
  btn.title = fs ? '退出全屏 (F)' : '全屏 (F)';
  btn.setAttribute('aria-label', fs ? '退出全屏' : '全屏');
  setTimeout(() => scene.resize(), 90);
});

$('btnFullscreen').addEventListener('click', toggleFullscreen);

function toggleUi(force) {
  if (state.mini) return;
  const hidden = force === undefined ? !document.body.classList.contains('ui-hidden') : !!force;
  document.body.classList.toggle('ui-hidden', hidden);
  if (hidden) openPanel(false);
}

/* =========================================================================
 * 小屏播放模式（420 方窗 · 原生置顶 / 拖动 / 还原 / 关闭）
 * ========================================================================= */
function updateMiniNative() {
  const miniUi = $('miniUi');
  if (!miniUi) return;
  miniUi.classList.toggle('is-native', !!state.miniNative);
}

function setMini(enabled, opts = {}) {
  const next = !!enabled;
  if (state.mini === next && !opts.force) return state.miniChain;
  state.mini = next;
  document.body.classList.toggle('mini-mode', next);
  const miniUi = $('miniUi');
  miniUi.setAttribute('aria-hidden', next ? 'false' : 'true');
  $('btnMini').classList.toggle('active', next);
  $('btnMini').title = next ? '退出小屏播放模式 (M)' : '小屏播放模式 · 置顶 (M)';
  scene.setMini(next);

  const url = new URL(location.href);
  if (next) url.searchParams.set('mini', '1');
  else url.searchParams.delete('mini');
  history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  document.title = next ? '声域 SONIC ORBIT · 小屏播放' : '声域 SONIC ORBIT · 3D 音频空间可视化';

  if (next) {
    state.uiWasHidden = document.body.classList.contains('ui-hidden');
    document.body.classList.remove('ui-hidden');
    openPanel(false);
  } else {
    state.uiWasHidden = false;
    state.miniNative = false;
  }
  updateMiniNative();
  requestAnimationFrame(() => scene.resize());

  state.miniChain = state.miniChain
    .catch(() => {})
    .then(async () => {
      try {
        const r = await api('/api/window/mini', { enabled: next });
        if (state.mini !== next) return;
        state.miniNative = !!(r && r.ok && r.native);
        updateMiniNative();
        if (!opts.silent && r && !r.ok) {
          toast(r.error || '窗口置顶切换失败。', 'warn', 3000);
        }
      } catch {
        if (state.mini !== next) return;
        state.miniNative = false;
        updateMiniNative();
        if (!opts.silent) toast('未能切换桌面窗口置顶：音频服务未连接。', 'warn', 3000);
      }
    });
  return state.miniChain;
}

function toggleMini() {
  setMini(!state.mini);
}

async function closeMiniWindow() {
  try {
    const r = await api('/api/window/close', {});
    if (r && r.ok) return;
  } catch {
    /* 服务不可达时尝试浏览器关闭兜底 */
  }
  try {
    window.close();
  } catch {
    /* ignore */
  }
  setTimeout(() => {
    if (!state.mini) return;
    setMini(false, { silent: true });
    toast('已退出小屏播放模式。', 'info', 2400);
  }, 160);
}

$('btnMini').addEventListener('click', toggleMini);
$('btnMiniRestore').addEventListener('click', () => setMini(false));
$('btnMiniClose').addEventListener('click', closeMiniWindow);
$('btnMiniCapture').addEventListener('click', toggleCapture);

$('miniUi').addEventListener('click', (e) => {
  const btn = e.target.closest('.mini-mode-btn');
  if (!btn) return;
  setMode(btn.dataset.mode);
});

$('miniTop').addEventListener('pointerdown', (e) => {
  if (!state.mini || e.button !== 0) return;
  if (e.target.closest('button')) return;
  e.preventDefault();
  api('/api/window/drag', {}).catch(() => {});
});

window.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  if (e.code === 'Space') {
    const ae = document.activeElement;
    if (ae && ae.id === 'btnCapture') return; // 交给按钮原生点击
    e.preventDefault();
    if (ae && ae.tagName === 'BUTTON') ae.blur();
    toggleCapture();
    return;
  }
  if (e.key === '1') setMode('orbit');
  else if (e.key === '2') setMode('pulse');
  else if (e.key === '3') setMode('abyss');
  else if (e.key === 'm' || e.key === 'M') toggleMini();
  else if (e.key === 'h' || e.key === 'H') {
    if (!state.mini) toggleUi();
  } else if (e.key === 'f' || e.key === 'F') {
    if (!state.mini) toggleFullscreen();
  } else if (e.key === 'Escape') {
    if (state.mini) setMini(false);
    else if ($('devicePanel').classList.contains('open')) openPanel(false);
    else if (document.body.classList.contains('ui-hidden')) toggleUi(false);
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const idx = MODE_ORDER.indexOf(state.modeKey);
    const next = (idx + (e.key === 'ArrowRight' ? 1 : MODE_ORDER.length - 1)) % MODE_ORDER.length;
    setMode(MODE_ORDER[next]);
  }
});

/* =========================================================================
 * 频谱解析条（2D Canvas）
 * ========================================================================= */
const dockScale = $('dockScale');
for (const f of [34, 220, 1400, 4000, 16000]) {
  const span = document.createElement('span');
  span.textContent = f >= 1000 ? `${f / 1000} kHz` : `${f} Hz`;
  const pos = (Math.log(f / 34) / Math.log(16000 / 34)) * 100;
  span.style.left = `${pos}%`;
  dockScale.appendChild(span);
}

const dockCanvas = $('spectrumCanvas');
const dockCtx = dockCanvas.getContext('2d');
const dockPeaks = new Float32Array(96);
const dockSize = { w: 0, h: 0, dpr: 0 };
let dockGrad = null;
let dockGradKey = '';
let dockGradH = 0;

function drawDock(dt, now) {
  const cssW = dockCanvas.clientWidth;
  const cssH = dockCanvas.clientHeight;
  if (!cssW || !cssH) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (cssW !== dockSize.w || cssH !== dockSize.h || dpr !== dockSize.dpr) {
    dockSize.w = cssW;
    dockSize.h = cssH;
    dockSize.dpr = dpr;
    dockCanvas.width = Math.round(cssW * dpr);
    dockCanvas.height = Math.round(cssH * dpr);
    dockGradKey = '';
  }
  const ctx = dockCtx;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const cfg = MODES[state.modeKey];
  const colors = cfg.colors;
  const top = 3;
  const baseline = cssH - 11;
  const areaH = baseline - top - 2;

  // 参考线
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255,255,255,0.055)';
  for (let g = 1; g <= 3; g++) {
    const y = Math.round(baseline - (areaH * g) / 4) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(cssW, y);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.beginPath();
  ctx.moveTo(0, baseline + 1.5);
  ctx.lineTo(cssW, baseline + 1.5);
  ctx.stroke();

  if (!dockGrad || dockGradKey !== state.modeKey || dockGradH !== areaH) {
    dockGrad = ctx.createLinearGradient(0, baseline - areaH, 0, baseline);
    dockGrad.addColorStop(0, '#ffffff');
    dockGrad.addColorStop(0.2, colors.a);
    dockGrad.addColorStop(0.62, colors.b);
    dockGrad.addColorStop(1, colors.b);
    dockGradKey = state.modeKey;
    dockGradH = areaH;
  }

  const n = 96;
  const gap = 1.1;
  const barW = Math.max(1, (cssW - gap * (n - 1)) / n);
  const step = barW + gap;
  const reflMax = Math.max(0, cssH - baseline - 3);
  const decay = Math.min(1.2, dt * 60);

  ctx.fillStyle = dockGrad;
  for (let i = 0; i < n; i++) {
    const v = clamp(engine.bands[i], 0, 1.12);
    const h = 2 + Math.pow(v, 0.92) * areaH;
    const x = i * step;
    const y = baseline - h;
    ctx.globalAlpha = 0.94;
    ctx.fillRect(x, y, barW, h);

    // 倒影
    const rh = Math.min(reflMax, h * 0.24);
    if (rh > 0.6) {
      ctx.globalAlpha = 0.15;
      ctx.fillStyle = colors.a;
      ctx.fillRect(x, baseline + 3, barW, rh);
      ctx.fillStyle = dockGrad;
    }

    // 峰值帽
    dockPeaks[i] = Math.max(v, dockPeaks[i] - 0.018 * decay);
    if (dockPeaks[i] > 0.045) {
      const ph = 2 + Math.pow(dockPeaks[i], 0.92) * areaH;
      const py = Math.max(top - 1, baseline - ph - 2.2);
      ctx.globalAlpha = 0.82;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x, py, barW, 1.1);
      ctx.fillStyle = dockGrad;
    }
  }
  ctx.globalAlpha = 1;
}

/* =========================================================================
 * 小屏频谱（48 根左右对称竖条，低频居中）
 * ========================================================================= */
const miniCanvas = $('miniSpectrum');
const miniCtx = miniCanvas.getContext('2d');
const MINI_BARS = 48;
const miniSmooth = new Float32Array(MINI_BARS);
const miniPeaks = new Float32Array(MINI_BARS);
const miniSize = { w: 0, h: 0, dpr: 0 };
let miniGrad = null;
let miniGradKey = '';
let miniGradW = 0;

function miniRoundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

function drawMiniSpectrum(dt) {
  if (!state.mini) return;
  const cssW = miniCanvas.clientWidth;
  const cssH = miniCanvas.clientHeight;
  if (!cssW || !cssH) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (cssW !== miniSize.w || cssH !== miniSize.h || dpr !== miniSize.dpr) {
    miniSize.w = cssW;
    miniSize.h = cssH;
    miniSize.dpr = dpr;
    miniCanvas.width = Math.round(cssW * dpr);
    miniCanvas.height = Math.round(cssH * dpr);
    miniGradKey = '';
  }
  const ctx = miniCtx;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const colors = MODES[state.modeKey].colors;
  if (!miniGrad || miniGradKey !== state.modeKey || miniGradW !== cssW) {
    miniGrad = ctx.createLinearGradient(0, 0, cssW, 0);
    miniGrad.addColorStop(0, colors.a);
    miniGrad.addColorStop(0.42, colors.b);
    miniGrad.addColorStop(0.58, colors.b);
    miniGrad.addColorStop(1, colors.c);
    miniGradKey = state.modeKey;
    miniGradW = cssW;
  }

  const baseline = cssH - 4;
  const top = 5;
  const areaH = baseline - top - 3;
  const barW = 4;
  const gap = Math.max(1, (cssW - barW * MINI_BARS) / (MINI_BARS - 1));
  const step = barW + gap;
  const decay = Math.min(1.4, dt * 60);

  // 底部基准光带
  ctx.fillStyle = 'rgba(255,255,255,0.07)';
  ctx.fillRect(0, baseline + 1, cssW, 1);

  ctx.fillStyle = miniGrad;
  for (let i = 0; i < MINI_BARS; i++) {
    const dist = Math.abs(i - (MINI_BARS - 1) / 2) * 2;
    const bandPos = (dist / (MINI_BARS - 1)) * 95;
    const b0 = Math.floor(bandPos);
    const b1 = Math.min(95, b0 + 1);
    const f = bandPos - b0;
    const raw = (engine.bands[b0] || 0) * (1 - f) + (engine.bands[b1] || 0) * f;
    const sBlend = Math.min(1, dt * 19);
    miniSmooth[i] += (raw - miniSmooth[i]) * sBlend;
    const v = clamp(miniSmooth[i], 0, 1.12);
    const h = 2.4 + Math.pow(v, 0.9) * areaH;
    const x = i * step;
    const y = baseline - h;

    ctx.globalAlpha = 0.92;
    miniRoundRect(ctx, x, y, barW, h, barW / 2);
    ctx.fill();

    miniPeaks[i] = Math.max(v, miniPeaks[i] - 0.017 * decay);
    if (miniPeaks[i] > 0.05) {
      const ph = 2.4 + Math.pow(clamp(miniPeaks[i], 0, 1.12), 0.9) * areaH;
      const py = Math.max(0.5, baseline - ph - 3.2);
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = '#ffffff';
      miniRoundRect(ctx, x, py, barW, 1.5, 0.75);
      ctx.fill();
      ctx.fillStyle = miniGrad;
    }
  }
  ctx.globalAlpha = 1;
}

/* =========================================================================
 * HUD 指标与节拍指示
 * ========================================================================= */
function onBeat(strength) {
  const pips = $('beatPips').children;
  state.pipIndex = (state.pipIndex + 1) % pips.length;
  for (let i = 0; i < pips.length; i++) pips[i].classList.toggle('on', i === state.pipIndex);
  clearTimeout(state.pipTimer);
  state.pipTimer = setTimeout(() => {
    for (const p of pips) p.classList.remove('on');
    void strength;
  }, 175);
}

function updateHud(now, dt) {
  // 低音量提示（仅实时捕捉）
  if (state.status?.mode === 'live' && state.wsOnline) {
    const fresh = now - engine.lastFrameAt < 420;
    if (fresh && engine.rawLevel < 0.038) {
      if (!state.lowSince) state.lowSince = now;
      if (now - state.lowSince > 5000 && now - state.lastLowNotice > 45000) {
        state.lastLowNotice = now;
        toast('系统输出音量较低，已自动补偿画面响应；如仍偏弱，可调高系统音量或在「声场设置」中提升视觉增益。', 'warn', 6000);
      }
    } else {
      state.lowSince = 0;
    }
  } else {
    state.lowSince = 0;
  }

  if (now - state.lastHudAt < 80) return;
  state.lastHudAt = now;

  const fresh = now - engine.lastFrameAt < 1600;
  const mode = state.status?.mode || 'idle';

  // 响度
  const db = fresh && engine.rmsDb > -89.5 ? engine.rmsDb.toFixed(1) : '-∞';
  $('mDb').textContent = db;
  $('miniDb').textContent = db;
  $('mLevelBar').style.width = `${clamp(engine.level / 1.05, 0, 1) * 100}%`;

  // 节拍
  const bpm = fresh && engine.bpm > 0 ? Math.round(engine.bpm) : null;
  $('mBpm').textContent = bpm ? String(bpm) : '—';
  $('miniBpm').textContent = bpm ? String(bpm) : '—';
  if (state.wsOnline && mode === 'demo') {
    const meta = `${bpm || 122} BPM · 48 kHz`;
    if (meta !== state.lastMetaText) {
      state.lastMetaText = meta;
      $('statusMeta').textContent = meta;
    }
  }

  // 频谱重心
  if (fresh && engine.level > 0.008) {
    const hz = 34 * Math.pow(16000 / 34, clamp(engine.centroid, 0, 1));
    if (hz >= 1000) {
      $('mCentroid').textContent = hz >= 10000 ? (hz / 1000).toFixed(0) : (hz / 1000).toFixed(1);
      $('mCentroidUnit').textContent = 'kHz';
    } else {
      $('mCentroid').textContent = String(Math.round(hz));
      $('mCentroidUnit').textContent = 'Hz';
    }
    const c = engine.centroid;
    $('mCentroidHint').textContent = c < 0.26 ? '低频主导' : c < 0.52 ? '均衡' : c < 0.76 ? '明亮' : '高频主导';
  } else {
    $('mCentroid').textContent = '—';
    $('mCentroidUnit').textContent = 'Hz';
    $('mCentroidHint').textContent = '静默';
  }

  // 声像
  const bal = fresh ? clamp(engine.balance, -1, 1) : 0;
  const abs = Math.abs(bal);
  if (abs < 0.08) {
    $('mPan').textContent = 'C';
    $('mPanHint').textContent = '居中';
  } else {
    $('mPan').textContent = `${bal < 0 ? 'L' : 'R'}${Math.round(abs * 100)}`;
    $('mPanHint').textContent = bal < 0 ? '偏左' : '偏右';
  }
  $('mPanDot').style.left = `${clamp(50 + bal * 44, 6, 94)}%`;

  // 帧率
  $('dockFps').textContent = state.wsOnline ? `${Math.round(state.renderFps || 0)} FPS` : '-- FPS';
}

/* =========================================================================
 * WebSocket 遥测
 * ========================================================================= */
let ws = null;
let reconnectDelay = 550;

function connectWS() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  let socket;
  try {
    socket = new WebSocket(`${proto}://${location.host}/ws`);
  } catch {
    setTimeout(connectWS, reconnectDelay);
    reconnectDelay = Math.min(4000, reconnectDelay * 1.5);
    return;
  }
  ws = socket;
  socket.onopen = () => {
    if (ws !== socket) return;
    state.wsOnline = true;
    state.everConnected = true;
    reconnectDelay = 550;
    engine.connected = true;
    renderStatus();
  };
  socket.onmessage = (ev) => {
    if (ws !== socket) return;
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    handleMessage(msg);
  };
  socket.onerror = () => {
    /* onclose 会接手重连 */
  };
  socket.onclose = () => {
    if (ws !== socket) return;
    ws = null;
    state.wsOnline = false;
    engine.connected = false;
    engine.setLive(false);
    if (!state.busy) {
      state.status = { ...(state.status || {}), mode: 'idle' };
    }
    renderStatus();
    if (state.everConnected) {
      toast('与本地音频服务的连接已断开，正在自动重连…', 'warn', 3200);
    }
    setTimeout(connectWS, reconnectDelay);
    reconnectDelay = Math.min(4200, reconnectDelay * 1.55);
  };
}

function handleMessage(msg) {
  if (!msg || !msg.type) return;
  if (msg.type === 'hello') {
    setBoot(88, 'LINKING TELEMETRY');
    const devices = Array.isArray(msg.devices) ? msg.devices : [];
    setDevices(devices, devices.find((d) => d.is_default)?.id || devices[0]?.id || null);
    applyStatus(msg.status);
    const first = !state.initialHelloDone;
    state.initialHelloDone = true;
    if (msg.status?.mode === 'idle' && !state.intentionalIdle) {
      startDemo({ silent: true, busyLabel: first ? '载入演示信号…' : '恢复演示信号…' });
    }
    setTimeout(finishBoot, first ? 420 : 120);
  } else if (msg.type === 'frame') {
    engine.applyFrame(msg);
    if (!state.bootDone) {
      setBoot(100, 'SIGNAL LOCKED');
      finishBoot();
    }
  } else if (msg.type === 'status') {
    const prevMode = state.status?.mode;
    const wasBusy = state.busy;
    applyStatus(msg.status);
    if (msg.status?.mode === 'error' && prevMode !== 'error' && !wasBusy) {
      toast(`音频采集中断：${msg.status.error || '输出设备不可用'}`, 'error', 4600);
      if (prevMode === 'live') {
        setTimeout(() => {
          if (state.status?.mode === 'error' && !state.busy && state.wsOnline) {
            startDemo({ silent: true, busyLabel: '切换演示信号…' });
          }
        }, 1100);
      }
    }
  }
}

/* =========================================================================
 * 主循环
 * ========================================================================= */
let lastFrameAt = performance.now();
function loop(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameAt) / 1000));
  lastFrameAt = now;

  const beat = engine.update(dt);
  if (beat > 0) {
    scene.triggerBeat(beat);
    onBeat(beat);
  }
  scene.update(dt);

  drawDock(dt, now);
  drawMiniSpectrum(dt);
  updateHud(now, dt);

  state.renderFrames += 1;
  if (now - state.renderFpsAt >= 650) {
    state.renderFps = (state.renderFrames * 1000) / (now - state.renderFpsAt);
    state.renderFrames = 0;
    state.renderFpsAt = now;
  }

  requestAnimationFrame(loop);
}

setBoot(72, 'CALIBRATING OPTICS');
renderDeviceList();
if (params.get('mini') === '1') setMini(true, { force: true, silent: true });
renderStatus();

// 先渲染一帧以预热着色器，再接通 WebSocket
scene.update(0.016);
requestAnimationFrame(loop);
connectWS();

// 若后端未启动 / 握手缓慢，也保证界面在 2.6 秒内可见，后续连接会自动恢复
setTimeout(finishBoot, 2600);

window.__SONIC__ = {
  engine,
  scene,
  state,
  settings,
  actions: {
    setMode,
    startDemo,
    startLive,
    stopLive,
    toggleCapture,
    playTestTone,
    toggleUi,
    setMini,
    toggleMini,
    openPanel,
    refreshDevices,
    setGain: applyGain,
    setBloom: applyBloom,
  },
};

void TAU;