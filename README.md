# 声域 SONIC ORBIT

<img src="docs/media/icon.png" width="112" alt="声域 SONIC ORBIT 应用图标" />

> 把此刻正在播放的声音，变成一座可环绕凝视的深空观测仪。

**声域 SONIC ORBIT** 是一款 Windows 桌面 3D 音频空间可视化软件：Rust 后端通过 **WASAPI 回环（Loopback）** 直接抓取系统音频输出，在 CPU 侧完成实时 FFT 与节拍分析，再经 WebSocket 以 60 Hz 把频谱与声学遥测推送给 **Vite + Three.js** 前端，渲染成带有引力核心、星环、频谱观测池与粒子星云的实时 3D 声场。

整个应用是一个约 2.2 MB 的单文件可执行程序（前端资源已由 `rust-embed` 内嵌），无需安装，双击即可运行。

![星环 ORBIT](docs/media/orbit.png)

| 脉冲 PULSE | 深空 ABYSS |
| --- | --- |
| ![脉冲 PULSE](docs/media/pulse.png) | ![深空 ABYSS](docs/media/abyss.png) |

## 快速开始

**方式一：双击运行（推荐）**

- 双击项目根目录下的 `sonic-orbit.exe`，或双击 `启动声域.bat`。
- 程序会在后台启动本地音频服务（`http://127.0.0.1:8765`），并以无边框 Edge / Chrome 应用窗口（1600×1000）打开界面。没有 Chromium 系浏览器时会回退到系统默认浏览器。
- 关闭应用窗口后约 12 秒，后台服务自动退出。

**方式二：命令行**

```powershell
# 启动已构建的桌面应用（等价于双击）
npm start

# 自定义参数
.\sonic-orbit.exe --port 8765 --no-autoclose
```

> 首次启动会在可执行文件同目录创建 `app-profile/`（浏览器应用窗口配置与缓存）和 `sonic-orbit.log`（运行日志），均已在 `.gitignore` 中忽略。

## 它能做什么

- **直接捕捉系统音频输出**：无需虚拟声卡、无需内录驱动，后端以 WASAPI 共享模式回环采集所选输出设备（扬声器 / 耳机 / 显示器音频 / 降噪虚拟输出）正在播放的声音。
- **60 Hz 实时 FFT 遥测**：后端输出 96 段对数频谱 `bands`、72 点波形 `wave`，以及电平、峰值、RMS dBFS、低/中/高频能量、频谱质心、左右声像、节拍脉冲与 BPM。
- **三套策展级 3D 场景**：同一份音频数据驱动三套完全不同的镜头、配色、几何与光学后处理，切换时所有参数平滑插值。
- **完整的交互 HUD**：玻璃拟态中文界面，包含实时声学指标、2D 频谱解析条、节拍指示灯、FPS、设备选择、测试音、视觉设置与全屏模式。
- **低音量自动补偿（AGC）**：系统输出音量很低时，实时模式会自动提升画面响应（最多 +20 dB，带底噪门限），只影响可视化、不改动系统音量；指标中的 dBFS 仍如实显示。
- **离线兜底**：后端未启动或音频设备不可用时，界面自动回退到内置 122 BPM 合成演示信号，不会黑屏。
- **单文件交付**：`npm run build` 后前端被打包进 Rust 可执行文件，复制单个 exe 即可运行（Windows 10/11 x64）。

### 场景一览

| 场景 | 快捷键 | 气质 | 画面语言 |
| --- | --- | --- | --- |
| **星环 ORBIT** | `1` | 冷静、精密、青蓝 × 品红 | 三层倾斜星环、刻度与掠过的流星，轨道明暗对应实时频谱；引力核心随低频呼吸，144 根径向频谱柱环绕观测池。 |
| **脉冲 PULSE** | `2` | 炽热、近景、橙红 × 玫红 | 镜头压低、星环收拢成粒子加速器；底鼓触发冲击波与闪焰，核心与整片声场随节拍收缩、爆发。 |
| **深空 ABYSS** | `3` | 辽阔、静谧、青绿 × 深蓝 | 视野拉远，星环张开成深空观测仪；螺旋星系随中频旋转，微弱的高频像星尘一样在暗处闪烁。 |

## 使用指南

### 捕捉系统音频

