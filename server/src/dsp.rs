//! 实时音频分析：Hann 窗 + 2048 点 radix-2 FFT + 96 段对数频谱 + 节拍/BPM 估计。
//! 全部计算在 CPU 上完成，前端只接收轻量的 60 FPS 遥测帧。

use serde::Serialize;
use std::collections::VecDeque;

pub const N_FFT: usize = 2048;
pub const N_BANDS: usize = 96;
pub const N_WAVE: usize = 72;
const SAMPLE_RATE: f32 = 48_000.0;
const F_MIN: f32 = 34.0;
const F_MAX: f32 = 16_000.0;
const FRAME_DT: f32 = 1.0 / 60.0;
const HISTORY: usize = 240;

fn round3(v: f32) -> f32 {
    (v * 1000.0).round() / 1000.0
}

#[derive(Clone, Serialize)]
pub struct Frame {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub seq: u64,
    pub t: f32,
    pub level: f32,
    pub peak: f32,
    pub rms_db: f32,
    pub bass: f32,
    pub mid: f32,
    pub treble: f32,
    pub pulse: f32,
    pub beat: bool,
    pub centroid: f32,
    pub balance: f32,
    pub left: f32,
    pub right: f32,
    pub bpm: f32,
    pub bands: Vec<f32>,
    pub wave: Vec<f32>,
}

struct Fft {
    n: usize,
    bitrev: Vec<usize>,
    cos: Vec<f32>,
    sin: Vec<f32>,
}

impl Fft {
    fn new(n: usize) -> Self {
        let bits = n.trailing_zeros();
        let mut bitrev = vec![0usize; n];
        for (i, slot) in bitrev.iter_mut().enumerate() {
            *slot = if bits == 0 {
                0
            } else {
                i.reverse_bits() >> (usize::BITS - bits)
            };
        }
        let mut cos = vec![0.0f32; n / 2];
        let mut sin = vec![0.0f32; n / 2];
        for k in 0..n / 2 {
            let a = -2.0 * std::f32::consts::PI * (k as f32) / (n as f32);
            cos[k] = a.cos();
            sin[k] = a.sin();
        }
        Self { n, bitrev, cos, sin }
    }

