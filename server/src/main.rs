#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod audio;
mod demo;
mod dsp;
mod engine;
mod playback;
mod window;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::http::{header, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use engine::{AppState, Status, VERSION};
use futures_util::{SinkExt, StreamExt};
use rust_embed::RustEmbed;
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs::OpenOptions;
use std::io::Write as _;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::net::TcpListener;
use tokio::sync::broadcast;

#[derive(RustEmbed)]
#[folder = "../dist/"]
struct Assets;

fn log(msg: &str) {
    eprintln!("[sonic-orbit] {msg}");
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let path = dir.join("sonic-orbit.log");
            if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
                let _ = writeln!(file, "{msg}");
            }
        }
    }
}

struct ClientGuard(Arc<engine::Inner>);

impl ClientGuard {
    fn new(app: &AppState) -> Self {
        app.clients.fetch_add(1, Ordering::SeqCst);
        app.had_client.store(true, Ordering::SeqCst);
        Self(app.clone())
    }
}

impl Drop for ClientGuard {
    fn drop(&mut self) {
        self.0.clients.fetch_sub(1, Ordering::SeqCst);
    }
}

async fn api_health() -> Json<Value> {
    Json(json!({
        "ok": true,
        "version": VERSION,
        "os": std::env::consts::OS,
        "audio": "wasapi-loopback",
    }))
}

async fn api_status(State(app): State<AppState>) -> Json<Status> {
    Json(engine::status_snapshot(&app))
}

async fn api_devices() -> Json<Value> {
    let result = tokio::task::spawn_blocking(audio::list_devices).await;
    match result {
        Ok(Ok(devices)) => {
            let default_id = devices
                .iter()
                .find(|d| d.is_default)
                .map(|d| d.id.clone());
            Json(json!({ "ok": true, "devices": devices, "default_id": default_id }))
        }
        Ok(Err(e)) => Json(json!({ "ok": false, "devices": [], "error": e })),
        Err(e) => Json(json!({ "ok": false, "devices": [], "error": e.to_string() })),
    }
}

#[derive(Deserialize)]
struct StartRequest {
    mode: Option<String>,
    device_id: Option<String>,
}

async fn api_start(State(app): State<AppState>, Json(req): Json<StartRequest>) -> Json<Value> {
    let mode = req.mode.unwrap_or_else(|| "demo".to_string());
    let device_id = req.device_id;
    let app2 = app.clone();
    log(&format!("start requested: mode={mode} device={device_id:?}"));
    let result = tokio::task::spawn_blocking(move || engine::start(&app2, &mode, device_id)).await;
    match result {
        Ok(Ok(status)) => Json(json!({ "ok": true, "status": status })),
        Ok(Err((error, status))) => {
            log(&format!("start failed: {error}"));
            Json(json!({ "ok": false, "error": error, "status": status }))
        }
        Err(e) => Json(json!({
            "ok": false,
            "error": format!("启动任务异常：{e}"),
            "status": engine::status_snapshot(&app),
        })),
    }
}

#[derive(Deserialize, Default)]
struct ToneRequest {
    device_id: Option<String>,
}

async fn api_test_tone(Json(req): Json<ToneRequest>) -> Json<Value> {
    match playback::play_test_tone(req.device_id) {
        Ok(()) => Json(json!({ "ok": true, "duration_sec": 8 })),
        Err(e) => Json(json!({ "ok": false, "error": e })),
    }
}

async fn api_stop(State(app): State<AppState>) -> Json<Value> {
    let app2 = app.clone();
    let status = tokio::task::spawn_blocking(move || engine::stop_all(&app2))
        .await
        .unwrap_or_else(|_| engine::status_snapshot(&app));
    Json(json!({ "ok": true, "status": status }))
}

#[derive(Deserialize)]
struct MiniRequest {
    enabled: bool,
}

async fn api_window_mini(Json(req): Json<MiniRequest>) -> Json<Value> {
    let enabled = req.enabled;
    let result = tokio::task::spawn_blocking(move || {
        if enabled {
            window::enter_mini()
        } else {
            window::exit_mini()
        }
    })
    .await;
    match result {
        Ok(Ok(info)) => Json(json!({
            "ok": true,
            "enabled": enabled,
            "native": info.native,
            "width": info.width,
            "height": info.height,
        })),
        Ok(Err(error)) => Json(json!({
            "ok": false,
            "enabled": enabled,
            "native": false,
            "error": error,
        })),
        Err(e) => Json(json!({
            "ok": false,
            "enabled": enabled,
            "native": false,
            "error": format!("窗口任务异常：{e}"),
        })),
    }
}