1. 点击右下角 **「捕捉系统音频」**（或按 `空格`）。
2. 界面顶部状态胶囊变为绿色「正在聆听系统音频」，按钮变为「正在捕捉 · 点击停止」，主按钮左上角的设备指示灯亮起。
3. 此时在电脑上播放任意声音（浏览器、音乐软件、游戏、视频会议等），3D 声场会实时响应。
4. 再次点击主按钮（或按 `空格`）停止捕捉，声场回到静默待机；点击顶部状态胶囊可恢复演示信号。

> **关于音量**：若系统输出音量很低，画面会偏克制。此时实时模式会自动开启视觉补偿，并弹出一次提示；也可以在右上角「声场设置」中把 **视觉增益** 调到最高 3.0×。软件不会修改你的系统音量。

### 试听测试音

- 点击右上角「试听测试音」或设置面板中的「播放 8 秒合成测试音」。
- 程序会先自动接入系统音频回环，再向当前选定的输出设备播放一段 8 秒的合成演示曲，让你立刻看到真实的「输出 → 回环采集 → 3D 视觉」全链路。
- 测试音播放期间按钮会进入忙碌状态，无法重复触发。

### 声场设置

点击右上角滑杆图标或右下角设备按钮打开「声场设置」面板（![设置面板](docs/media/panel.png)）：

- **音频输出设备**：单选系统默认或其它输出端点；实时捕捉中切换设备会自动重建回环流。支持「刷新」重新枚举设备。
- **测试信号**：播放 8 秒合成测试音。
- **视觉增益（0.5× – 3.0×）**：放大或收敛所有频段与电平的画面响应，不影响系统音量与原始 dBFS 读数。
- **辉光强度（0.40× – 1.80×）**：调节 UnrealBloom 泛光倍率。
- **镜头·自动巡航**：开启后镜头会缓慢环绕声场；关闭后镜头静止，仅保留指针视差与节拍轻推。
- 所有偏好保存在 `localStorage`（键名以 `sonic-orbit-` 开头），下次启动自动恢复。

### 快捷键

| 按键 | 功能 |
| --- | --- |
| `空格` | 开始 / 停止捕捉系统音频 |
| `1` / `2` / `3` | 切换 星环 / 脉冲 / 深空 |
| `←` / `→` | 上一个 / 下一个场景 |
| `H` | 隐藏 / 显示全部界面（隐藏时左下角保留提示，再按 `H` 恢复） |
| `F` | 进入 / 退出全屏 |
| `Esc` | 关闭设置面板 |

鼠标移动会带来轻微的镜头视差；界面在 1366×768 及以上分辨率完整适配，窗口过窄时隐藏次要提示文字。

![实时捕捉](docs/media/live.png)

## 视觉与技术实现

### 音频链路

```
Windows 系统音频输出
        │  WASAPI Loopback（共享模式轮询，48 kHz 立体声）
        ▼
┌──────────────────────────── Rust 后端 (axum + tokio) ───────────────────────────┐
│  audio.rs    设备枚举 / 回环采集（Windows Audio Session API）                    │
│  engine.rs   会话管理、60 Hz 分析线程、WebSocket 广播                             │
│  dsp.rs      Hann 窗 FFT → 96 段对数频带（带倾斜补偿）→ 平滑、峰值、三段能量、    │
│              频谱质心、声像、低频谱通量节拍检测、BPM 估计                           │
│  demo.rs     内置 122 BPM 合成演示声源（含鼓、贝斯、和弦与高频点缀）               │
│  playback.rs 8 秒合成测试音播放（直接写入选定输出设备，再被回环抓取）              │
└────────────────────────────────────────────────────────────────────────────────┘
        │  WebSocket /ws：hello → status → 60 Hz frame
        ▼
┌──────────────────────────── 前端 (Vite + Three.js) ────────────────────────────┐
│  audio.js    帧接收、帧率无关的 attack/release 平滑、节拍脉冲、视觉增益、AGC      │
│  scene.js    Renderer / 相机 / 场景对象 / 后处理链 / 状态与节拍驱动               │
│  shaders.js  GLSL：星云天穹、玻璃核心、光晕、星环带与刻度、频谱柱、观测池、粒子、  │
│              光学后处理（色散 / 暗角 / 颗粒 / 节拍闪光）                           │
│  palette.js  三场景的镜头、配色、Bloom、轨道、频谱柱与后处理参数                   │
│  main.js     WebSocket 自动重连、API 调用、HUD、2D 频谱 Dock、设置、快捷键        │
│  style.css   深空玻璃拟态 UI、模式配色过渡、响应式与入场动画                       │
└────────────────────────────────────────────────────────────────────────────────┘
```

