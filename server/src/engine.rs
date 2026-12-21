//! 采集会话管理：统一调度“WASAPI 回环 / 演示合成器 → 60Hz FFT 分析器 → WebSocket 广播”。

use crate::audio::{self, CHANNELS, SAMPLE_RATE};
use crate::demo::DemoSynth;
use crate::dsp::Analyzer;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex, RwLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tokio::sync::broadcast;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone, Debug, Serialize)]
pub struct Status {
    /// idle | demo | live | error
    pub mode: String,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    pub sample_rate: u32,
    pub channels: u16,
    pub error: Option<String>,
}

impl Status {
    fn idle(error: Option<String>) -> Self {
        Self {
            mode: "idle".into(),
            device_id: None,
            device_name: None,
            sample_rate: SAMPLE_RATE,
            channels: CHANNELS,
            error,
        }
    }
}

struct Session {
    stop: Arc<AtomicBool>,
    handles: Vec<JoinHandle<()>>,
}

pub struct Inner {
    pub tx: broadcast::Sender<String>,
    pub status: RwLock<Status>,
    session: Mutex<Option<Session>>,
    generation: AtomicU64,
    pub clients: AtomicUsize,
    pub had_client: AtomicBool,
}

pub type AppState = Arc<Inner>;
pub type StartResult = Result<Status, (String, Status)>;

pub fn new_state() -> AppState {
    let (tx, _) = broadcast::channel::<String>(512);
    Arc::new(Inner {
        tx,
        status: RwLock::new(Status::idle(None)),
        session: Mutex::new(None),
        generation: AtomicU64::new(0),
        clients: AtomicUsize::new(0),
        had_client: AtomicBool::new(false),
    })
}

pub fn status_snapshot(app: &AppState) -> Status {
    app.status.read().unwrap().clone()
}

fn broadcast_status(app: &AppState, status: &Status) {
    let msg = serde_json::json!({ "type": "status", "status": status });
    if let Ok(text) = serde_json::to_string(&msg) {
        let _ = app.tx.send(text);
    }
}

fn set_status(app: &AppState, status: Status) -> Status {
    *app.status.write().unwrap() = status.clone();
    broadcast_status(app, &status);
    status
}

fn stop_session(app: &AppState) {
    let old = app.session.lock().unwrap().take();
    if let Some(session) = old {
        session.stop.store(true, Ordering::SeqCst);
        for h in session.handles {
            let _ = h.join();
        }
    }
}

pub fn stop_all(app: &AppState) -> Status {
    stop_session(app);
    set_status(app, Status::idle(None))
}

pub fn start(app: &AppState, mode: &str, device_id: Option<String>) -> StartResult {
    stop_session(app);
    let generation = app.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let result = match mode {
        "demo" => start_demo(app),
        "live" => start_live(app, generation, device_id),
        other => Err((format!("不支持的采集模式：{other}"), Status::idle(None))),
    };
    match result {
        Ok(status) => {
            let status = set_status(app, status);
            Ok(status)
        }
        Err((msg, _)) => {
            let status = set_status(app, Status::idle(Some(msg.clone())));
            Err((msg, status))
        }
    }
}

fn spawn_analyzer(
    rx: Receiver<Vec<f32>>,
    stop: Arc<AtomicBool>,
    tx: broadcast::Sender<String>,
    bpm_hint: Option<f32>,
) -> JoinHandle<()> {
    thread::Builder::new()
        .name("fft-analyzer".into())
        .spawn(move || {
            let mut analyzer = Analyzer::new(bpm_hint);
            let start = Instant::now();
            let mut tick: u64 = 0;
            while !stop.load(Ordering::Relaxed) {
                let mut got_any = false;
                while let Ok(chunk) = rx.try_recv() {
                    analyzer.push_interleaved(&chunk);
                    got_any = true;
                }
                if !got_any {
                    // 没有新采样（系统静音 / 设备空闲）时推进静音窗口，让频谱自然回落
                    analyzer.advance_silence(800);
                }
                let frame = analyzer.analyze(start.elapsed().as_secs_f32());
                if let Ok(json) = serde_json::to_string(&frame) {
                    let _ = tx.send(json);
                }
                tick += 1;
                let target = start + Duration::from_nanos(tick * 16_666_667);
                let now = Instant::now();
                if target > now {
                    thread::sleep(target - now);
                }
            }
        })
        .expect("spawn fft-analyzer thread")
}

