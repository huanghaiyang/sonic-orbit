//! Windows 原生窗口集成：小屏置顶模式（无边框、始终置顶、贴靠工作区右下角）、窗口拖动与关闭。
//!
//! 应用本身没有原生窗口，展示由 Edge / Chrome 的 `--app` 窗口承担，因此这里通过
//! Win32 API 找到标题包含「声域 / SONIC ORBIT」的浏览器应用窗口，并在进入小屏模式时
//! 保存原始位置与样式，去掉标题栏并设为 `HWND_TOPMOST`；退出时完整还原。
//! 找不到窗口（例如浏览器开发预览、无头测试）时返回 `native = false`，前端仍可切换小屏布局。

#[derive(Debug, Clone, Copy, Default)]
pub struct WindowInfo {
    pub native: bool,
    pub width: u32,
    pub height: u32,
}

#[cfg(not(windows))]
pub fn init() {}

#[cfg(not(windows))]
pub fn enter_mini() -> Result<WindowInfo, String> {
    Ok(WindowInfo::default())
}

#[cfg(not(windows))]
pub fn exit_mini() -> Result<WindowInfo, String> {
    Ok(WindowInfo::default())
}

#[cfg(not(windows))]
pub fn start_drag() -> bool {
    false
}

#[cfg(not(windows))]
pub fn close_window() -> bool {
    false
}