### 渲染细节

- **后处理链**：`RenderPass → UnrealBloomPass → 自定义 Optics ShaderPass（径向色散、暗角、冷调高光、胶片颗粒、节拍柔光）→ OutputPass（ACES Filmic 色调映射 + sRGB）`。
- **引力核心**：SphereGeometry(1.14, 128, 80)，顶点着色器根据低/中/高频做极轻微的呼吸位移；片元着色器用球面经纬坐标生成沿球面环绕的纬向声波线与斜向螺旋细线，并用菲涅尔虹膜边缘、镜面高光与内部暗化营造「深空玻璃能量球」质感。
- **三层星环**：每层由倾斜组 + 旋转组构成，包含细窄的渐变光带（256 段自定义几何体，按频谱着色并带白热「星头」）、128–176 根实时刻度线与柔光卫星。
- **径向频谱柱**：144 根 InstancedBufferGeometry 柱体，按 96 段频谱映射高度与色相，并带一份地面镜像倒影；三套场景拥有不同的半径、高度与可见度。
- **圆形观测池**：极坐标同心网格、放射辐条、外圈 96 刻度环、频谱投影光晕、核心倒影、三次循环的节拍涟漪与节拍冲击波。
- **星云天穹**：跟随相机的内翻球体，3D Simplex 噪声驱动的低饱和深空星云与地平线极光，保证暗部纯净、不抢主体。
- **粒子系统**：2400 颗星尘 + 2700 颗螺旋星系点 + 160 个近景柔和光斑，全部随高中低频闪烁、旋转与扩散。
- **性能**：设备像素比上限 1.5，支持 URL 参数 `?pr=` 覆盖；在 RTX 3060 Laptop（Edge、D3D11、1600×1000）上实测稳定 60 FPS，WebSocket 帧率 60 FPS。

### 低音量自动补偿（AGC）与视觉增益

- 实时模式下，`AudioEngine` 以快起慢落的方式跟踪原始 RMS dBFS，目标把较弱的信号补偿到适合可视化的电平：最多 **+20 dB**，并带平滑底噪门限（约 −75 dBFS 以下不再放大），避免放大静默噪声。
- 补偿仅作用于前端的画面驱动量；HUD 上的 `dBFS`、频谱重心等指标仍来自后端原始分析。
- 手动「视觉增益」在 AGC 之上再乘 0.5×–3.0×；演示模式下不启用 AGC。

### URL 调试参数

| 参数 | 说明 |
| --- | --- |
| `?scene=orbit\|pulse\|abyss` | 指定初始场景（会写入本地存储） |
| `?ui=0` | 启动时隐藏全部 UI |
| `?gain=1.5` | 指定视觉增益（0.5–3） |
| `?bloom=1.0` | 指定辉光倍率（0.4–1.8） |
| `?orbit=0` | 关闭自动巡航 |
| `?autostart=0` | 启动时不自动载入演示信号，保持待机 |
| `?pr=1` | 覆盖像素比上限（1–2） |

## 目录结构

