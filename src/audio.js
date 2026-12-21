// 前端音频状态：接收 60Hz 遥测、做帧率无关的平滑衰减、触发节拍事件与视觉增益。
export const BAND_COUNT = 96;
export const WAVE_COUNT = 72;

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

export class AudioEngine {
  constructor() {
    this.bands = new Float32Array(BAND_COUNT);
    this.bandTargets = new Float32Array(BAND_COUNT);
    this.wave = new Float32Array(WAVE_COUNT);
    this.waveTarget = new Float32Array(WAVE_COUNT);

    this.level = 0;
    this.levelTarget = 0;
    this.peak = 0;
    this.peakTarget = 0;
    this.bass = 0;
    this.bassTarget = 0;
    this.mid = 0;
    this.midTarget = 0;
    this.treble = 0;
    this.trebleTarget = 0;
    this.centroid = 0.35;
    this.centroidTarget = 0.35;
    this.balance = 0;
    this.balanceTarget = 0;

    this.pulse = 0;
    this.pendingBeat = 0;
    this.bpm = 0;
    this.rmsDb = -90;
    this.rawLevel = 0;
    this.lastFrameAt = -1e9;
    this.lastFrame = null;
    this.frames = 0;
    this.fps = 0;
    this._fpsWindowStart = performance.now();
    this._fpsWindowFrames = 0;

    this.gain = 1;
    try {
      const saved = parseFloat(localStorage.getItem('sonic-orbit-gain') || '1');
      if (Number.isFinite(saved)) this.gain = clamp(saved, 0.5, 3);
    } catch {
      /* ignore */
    }
    this.connected = false;

    // 实时模式自动音量补偿（AGC）：系统输出音量偏低时，仅提升画面响应，不改动系统音量
    this.live = false;
    this.smoothRmsDb = -90;
    this.agcDb = 0;
    this.agcDbTarget = 0;
    this.agc = 1;
  }

  setLive(live) {
    this.live = !!live;
    if (!this.live) {
      this.smoothRmsDb = -90;
      this.agcDbTarget = 0;
    }
  }

  setGain(value) {
    this.gain = clamp(Number(value) || 1, 0.5, 3);
    try {
      localStorage.setItem('sonic-orbit-gain', String(this.gain));
    } catch {
      /* ignore */
    }
  }

  applyFrame(f) {
    if (!f || f.type !== 'frame') return;
    this.lastFrame = f;
    this.lastFrameAt = performance.now();
    this.frames += 1;
    this._fpsWindowFrames += 1;

    const g = this.gain;
    const gTotal = g * this.agc;
    const gRoot = Math.sqrt(gTotal);
    const gHigh = Math.pow(gTotal, 0.7);

    const bands = f.bands || [];
    for (let i = 0; i < BAND_COUNT; i++) {
      const v = (bands[i] ?? 0) * (gRoot + (gHigh - gRoot) * (i / BAND_COUNT));
      this.bandTargets[i] = clamp(v, 0, 1.3);
    }
    const wave = f.wave || [];
    for (let i = 0; i < WAVE_COUNT; i++) {
      this.waveTarget[i] = clamp((wave[i] ?? 0) * (0.85 + 0.25 * gRoot), -1.25, 1.25);
    }

    const rmsDb = Number.isFinite(f.rms_db) ? f.rms_db : -90;
    this.rawLevel = f.level || 0;
    this.rmsDb = rmsDb;
    if (this.live) {
      // 快起慢落地跟踪实时 RMS，用于自动补偿增益
      const kRms = rmsDb > this.smoothRmsDb ? 0.14 : 0.022;
      this.smoothRmsDb += (clamp(rmsDb, -90, 6) - this.smoothRmsDb) * kRms;
    }
    const liveRmsLevel = this.live ? clamp((rmsDb + this.agcDb + 54) / 42, 0, 1.05) : 0;
    this.levelTarget = clamp(Math.max((f.level || 0) * gRoot, liveRmsLevel * Math.sqrt(g)), 0, 1.25);
    this.peakTarget = clamp((f.peak || 0) * gRoot, 0, 1.2);
    this.bassTarget = clamp((f.bass || 0) * gRoot, 0, 1.25);
    this.midTarget = clamp((f.mid || 0) * Math.pow(gTotal, 0.65), 0, 1.25);
    this.trebleTarget = clamp((f.treble || 0) * gHigh, 0, 1.25);
    this.centroidTarget = clamp(f.centroid ?? 0, 0, 1);
    this.balanceTarget = clamp(f.balance ?? 0, -1, 1);
    this.bpm = Number.isFinite(f.bpm) ? f.bpm : 0;

    if (f.beat) {
      this.pendingBeat = Math.max(this.pendingBeat, 0.86 + 0.14 * clamp(f.bass || 0, 0, 1));
    }
  }

