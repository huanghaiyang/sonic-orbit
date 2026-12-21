//! Windows WASAPI 系统音频回环采集与输出设备枚举。
//! 使用共享模式 + 自动采样率转换，把任意播放设备的混音统一为 48kHz / 双声道 / f32。

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use wasapi::*;

pub const SAMPLE_RATE: u32 = 48_000;
pub const CHANNELS: u16 = 2;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

#[derive(Clone, Debug)]
pub struct CaptureInfo {
    pub device_id: String,
    pub device_name: String,
}

fn fnv1a(s: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x1000_0000_01b3);
    }
    format!("{h:016x}")
}

fn device_key(dev: &Device) -> String {
    match dev.get_id() {
        Ok(id) if !id.is_empty() => fnv1a(&id),
        _ => {
            let name = dev.get_friendlyname().unwrap_or_default();
            fnv1a(&format!("name:{name}"))
        }
    }
}

/// 枚举所有处于活动状态的音频输出（渲染）端点，默认设备排在最前。
pub fn list_devices() -> Result<Vec<DeviceInfo>, String> {
    let _ = initialize_mta();
    let enumerator =
        DeviceEnumerator::new().map_err(|e| format!("无法访问 Windows 音频子系统：{e}"))?;
    let default_key = enumerator
        .get_default_device_for_role(&Direction::Render, &Role::Multimedia)
        .or_else(|_| enumerator.get_default_device(&Direction::Render))
        .ok()
        .map(|d| device_key(&d));

    let collection = enumerator
        .get_device_collection(&Direction::Render)
        .map_err(|e| format!("无法枚举音频输出设备：{e}"))?;
    let mut devices = Vec::new();
    for dev in &collection {
        let Ok(dev) = dev else { continue };
        let name = dev
            .get_friendlyname()
            .unwrap_or_else(|_| "未知音频设备".to_string());
        let id = device_key(&dev);
        let is_default = default_key.as_deref() == Some(id.as_str());
        devices.push(DeviceInfo {
            id,
            name,
            is_default,
        });
    }
    devices.sort_by(|a, b| {
        b.is_default
            .cmp(&a.is_default)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(devices)
}

pub fn select_device(enumerator: &DeviceEnumerator, wanted: Option<&str>) -> Result<Device, String> {
    if let Some(wanted_id) = wanted {
        let collection = enumerator
            .get_device_collection(&Direction::Render)
            .map_err(|e| format!("无法枚举音频输出设备：{e}"))?;
        for dev in &collection {
            let Ok(dev) = dev else { continue };
            if device_key(&dev) == wanted_id {
                return Ok(dev);
            }
        }
        return Err("未找到所选的音频输出设备，它可能已被拔出或禁用。".to_string());
    }
    enumerator
        .get_default_device_for_role(&Direction::Render, &Role::Multimedia)
        .or_else(|_| enumerator.get_default_device(&Direction::Render))
        .map_err(|_| "未找到可用的音频输出设备，请确认扬声器或耳机已连接。".to_string())
}

/// 在独立线程中启动 WASAPI 回环采集。
/// 初始化结果通过 `ready_tx` 返回；运行期错误通过 `on_error` 通知。
pub fn spawn_capture(
    wanted_id: Option<String>,
    samples_tx: SyncSender<Vec<f32>>,
    stop: Arc<AtomicBool>,
    ready_tx: SyncSender<Result<CaptureInfo, String>>,
    on_error: Box<dyn Fn(String) + Send>,
) -> thread::JoinHandle<()> {
    thread::Builder::new()
        .name("wasapi-loopback".into())
        .spawn(move || {
            let _ = initialize_mta();
            let setup = (|| -> Result<(Device, AudioClient, AudioCaptureClient, CaptureInfo), String> {
                let enumerator = DeviceEnumerator::new()
                    .map_err(|e| format!("无法访问 Windows 音频子系统：{e}"))?;
                let device = select_device(&enumerator, wanted_id.as_deref())?;
                let device_id = device_key(&device);
                let device_name = device
                    .get_friendlyname()
                    .unwrap_or_else(|_| "默认音频输出".to_string());
                let mut client = device
                    .get_iaudioclient()
                    .map_err(|e| format!("无法打开音频输出设备：{e}"))?;
                let format = WaveFormat::new(32, 32, &SampleType::Float, SAMPLE_RATE as usize, CHANNELS as usize, None);
                let mode = StreamMode::PollingShared {
                    autoconvert: true,
                    buffer_duration_hns: 200_000,
                };
                // 对 Render 端点使用 Capture 方向 = WASAPI 回环采集
                client
                    .initialize_client(&format, &Direction::Capture, &mode)
                    .map_err(|e| format!("该音频设备不支持回环采集：{e}"))?;
                let capture = client
                    .get_audiocaptureclient()
                    .map_err(|e| format!("无法创建音频采集客户端：{e}"))?;
                client
                    .start_stream()
                    .map_err(|e| format!("启动音频回环采集失败：{e}"))?;
                Ok((
                    device,
                    client,
                    capture,
                    CaptureInfo {
                        device_id,
                        device_name,
                    },
                ))
            })();

            let (device, client, capture, _info) = match setup {
                Ok(v) => {
                    let _ = ready_tx.send(Ok(v.3.clone()));
                    v
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                    return;
                }
            };
            let _keep_device = device;

            let block_align = CHANNELS as usize * 4;
            let max_frames = (SAMPLE_RATE / 2) as usize; // 500ms 安全上限
            let mut raw = vec![0u8; max_frames * block_align];
            let mut pending: Vec<f32> = Vec::with_capacity(16_384);
            let mut failure: Option<String> = None;

            'outer: while !stop.load(Ordering::Relaxed) {
                let mut got_any = false;
                loop {
                    if stop.load(Ordering::Relaxed) {
                        break 'outer;
                    }
                    let frames = match capture.get_next_packet_size() {
                        Ok(Some(n)) => n as usize,
                        Ok(None) => 0,
                        Err(e) => {
                            failure = Some(format!("读取回环音频失败：{e}"));
                            break 'outer;
                        }
                    };
                    if frames == 0 {
                        break;
                    }
                    let frames = frames.min(max_frames);
                    let nbytes = frames * block_align;
                    let (read, flags) = match capture.read_from_device(&mut raw[..nbytes]) {
                        Ok(v) => v,
                        Err(e) => {
                            failure = Some(format!("读取回环音频失败：{e}"));
                            break 'outer;
                        }
                    };
                    let read = read as usize;
                    if read == 0 {
                        break;
                    }
                    if flags.flags.silent {
                        pending.extend(std::iter::repeat_n(0.0f32, read * CHANNELS as usize));
                    } else {
                        for bytes in raw[..read * block_align].chunks_exact(4) {
                            pending.push(f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]));
                        }
                    }
                    got_any = true;
                }

                if pending.len() >= 960 * CHANNELS as usize {
                    let chunk = std::mem::take(&mut pending);
                    pending = Vec::with_capacity(16_384);
                    if samples_tx.send(chunk).is_err() {
                        break;
                    }
                }
                if !got_any {
                    thread::sleep(Duration::from_millis(4));
                }
            }

            let _ = client.stop_stream();
            if let Some(err) = failure {
                if !stop.load(Ordering::Relaxed) {
                    on_error(err);
                }
            }
        })
        .expect("spawn wasapi-loopback thread")
}