# 跨平台设计：从 macOS 原生到三端面板

> 状态：**已实现**（0.1.0，2026-12）
> 适用：`@chayo55/dsh-notify` 0.1.0 / DSH 0.2.2+
> 配套：[协议](PROTOCOL.md)、[插件说明](DETAIL.md)、[浏览器原型](../prototype/panel.html)

## 0. 结论

- macOS 保留原生 Swift 壳：`NSPanel` + `WKWebView` + `NSVisualEffectView`，这是现有体验最好的实现。
- Windows / Linux 共用一个 **Electron 44** 壳：无边框、透明、置顶、跳过任务栏，加载与 macOS **完全相同**的 `panel.html`。
- 业务逻辑（事件、队列、可见性、去抖、回答、跳回、重提醒）一行都没有按平台分叉；平台差异集中在 `lib/shells.js`（选壳）、`native/shell/`（窗口）和 `activateDesktop()`（唤醒应用）。
- 发布形态：macOS 随主包带 universal Swift helper（约 310 KB）；Windows / Linux 通过可选依赖 `@chayo55/dsh-notify-electron` 安装 Electron。该子包声明 `"os": ["win32", "linux"]`，macOS 安装不会下载 Chromium。

### 为什么不是 Tauri

Tauri 2 本可以做到更小的体积和更好的原生窗口控制，但它需要为每个目标平台交叉编译 Rust + WebView2 / WebKitGTK，并处理系统 WebView 版本差异、签名和发布二进制。本项目当前没有 Windows / Linux 构建机，无法在合并前验证这些二进制；Electron 则用同一份 JavaScript 在三端运行，跨平台 API 稳定，且可以在 macOS 上用 CDP 实际验证窗口、透明、高度与回答桥。

代价是 Windows / Linux 用户要接受约 110 MB 下载 / 约 300 MB 磁盘占用，以及面板进程约 80–150 MB 内存。为降低常驻成本，Electron 壳在隐藏 15 分钟后退出，下一条通知到来时由 Host 重新拉起。

未来若要减重，可以按同一份 [PROTOCOL.md](PROTOCOL.md) 实现 Tauri / WinUI 3 / GTK4 壳，Host 与页面无需改动。

## 1. 结构

```
index.js                 Host：会话事件 → 帧；SSE/HTTP 桥；壳生命周期；平台激活
client.js                Client：可见性、队列、去抖、回答、跳回、重提醒
lib/shells.js            平台选壳、Electron 环境清理、运行时解析、安装提示
native/panel.html        唯一 UI 实现：所有状态、分页、审批、键盘、动作帧
native/main.swift        macOS 壳：NSPanel + WKWebView + Vibrancy + 动画
native/shell/main.cjs    Electron 壳：BrowserWindow + stdin/stdout 协议 + 动画
native/shell/preload.cjs 把 window.webkit.messageHandlers.bridge 映射到 ipcRenderer
native/shell/panel-shell.css  近实色表面 + 滑入/滑出动画
native/bin/DSHPanel      arm64 + x86_64 universal，ad-hoc 签名，随包发布
runtime/                 可选依赖 @chayo55/dsh-notify-electron（只声明 electron）
```

壳只做五件事：

1. 读 stdin 的 `show` / `hide` / `quit`；
2. 把页面的 `answer` / `approval` / `close` / `jump` / `timeout` / `height` 写回 stdout 或用于窗口；
3. 页面加载完写 `ready`；
4. 窗口行为（置顶、不抢焦点、多屏、动画、透明度）；
5. 退出前写 `idle`，让 Host 区分“主动释放”和“崩溃”。

## 2. 选壳与启动

```js
selectShell(platform, env)
  DSH_NOTIFY_SHELL=swift | electron | none  // 显式覆盖，调试用
  darwin → swift
  win32 / linux → electron
  其他 → unsupported
```

- macOS：优先 `native/bin/DSHPanel`；缺失时才用 `xcrun swiftc` 编译，产物在 `~/.dsh/cache/dsh-notify/bin/`。
- Windows / Linux：`resolveElectronRuntime()` 从可选依赖里解析 `electron` 包的二进制路径；启动前清理 `ELECTRON_RUN_AS_NODE` 等变量（Host 本身就跑在这个模式里，大小写不敏感）。Linux 额外加 `--no-sandbox`，因为 npm 安装的 Electron 在启用用户命名空间限制的发行版上经常起不来；面板只加载本地文件，`contextIsolation: true`、`nodeIntegration: false`。
- 两种壳的 stdin/stdout 帧完全一致，Host 不区分。