  update(dt) {
    const now = performance.now();
    const silent = now - this.lastFrameAt > 220;

    // 实时模式的自动增益：把较弱的系统输出补偿到适合可视化的电平（最多 +18 dB），接近底噪时自动收手
    if (this.live) {
      const gate = clamp((this.smoothRmsDb + 75) / 16);
      this.agcDbTarget = clamp(-18 - this.smoothRmsDb, 0, 20) * gate;
    } else {
      this.agcDbTarget = 0;
    }
    this.agcDb += (this.agcDbTarget - this.agcDb) * (1 - Math.exp(-dt * (this.agcDbTarget > this.agcDb ? 1.7 : 2.4)));
    this.agc = Math.pow(10, this.agcDb / 20);

    const damping = silent ? Math.exp(-dt * 2.4) : 1;
    const resetFactor = silent ? Math.exp(-dt * 1.8) : 1;

    // 每 0.5 秒统计一次实际帧率
    const win = now - this._fpsWindowStart;
    if (win > 600) {
      this.fps = (this._fpsWindowFrames * 1000) / win;
      this._fpsWindowFrames = 0;
      this._fpsWindowStart = now;
      if (silent && now - this.lastFrameAt > 5000) {
        this.bpm = 0;
        this.rmsDb = -90;
      }
    }

    if (silent) {
      for (let i = 0; i < BAND_COUNT; i++) this.bandTargets[i] *= damping;
      for (let i = 0; i < WAVE_COUNT; i++) this.waveTarget[i] *= resetFactor;
      this.levelTarget *= damping;
      this.peakTarget *= damping;
      this.bassTarget *= damping;
      this.midTarget *= damping;
      this.trebleTarget *= damping;
      this.centroidTarget += (0.35 - this.centroidTarget) * (1 - resetFactor);
      this.balanceTarget *= resetFactor;
    }

    const kBandUp = 1 - Math.exp(-dt * 26);
    const kBandDown = 1 - Math.exp(-dt * 8.5);
    for (let i = 0; i < BAND_COUNT; i++) {
      const t = this.bandTargets[i];
      const c = this.bands[i];
      this.bands[i] = c + (t - c) * (t > c ? kBandUp : kBandDown);
    }
    const kPulse = (target, current, rate) => current + (target - current) * (1 - Math.exp(-dt * rate));
    this.level = kPulse(this.levelTarget, this.level, this.levelTarget > this.level ? 24 : 6.5);
    this.peak = kPulse(this.peakTarget, this.peak, this.peakTarget > this.peak ? 36 : 8);
    this.bass = kPulse(this.bassTarget, this.bass, this.bassTarget > this.bass ? 26 : 7);
    this.mid = kPulse(this.midTarget, this.mid, this.midTarget > this.mid ? 22 : 7);
    this.treble = kPulse(this.trebleTarget, this.treble, this.trebleTarget > this.treble ? 26 : 8);
    this.centroid += (this.centroidTarget - this.centroid) * (1 - Math.exp(-dt * 5));
    this.balance += (this.balanceTarget - this.balance) * (1 - Math.exp(-dt * 4.5));
    const kWave = 1 - Math.exp(-dt * 30);
    for (let i = 0; i < WAVE_COUNT; i++) {
      this.wave[i] += (this.waveTarget[i] - this.wave[i]) * kWave;
    }

    // 节拍脉冲：触发后指数衰减
    this.pulse *= Math.exp(-dt * 5.2);
    let beatStrength = 0;
    if (this.pendingBeat > 0) {
      beatStrength = this.pendingBeat;
      this.pulse = Math.max(this.pulse, this.pendingBeat);
      this.pendingBeat = 0;
    }
    if (this.pulse < 0.001) this.pulse = 0;

    return beatStrength;
  }
}