async fn api_window_drag() -> Json<Value> {
    let native = tokio::task::spawn_blocking(window::start_drag)
        .await
        .unwrap_or(false);
    Json(json!({ "ok": native, "native": native }))
}

async fn api_window_close() -> Json<Value> {
    let native = tokio::task::spawn_blocking(window::close_window)
        .await
        .unwrap_or(false);
    Json(json!({ "ok": native, "native": native }))
}

async fn ws_handler(ws: WebSocketUpgrade, State(app): State<AppState>) -> impl IntoResponse {
    ws.on_upgrade(move |socket| ws_loop(socket, app))
}

fn hello_message(app: &AppState, devices: &[audio::DeviceInfo]) -> String {
    json!({
        "type": "hello",
        "status": engine::status_snapshot(app),
        "devices": devices,
        "version": VERSION,
    })
    .to_string()
}

async fn ws_loop(socket: WebSocket, app: AppState) {
    let _guard = ClientGuard::new(&app);
    let (mut sender, mut receiver) = socket.split();
    let mut rx = app.tx.subscribe();
    let devices = tokio::task::spawn_blocking(audio::list_devices)
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or_default();
    let hello = hello_message(&app, &devices);
    if sender.send(Message::Text(hello.into())).await.is_err() {
        return;
    }
    loop {
        tokio::select! {
            msg = rx.recv() => {
                match msg {
                    Ok(text) => {
                        if sender.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(Message::Ping(payload))) => {
                        let _ = sender.send(Message::Pong(payload)).await;
                    }
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
        }
    }
}

async fn static_handler(uri: Uri) -> Response {
    let raw = uri.path().trim_start_matches('/');
    let path = if raw.is_empty() { "index.html" } else { raw };
    if path.contains("..") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let (served_path, data) = match Assets::get(path) {
        Some(f) => (path.to_string(), f.data),
        None => {
            if !path.contains('.') {
                match Assets::get("index.html") {
                    Some(f) => ("index.html".to_string(), f.data),
                    None => return (StatusCode::NOT_FOUND, "frontend not built").into_response(),
                }
            } else {
                return StatusCode::NOT_FOUND.into_response();
            }
        }
    };
    let mime = mime_guess::from_path(&served_path).first_or_octet_stream();
    let cache = if served_path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    (
        [
            (header::CONTENT_TYPE, mime.as_ref().to_string()),
            (header::CACHE_CONTROL, cache.to_string()),
        ],
        data.into_owned(),
    )
        .into_response()
}

fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path, depth: u8) -> std::io::Result<()> {
    if depth > 6 || !src.exists() {
        return Ok(());
    }
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let target = dst.join(entry.file_name());
        if ty.is_dir() {
            if entry.file_name() == "tmp" || entry.file_name() == "cache" {
                continue;
            }
            copy_dir_recursive(&entry.path(), &target, depth + 1)?;
        } else {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

/// 以无边框应用窗口方式启动 Edge / Chrome；找不到 Chromium 系浏览器时回退到系统默认浏览器。
fn open_app_window(port: u16, fresh_profile: bool, mini: bool) {
    let url = if mini {
        format!("http://127.0.0.1:{port}/?mini=1")
    } else {
        format!("http://127.0.0.1:{port}/")
    };
    let window_size = if mini {
        "--window-size=460,480"
    } else {
        "--window-size=1600,1000"
    };
    let mut browsers: Vec<PathBuf> = Vec::new();
    if let Ok(pf) = std::env::var("ProgramFiles") {
        browsers.push(PathBuf::from(&pf).join("Google/Chrome/Application/chrome.exe"));
        browsers.push(PathBuf::from(&pf).join("Microsoft/Edge/Application/msedge.exe"));
    }
    if let Ok(pf86) = std::env::var("ProgramFiles(x86)") {
        browsers.push(PathBuf::from(&pf86).join("Microsoft/Edge/Application/msedge.exe"));
        browsers.push(PathBuf::from(&pf86).join("Google/Chrome/Application/chrome.exe"));
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        browsers.push(PathBuf::from(&local).join("Google/Chrome/Application/chrome.exe"));
    }

    let profile_root = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
        .join("app-profile");
    let legacy_profile = profile_root.join("Default");
    let can_reuse = legacy_profile.exists();

    if let Some(browser) = browsers.into_iter().find(|p| p.exists()) {
        if fresh_profile && can_reuse {
            // 上次以独立配置启动过，把配置提升为 app-profile 根目录复用（免去首次引导页）
            let tmp = profile_root.join(format!("_upgrade_{}", std::process::id()));
            if std::fs::rename(&profile_root, &tmp).is_ok() {
                let _ = copy_dir_recursive(&tmp.join("Default"), &profile_root, 0);
                let _ = std::fs::remove_dir_all(&tmp);
            }
        }
        let _ = std::fs::create_dir_all(profile_root.join("tmp"));
        let _ = std::fs::create_dir_all(profile_root.join("cache"));
        let mut cmd = Command::new(&browser);
        cmd.arg(format!("--app={url}"))
            .arg(format!("--user-data-dir={}", profile_root.display()))
            .arg(format!("--disk-cache-dir={}", profile_root.join("cache").display()))
            .arg(window_size)
            .arg("--no-first-run")
            .arg("--no-default-browser-check")
            .arg("--disable-features=Translate,msEdgeSidebarV2,msEdgeSplitScreen")
            // 避免 Edge 全新配置首次启动时弹出登录同步引导窗（会以模态窗禁用并遮挡小屏窗口）。
            .arg("--disable-sync")
            .arg("--disable-background-networking")
            .env("TEMP", profile_root.join("tmp"))
            .env("TMP", profile_root.join("tmp"));
        match cmd.spawn() {
            Ok(_) => {
                log(&format!("opened app window via {}", browser.display()));
                return;
            }
            Err(e) => log(&format!("browser launch failed: {e}")),
        }
    }
    #[cfg(windows)]
    {
        let _ = Command::new("cmd")
            .args(["/C", "start", "", &url])
            .spawn();
    }
}

async fn shutdown_signal(app: AppState) {
    let _ = tokio::signal::ctrl_c().await;
    let _ = tokio::task::spawn_blocking(move || engine::stop_all(&app)).await;
}

fn run_selftest() {
    use demo::DemoSynth;
    use dsp::Analyzer;
    let mut synth = DemoSynth::new(0x51C0_0A17);
    let mut analyzer = Analyzer::new(Some(122.0));
    let mut block = Vec::new();
    let blocks = (24.0 * 48_000.0 / 480.0) as usize;
    let (mut lvl_min, mut lvl_max, mut lvl_sum) = (f32::MAX, 0.0f32, 0.0f32);
    let (mut rms_min, mut rms_max) = (f32::MAX, f32::MIN);
    let (mut bass_max, mut mid_max, mut treb_max) = (0.0f32, 0.0f32, 0.0f32);
    let (mut beats, mut last_bpm, mut frames, mut acc) = (0u32, 0.0f32, 0u32, 0usize);
    let mut band_max = vec![0.0f32; dsp::N_BANDS];
    for _b in 0..blocks {
        synth.fill_block(480, &mut block);
        analyzer.push_interleaved(&block);
        acc += 480;
        // 模拟 60Hz 分析节拍：每 16.67ms 消费约 800 个采样
        while acc >= 800 {
            acc -= 800;
            let secs = frames as f32 / 60.0;
            let f = analyzer.analyze(secs);
            if secs > 2.0 {
                lvl_min = lvl_min.min(f.level);
                lvl_max = lvl_max.max(f.level);
                lvl_sum += f.level;
                rms_min = rms_min.min(f.rms_db);
                rms_max = rms_max.max(f.rms_db);
                bass_max = bass_max.max(f.bass);
                mid_max = mid_max.max(f.mid);
                treb_max = treb_max.max(f.treble);
                if f.beat {
                    beats += 1;
                }
                for (i, v) in f.bands.iter().enumerate() {
                    band_max[i] = band_max[i].max(*v);
                }
                if f.bpm > 0.0 {
                    last_bpm = f.bpm;
                }
                if frames > 0 && frames % 120 == 0 {
                    println!(
                        "    t={:.1}s bpm={:.1} level={:.2} beat={}",
                        secs, f.bpm, f.level, f.beat
                    );
                }
            }
            frames += 1;
        }
    }
    println!("SELFTEST 24s demodata:");
    let flux = analyzer.debug_flux();
    let mean_f: f32 = flux.iter().sum::<f32>() / flux.len().max(1) as f32;
    let mx = flux.iter().cloned().fold(0.0f32, f32::max);
    println!("  flux len={} mean={mean_f:.4} max={mx:.4}", flux.len());
    let mut peaks = Vec::new();
    for i in 2..flux.len().saturating_sub(1) {
        if flux[i] > flux[i - 1] && flux[i] >= flux[i + 1] && flux[i] > mean_f * 1.25 {
            peaks.push(format!("{}:{:.3}", i as i32 - flux.len() as i32, flux[i]));
        }
    }
    println!("  flux peaks: {}", peaks.join(" "));
    let mut lags = analyzer.debug_bpm_lags();
    lags.sort_by(|a, b| b.4.partial_cmp(&a.4).unwrap_or(std::cmp::Ordering::Equal));
    let top: Vec<String> = lags
        .iter()
        .take(8)
        .map(|(l, a, b, d, s)| {
            format!(
                "lag{l}({:.0}bpm) a={a:.2} 2x={b:.2} 4x={d:.2} s={s:.2}",
                3600.0 / *l as f32
            )
        })
        .collect();
    println!("  top lags: {}", top.join(" | "));
    println!(
        "  level min {lvl_min:.3} max {lvl_max:.3} avg {:.3}",
        lvl_sum / frames.max(1) as f32
    );
    println!("  rms_db {rms_min:.1}..{rms_max:.1}  bass_max {bass_max:.2} mid_max {mid_max:.2} treble_max {treb_max:.2}");
    println!("  beats {beats} bpm {last_bpm:.1}");
    let line: Vec<String> = band_max
        .chunks(12)
        .map(|c| {
            c.iter()
                .map(|v| format!("{:.2}", v))
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect();
    println!("  bands(12/行):\n    {}", line.join("\n    "));
}

fn print_help() {
    println!(
        "声域 SONIC ORBIT {VERSION}\n\n用法: sonic-orbit [选项]\n  --port <端口>     监听端口 (默认 8765)\n  --host <地址>     监听地址 (默认 127.0.0.1)\n  --mini            以小屏置顶播放模式启动应用窗口\n  --no-open         不自动打开应用窗口\n  --no-autoclose    关闭最后一个窗口后不自动退出\n  --probe           列出可用音频输出设备并退出\n  --selftest        离线运行内置演示信号分析测试\n  -h, --help        显示帮助"
    );
}

#[tokio::main]
async fn main() {
    window::init();
    let mut port: u16 = 8765;
    let mut host = "127.0.0.1".to_string();
    let mut open = true;
    let mut autoclose = true;
    let mut mini = false;
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--port" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    port = v.parse().unwrap_or(8765);
                }
            }
            "--host" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    host = v.clone();
                }
            }
            "--no-open" => open = false,
            "--no-autoclose" => autoclose = false,
            "--mini" => mini = true,
            "--probe" => {
                match audio::list_devices() {
                    Ok(devices) => {
                        println!("{}", serde_json::to_string_pretty(&devices).unwrap_or_default());
                    }
                    Err(e) => {
                        eprintln!("{e}");
                        std::process::exit(1);
                    }
                }
                return;
            }
            "--selftest" => {
                run_selftest();
                return;
            }
            "-h" | "--help" => {
                print_help();
                return;
            }
            other => eprintln!("忽略未知参数: {other}"),
        }
        i += 1;
    }

    let app = engine::new_state();
    let router = Router::new()
        .route("/api/health", get(api_health))
        .route("/api/status", get(api_status))
        .route("/api/devices", get(api_devices))
        .route("/api/start", post(api_start))
        .route("/api/stop", post(api_stop))
        .route("/api/test-tone", post(api_test_tone))
        .route("/api/window/mini", post(api_window_mini))
        .route("/api/window/drag", post(api_window_drag))
        .route("/api/window/close", post(api_window_close))
        .route("/ws", get(ws_handler))
        .fallback(static_handler)
        .with_state(app.clone());

    let addr: SocketAddr = match format!("{host}:{port}").parse() {
        Ok(a) => a,
        Err(e) => {
            log(&format!("invalid listen address: {e}"));
            return;
        }
    };
    let listener = match TcpListener::bind(addr).await {
        Ok(l) => l,
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
            log(&format!("port {port} already in use; assuming another instance is running"));
            if open {
                open_app_window(port, false, mini);
            }
            return;
        }
        Err(e) => {
            log(&format!("bind failed: {e}"));
            return;
        }
    };

    log(&format!("listening on http://{addr}"));
    if open {
        let port_copy = port;
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(250));
            open_app_window(port_copy, true, mini);
        });
    }

    if autoclose {
        let watch = app.clone();
        tokio::spawn(async move {
            let mut zero_since: Option<Instant> = None;
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                if watch.had_client.load(Ordering::SeqCst) && watch.clients.load(Ordering::SeqCst) == 0 {
                    let since = *zero_since.get_or_insert_with(Instant::now);
                    if since.elapsed() >= Duration::from_secs(12) {
                        log("all windows closed; shutting down");
                        let a = watch.clone();
                        let _ = tokio::task::spawn_blocking(move || engine::stop_all(&a)).await;
                        std::process::exit(0);
                    }
                } else {
                    zero_since = None;
                }
            }
        });
    }

    let shutdown_app = app.clone();
    if let Err(e) = axum::serve(listener, router)
        .with_graceful_shutdown(shutdown_signal(shutdown_app))
        .await
    {
        log(&format!("server error: {e}"));
    }
}