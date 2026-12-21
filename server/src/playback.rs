//! 通过系统音频输出播放一段 8 秒的演示合成信号，用于验证回环采集链路。

use crate::audio::{select_device, CHANNELS, SAMPLE_RATE};
use crate::demo::DemoSynth;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};
use wasapi::*;

static PLAYING: AtomicBool = AtomicBool::new(false);

pub fn play_test_tone(device_id: Option<String>) -> Result<(), String> {
    if PLAYING.swap(true, Ordering::SeqCst) {
        return Err("测试音正在播放中，请稍候。".to_string());
    }
    let spawned = thread::Builder::new()
        .name("test-tone-player".into())
        .spawn(move || {
            if let Err(e) = run(device_id) {
                eprintln!("[sonic-orbit] test tone failed: {e}");
            }
            PLAYING.store(false, Ordering::SeqCst);
        });
    if spawned.is_err() {
        PLAYING.store(false, Ordering::SeqCst);
        return Err("无法启动测试音播放线程。".to_string());
    }
    Ok(())
}

fn run(device_id: Option<String>) -> Result<(), String> {
    let _ = initialize_mta();
    let enumerator = DeviceEnumerator::new().map_err(|e| format!("无法访问音频子系统：{e}"))?;
    let device = select_device(&enumerator, device_id.as_deref())?;
    let mut client = device
        .get_iaudioclient()
        .map_err(|e| format!("无法打开播放设备：{e}"))?;
    let format = WaveFormat::new(
        32,
        32,
        &SampleType::Float,
        SAMPLE_RATE as usize,
        CHANNELS as usize,
        None,
    );
    let (_default_period, min_period) = client
        .get_device_period()
        .map_err(|e| format!("无法读取设备周期：{e}"))?;
    let mode = StreamMode::PollingShared {
        autoconvert: true,
        buffer_duration_hns: 120_000,
    };
    client
        .initialize_client(&format, &Direction::Render, &mode)
        .map_err(|e| format!("初始化播放流失败：{e}"))?;
    let render = client
        .get_audiorenderclient()
        .map_err(|e| format!("无法创建播放客户端：{e}"))?;
    let _ = min_period;

    // 生成 8 秒演示曲 + 0.45 秒尾部静音
    let mut synth = DemoSynth::new(0x51C0_0A17);
    let mut block = Vec::with_capacity(480 * 2);
    let mut pcm: VecDeque<u8> = VecDeque::with_capacity(9 * SAMPLE_RATE as usize * 8);
    for _ in 0..800 {
        synth.fill_block(480, &mut block);
        let gain = 0.82f32;
        for s in &block {
            pcm.extend((s * gain).to_le_bytes());
        }
    }
    let tail_frames = (SAMPLE_RATE as f32 * 0.45) as usize;
    pcm.extend(std::iter::repeat_n(0u8, tail_frames * 8));

    let total_frames = pcm.len() / 8;
    client
        .start_stream()
        .map_err(|e| format!("启动播放流失败：{e}"))?;
    let began = Instant::now();
    let mut total_written = 0usize;
    while total_written < total_frames && began.elapsed() < Duration::from_secs(25) {
        let space = client
            .get_available_space_in_frames()
            .map_err(|e| format!("读取播放缓冲失败：{e}"))? as usize;
        if space > 0 {
            let frames = space.min(total_frames - total_written);
            let bytes = frames * 8;
            let mut chunk = vec![0u8; bytes];
            for dst in chunk.iter_mut() {
                *dst = pcm.pop_front().unwrap_or(0);
            }
            render
                .write_to_device(frames, &chunk, None)
                .map_err(|e| format!("写入播放缓冲失败：{e}"))?;
            total_written += frames;
        }
        thread::sleep(Duration::from_millis(4));
    }
    // 让设备缓冲里剩余的尾部静音播完，避免截断尾音
    thread::sleep(Duration::from_millis(180));
    let _ = client.stop_stream();
    eprintln!("[sonic-orbit] test tone finished: ~{} frames", total_written);
    Ok(())
}