```
sonic-orbit/
├─ sonic-orbit.exe          # release 可执行文件（内嵌前端，双击启动）
├─ 启动声域.bat              # 双击启动脚本（将 TEMP/TMP 指向项目 .tmp）
├─ index.html               # 单页应用骨架与中文玻璃拟态 HUD
├─ src/
│  ├─ main.js               # 入口：启动页、WS 重连、API、HUD、频谱 Dock、面板、快捷键
│  ├─ scene.js              # AudioScene：Three.js 场景、后处理、对象管理与每帧更新
│  ├─ shaders.js            # 全部 GLSL（核心/星环/频谱柱/观测池/星云/粒子/光学）
│  ├─ palette.js            # 三个场景的策展参数
│  ├─ audio.js              # AudioEngine：帧平滑、节拍、视觉增益、AGC
│  └─ style.css             # 界面样式、响应式、动效
├─ public/                  # 应用图标：icon-512/192.png、favicon.ico/svg、apple-touch-icon.png
├─ dist/                    # Vite 生产构建产物（由 build:web 生成，内嵌进 exe）
├─ server/
│  ├─ assets/icon.ico       # 编译进 exe 的 Windows 应用图标（含 16–256 多尺寸）
│  ├─ Cargo.toml
│  └─ src/{main,audio,engine,dsp,demo,playback}.rs
├─ scripts/
│  ├─ dev.mjs               # 同时启动 Rust 后端与 Vite 开发服务器
│  ├─ launch.mjs            # 启动已构建的桌面应用（npm start）
│  ├─ copy-release.mjs      # 将 release exe 复制到项目根目录
│  ├─ build-icon.py         # 由 docs/media/icon.png 重新生成 favicon / ico / PNG 图标
│  └─ screenshot.mjs        # 可选：无头 Edge/Chrome 截图工具
├─ docs/media/              # README 截图与 1024px 图标母版 icon.png
├─ vite.config.js           # Vite 配置（/api 与 /ws 代理到 8765）
└─ package.json
```

## 开发与构建

### 环境要求

- Windows 10 / 11 x64（WASAPI 回环仅 Windows 支持）
- Rust 1.85+（Cargo edition 2024；本项目在 rustc / cargo 1.99.1 下构建）与 MSVC 工具链（Visual Studio 2022 C++ 生成工具）
- Node.js 20+ 与 npm（本项目在 Node 22.23.2 下验证）
- 运行环境需要 Edge 或 Chrome 以 `--app` 模式承载桌面窗口

### 安装依赖

```powershell
npm install
```

### 开发模式（热更新）

```powershell
npm run dev
```

`scripts/dev.mjs` 会自动把 `TEMP` / `TMP` / npm 缓存指向项目内的 `.tmp/` 与 `.cache/npm/`（不向 C 盘写临时文件），先启动 Rust 后端 `http://127.0.0.1:8765`（`--no-open`），等待 `/api/health` 就绪后再启动 Vite 开发服务器 `http://127.0.0.1:5173`（自动代理 `/api` 与 `/ws`）。在浏览器打开 `http://127.0.0.1:5173` 即可调试。

也可以分别启动：

```powershell
npm run dev:server   # 仅 Rust 后端（debug）
npm run dev:web      # 仅 Vite
```

### 构建 release

```powershell
npm run build
```

等价于：

1. `npm run build:web`：Vite 打包前端到 `dist/`；
2. `npm run build:server`：`cargo build --release` 编译 Rust 并内嵌 `../dist`，随后由 `scripts/copy-release.mjs` 把 `server/target/release/sonic-orbit.exe` 复制到项目根目录。

> 若手动修改了后端代码，请重新执行 `npm run build`，确保根目录的 `sonic-orbit.exe` 是最新版本。

### 其他命令

```powershell
npm start                 # 启动根目录（或 target/release）的 sonic-orbit.exe
.\sonic-orbit.exe --probe     # 列出可用音频输出设备
.\sonic-orbit.exe --selftest  # 离线运行内置演示信号 FFT 自检
.\sonic-orbit.exe --help      # 查看全部命令行选项
cargo test --manifest-path server/Cargo.toml   # Rust 单元测试
```

### 可选截图工具

`npm run shot` 使用无头 Edge / Chrome（GPU 模式）对场景截图，需要本机已有 `playwright-core`（`npm i -D playwright-core`，或通过环境变量 `PLAYWRIGHT_CORE` 指向已安装目录）：

```powershell
$env:GPU = "1"
npm run shot -- orbit "?scene=orbit" 4200 1600 1000 http://127.0.0.1:8765/
```

默认输出到 `.tmp/shot-<tag>.png`，可用 `OUT` 环境变量指定完整输出路径。

## 后端 API 与 WebSocket 协议