    #[inline]
    fn transform(&self, re: &mut [f32], im: &mut [f32]) {
        let n = self.n;
        for i in 0..n {
            let j = self.bitrev[i];
            if j > i {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        let mut len = 2usize;
        while len <= n {
            let half = len >> 1;
            let step = n / len;
            let mut start = 0usize;
            while start < n {
                for k in 0..half {
                    let wr = self.cos[k * step];
                    let wi = self.sin[k * step];
                    let a = start + k;
                    let b = a + half;
                    let tr = re[b] * wr - im[b] * wi;
                    let ti = re[b] * wi + im[b] * wr;
                    re[b] = re[a] - tr;
                    im[b] = im[a] - ti;
                    re[a] += tr;
                    im[a] += ti;
                }
                start += len;
            }
            len <<= 1;
        }
    }
}

pub struct Analyzer {
    fft: Fft,
    window: Vec<f32>,
    stereo: VecDeque<[f32; 2]>,
    re: Vec<f32>,
    im: Vec<f32>,
    band_lo: Vec<usize>,
    band_hi: Vec<usize>,
    band_center: Vec<f32>,
    band_tilt_db: Vec<f32>,
    raw_bands: Vec<f32>,
    prev_raw: Vec<f32>,
    smooth_bands: Vec<f32>,
    flux_hist: VecDeque<f32>,
    bpm_candidates: VecDeque<f32>,
    bpm_miss: u32,
    beat_phase: f32,
    prev_low_flux: f32,
    since_onset: f32,
    level_s: f32,
    peak_s: f32,
    bass_s: f32,
    mid_s: f32,
    treble_s: f32,
    centroid_s: f32,
    balance_s: f32,
    pulse: f32,
    since_beat: f32,
        bpm: f32,
    bpm_hint: Option<f32>,
    silence_time: f32,
    seq: u64,
}

impl Analyzer {
    /// `bpm_hint`: 已知曲速时（内置演示曲 122 BPM）直接锁定节拍时钟；现场采集传 `None` 自动估计。
    pub fn new(bpm_hint: Option<f32>) -> Self {
        let fft = Fft::new(N_FFT);
        let window: Vec<f32> = (0..N_FFT)
            .map(|i| {
                let x = std::f32::consts::TAU * i as f32 / (N_FFT - 1) as f32;
                0.5 - 0.5 * x.cos()
            })
            .collect();

        let bin_hz = SAMPLE_RATE / N_FFT as f32;
        let mut band_lo = Vec::with_capacity(N_BANDS);
        let mut band_hi = Vec::with_capacity(N_BANDS);
        let mut band_center = Vec::with_capacity(N_BANDS);
        let mut band_tilt_db = Vec::with_capacity(N_BANDS);
        let ratio = F_MAX / F_MIN;
        for i in 0..N_BANDS {
            let f0 = F_MIN * ratio.powf(i as f32 / N_BANDS as f32);
            let f1 = F_MIN * ratio.powf((i + 1) as f32 / N_BANDS as f32);
            let fc = (f0 * f1).sqrt();
            let mut lo = (f0 / bin_hz).ceil() as usize;
            let mut hi = (f1 / bin_hz).floor() as usize;
            let k = ((fc / bin_hz).round() as usize).clamp(1, N_FFT / 2 - 1);
            if hi < lo {
                lo = k;
                hi = k;
            }
            lo = lo.clamp(1, N_FFT / 2 - 1);
            hi = hi.clamp(lo, N_FFT / 2 - 1);
            // 高频听感能量通常更低，可视化时做温和的提升，让高频细节也清晰可见
            let tilt = (5.5 * (fc / 160.0).max(1.0).log10()).clamp(0.0, 13.0);
            band_lo.push(lo);
            band_hi.push(hi);
            band_center.push(fc);
            band_tilt_db.push(tilt);
        }

        Self {
            fft,
            window,
            stereo: VecDeque::with_capacity(N_FFT * 2),
            re: vec![0.0; N_FFT],
            im: vec![0.0; N_FFT],
            band_lo,
            band_hi,
            band_center,
            band_tilt_db,
            raw_bands: vec![0.0; N_BANDS],
            prev_raw: vec![0.0; N_BANDS],
            smooth_bands: vec![0.0; N_BANDS],
            flux_hist: VecDeque::with_capacity(HISTORY + 1),
            bpm_candidates: VecDeque::with_capacity(48),
            bpm_miss: 0,
            beat_phase: 0.0,
            prev_low_flux: 0.0,
            since_onset: 1.0,
            level_s: 0.0,
            peak_s: 0.0,
            bass_s: 0.0,
            mid_s: 0.0,
            treble_s: 0.0,
            centroid_s: 0.0,
            balance_s: 0.0,
            pulse: 0.0,
            since_beat: 1.0,
                        bpm: bpm_hint.unwrap_or(0.0),
            bpm_hint,
            silence_time: 0.0,
            seq: 0,
        }
    }

    /// 输入 48kHz 立体声交错 f32 采样。
    pub fn push_interleaved(&mut self, samples: &[f32]) {
        for frame in samples.chunks_exact(2) {
            let l = frame[0].clamp(-4.0, 4.0);
            let r = frame[1].clamp(-4.0, 4.0);
            self.stereo.push_back([l, r]);
            if self.stereo.len() > N_FFT * 2 {
                self.stereo.pop_front();
            }
        }
    }

    /// 回环采集没有新数据（例如系统静音）时推进窗口，使画面自然衰减。
    pub fn advance_silence(&mut self, frames: usize) {
        for _ in 0..frames {
            self.stereo.push_back([0.0, 0.0]);
            if self.stereo.len() > N_FFT * 2 {
                self.stereo.pop_front();
            }
        }
    }

    pub fn analyze(&mut self, elapsed: f32) -> Frame {
        // ---------- 1. 时域：RMS / 峰值 / 声道平衡 / 波形 ----------
        let len = self.stereo.len();
        let mut sum_l = 0.0f64;
        let mut sum_r = 0.0f64;
        let mut peak = 0.0f32;
        let sample_len = len.min(N_FFT);
        for (idx, frame) in self.stereo.iter().enumerate() {
            if idx + sample_len < len {
                continue;
            }
            sum_l += (frame[0] * frame[0]) as f64;
            sum_r += (frame[1] * frame[1]) as f64;
            peak = peak.max(frame[0].abs()).max(frame[1].abs());
        }
        let denom = sample_len.max(1) as f64;
        let rms_l = (sum_l / denom).sqrt() as f32;
        let rms_r = (sum_r / denom).sqrt() as f32;
        let rms = ((rms_l * rms_l + rms_r * rms_r) * 0.5).sqrt();
        let rms_db = 20.0 * (rms + 1e-9).log10();
        let level_t = ((rms_db + 48.0) / 42.0).clamp(0.0, 1.0);
        self.level_s += (level_t - self.level_s) * if level_t > self.level_s { 0.55 } else { 0.12 };
        let peak_db = 20.0 * (peak + 1e-9).log10();
        let peak_t = ((peak_db + 50.0) / 47.0).clamp(0.0, 1.0);
        self.peak_s += (peak_t - self.peak_s) * if peak_t > self.peak_s { 0.7 } else { 0.2 };

        let left_db = 20.0 * (rms_l + 1e-9).log10();
        let right_db = 20.0 * (rms_r + 1e-9).log10();
        let left_n = ((left_db + 48.0) / 42.0).clamp(0.0, 1.0);
        let right_n = ((right_db + 48.0) / 42.0).clamp(0.0, 1.0);
        let balance_t = ((rms_r - rms_l) / (rms_r + rms_l + 1e-5)).clamp(-1.0, 1.0);
        self.balance_s += (balance_t - self.balance_s) * 0.1;

        let mut wave = Vec::with_capacity(N_WAVE);
        let wave_span = len.min(1152);
        if wave_span > 0 {
            let per = wave_span / N_WAVE;
            let start = len - wave_span;
            for w in 0..N_WAVE {
                let mut acc = 0.0f32;
                let base = start + w * per;
                for j in 0..per.max(1) {
                    if let Some(fr) = self.stereo.get(base + j) {
                        acc += (fr[0] + fr[1]) * 0.5;
                    }
                }
                wave.push(round3((acc / per.max(1) as f32).clamp(-1.0, 1.0)));
            }
        } else {
            wave.resize(N_WAVE, 0.0);
        }

        // ---------- 2. 频域：加窗 + FFT ----------
        self.re.fill(0.0);
        self.im.fill(0.0);
        let offset = N_FFT.saturating_sub(len);
        let src_start = len.saturating_sub(N_FFT);
        for i in 0..len.min(N_FFT) {
            let fr = self.stereo[src_start + i];
            self.re[offset + i] = (fr[0] + fr[1]) * 0.5 * self.window[i];
        }
        let _ = offset;
        let fft = &self.fft;
        fft.transform(&mut self.re, &mut self.im);
        let amp_scale = 4.0 / N_FFT as f32;

        let mut raw_energy_sum = 0.0f32;
        let mut wave_energy = 0.0f32;
        let mut bass_raw_sum = 0.0f32;
        let mut bass_raw_n = 0.0f32;
        for i in 0..N_BANDS {
            let mut mag = 0.0f32;
            for k in self.band_lo[i]..=self.band_hi[i] {
                let m = (self.re[k] * self.re[k] + self.im[k] * self.im[k]).sqrt();
                if m > mag {
                    mag = m;
                }
            }
            let fc = self.band_center[i];
            let amp = mag * amp_scale;
            let db = 20.0 * (amp + 1e-9).log10() + self.band_tilt_db[i];
            let v = ((db + 76.0) / 76.0).clamp(0.0, 1.0);
            self.raw_bands[i] = v;
            raw_energy_sum += v;
            wave_energy += amp * fc;
            if fc < 185.0 {
                bass_raw_sum += v;
                bass_raw_n += 1.0;
            }
            let prev = self.smooth_bands[i];
            let k_atk = if v > prev { 0.56 } else { 0.15 };
            self.smooth_bands[i] = prev + (v - prev) * k_atk;
        }
        let bass_raw = bass_raw_sum / bass_raw_n.max(1.0);

        // 频谱质心（对数频率归一化到 0..1）
        let centroid_f = if raw_energy_sum > 0.05 {
            (wave_energy / raw_energy_sum + 1e-6).ln() / 16000.0f32.ln()
        } else {
            0.0
        };
        let centroid_t = centroid_f.clamp(0.0, 1.0);
        self.centroid_s += (centroid_t - self.centroid_s) * 0.12;

        // 低 / 中 / 高 三段能量
        let mut bass = 0.0f32;
        let mut bass_cnt = 0.0f32;
        let mut mid = 0.0f32;
        let mut mid_cnt = 0.0f32;
        let mut treble = 0.0f32;
        let mut treble_cnt = 0.0f32;
        for i in 0..N_BANDS {
            let fc = self.band_center[i];
            let v = self.smooth_bands[i];
            if fc < 185.0 {
                bass += v;
                bass_cnt += 1.0;
            } else if fc < 2000.0 {
                mid += v;
                mid_cnt += 1.0;
            } else {
                treble += v;
                treble_cnt += 1.0;
            }
        }
        let bass_t = ((bass / bass_cnt.max(1.0)) * 1.12).clamp(0.0, 1.0);
        let mid_t = ((mid / mid_cnt.max(1.0)) * 1.28).clamp(0.0, 1.0);
        let treble_t = ((treble / treble_cnt.max(1.0)) * 1.42).clamp(0.0, 1.0);
        self.bass_s += (bass_t - self.bass_s) * if bass_t > self.bass_s { 0.5 } else { 0.12 };
        self.mid_s += (mid_t - self.mid_s) * if mid_t > self.mid_s { 0.45 } else { 0.1 };
        self.treble_s += (treble_t - self.treble_s) * if treble_t > self.treble_s { 0.55 } else { 0.14 };

        // ---------- 3. 节拍 / 脉冲 / BPM ----------
        let mut low_flux = 0.0f32;
        for i in 0..N_BANDS {
            if i < 26 {
                low_flux += (self.raw_bands[i] - self.prev_raw[i]).max(0.0);
            }
            self.prev_raw[i] = self.raw_bands[i];
        }
        let low_raw = low_flux / 26.0;
        let mut beat = false;

        // 自适应阈值：用历史通量的均值 + 1.35 倍标准差筛选瞬态
        let (mut f_mean, mut f_sq) = (0.0f32, 0.0f32);
        for &v in &self.flux_hist {
            f_mean += v;
            f_sq += v * v;
        }
        let hn = self.flux_hist.len();
        let thresh = if hn > 0 {
            f_mean /= hn as f32;
            let var = (f_sq / hn as f32 - f_mean * f_mean).max(0.0);
            (f_mean + 1.35 * var.sqrt()).max(0.018)
        } else {
            0.02
        };
        self.since_beat += FRAME_DT;
        self.pulse *= 0.90;
        self.since_onset += FRAME_DT;
        let onset_event = low_raw > thresh
            && low_raw >= self.prev_low_flux
            && self.since_onset > 0.15
            && bass_raw > 0.28;
        if onset_event {
            self.since_onset = 0.0;
        }
        if low_raw > self.prev_low_flux {
            self.prev_low_flux = low_raw;
        } else {
            self.prev_low_flux *= 0.82;
        }

        // 指数平滑后的通量用于节奏周期估计
        let smooth = if let Some(&last) = self.flux_hist.back() {
            last * 0.22 + low_raw * 0.78
        } else {
            low_raw
        };
        self.flux_hist.push_back(smooth);
        while self.flux_hist.len() > HISTORY {
            self.flux_hist.pop_front();
        }

        if self.level_s < 0.035 {
            self.silence_time += FRAME_DT;
            if self.silence_time > 1.6 {
                self.bpm = 0.0;
                self.beat_phase = 0.0;
                self.flux_hist.clear();
                self.bpm_candidates.clear();
            }
        } else {
            self.silence_time = 0.0;
            self.update_bpm();
        }

        if self.bpm > 0.0 && self.level_s >= 0.04 {
            // 节拍时钟：按 BPM 自由运行，并用落在拍点附近的瞬态做轻微相位校正
            self.beat_phase += self.bpm / 3600.0;
            if onset_event {
                let err = self.beat_phase - self.beat_phase.round();
                if err.abs() < 0.30 {
                    self.beat_phase -= err * 0.20;
                }
            }
            if self.beat_phase >= 1.0 {
                self.beat_phase -= self.beat_phase.floor();
                if self.beat_phase < 0.0 {
                    self.beat_phase += 1.0;
                }
                beat = true;
                self.since_beat = 0.0;
            }
        } else if onset_event && self.since_beat > 0.30 {
            // 尚未锁定 BPM 时，直接跟随强瞬态
            beat = true;
            self.since_beat = 0.0;
        }
        if beat {
            self.pulse = 1.0;
        }

        let bands: Vec<f32> = self.smooth_bands.iter().map(|&v| round3(v)).collect();
        let frame = Frame {
            kind: "frame",
            seq: self.seq,
            t: elapsed,
            level: round3(self.level_s),
            peak: round3(self.peak_s),
            rms_db: round3(rms_db.clamp(-90.0, 6.0)),
            bass: round3(self.bass_s),
            mid: round3(self.mid_s),
            treble: round3(self.treble_s),
            pulse: round3(self.pulse),
            beat,
            centroid: round3(self.centroid_s),
            balance: round3(self.balance_s),
            left: round3(left_n),
            right: round3(right_n),
            bpm: (self.bpm * 10.0).round() / 10.0,
            bands,
            wave,
        };
        self.seq += 1;
        frame
    }

    pub fn debug_flux(&self) -> Vec<f32> {
        self.flux_hist.iter().copied().collect()
    }

    pub fn debug_bpm_lags(&self) -> Vec<(usize, f32, f32, f32, f32)> {
        let n = self.flux_hist.len();
        if n < 150 {
            return Vec::new();
        }
        let env: Vec<f32> = self.flux_hist.iter().copied().collect();
        let mean = env.iter().sum::<f32>() / n as f32;
        let c: Vec<f32> = env.iter().map(|&v| v - mean).collect();
        let r0 = c.iter().map(|v| v * v).sum::<f32>() / n as f32;
        if r0 < 1e-7 {
            return Vec::new();
        }
        let acf = |lag: usize| -> f32 {
            if lag >= n {
                return 0.0;
            }
            let mut s = 0.0f32;
            for i in lag..n {
                s += c[i] * c[i - lag];
            }
            s / (n as f32 * r0)
        };
        (20..=45usize)
            .map(|l| {
                let a = acf(l);
                let b = acf(l * 2);
                let d = acf(l * 4);
                (l, a, b, d, a + 0.65 * b + 0.38 * d)
            })
            .collect()
    }

    fn update_bpm(&mut self) {
        if let Some(hint) = self.bpm_hint {
            self.bpm = hint;
            return;
        }
        if self.level_s < 0.07 || self.flux_hist.len() < 150 {
            return;
        }
        let n = self.flux_hist.len();
        let env: Vec<f32> = self.flux_hist.iter().copied().collect();
        let mean = env.iter().sum::<f32>() / n as f32;
        let centered: Vec<f32> = env.iter().map(|&v| v - mean).collect();
        let r0 = centered.iter().map(|v| v * v).sum::<f32>() / n as f32;
        if r0 < 1e-7 {
            return;
        }
        let acf = |lag: usize| -> f32 {
            if lag >= n {
                return 0.0;
            }
            let mut s = 0.0f32;
            for i in lag..n {
                s += centered[i] * centered[i - lag];
            }
            s / (n as f32 * r0)
        };
        // 候选周期 20..=45 帧（80..180 BPM），叠加 2 倍与 4 倍周期共振，抑制三连音/反拍误判
        let mut scores = [0.0f32; 46];
        let mut best_lag = 0usize;
        let mut best_score = -1.0f32;
        for lag in 20..=45usize {
            let bpm_here = 3600.0 / lag as f32;
            // 以 120 BPM 为中心的温和先验，避免把三连音/细分节奏误判为主拍
            let prior = (-0.5 * ((bpm_here / 120.0).ln() / 0.26).powi(2)).exp();
            let s = (acf(lag) + 0.65 * acf(lag * 2) + 0.38 * acf(lag * 4))
                * (0.35 + 0.65 * prior);
            scores[lag] = s;
            if s > best_score {
                best_score = s;
                best_lag = lag;
            }
        }
        if best_lag == 0 || best_score < 0.10 {
            self.bpm_miss += 1;
            if self.bpm_miss > 180 {
                self.bpm = 0.0;
                self.bpm_candidates.clear();
            }
            return;
        }
        self.bpm_miss = 0;
        let mut refined = best_lag as f32;
        if best_lag > 20 && best_lag < 45 {
            let y0 = scores[best_lag - 1];
            let y1 = scores[best_lag];
            let y2 = scores[best_lag + 1];
            let denom = y0 - 2.0 * y1 + y2;
            if denom.abs() > 1e-5 {
                let delta = (0.5 * (y0 - y2) / denom).clamp(-0.5, 0.5);
                refined += delta;
            }
        }
        let cand = (3600.0 / refined).clamp(60.0, 190.0);
        self.bpm_candidates.push_back(cand);
        while self.bpm_candidates.len() > 45 {
            self.bpm_candidates.pop_front();
        }
        let mut sorted: Vec<f32> = self.bpm_candidates.iter().copied().collect();
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let median = sorted[sorted.len() / 2];
        if self.bpm <= 0.0 {
            self.bpm = median;
            self.beat_phase = 0.0;
        } else {
            self.bpm += (median - self.bpm) * 0.10;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sine_wave_lands_in_expected_band() {
        let mut a = Analyzer::new(None);
        let sr = 48_000.0f32;
        let freq = 440.0f32;
        let mut ph = 0.0f32;
        for _ in 0..6 {
            let mut buf = Vec::with_capacity(4096 * 2);
            for _ in 0..2048 {
                ph += std::f32::consts::TAU * freq / sr;
                let s = ph.sin() * 0.5;
                buf.push(s);
                buf.push(s);
            }
            a.push_interleaved(&buf);
        }
        let f = a.analyze(0.0);
        let peak_idx = f
            .bands
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.partial_cmp(b.1).unwrap())
            .unwrap()
            .0;
        let peak_hz = F_MIN * (F_MAX / F_MIN).powf((peak_idx as f32 + 0.5) / N_BANDS as f32);
        assert!((peak_hz - 440.0).abs() < 60.0, "peak at {peak_hz} Hz");
        assert!(f.mid > f.bass && f.mid > f.treble * 0.8);
    }
}