## 3. 窗口行为

Electron 窗口参数：

```js
{
  width: 520, show: false, frame: false, transparent: true,
  resizable: false, movable: false, skipTaskbar: true,
  alwaysOnTop: true, hasShadow: true, roundedCorners: true,
  webPreferences: { preload, contextIsolation: true, sandbox: true,
                    nodeIntegration: false, backgroundThrottling: false }
}
```

- **位置**：鼠标所在显示器的 `workArea` 顶部居中，`y = workArea.y + 8`；高度来自页面 `ResizeObserver` + 同步 `measure()`，窗口高度随之调整，顶部固定。
- **不抢焦点**：先 `showInactive()`，不激活窗口；点击后面板才获得焦点，之后键盘可用。Windows 上 `showInactive` 不会把 DSH 切到后台，符合“提醒但不打断”。
- **置顶**：`setAlwaysOnTop(true, 'screen-saver')`；Windows 可盖住无边框全屏应用。
- **透明**：窗口透明 + CSS 圆角；Linux 需要合成器，否则角落可能变黑。
- **动画**：窗口固定在目标位置，页面 `.panel` 从 `translateY(-125%)` 滑到 0（0.46s，带轻微过冲）；隐藏时先播 0.22s 滑出再 `win.hide()`。
- **视觉**：没有可移植的窗口后方模糊，所以 Electron 壳改用 1.0 不透明度的深色 / 浅色渐变表面 + 内描边，避免文字透过面板影响可读性。macOS 仍使用系统毛玻璃。
- **内存**：隐藏 15 分钟后写 `idle` 并退出；Host 收到 `idle` 不重启，下一条 `show` 到来时按需拉起。

## 4. 能力矩阵

| 能力 | macOS（Swift） | Windows（Electron） | Linux X11 | Linux Wayland |
| --- | --- | --- | --- | --- |
| 置顶 | `.statusBar` 级别 | `screen-saver` 级别 | 通常可用 | 取决于合成器 |
| 不抢焦点显示 | `.nonactivatingPanel` | `showInactive` | `showInactive` | `showInactive` |
| 键盘输入 | 可成为 key window | 点击后激活 | 点击后激活 | 点击后激活 |
| 毛玻璃 | 原生 Vibrancy | 无（近实色） | 无 | 无 |
| 圆角 | 18 | Win11 DWM + CSS | CSS + 合成器 | CSS |
| 多显示器 | 跟随鼠标屏 | 同左 | 同左 | 同左 |
| 全屏应用上方 | `fullScreenAuxiliary` | 无边框全屏可覆盖 | 通常可 | 取决于 |
| 系统通知中心 | 不进入 | 不进入 | 不进入 | 不进入 |
| 勿扰模式 | 不感知 | 不感知 | 不感知 | 不感知 |

## 5. 平台细节

### Windows

- `app.setAppUserModelId('com.chayo55.dsh-notify')`，避免任务栏归组异常（窗口本身 `skipTaskbar`）。
- `disable-features=CalculateNativeWinOcclusion`：防止 Windows 的原生遮挡计算把置顶窗口当成被覆盖而节流。
- DPI：Electron 使用 DIP，520 × 高度在各缩放比例下一致。
- 唤醒 DSH：优先 PowerShell `WScript.Shell.AppActivate('DeepSeek Harness')`（不新建窗口）；失败再以干净环境启动 `process.execPath`，依赖 DSH 的单实例逻辑把已有窗口带到前台。
- Windows 10 无 Acrylic；当前不调用 `setBackgroundMaterial`，保持三端一致的近实色表面。

### Linux

- X11：Electron 的 `alwaysOnTop` / 透明 / 定位由 WM 处理；常见 WM 可用。
- Wayland：GNOME 可能忽略客户端置顶；KDE / Sway 通常可用。透明依赖合成器。
- 唤醒 DSH：`wmctrl -a "DeepSeek Harness"` → `xdotool ... windowactivate` → 重新启动 `process.execPath`。
- 若 Chromium 沙箱启动失败，Host 已加 `--no-sandbox`；这是本地面板的折中，已通过 `contextIsolation` 和不加载远程内容降低风险。