fn start_demo(app: &AppState) -> StartResult {
    let (sample_tx, sample_rx) = mpsc::sync_channel::<Vec<f32>>(32);
    let stop = Arc::new(AtomicBool::new(false));

    let analyzer_stop = stop.clone();
    let analyzer_tx = app.tx.clone();
    let analyzer = spawn_analyzer(sample_rx, analyzer_stop, analyzer_tx, Some(122.0));

    let producer_stop = stop.clone();
    let producer = thread::Builder::new()
        .name("demo-synth".into())
        .spawn(move || {
            let mut synth = DemoSynth::new(0x51C0_0A17);
            let mut block = Vec::with_capacity(480 * 2);
            let start = Instant::now();
            let mut produced_frames: u64 = 0;
            const BLOCK: usize = 480;
            while !producer_stop.load(Ordering::Relaxed) {
                synth.fill_block(BLOCK, &mut block);
                if sample_tx.send(block.clone()).is_err() {
                    break;
                }
                produced_frames += BLOCK as u64;
                let target = start + Duration::from_secs_f64(produced_frames as f64 / SAMPLE_RATE as f64);
                let now = Instant::now();
                if target > now {
                    thread::sleep(target - now);
                }
            }
        })
        .expect("spawn demo-synth thread");

    *app.session.lock().unwrap() = Some(Session {
        stop,
        handles: vec![analyzer, producer],
    });

    Ok(Status {
        mode: "demo".into(),
        device_id: None,
        device_name: Some("内置演示信号 · 122 BPM".into()),
        sample_rate: SAMPLE_RATE,
        channels: CHANNELS,
        error: None,
    })
}

fn start_live(app: &AppState, generation: u64, device_id: Option<String>) -> StartResult {
    let (sample_tx, sample_rx) = mpsc::sync_channel::<Vec<f32>>(32);
    let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<audio::CaptureInfo, String>>(1);
    let stop = Arc::new(AtomicBool::new(false));

    let app_cb = app.clone();
    let stop_cb = stop.clone();
    let producer = audio::spawn_capture(
        device_id.clone(),
        sample_tx,
        stop.clone(),
        ready_tx,
        Box::new(move |err| {
            if app_cb.generation.load(Ordering::SeqCst) != generation {
                return;
            }
            stop_cb.store(true, Ordering::SeqCst);
            if let Ok(mut st) = app_cb.status.write() {
                st.mode = "error".into();
                st.error = Some(err);
                let snapshot = st.clone();
                drop(st);
                broadcast_status(&app_cb, &snapshot);
            }
        }),
    );

    let info = match ready_rx.recv_timeout(Duration::from_secs(6)) {
        Ok(Ok(info)) => info,
        Ok(Err(e)) => {
            stop.store(true, Ordering::SeqCst);
            let _ = producer.join();
            return Err((e, Status::idle(None)));
        }
        Err(_) => {
            stop.store(true, Ordering::SeqCst);
            let _ = producer.join();
            return Err((
                "启动系统音频回环采集超时，请检查音频设备是否被独占。".into(),
                Status::idle(None),
            ));
        }
    };

    let analyzer = spawn_analyzer(sample_rx, stop.clone(), app.tx.clone(), None);
    *app.session.lock().unwrap() = Some(Session {
        stop,
        // 先 join 分析器（会丢弃 sample_rx，使生产者的 send 立刻返回），再 join 生产者
        handles: vec![analyzer, producer],
    });

    Ok(Status {
        mode: "live".into(),
        device_id: Some(info.device_id),
        device_name: Some(info.device_name),
        sample_rate: SAMPLE_RATE,
        channels: CHANNELS,
        error: None,
    })
}