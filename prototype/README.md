# 浏览器原型

这是通知面板的**浏览器预览**，纯前端、零依赖、不需要构建。macOS 原生壳与 Windows/Linux Electron 壳都复用同一份 `native/panel.html`；这个原型用于在不启动壳的情况下对照视觉、交互和帧日志。

## 打开

```sh
open prototype/panel.html        # macOS：默认浏览器
# 或者直接把文件拖进 Chrome / Edge / Safari
```

## 能看什么

- 顶部居中的毛玻璃卡片（浏览器用 `backdrop-filter` 近似；真实毛玻璃由原生壳提供）。
- 完成、失败、单选、多选分页、自由文本、审批二次确认、计划确认七种状态。
- 队列角标 `1/7`、分页圆点、`‹` 上一题、键盘操作。
- 右下角实时显示**页面会发给壳的 JSON 帧**（`height` 已过滤），用来对照 [协议](../docs/PROTOCOL.md)。

## 操作

- 底部按钮切换状态；「重播」从头开始。
- `1–9` 选选项，`Enter` 确认，`←/→` 翻页，`Esc` 隐藏。
- 审批的「允许一次」需要点两次（2 秒超时还原）。
- 点卡片标题/空白处会发出 `jump` 帧（浏览器里只写日志，不真正切应用）。

## 它不是什么

- **不是真实窗口**：不能置顶、覆盖全屏、跟随所有桌面、多屏定位，也不抢/不抢焦点。
- 毛玻璃是 CSS 近似，不是 macOS `NSVisualEffectView` 或 Windows Acrylic。
- 没有声音、勿扰、真实跳回；帧只写到页面日志，没有 host 连接。
- 主题跟随系统；没有强制浅色/深色开关。

## 给移植开发者

1. 复用 `native/panel.html` 的 markup、CSS、渲染与交互逻辑；不要重写队列/可见性，那在 `client.js`。
2. 把页面里的 `window.dshNotify.post(frame)` 接到你的壳（stdout / WebView 消息）。
3. 把 host 的 `show`/`hide` 转成 `window.panel.receive(frame)`。
4. 壳负责窗口行为与 `height` 帧：顶部居中、置顶、不抢焦点、圆角、毛玻璃降级、滑入动画。
5. 协议见 [docs/PROTOCOL.md](../docs/PROTOCOL.md)，平台差异与栈选择见 [docs/PLATFORM-DESIGN.md](../docs/PLATFORM-DESIGN.md)。

## 与原生版的关系

- 原生 macOS 面板：`native/panel.html` + `native/main.swift`，已在实际 DSH 会话里验证。
- Windows/Linux 面板：同一份 HTML，由 `native/shell/main.cjs` 的 Electron 壳承载；已在 macOS 上逐项验证窗口、桥和回答帧。
- 浏览器原型与 `native/panel.html` 共用样式与交互；沙箱环境里无法用 headless 浏览器截图。