### macOS

- universal helper 在发布前由 `npm run build:helper` 构建并 ad-hoc 签名；`lipo` 会破坏签名，所以构建脚本最后重新签名。
- 若二进制缺失，Host 回退编译，需要 Xcode CLT；这是源码 checkout 的路径，不是终端用户的路径。
- 系统 WebKit 私有 `_setDrawsBackground:` 用于透出毛玻璃；失效时退化为不透明表面。

## 6. 发布与安装

- 主包：`@chayo55/dsh-notify`，`dsh.bundle.platforms: ["darwin", "win32", "linux"]`。
- 可选运行时：`@chayo55/dsh-notify-electron@0.1.0`，`os: ["win32", "linux"]`，依赖 `electron@44.11.6`。
- npm 的 `os` 字段会让 macOS 安装直接跳过该可选依赖（已用本地包验证 `pkg-a → pkg-b(os: linux)` 在 darwin 上不安装）；pnpm 同样遵循。
- 国内网络：安装前设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`；否则 `electron` 的 postinstall 从 GitHub Releases 下载可能失败，可选依赖会静默缺失，表现为无面板。
- 预编译 helper 以 755 权限打包（`npm pack` 已验证保留）；Host 启动前仍会 `chmod 0755` 兜底。

## 7. 已验证与待验收

在本机 macOS 上用 Electron 壳做了逐项验证：

- 窗口：520 CSS px、透明、圆角、顶部居中、`showInactive`。
- 高度：CDP 读到页面 313.67 px，窗口高度同步；翻题后重新测量。
- 桥：`window.webkit.messageHandlers.bridge.postMessage` → preload → IPC → stdout，answer 帧内容正确（`{"t":"answer","id":"d2","answers":...}`）。
- 输入：选项点击、自动进入下一题、提交、toast、重复提交保护。
- 视觉：完成 / 问题卡片截图见 `docs/assets/electron-*.png`。

**未在真实 Windows / Linux 桌面上验收**。发布后应至少完成：

| 检查项 | Windows 10/11 | Ubuntu X11 | Ubuntu/GNOME Wayland |
| --- | --- | --- | --- |
| 安装后出现面板 | ☐ | ☐ | ☐ |
| 置顶覆盖全屏/最大化窗口 | ☐ | ☐ | ☐ |
| 弹出时不抢焦点 | ☐ | ☐ | ☐ |
| 点击后键盘可用 | ☐ | ☐ | ☐ |
| 完成 8s 自动收起 | ☐ | ☐ | ☐ |
| 提问提交 / 审批二次确认 | ☐ | ☐ | ☐ |
| 跳回并唤醒 DSH | ☐ | ☐ | ☐ |
| 多显示器顶部居中 | ☐ | ☐ | ☐ |
| 高 DPI 文本清晰 | ☐ | ☐ | ☐ |
| 声音 | ☐ | ☐ | ☐ |
| 闲置退出后再次弹出 | ☐ | ☐ | ☐ |

## 8. 风险

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| Electron 下载失败或体积 | Win/Linux 无面板 | 文档给镜像；可选依赖安装失败时 Host 日志给出安装命令 |
| 内存占用 | 常驻 80–150 MB | 闲置 15 分钟退出，按需重启 |
| Windows 焦点策略 | 弹出时不抢焦点但键盘需先点击 | 文档说明；可后续实现“仅文本题激活” |
| Linux Wayland 置顶 | 面板被盖住 | 文档说明；后续可做 layer-shell 专用壳 |
| 透明窗口未合成 | 圆角变黑 | 文档说明；可退化为实色窗口 |
| 包体积 | npm 包约 1 MB + Electron 可选依赖 | macOS 不受影响 |

## 9. 后续里程碑

- **P1**：Windows 实机验收与焦点策略细化；Windows 11 Acrylic 可选开关。
- **P2**：Linux X11 / Wayland 实机验收；GNOME 下退回系统通知或 `layer-shell` 壳。
- **P3**：Tauri / WinUI 壳替换 Electron，保持协议不变；预编译多架构发布。
- **P4**：通知中心历史、勿扰感知、声音选择。
