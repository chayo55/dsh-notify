# 通知面板协议（Panel host contract）

这份文档定义 **host 插件 / client 插件 / 原生面板壳** 之间的稳定边界。移植 Windows、Linux 或重写 macOS 壳时，只要满足这里的帧格式与窗口职责，上层的队列、可见性、回答和跳回逻辑都不用改。

当前实现：`index.js`（host）、`client.js`（client）、`native/main.swift`（macOS 壳）、`native/shell/main.cjs`（Windows/Linux Electron 壳）、`native/panel.html`（渲染器）。

## 1. 分层

```
DSH Host 进程                         页面（client 插件）                    原生面板壳
┌──────────────────────┐   SSE/HTTP   ┌──────────────────────┐   stdin/stdout   ┌──────────────────┐
│ session/event 事实     │ ───────────▶ │ 队列、可见性、去抖     │ ───────────────▶ │ WebView + 原生窗口 │
│ 编译/启动/守护壳       │ ◀─────────── │ 回答、跳回、重提醒     │ ◀─────────────── │ 动作帧             │
└──────────────────────┘  /control    └──────────────────────┘   NDJSON          └──────────────────┘
```

- **Host 与页面**：`GET /dsh-notify/events`（NDJSON 流）和 `POST /dsh-notify/control`，路由用 DSH 现有 cookie/Host 校验，不新开端口。
- **Host 与壳**：stdin / stdout，一行一个 JSON 对象，UTF-8，无 BOM。
- **壳与页面**：壳把 `show`/`hide` 转成页面里的 `window.panel.receive(frame)`；页面通过 `window.webkit.messageHandlers.bridge.postMessage(frame)` 把动作交回壳。两种壳都实现了这个名字；Electron 的 preload 把它映射到 IPC。`window.dshNotify.post` 是给未来壳的别名，原型使用它。

## 2. Host → 壳

| `t` | 载荷 | 语义 |
|---|---|---|
| `show` | `{ item: PanelItem }` | 显示/替换当前卡片；页面渲染并回报高度后，壳再显示窗口 |
| `hide` | — | 播放收起动画、清空当前卡片并隐藏窗口 |
| `quit` | — | 退出壳进程（演示/调试） |
| `config` | 可选，见下 | 壳级偏好（声音、勿扰、宽度）；当前实现未发送，移植时可选 |

`config` 建议字段（可选实现）：`{ "sound": true, "respectDnd": true, "width": 520 }`。未知字段必须忽略。

## 3. 壳 → Host

| `t` | 载荷 | 语义 |
|---|---|---|
| `ready` | — | 页面加载完成、可以接收 `show`；Host 收到后才算壳可用 |
| `answer` | `{ id, answers: { answers: AnswerItem[] } }` | 用户提交提问答案 |
| `approval` | `{ id, decision: "allowed-once" \| "rejected" }` | 审批决定 |
| `close` | `{ id }` | 仅隐藏；问题/审批仍然 pending |
| `jump` | `{ id, sessionId }` | 跳回会话并激活应用 |
| `timeout` | `{ id }` | 完成/失败卡片自动收起 |
| `idle` | — | Electron 壳即将因闲置退出；Host 不应把它当成崩溃重启 |
| `fatal` | `{ reason }` | 壳遇到不可恢复错误（HTML 加载失败、渲染进程崩溃），即将退出 |

`id` 必须原样回传 `show.item.id`；Host/client 用它丢弃过期动作。未知 `t` 必须忽略，不能断开连接。`idle` 之后 Host 保留“按需拉起”能力，下一条 `show` 到来时重新启动壳。

**`height` 不是 Host 协议帧**：页面测量高度后通过壳的桥（`{ t: "height", h }`）交给壳自己调整窗口；Host 不关心，也不应转发。移植时保持这个分工。页面还会在每次翻页、展开内容后重新测量。

## 4. PanelItem

公共字段：

```ts
interface PanelItem {
  id: string                    // 唯一键：提问/审批为 pending.key，完成为 turn:<sessionId>:<at>
  kind: 'completed' | 'failed' | 'question' | 'approval' | 'plan-review'
  sessionId: string
  title: string                 // 会话标题（displayTitle / title / cwd basename）
  workspace: string             // 工作区标题（可能为空）
  elapsed: string               // 已格式化："1m 02s"；完成类为总耗时，等待类为已等待时长
  index: number                 // 队列位置，从 1 开始
  total: number                 // 队列总数（含当前）
  // 按 kind 取以下之一：
  questions?: AskUserQuestionItem[]   // question
  toolName?: string                   // approval
  reason?: string                     // approval
  summary?: string                    // completed / failed / plan-review
}
```

