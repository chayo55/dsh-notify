# DSH Notify · 通知面板

任务在后台完成、失败，或有提问 / 审批在等待时，在屏幕顶部居中弹出一个可交互面板。你可以在面板里直接回答，或点击卡片跳回对应任务。

macOS 使用原生 `NSPanel` + `WKWebView` + 毛玻璃；Windows 与 Linux 使用同一份面板 HTML，由 Electron 壳承载。三端共享同一套队列、去抖、回答与跳回逻辑。

![完成通知](docs/assets/electron-completed.png)

**English:** a top-center notification panel for DSH. It mirrors task completions, questions, approvals, and plan reviews, lets you answer in the panel, and jumps back to the owning session. Native Swift on macOS, Electron on Windows/Linux.

## 功能

- **完成 / 失败提醒**：显示任务标识、耗时和最后一条助手消息摘要；完成 8 秒后自动收起，鼠标悬停暂停。
- **提问**：单选、多选、自由文本；一题一屏，可回退到已答题目，支持 `1–9`、`Enter`、`←/→`、`Esc`。
- **审批**：允许 / 拒绝左右并列；允许需要二次点击（2 秒内确认），只授权本次。
- **计划确认**：显示摘要，点击跳回任务处理。
- **跳回**：点击标题栏或卡片空白处，切换到会话并把 DSH 带到前台。
- **不打扰**：目标会话有焦点时不弹；完成事件去抖 1.5 秒；提问 / 审批优先于完成；单面板排队显示。
- **重提醒**：关掉面板只隐藏，不丢掉待处理项；再次切走后仍未处理会重提醒一次。
- **声音**：完成 / 失败轻声提示，提问 / 审批提示音。

## 平台支持

| 平台 | 窗口壳 | 视觉效果 | 依赖 |
| --- | --- | --- | --- |
| macOS 11+ | Swift `NSPanel` + `WKWebView` | 系统毛玻璃 `.hudWindow` / `.popover` + 深色 scrim | 无（包内自带 universal helper，约 310 KB） |
| Windows 10 1809+ | Electron 44 无边框透明窗口 | 近实色渐变表面 + 圆角 + 系统阴影 | 安装时下载 Electron（约 110 MB） |
| Linux（X11 / Wayland） | 同上 | 同上；透明效果取决于合成器 | 同上 |

Windows / Linux 的 Electron 运行时作为可选依赖 `@chayo55/dsh-notify-electron` 安装，并声明了 `os: ["win32", "linux"]`，因此 macOS 用户不会下载 Chromium。面板进程闲置 15 分钟后退出，下一条通知到来时自动重启。

## 安装

要求：DSH Desktop `0.2.2` 或更高版本；Node 20+（DSH 自带）。

### 方式一：插件页（推荐）

1. 打开 DSH → **插件** → **添加插件**。
2. 输入 `@chayo55/dsh-notify`，确认安装。
3. 在插件列表中启用 **通知面板**；如果 DSH 提示需要重启，重启一次。

### 方式二：CLI

```sh
dsh plugin --profile desktop add @chayo55/dsh-notify
```

这条命令会同时把 bundle 加入 profile；重启 DSH 即可。

Windows / Linux 首次安装会下载 Electron。如果网络无法访问 GitHub Releases，先设置镜像再重装：

```sh
export ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
```

PowerShell：

```powershell
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
```

## 使用

面板出现在鼠标所在显示器的顶部居中位置，滑入。

- **完成**：读完即走；点击卡片任意空白处跳回该任务。
- **提问**：点选项即选中；单选会在短暂延迟后进入下一题；最后一题提交。文本题可直接在面板里输入（Windows/Linux 首次点击面板会激活窗口，之后键盘可用）。`Esc` 仅隐藏，题目仍留在 DSH 里。
- **审批**：第一次点“允许”进入待确认，2 秒内再点一次生效；点“拒绝”立即生效。
- **关闭 ×**：只隐藏面板。切到别的任务后仍未处理，会再提醒一次。
- **跳回**：使用 DSH 的 `openSession` 切到会话，并唤醒桌面应用。

## 配置

