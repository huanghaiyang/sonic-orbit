//! 内置演示合成器：一段 122 BPM、8 小节循环的氛围电子乐。
//! 它输出真实的 48kHz 立体声音频，与现场回环数据走完全相同的 FFT / 节拍分析管线，
//! 因此即使没有播放任何音乐，也能预览完整的视觉与交互。

const SR: f32 = 48_000.0;
const BPM: f32 = 122.0;
const BEAT: f32 = 60.0 / BPM;
const STEP: f32 = BEAT / 4.0;
const BAR: f32 = STEP * 16.0;
const LOOP: f32 = BAR * 8.0;
const DELAY_LEN: usize = 18_000; // 0.375s 乒乓延迟

const ROOTS: [f32; 4] = [55.0, 43.654, 65.406, 48.999]; // A1 F1 C2 G1
const CHORDS: [[f32; 4]; 4] = [
    [110.0, 164.814, 220.0, 261.626],  // Am
    [87.307, 130.813, 174.614, 220.0], // F
    [130.813, 196.0, 261.626, 329.628], // C
    [97.999, 146.832, 195.998, 246.942], // G
];
const PAD_TOP: [f32; 4] = [659.255, 523.251, 783.991, 587.33];
const SCALE: [f32; 11] = [
    220.0, 261.626, 293.665, 329.628, 392.0, 440.0, 523.251, 587.33, 659.255, 783.991, 880.0,
];
const ARP_PATTERNS: [[usize; 16]; 4] = [
    [0, 2, 4, 5, 4, 2, 1, 2, 0, 2, 4, 7, 5, 4, 2, 4],
    [0, 3, 4, 6, 5, 4, 3, 2, 0, 3, 4, 7, 8, 6, 4, 3],
    [1, 3, 5, 7, 6, 5, 3, 4, 1, 3, 5, 8, 7, 5, 4, 3],
    [0, 2, 4, 6, 4, 6, 7, 8, 0, 2, 4, 6, 8, 7, 6, 4],
];
const BASS_STEPS: [u8; 16] = [0, 1, 2, 0, 0, 1, 1, 2, 0, 1, 2, 0, 0, 1, 0, 2];