### 4.1 提问 `kind: "question"`

```json
{
  "id": "session-...:call-...",
  "kind": "question",
  "sessionId": "session-...",
  "title": "拆分重构计划",
  "workspace": "dsh-agent",
  "elapsed": "46s",
  "index": 1,
  "total": 2,
  "questions": [
    {
      "id": "q1",
      "header": "范围",
      "question": "这次重构包含哪些模块？",
      "detail": "可选补充说明，来自 agent；没有就不渲染",
      "multiSelect": true,
      "options": [
        { "label": "事件桥", "description": "host ↔ page 的转发" },
        { "label": "队列与去抖", "description": "可见性与优先级" }
      ]
    }
  ]
}
```

- 一题一屏，页面支持分页、回退、圆点跳页；单选点击自动下一条，多选/自由文本用“下一题/提交”。
- `options` 为空表示自由文本；`multiSelect` 只影响选择方式。
- `detail` 是原始内容，不是操作提示；有就显示，没有不占位。

### 4.2 审批 `kind: "approval"`

```json
{
  "id": "...", "kind": "approval", "sessionId": "...", "title": "...", "workspace": "...",
  "elapsed": "12s", "index": 2, "total": 3,
  "toolName": "bash",
  "reason": "escalate sandbox to danger-full-access: ..."
}
```

- 允许需要二次点击（2 秒超时还原）；只授权本次，不改会话策略。
- `reason` 来自 `pending.reason` 或本地化 `displayReason`。

### 4.3 完成 / 失败 `kind: "completed" | "failed"`

```json
{
  "id": "turn:session-...:1730000000000",
  "kind": "completed", "sessionId": "...", "title": "...", "workspace": "...",
  "elapsed": "2m 18s", "index": 1, "total": 1,
  "summary": "最后一条助手消息，最长约 600 字符"
}
```

- 完成 8 秒自动收起，悬停暂停；失败 12 秒。
- 失败时 `summary` 是错误信息；完成时是最后一条助手文本。

### 4.4 计划确认 `kind: "plan-review"`

```json
{
  "id": "...", "kind": "plan-review", "sessionId": "...", "title": "...", "workspace": "...",
  "elapsed": "58s", "index": 1, "total": 1,
  "summary": "计划正文截断到约 700 字符"
}
```

- 只显示摘要 + “查看并处理”；不在面板里批准/拒绝。

## 5. AnswerItem

与 DSH `ask_user_question` 的答案结构一致：

```ts
interface AnswerItem {
  id: string
  selected: string[]
  custom?: string
}
```

- 跳过：`{ id, selected: [] }`，不带 `custom`。
- 单选 + 自定义文本：`{ id, selected: [], custom: "..." }`。
- 多选 + 自定义：`{ id, selected: [...], custom: "..." }`。

## 6. 壳与页面的桥

页面不直接依赖某个 WebView API。约定：

```js
// 壳注入（或页面提供回退）
window.dshNotify = {
  post(frame) { /* 写入 stdout 或 postMessage */ }
}

// 壳 → 页面
window.panel.receive(frame)   // { t: 'show', item } / { t: 'hide' } / { t: 'demo' }
```

页面内部的 `height` 帧（`{ t: 'height', h: number }`）由壳用于窗口高度，不得写进 stdout。

当前 macOS 实现用 `WKScriptMessageHandler` 名为 `bridge`；Electron 壳在 preload 里用 `contextBridge` 暴露同名的 `window.webkit.messageHandlers.bridge`，并在页面加载前注入。`prototype/panel.html` 优先使用 `window.dshNotify`，回退到 WebKit 桥。新增壳时建议同时提供两者。

## 7. 状态机

```
壳启动 ──▶ 页面加载 ──▶ ready ──▶ Host 可 show（早期 show 排队）
                                   │
                    show(item) ────┤
                                   ▼
                         页面渲染 + height ──▶ 壳调整尺寸/滑入
                                   │
              用户行为 ──▶ answer/approval/close/jump/timeout
                                   │
                   Host/client 应用结果（回答/切会话/出队）
                                   │
                    下一条 show 或 hide ◀── client 队列
                                   │
                  隐藏 15 分钟 ──▶ idle + 退出 ──▶ 下次 show 重新拉起
```