后端只监听本机回环地址（默认 `127.0.0.1:8765`）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 健康检查：`{ok, audio:"wasapi-loopback", os, version}` |
| `GET` | `/api/status` | 当前引擎状态 |
| `GET` | `/api/devices` | 枚举输出设备：`{ok, devices:[{id,name,is_default}], default_id}` |
| `POST` | `/api/start` | 请求体 `{mode:"demo"}` 或 `{mode:"live", device_id?}`；返回 `{ok, status}` 或 `{ok:false, error, status}` |
| `POST` | `/api/stop` | 停止当前会话并回到 `idle`，返回 `{ok, status}` |
| `POST` | `/api/test-tone` | 请求体 `{device_id?}`；向输出设备异步播放 8 秒合成测试音，返回 `{ok, duration_sec:8}`（同时只能播放一条） |
| `GET` | `/ws` | WebSocket 遥测与事件广播 |

`status.mode` 取值：`idle`（待机） / `demo`（内置演示信号） / `live`（实时回环采集） / `error`（采集错误）。

WebSocket 消息（JSON 文本）：

- 连接后首先收到 `{type:"hello", status, devices, version}`；
- 状态变化时收到 `{type:"status", status}`；
- 随后以 60 Hz 推送 `{type:"frame", ...}`，字段如下：

| 字段 | 说明 |
| --- | --- |
| `seq`, `t` | 帧序号与时间戳（秒） |
| `level`, `peak`, `rms_db` | 归一化电平、峰值与 RMS（dBFS） |
| `bass`, `mid`, `treble`, `pulse`, `beat` | 三段能量、节拍脉冲与节拍事件 |
| `centroid`, `balance`, `left`, `right`, `bpm` | 频谱质心、声像、左右声道电平和 BPM |
| `bands[96]`, `wave[72]` | 96 段对数频谱与 72 点波形 |

## 故障排查

- **捕捉成功但没有画面变化**：确认系统没有静音，正在播放的声音确实发往当前选中的输出设备（例如切到显示器音频后，声音要输出到显示器）；可先点「试听测试音」验证。低音量时软件会自动补偿，仍偏弱可调高视觉增益或系统音量。
- **测试音没有声音**：检查所选输出设备是否正确、设备是否被其它程序独占；部分蓝牙耳机或虚拟声卡在短暂切换采样率时会有 1–2 秒延迟。
- **切换设备失败**：点设置面板里的「刷新」重新枚举设备后再选；若设备被拔出，前端会自动退回演示信号。
- **窗口没有自动打开**：确认已安装 Edge 或 Chrome；也可以手动在浏览器打开 `http://127.0.0.1:8765/`。查看同目录 `sonic-orbit.log` 获取启动日志。
- **端口 8765 被占用**：若占用者是另一个声域实例，程序会直接复用并打开窗口；否则可用 `--port 8770` 启动新实例。
- **画面帧率低**：确认浏览器使用硬件加速；独立显卡/核显驱动异常时可尝试更新驱动，或在 URL 加 `?pr=1` 降低渲染分辨率（也可通过 `?bloom=0.6` 降低泛光开销）。
- **关闭窗口后进程仍在**：程序在最后一个页面断开后等待 12 秒自动退出；启动时加 `--no-autoclose` 会禁用该行为，此时需在任务管理器结束 `sonic-orbit.exe`。

## 验收记录

在 Windows 本机（RTX 3060 Laptop、Edge 132、1600×1000）对 **release 单文件版本** 完成以下验证：

- 无头 Edge（GPU / D3D11）实测 WebGL 渲染 60 FPS，WebSocket 帧率 60 FPS；星环 / 脉冲 / 深空三场景均无控制台错误或告警。
- 27 项端到端交互用例全部通过：启动收起、演示模式、设备枚举与切换、持久化、视觉增益 / 辉光 / 自动巡航滑块、刷新设备、三场景点击与快捷键切换、`H` 隐藏 / 恢复 UI、测试音触发真实 WASAPI 回环采集、低音量 AGC、停止 / 待机 / 恢复演示、再次捕捉、1366×768 响应式、`Esc` 关闭面板。
- 真实回环采集：默认设备「扬声器 (Realtek(R) Audio)」，8 秒测试音在系统音量约 6% 时原始 RMS ≈ −60 dBFS，AGC 提升后画面仍保持清晰可感的律动。
- 双击启动路径：`sonic-orbit.exe` 正常以 Edge `--app` 窗口打开并加载内嵌前端；关闭窗口后约 12 秒后台服务自动退出。
- Rust 单元测试 `dsp::tests::sine_wave_lands_in_expected_band` 通过。

## 许可

MIT