#[inline]
fn smoothstep(a: f32, b: f32, x: f32) -> f32 {
    let t = ((x - a) / (b - a)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

pub struct DemoSynth {
    n: u64,
    rng: u32,
    delay_l: Vec<f32>,
    delay_r: Vec<f32>,
    dpos: usize,
    lp_hat: f32,
    lp_clap: f32,
}

impl DemoSynth {
    pub fn new(seed: u32) -> Self {
        Self {
            n: 0,
            rng: if seed == 0 { 0x9E37_79B9 } else { seed },
            delay_l: vec![0.0; DELAY_LEN],
            delay_r: vec![0.0; DELAY_LEN],
            dpos: 0,
            lp_hat: 0.0,
            lp_clap: 0.0,
        }
    }

    #[inline]
    fn noise(&mut self) -> f32 {
        let mut x = self.rng;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.rng = x;
        (x as f32 / u32::MAX as f32) * 2.0 - 1.0
    }

    pub fn fill_block(&mut self, frames: usize, out: &mut Vec<f32>) {
        out.clear();
        out.reserve(frames * 2);
        for _ in 0..frames {
            let t = (self.n as f64 / SR as f64) as f32 % LOOP;
            self.n += 1;

            let step_pos = t / STEP;
            let step_idx = step_pos.floor() as u32;
            let sp = step_pos - step_idx as f32;
            let step_in_bar = (step_idx % 16) as usize;
            let bar_idx = ((step_idx / 16) % 8) as usize;
            let bar_phase = (step_in_bar as f32 + sp) / 16.0;
            let chord_idx = bar_idx % 4;
            let in_break = bar_idx >= 6;
            let in_rise = bar_idx == 4 || bar_idx == 5;
            let kick_on = !in_break;
            let dt = sp * STEP;

            let n_l = self.noise();
            let n_r = self.noise();

            // ---------- 侧链包络 ----------
            let beat_phase = ((step_in_bar % 4) as f32 + sp) / 4.0;
            let sidechain = if kick_on {
                (-(beat_phase * BEAT) * 8.5).exp()
            } else {
                0.0
            };
            let duck = 1.0 - 0.30 * sidechain;

            // ---------- 底鼓 Kick ----------
            let mut mono_center = 0.0f32;
            if kick_on && step_in_bar % 4 == 0 {
                let tk = sp * STEP;
                let env = (-tk * 11.5).exp();
                let phase = std::f32::consts::TAU
                    * (47.0 * tk + 118.0 * (1.0 - (-tk * 30.0).exp()) / 30.0);
                let body = phase.sin() * env;
                let click = n_l * (-tk * 420.0).exp() * 0.18;
                mono_center += (body * 0.92 + click) * 1.12;
            }

            // ---------- 贝斯 Bass ----------
            let mut bass = 0.0f32;
            if !in_break {
                let kind = BASS_STEPS[step_in_bar];
                let root = ROOTS[chord_idx];
                let f = match kind {
                    1 => root * 2.0,
                    2 => root,
                    3 => root * 3.0,
                    _ => root,
                };
                // 16 步里根音与高八度交替
                let f = if kind == 2 { root * 2.0 } else { f };
                let env = (1.0 - (-dt * 600.0).exp()) * (-dt * 6.2).exp();
                let p = std::f32::consts::TAU * f * dt;
                let w = p.sin() + 0.46 * (2.0 * p).sin() + 0.22 * (3.0 * p).sin() + 0.08 * (4.0 * p).sin();
                let amp = if in_rise { 0.25 } else { 0.31 };
                bass = (w * env * amp * 0.72).tanh() * 1.25;
            } else if step_in_bar % 8 == 0 {
                let root = ROOTS[chord_idx];
                let env = (1.0 - (-dt * 40.0).exp()) * (-dt * 1.8).exp();
                bass = (std::f32::consts::TAU * root * dt).sin() * env * 0.26;
            }
            bass *= duck;

            // ---------- 拍手 / 军鼓 ----------
            let mut clap_l = 0.0f32;
            let mut clap_r = 0.0f32;
            if !in_break && (step_in_bar == 4 || step_in_bar == 12) {
                let env = (1.0 - (-dt * 700.0).exp()) * (-dt * 20.0).exp();
                self.lp_clap += 0.34 * (n_l - self.lp_clap);
                let band = (n_l - self.lp_clap * 0.55) * env;
                let tone = (std::f32::consts::TAU * 188.0 * dt).sin() * (-dt * 38.0).exp() * 0.38;
                let body = tone * env;
                let a = (band * 0.80 + body) * 0.52;
                clap_l += a * 0.95;
                clap_r += a * 0.88 + (n_r * env * 0.06);
            }

            // ---------- 踩镲 Hats ----------
            let mut hat_l = 0.0f32;
            let mut hat_r = 0.0f32;
            if !in_break || step_in_bar % 2 == 0 {
                let open = step_in_bar % 4 == 2;
                let decay = if open { 24.0 } else { 82.0 };
                let env = (1.0 - (-dt * 1800.0).exp()) * (-dt * decay).exp();
                self.lp_hat += 0.10 * (n_l - self.lp_hat);
                let hi_l = n_l - self.lp_hat;
                let hi_r = n_r - self.lp_hat * 0.9;
                let vel = if open {
                    0.085
                } else if step_in_bar % 2 == 0 {
                    0.10
                } else {
                    0.055
                } * if in_rise { 1.15 } else { 1.0 };
                hat_l = hi_l * env * vel;
                hat_r = hi_r * env * vel * 0.92;
            }

            // ---------- 琶音 Pluck ----------
            let arp_idx = ARP_PATTERNS[bar_idx % 4][step_in_bar];
            let mut f_arp = SCALE[arp_idx];
            let mut arp_amp = 0.17;
            let play_arp = if in_break {
                step_in_bar % 2 == 0 && step_in_bar != 14
            } else {
                true
            };
            if in_break && step_in_bar % 4 == 0 {
                f_arp *= 2.0;
            }
            let accent = if step_in_bar % 4 == 0 {
                1.0
            } else if step_in_bar % 2 == 0 {
                0.78
            } else {
                0.58
            };
            if in_rise {
                arp_amp = 0.20;
            }
            if in_break {
                arp_amp = 0.145;
            }
            let mut arp_l = 0.0f32;
            let mut arp_r = 0.0f32;
            if play_arp {
                let p = std::f32::consts::TAU * f_arp * dt;
                let env = (1.0 - (-dt * 1100.0).exp())
                    * (-dt * if in_break { 7.5 } else { 14.0 }).exp();
                let w = (p.sin() + 0.32 * (2.0 * p + 0.3).sin() + 0.13 * (3.0 * p).sin()) * env * arp_amp * accent;
                let pan = (step_idx as f32 * 1.618).sin() * 0.72;
                let ang = (pan + 1.0) * std::f32::consts::FRAC_PI_4;
                arp_l = w * ang.cos() * duck;
                arp_r = w * ang.sin() * duck;
            }

            // ---------- 铺底 Pad ----------
            let chord = CHORDS[chord_idx];
            let pad_env = smoothstep(0.0, 0.16, bar_phase) * (1.0 - smoothstep(0.84, 1.0, bar_phase));
            let pad_amp = if in_break {
                0.105
            } else if in_rise {
                0.064
            } else {
                0.05
            } * pad_env
                * duck;
            let mut pad_l = 0.0f32;
            let mut pad_r = 0.0f32;
            for (j, &f) in chord.iter().enumerate() {
                let det = 0.0018 + j as f32 * 0.0004;
                let pl = std::f32::consts::TAU * f * (1.0 - det) * t;
                let pr = std::f32::consts::TAU * f * (1.0 + det) * t;
                let wl = pl.sin() + 0.25 * (2.0 * pl + 0.4).sin() + 0.10 * (3.0 * pl).sin();
                let wr = pr.sin() + 0.25 * (2.0 * pr + 0.4).sin() + 0.10 * (3.0 * pr).sin();
                let pan = (j as f32 / 3.0 - 0.5) * 1.1;
                let ang = (pan + 1.0) * std::f32::consts::FRAC_PI_4;
                pad_l += wl * ang.cos();
                pad_r += wr * ang.sin();
            }
            pad_l *= pad_amp * 0.42;
            pad_r *= pad_amp * 0.42;

            // 高空闪烁音
            let top_f = PAD_TOP[chord_idx];
            let top_env = pad_env * if in_break { 1.8 } else { 0.6 } * (0.55 + 0.45 * (t * 0.42 * std::f32::consts::TAU).sin());
            let top_amp = 0.022 * top_env;
            pad_l += (std::f32::consts::TAU * top_f * t).sin() * top_amp;
            pad_r += (std::f32::consts::TAU * top_f * 1.003 * t + 0.7).sin() * top_amp;

            // ---------- 段落上升音（第 8 小节） ----------
            let mut riser = 0.0f32;
            if bar_idx == 7 {
                let rp = bar_phase;
                let env = rp * rp;
                let f = 196.0 * 2.0f32.powf(rp * 2.0);
                let phase = std::f32::consts::TAU * 196.0 * (2.0f32.powf(2.0 * rp) - 1.0) / (2.0 * 2.0f32.ln());
                let tone = phase.sin() * 0.075 + (phase * 1.5).sin() * 0.03;
                let air = (n_l - self.lp_hat * 0.6) * 0.06 * env;
                riser = (tone * env + air) * (0.7 + 0.3 * (std::f32::consts::TAU * 4.0 * rp).sin());
                let _ = f;
            }

            // ---------- 混音与乒乓延迟 ----------
            let dry_l = mono_center * 0.7071 + bass + clap_l + hat_l + arp_l + pad_l + riser;
            let dry_r = mono_center * 0.7071 + bass + clap_r + hat_r + arp_r + pad_r + riser * 0.9;

            let wet_l = self.delay_l[self.dpos];
            let wet_r = self.delay_r[self.dpos];
            let fb = 0.42;
            self.delay_l[self.dpos] = (dry_r * 0.46 + wet_r * fb).clamp(-2.0, 2.0);
            self.delay_r[self.dpos] = (dry_l * 0.46 + wet_l * fb).clamp(-2.0, 2.0);
            self.dpos += 1;
            if self.dpos >= DELAY_LEN {
                self.dpos = 0;
            }

            let out_l = (dry_l + wet_l * 0.42) * 1.16;
            let out_r = (dry_r + wet_r * 0.42) * 1.16;
            out.push((out_l.tanh() * 0.84).clamp(-1.0, 1.0));
            out.push((out_r.tanh() * 0.84).clamp(-1.0, 1.0));
        }
    }
}