- 壳是**无业务状态**的：不决定是否提醒、不排队、不去抖。
- 是否弹、弹什么、何时收起由页面内的 client 插件决定；壳只负责显示与窗口行为。
- `hide` 之后，页面必须丢弃当前卡片；再次 `show` 会带上新的 `index/total`。

## 8. 窗口职责（壳必须满足）

- 顶部居中：工作区顶部 + 8，宽 520 CSS px，圆角 18。
- 置顶、所有虚拟桌面可见；Windows 的 `screen-saver` 级别可覆盖无边框全屏。
- **弹出不抢焦点**：macOS 非激活面板；Electron 用 `showInactive`。点击面板后允许获得焦点，以便键盘输入。
- 高度随内容变化，上限约屏幕可用高度的 72%，内部滚动。
- 滑入 0.46s 轻微过冲；收起 0.24s 加速。
- 浅色/深色跟随系统；毛玻璃不可用时用近实色表面兜底（当前 Electron 壳为不透明渐变）。
- 多显示器：鼠标所在显示器（Electron 使用 `screen.getDisplayNearestPoint`）；系统壳可用主屏。

## 9. 安全

- 壳只接受父进程 stdin，不监听网络端口。
- 页面只渲染受控 Markdown（原始 HTML 一律转义）；agent 文本是不可信输入。
- 帧大小上限（建议 1 MiB），`id` 必须匹配当前 item，未知 `t` 忽略。
- Host 侧路由复用 DSH cookie/Host 校验；不要给壳新增无鉴权端口。
- 原生壳不加载远程 URL；只加载包内 `panel.html`（`loadFileURL` / WebView2 本地映射）。

## 10. 版本与兼容

- 帧可选带 `"v": 1`；当前实现没带，按 1 处理。
- Host、client、壳三者同版本发布；协议变更时同步 bump，壳必须忽略未知字段。
- 每个平台壳只实现本协议，不复制业务逻辑。
- 新增动作帧前先确认旧壳会忽略它；`idle` / `fatal` 是 0.1.0 新增的可选帧。

## 11. 当前 macOS 壳的对应关系

| 协议 | macOS 实现 |
|---|---|
| Host → 壳 | `main.swift` 的 stdin 读取，`receive(line:)` |
| 壳 → Host | `writeFrame` 写 stdout（`ready` / 动作帧） |
| 壳 → 页面 | `web.evaluateJavaScript("window.panel.receive(...)")` |
| 页面 → 壳 | `WKScriptMessageHandler("bridge")`；`height` 在这里被消费 |
| 窗口 | `NSPanel` + `NSVisualEffectView` + `WKWebView` |
| 毛玻璃 | `.hudWindow` / `.popover` + `_setDrawsBackground:` + scrim |
| 激活应用 | `open -b com.deepseek.dsh` |

移植时替换这张表，其余不变。

## 12. Windows / Linux Electron 壳的对应关系

| 协议 | Electron 实现 |
|---|---|
| Host → 壳 | `readline` 读 stdin → `handleLine()` |
| 壳 → Host | `write(frame)` 写 stdout（`ready` / 动作帧 / `idle` / `fatal`） |
| 壳 → 页面 | `webContents.executeJavaScript("window.panel.receive(...)")` |
| 页面 → 壳 | preload 的 `window.webkit.messageHandlers.bridge` → `ipcRenderer.send('dsh-notify:page')`；`height` 在这里被消费 |
| 窗口 | 无边框透明 `BrowserWindow`，`showInactive`，`setAlwaysOnTop(true, 'screen-saver')` |
| 表面 | `panel-shell.css`：不透明深/浅渐变 + 内描边 |
| 动画 | 页面 `.panel` 的 `translateY` 滑入/滑出，壳延迟 `hide` 帧 |
| 激活应用 | Windows：PowerShell `AppActivate` → 重启桌面 exe；Linux：`wmctrl` → `xdotool` → 重启 exe |

启动参数：`--html <path>`、`--idle-exit <ms>`；演示用 `--demo`、`--item <n>`、`--page <n>`、`--duration <ms>`。