#[cfg(windows)]
mod imp {
    use super::WindowInfo;

    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::thread;
    use std::time::Duration;

    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWM_WINDOW_CORNER_PREFERENCE, DWMWA_WINDOW_CORNER_PREFERENCE,
        DWMWCP_DEFAULT, DWMWCP_ROUND,
    };
    use windows::Win32::Graphics::Gdi::{
        ClientToScreen, CreateRoundRectRgn, DeleteObject, GetMonitorInfoW, MonitorFromWindow,
        SetWindowRgn, HGDIOBJ, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::HiDpi::{
        GetDpiForWindow, SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetClientRect, GetCursorPos, GetForegroundWindow,
        GetWindowLongPtrW, GetWindowPlacement, GetWindowRect, GetWindowTextW, IsIconic, IsWindow,
        IsWindowVisible, IsZoomed, PostMessageW, SetForegroundWindow, SetWindowLongPtrW,
        SetWindowPlacement, SetWindowPos, ShowWindow, GWL_STYLE, HWND_NOTOPMOST, HWND_TOPMOST,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_RESTORE,
        WM_CLOSE, WS_CAPTION, WS_MAXIMIZE, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU,
        WS_THICKFRAME,
    };

    /// 小屏窗口的逻辑尺寸（96 DPI 下的 CSS 像素，与前端 `.mini-ui` 布局一致）。
    const MINI_LOGICAL: f64 = 420.0;
    const MINI_MARGIN: f64 = 16.0;
    /// Chromium `--app` 窗口在去掉原生标题栏后仍会在客户区自绘约 30 DIP 的标题栏，
    /// 因此小屏窗口额外加高这么多，并用窗口区域把这段标题栏裁出可视范围。
    const MINI_TITLEBAR_LOGICAL: f64 = 30.0;
    const MINI_RADIUS_LOGICAL: f64 = 16.0;

    #[derive(Clone, Copy)]
    struct SavedWindow {
        style: isize,
        placement: windows::Win32::UI::WindowsAndMessaging::WINDOWPLACEMENT,
    }

    fn saved_map() -> &'static Mutex<HashMap<isize, SavedWindow>> {
        static MAP: OnceLock<Mutex<HashMap<isize, SavedWindow>>> = OnceLock::new();
        MAP.get_or_init(|| Mutex::new(HashMap::new()))
    }

    static DRAGGING: AtomicBool = AtomicBool::new(false);

    pub fn init() {
        // 让本进程按物理像素处理窗口坐标，避免高 DPI 下小屏窗口尺寸/位置被系统虚拟化。
        unsafe {
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        }
    }

    fn is_window(hwnd: HWND) -> bool {
        unsafe { IsWindow(Some(hwnd)).as_bool() }
    }

    fn class_name(hwnd: HWND) -> String {
        let mut buf = [0u16; 96];
        let n = unsafe { GetClassNameW(hwnd, &mut buf) };
        if n <= 0 {
            String::new()
        } else {
            String::from_utf16_lossy(&buf[..n as usize])
        }
    }

    fn window_title(hwnd: HWND) -> String {
        let mut buf = [0u16; 512];
        let n = unsafe { GetWindowTextW(hwnd, &mut buf) };
        if n <= 0 {
            String::new()
        } else {
            String::from_utf16_lossy(&buf[..n as usize])
        }
    }

    fn is_app_window(hwnd: HWND) -> bool {
        if hwnd.0.is_null() || !is_window(hwnd) {
            return false;
        }
        if !class_name(hwnd).starts_with("Chrome_WidgetWin") {
            return false;
        }
        let title = window_title(hwnd);
        title.contains("声域") || title.to_ascii_uppercase().contains("SONIC ORBIT")
    }

    fn is_usable_app_window(hwnd: HWND) -> bool {
        if !is_app_window(hwnd) || !unsafe { IsWindowVisible(hwnd).as_bool() } || unsafe { IsIconic(hwnd).as_bool() } {
            return false;
        }
        let mut rect = RECT::default();
        if unsafe { GetWindowRect(hwnd, &mut rect) }.is_err() {
            return false;
        }
        rect.right - rect.left >= 180 && rect.bottom - rect.top >= 180
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let list = unsafe { &mut *(lparam.0 as *mut Vec<HWND>) };
        if is_usable_app_window(hwnd) {
            list.push(hwnd);
        }
        BOOL(1)
    }

    /// 优先返回当前前台的应用窗口（用户刚点击窗口内按钮），否则枚举标题匹配的可见应用窗口。
    fn find_app_window() -> Option<HWND> {
        unsafe {
            let fg = GetForegroundWindow();
            if is_usable_app_window(fg) {
                return Some(fg);
            }
        }
        if let Ok(map) = saved_map().lock() {
            if let Some(&key) = map.keys().next() {
                let hwnd = HWND(key as *mut c_void);
                if is_usable_app_window(hwnd) {
                    return Some(hwnd);
                }
            }
        }
        let mut found: Vec<HWND> = Vec::new();
        let lparam = LPARAM(&mut found as *mut _ as isize);
        let _ = unsafe { EnumWindows(Some(enum_proc), lparam) };
        // 若同时存在普通窗口与小屏窗口（例如重复启动 --mini），优先选择处于小屏状态的窗口。
        let mini_like: Vec<HWND> = found
            .iter()
            .copied()
            .filter(|&h| window_title(h).contains("小屏播放"))
            .collect();
        let pool = if mini_like.is_empty() { found } else { mini_like };
        pool.into_iter().max_by_key(|&hwnd| {
            let mut rect = RECT::default();
            let _ = unsafe { GetWindowRect(hwnd, &mut rect) };
            (rect.right - rect.left).saturating_mul(rect.bottom - rect.top)
        })
    }

    fn dpi_scale(hwnd: HWND) -> f64 {
        let dpi = unsafe { GetDpiForWindow(hwnd) };
        if dpi == 0 {
            1.0
        } else {
            dpi as f64 / 96.0
        }
    }

    fn target_metrics(hwnd: HWND) -> (i32, i32) {
        let px = (MINI_LOGICAL * dpi_scale(hwnd)).round().max(200.0) as i32;
        (px, px)
    }

    /// 返回 (被裁剪的自绘标题栏高度, 圆角半径)，单位均为物理像素。
    fn clipped_frame(hwnd: HWND) -> (i32, i32) {
        let s = dpi_scale(hwnd);
        (
            (MINI_TITLEBAR_LOGICAL * s).round().max(0.0) as i32,
            (MINI_RADIUS_LOGICAL * s).round().max(0.0) as i32,
        )
    }

    #[derive(Clone, Copy, PartialEq, Eq, Default)]
    struct ClientInsets {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[derive(Clone, Copy, PartialEq, Eq, Default)]
    struct ViewportMetrics {
        insets: ClientInsets,
        client_w: i32,
        client_h: i32,
    }

    /// 读取窗口客户区相对窗口矩形的内缩量与客户区尺寸（物理像素）。
    /// Chromium 无边框 `--app` 窗口在 Win11 下左右/底部仍会保留约 7 DIP 的不可见缩放边，
    /// 若不按客户区反推尺寸，页面视口会小于窗口、在四周露出黑边（底框）。
    fn viewport_metrics(hwnd: HWND) -> ViewportMetrics {
        unsafe {
            let mut wr = RECT::default();
            let mut cr = RECT::default();
            let mut origin = POINT::default();
            if GetWindowRect(hwnd, &mut wr).is_err()
                || GetClientRect(hwnd, &mut cr).is_err()
                || !ClientToScreen(hwnd, &mut origin).as_bool()
            {
                return ViewportMetrics::default();
            }
            let win_w = (wr.right - wr.left).max(0);
            let win_h = (wr.bottom - wr.top).max(0);
            let left = origin.x - wr.left;
            let top = origin.y - wr.top;
            let client_w = (cr.right - cr.left).max(0);
            let client_h = (cr.bottom - cr.top).max(0);
            ViewportMetrics {
                insets: ClientInsets {
                    left,
                    top,
                    right: (win_w - left - client_w).max(0),
                    bottom: (win_h - top - client_h).max(0),
                },
                client_w,
                client_h,
            }
        }
    }

    /// 用圆角窗口区域仅保留网页视口区域（裁掉 Chromium 自绘标题栏与所有非客户区黑边）。
    fn apply_mini_region(hwnd: HWND, page_x: i32, page_y: i32, w: i32, h: i32, radius: i32) {
        let diameter = radius * 2;
        let region = unsafe {
            CreateRoundRectRgn(
                page_x,
                page_y,
                page_x + w + 1,
                page_y + h + 1,
                diameter.max(2),
                diameter.max(2),
            )
        };
        if region.is_invalid() {
            return;
        }
        let ok = unsafe { SetWindowRgn(hwnd, Some(region), true) };
        if ok == 0 {
            // 设置失败时区域所有权仍在调用方，需要手动释放。
            unsafe {
                let _ = DeleteObject(HGDIOBJ(region.0));
            }
        }
    }

    /// 将窗口排布为：网页可视区恰好 w×w 物理像素、贴靠工作区右下角并裁出圆角。
    /// 窗口本身会被放大到「客户区 = 页面视口 + 自绘标题栏 + 不可见边框」，再整体平移，
    /// 使网页视口对齐目标位置，避免任何黑边进入可见区域。
    fn layout_mini(hwnd: HWND, after: HWND, err_label: &str) -> Result<WindowInfo, String> {
        let (w, _) = target_metrics(hwnd);
        let (titlebar, radius) = clipped_frame(hwnd);
        let page_h = w;
        let (page_screen_x, page_screen_y) = mini_position(hwnd, w, page_h);

        let initial = viewport_metrics(hwnd);
        let mut win_w = w + initial.insets.left + initial.insets.right;
        let mut win_h = titlebar + page_h + initial.insets.top + initial.insets.bottom;
        let mut page_x = initial.insets.left;
        let mut page_y = initial.insets.top + titlebar;

        for _ in 0..4 {
            unsafe {
                SetWindowPos(
                    hwnd,
                    Some(after),
                    page_screen_x - page_x,
                    page_screen_y - page_y,
                    win_w,
                    win_h,
                    SWP_FRAMECHANGED | SWP_SHOWWINDOW,
                )
                .map_err(|e| format!("{err_label}：{e}"))?;
            }
            let next = viewport_metrics(hwnd);
            let next_win_w = w + next.insets.left + next.insets.right;
            let next_win_h = titlebar + page_h + next.insets.top + next.insets.bottom;
            let next_page_x = next.insets.left;
            let next_page_y = next.insets.top + titlebar;
            let converged = next.client_w == w
                && next.client_h == titlebar + page_h
                && next_page_x == page_x
                && next_page_y == page_y
                && next_win_w == win_w
                && next_win_h == win_h;
            page_x = next_page_x;
            page_y = next_page_y;
            win_w = next_win_w;
            win_h = next_win_h;
            if converged {
                break;
            }
        }
        // 用最终内缩量再落定一次位置/尺寸，确保网页视口左上角精确落在目标点。
        unsafe {
            SetWindowPos(
                hwnd,
                Some(after),
                page_screen_x - page_x,
                page_screen_y - page_y,
                win_w,
                win_h,
                SWP_SHOWWINDOW | SWP_NOACTIVATE,
            )
            .map_err(|e| format!("{err_label}：{e}"))?;
        }
        let final_metrics = viewport_metrics(hwnd);
        apply_mini_region(
            hwnd,
            final_metrics.insets.left,
            final_metrics.insets.top + titlebar,
            w,
            page_h,
            radius,
        );
        set_corner_pref(hwnd, DWMWCP_ROUND);
        Ok(WindowInfo {
            native: true,
            width: w as u32,
            height: page_h as u32,
        })
    }

    fn mini_position(hwnd: HWND, w: i32, h: i32) -> (i32, i32) {
        unsafe {
            let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                rcMonitor: RECT::default(),
                rcWork: RECT::default(),
                dwFlags: 0,
            };
            if GetMonitorInfoW(monitor, &mut info).as_bool() {
                let margin = (MINI_MARGIN * dpi_scale(hwnd)).round() as i32;
                (info.rcWork.right - w - margin, info.rcWork.bottom - h - margin)
            } else {
                (80, 80)
            }
        }
    }

    fn set_corner_pref(hwnd: HWND, pref: DWM_WINDOW_CORNER_PREFERENCE) {
        let _ = unsafe {
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &pref as *const _ as *const c_void,
                size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
            )
        };
    }

    pub fn enter_mini() -> Result<WindowInfo, String> {
        let Some(hwnd) = find_app_window() else {
            return Ok(WindowInfo::default());
        };
        let key = hwnd.0 as isize;

        // 已经是小屏窗口（例如页面刷新后重复调用）：只重新对齐位置、尺寸与置顶状态。
        let already = saved_map()
            .lock()
            .ok()
            .map(|m| m.contains_key(&key))
            .unwrap_or(false);
        if already {
            return layout_mini(hwnd, HWND_TOPMOST, "置顶小屏窗口失败");
        }

        let (was_zoomed, was_iconic, placement, style) = unsafe {
            let zoomed = IsZoomed(hwnd).as_bool();
            let iconic = IsIconic(hwnd).as_bool();
            let mut placement = windows::Win32::UI::WindowsAndMessaging::WINDOWPLACEMENT {
                length: size_of::<windows::Win32::UI::WindowsAndMessaging::WINDOWPLACEMENT>() as u32,
                ..Default::default()
            };
            GetWindowPlacement(hwnd, &mut placement).map_err(|e| format!("读取窗口位置失败：{e}"))?;
            // 最小化状态下进入小屏后应恢复为正常窗口，而不是还原成最小化。
            if placement.showCmd == 7 {
                placement.showCmd = 1;
            }
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
            (zoomed, iconic, placement, style)
        };

        if was_zoomed || was_iconic {
            unsafe {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            }
        }

        let style_u = style as u32;
        let mini_style = (style_u
            & !(WS_CAPTION.0
                | WS_THICKFRAME.0
                | WS_SYSMENU.0
                | WS_MINIMIZEBOX.0
                | WS_MAXIMIZEBOX.0
                | WS_MAXIMIZE.0))
            | WS_POPUP.0;

        unsafe {
            SetWindowLongPtrW(hwnd, GWL_STYLE, mini_style as isize);
            // 先让新样式生效并重新计算客户区，再按实际内缩量排布页面视口。
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_NOACTIVATE,
            );
        }
        let info = layout_mini(hwnd, HWND_TOPMOST, "进入小屏置顶模式失败")?;
        unsafe {
            let _ = SetForegroundWindow(hwnd);
        }

        if let Ok(mut map) = saved_map().lock() {
            map.insert(key, SavedWindow { style, placement });
        }
        Ok(info)
    }

    pub fn exit_mini() -> Result<WindowInfo, String> {
        let entry = {
            let mut map = saved_map().lock().map_err(|_| "窗口状态锁异常".to_string())?;
            let mut chosen: Option<(isize, SavedWindow)> = None;
            for (&key, &saved) in map.iter() {
                if is_window(HWND(key as *mut c_void)) {
                    chosen = Some((key, saved));
                    break;
                }
            }
            if let Some((key, saved)) = chosen {
                map.remove(&key);
                Some((key, saved))
            } else {
                map.clear();
                None
            }
        };
        let Some((key, saved)) = entry else {
            return Ok(WindowInfo::default());
        };
        let hwnd = HWND(key as *mut c_void);
        let mut placement = saved.placement;
        placement.length =
            size_of::<windows::Win32::UI::WindowsAndMessaging::WINDOWPLACEMENT>() as u32;
        unsafe {
            // 先移除裁切区域，再还原原始样式与窗口位置。
            let _ = SetWindowRgn(hwnd, None, true);
            SetWindowLongPtrW(hwnd, GWL_STYLE, saved.style);
            let _ = SetWindowPlacement(hwnd, &placement);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_NOTOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_FRAMECHANGED | SWP_NOACTIVATE,
            );
            let _ = SetForegroundWindow(hwnd);
        }
        set_corner_pref(hwnd, DWMWCP_DEFAULT);

        let mut rect = RECT::default();
        let (w, h) = if unsafe { GetWindowRect(hwnd, &mut rect) }.is_ok() {
            (
                (rect.right - rect.left).max(0) as u32,
                (rect.bottom - rect.top).max(0) as u32,
            )
        } else {
            (0, 0)
        };
        Ok(WindowInfo {
            native: true,
            width: w,
            height: h,
        })
    }

    /// 跟随全局鼠标左键拖动小屏窗口（由后端轮询光标位置，不依赖目标窗口的鼠标捕获）。
    pub fn start_drag() -> bool {
        let Some(hwnd) = find_app_window() else {
            return false;
        };
        if DRAGGING.swap(true, Ordering::SeqCst) {
            return true;
        }
        let mut cursor = POINT::default();
        let mut rect = RECT::default();
        if unsafe { GetCursorPos(&mut cursor) }.is_err()
            || unsafe { GetWindowRect(hwnd, &mut rect) }.is_err()
        {
            DRAGGING.store(false, Ordering::SeqCst);
            return false;
        }
        let dx = cursor.x - rect.left;
        let dy = cursor.y - rect.top;
        let raw = hwnd.0 as isize;

        thread::spawn(move || {
            loop {
                let down = unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } as u16 & 0x8000 != 0;
                let hwnd = HWND(raw as *mut c_void);
                if !down || !is_window(hwnd) {
                    break;
                }
                let mut pt = POINT::default();
                if unsafe { GetCursorPos(&mut pt) }.is_ok() {
                    let _ = unsafe {
                        SetWindowPos(
                            hwnd,
                            Some(HWND_TOPMOST),
                            pt.x - dx,
                            pt.y - dy,
                            0,
                            0,
                            SWP_NOSIZE | SWP_NOACTIVATE,
                        )
                    };
                }
                thread::sleep(Duration::from_millis(8));
            }
            DRAGGING.store(false, Ordering::SeqCst);
        });
        true
    }

    pub fn close_window() -> bool {
        let hwnd = {
            let map = saved_map().lock().ok();
            let saved = map.as_ref().and_then(|m| {
                m.keys()
                    .next()
                    .map(|&key| HWND(key as *mut c_void))
                    .filter(|&h| is_window(h))
            });
            saved.or_else(find_app_window)
        };
        let Some(hwnd) = hwnd else {
            return false;
        };
        let ok = unsafe { PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0)).is_ok() };
        if ok {
            if let Ok(mut map) = saved_map().lock() {
                map.remove(&(hwnd.0 as isize));
            }
        }
        ok
    }
}

#[cfg(windows)]
pub use imp::{close_window, enter_mini, exit_mini, init, start_drag};