都是环境变量，重启 DSH 后生效。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DSH_NOTIFY_SHELL` | 自动 | `swift` / `electron` 强制使用某一种壳；`none` 关闭面板（调试用）。 |
| `DSH_NOTIFY_IDLE_EXIT_MS` | `900000` | Electron 壳闲置多久后退出，`0` 表示常驻。 |
| `DSH_NOTIFY_DEVTOOLS` | 关闭 | 设为 `1` 时为 Electron 面板打开 DevTools。 |
| `ELECTRON_MIRROR` | 官方源 | 安装期变量，指定 Electron 二进制镜像。 |

缓存目录：`~/.dsh/cache/dsh-notify/`（macOS 兜底编译产物、Electron profile）。

## 故障排查

**macOS 没有面板**

- 包内已带 universal helper，正常情况下不需要 Xcode。若 `native/bin/DSHPanel` 缺失（例如源码 checkout），Host 会回退到 `xcrun swiftc`，此时需要 Xcode Command Line Tools。
- 查看 DSH 日志中的 `[dsh-notify]` 行；`panel shell unavailable` 会给出具体原因。

**Windows / Linux 没有面板**

- 确认可选依赖已安装：`npm ls @chayo55/dsh-notify-electron` 应能看到它；否则重新安装并检查 Electron 下载是否被网络拦截。
- 首次启动 Electron 壳可能需要 1–2 秒；面板会在 `ready` 后显示。
- Linux 需要可用的显示会话（X11 或 Wayland）和合成器；GNOME Wayland 可能忽略“置顶”，面板会被其他窗口盖住。
- 没有声音时检查系统输出设备；面板使用 WebAudio 合成提示音，不依赖声音文件。

**提问 / 审批在面板里点不了**

- 面板显示时不抢焦点；Windows/Linux 上第一次点击会激活面板，之后键盘可用。macOS 原生面板可以直接接收点击。
- 如果 DSH 窗口就在旁边，也可以直接跳回处理。

**重复弹窗**

- 多个浏览器页面同时打开时，桌面窗口优先，其他页面会进入等待；这是预期行为。
- 同一会话的连续完成事件会合并成一条。

## 实现

```
DSH page plugin (client.js)
        │  SSE / NDJSON  +  POST control
        ▼
Host plugin (index.js)  ──stdin/stdout──▶  panel shell
                                           ├─ macOS: native/main.swift (NSPanel + WKWebView)
                                           └─ Win/Linux: native/shell/main.cjs (Electron + panel.html)
```

- **Host**：监听 `session/event`，生成完成事实；通过带 DSH 鉴权的 `GET /dsh-notify/events` 与 `POST /dsh-notify/control` 和页面通信；拉起并守护平台壳；把壳的动作转回页面。
- **Client**：读取 `ctx.uiSession.sessionStatus`，负责可见性、去抖、队列、回答、跳回与重提醒。
- **Panel**：`native/panel.html` 是唯一的 UI 实现，三种壳都加载它。
- 壳协议见 [docs/PROTOCOL.md](docs/PROTOCOL.md)；平台设计与取舍见 [docs/PLATFORM-DESIGN.md](docs/PLATFORM-DESIGN.md)；行为细节见 [docs/DETAIL.md](docs/DETAIL.md)。

## 开发

```sh
npm run check        # 语法、JSON、manifest、helper 检查
npm test             # host / shell 选择的单元测试
npm run build:helper # 重新构建 macOS universal helper（需要 Xcode CLT）
```

通过插件页“添加插件”选择本目录即可本地安装。`native/panel.html` 也可以单独在浏览器里打开预览视觉，或者在 `prototype/` 下查看带控制条的交互原型。

## 安全与隐私

- 面板只加载包内本地 HTML；Electron 壳开启 `contextIsolation`、关闭 `nodeIntegration`。
- 事件流仅监听回环地址，并复用 DSH 的 cookie / Host 校验；外部来源请求会被拒绝。
- 所有内容来自本机会话，不向任何第三方发送通知内容。
- 不读取 DSH 的凭证，也不把 DSH 的 token 传给面板进程。

## 限制

- 不写入系统通知中心，也不遵循“勿扰 / 专注”模式。
- 关闭 DSH 后不会继续提醒；DSH 页面被彻底关闭时也不会。
- macOS 依赖 WebKit 私有 `_setDrawsBackground:` 透出毛玻璃；未来系统若移除该 selector 会退化为不透明表面（仍可用）。
- Windows/Linux 没有跨平台可靠的“显示时不抢焦点且可输入”方案：面板用 `showInactive` 避免弹出时抢焦点，点击后才激活。
- Wayland 的置顶、透明与定位由合成器决定，不能在所有桌面环境保证。
- 不包含通知历史、勿扰时段、声音选择等设置。

## 许可

[MIT](LICENSE)
