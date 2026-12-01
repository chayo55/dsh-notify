# 通知面板

任务在后台完成、失败，或有提问 / 审批在等待时，在屏幕顶部居中弹出一个可交互面板。面板不抢焦点；你可以直接在面板里回答、允许或拒绝，也可以点击卡片跳回对应任务。

- macOS：原生 `NSPanel` + `WKWebView` + 系统毛玻璃。
- Windows / Linux：Electron 无边框透明窗口，加载同一份面板 HTML。
- 三端共享同一套队列、可见性、去抖、回答与跳回逻辑。

![完成通知](assets/electron-completed.png)

## 行为

- **触发**：根会话的回合结束（完成 / 失败）、`ask_user_question` 提问、工具审批、计划确认。子代理会话不单独提醒。
- **静默条件**：目标会话当前可见且有焦点时不弹；完成类事件延迟 1.5 秒去抖，期间切回则取消。
- **队列**：单面板依次显示，提问 / 审批优先于完成；同一会话只保留最新一条完成提醒。
- **完成**：8 秒后自动收起，鼠标悬停暂停；显示任务标识、耗时和最后一条助手消息摘要。
- **失败**：12 秒后自动收起，提供“跳回查看”。
- **提问**：一题一屏，单选 / 多选 / 自由文本，可回退到已答题目；支持键盘 `1–9`、`Enter`、`←/→`。
- **审批**：允许 / 拒绝左右并列；允许需要二次点击（2 秒内有效），只授权本次。
- **计划确认**：只显示摘要，点击跳回任务处理。
- **关闭**：仅隐藏，问题 / 审批仍在等待；再次切走且仍未处理时重提醒一次。
- **跳回**：点击卡片标题栏或任意非控件区域，`ctx.uiWorkspace.openSession(sessionId)` 切到会话，再把 DSH 应用激活到前台。
- **自动收起**：切换到卡片所属任务时面板自动收起；若之后再次切走且该项仍未处理，会重提醒一次。
- **声音**：完成 / 失败播轻声提示，提问 / 审批播提示音。

## 安装

要求 DSH Desktop `0.2.2+`。

推荐：**插件 → 添加插件 → `@chayo55/dsh-notify`**，然后启用并重启。

CLI：

```sh
dsh plugin --profile desktop add @chayo55/dsh-notify
```

Windows / Linux 的首次安装会下载 Electron（约 110 MB，可选依赖 `@chayo55/dsh-notify-electron`）。网络受限时先设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。

## 实现

- **Host 插件**（`index.js`）：监听 `session/event` 的 `turn/start`、`assistant/message`、`turn/end` 生成完成事实；按平台选择窗口壳；通过 `GET /dsh-notify/events`（NDJSON 流）和 `POST /dsh-notify/control` 与页面通信，路由使用 DSH 现有的 cookie / Host 校验。
- **Client 插件**（`client.js`）：读取 `ctx.uiSession.sessionStatus` 的待处理交互与 API 状态，负责可见性、去抖、队列和真正的 `pending.answer()` 调用。
- **面板壳**：
  - macOS：`native/main.swift`，`NSPanel` + `WKWebView`，顶部居中滑入，18 圆角，`.hudWindow` / `.popover` 毛玻璃 + 深色 scrim。
  - Windows / Linux：`native/shell/main.cjs`，Electron 44 无边框、透明、置顶、跳过任务栏；`showInactive` 避免弹出时抢焦点；同一份 `native/panel.html` 与桥接协议。
- **预编译**：macOS universal helper 随包发布（arm64 + x86_64，ad-hoc 签名），终端用户不需要 Xcode。源码 checkout 缺二进制时才回退 `swiftc`。
- **协议**：`docs/PROTOCOL.md`；平台设计与能力矩阵：`docs/PLATFORM-DESIGN.md`。

## 平台限制

- **macOS**：依赖 WebKit 私有 `_setDrawsBackground:` 让毛玻璃透出；未来系统若移除该 selector 会退化为不透明表面（仍可用）。不进入通知中心，不检测勿扰模式。
- **Windows**：透明无边框窗口可置顶；弹出时不抢焦点，点击面板后激活并可使用键盘。Windows 10 1809+；无系统 Acrylic（使用近实色渐变表面）。
- **Linux**：X11 下置顶、透明、定位完整；Wayland 取决于合成器（KDE / Sway 通常可用，GNOME 可能忽略置顶）。透明需要合成器；Chromium 沙箱受限时 Host 自动加 `--no-sandbox`（仅加载本地文件，开启上下文隔离）。
- 三端都需要 DSH 正在运行；DSH 退出后不再提醒。
- 同时打开桌面窗口和浏览器页面时，桌面窗口优先；浏览器会等待接管。

## 已验证 / 未验证

已在 macOS 验证：安装、SSE 鉴权、完成 / 提问 / 审批面板、面板内回答、跳回、全屏应用上方显示。

Electron 壳在 macOS 上逐帧验证了窗口、透明、圆角、高度、键盘与 answer 桥；Windows / Linux 的窗口行为使用 Electron 跨平台 API，**未在真实 Windows / Linux 桌面上验收**。详见 `docs/PLATFORM-DESIGN.md` 的验收矩阵。
