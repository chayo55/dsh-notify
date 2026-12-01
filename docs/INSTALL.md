# 安装与排障

## 前置条件

- DSH Desktop `0.2.2` 或更新的桌面版。
- macOS 11+ / Windows 10 1809+ / 有图形会话的 Linux。
- 磁盘：macOS 约 2 MB；Windows/Linux 额外约 300 MB（Electron 运行时）。

## 安装

在 DSH 里打开 **插件 → 添加插件**，输入：

```
@chayo55/dsh-notify
```

安装完成后启用 **通知面板**。如果界面提示需要重启，重启 DSH。

### CLI 方式

```sh
dsh plugin --profile desktop add @chayo55/dsh-notify
```

这条命令会同时把 bundle 加入 profile；重启 DSH 即可。

macOS 桌面版如果没有把 `dsh` 放进 PATH，可以使用 App 内的 CLI：

```sh
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" \
  plugin --profile desktop add @chayo55/dsh-notify
```

### Windows / Linux 的 Electron 依赖

主包把 Electron 运行时放在可选依赖 `@chayo55/dsh-notify-electron` 里，只有 Windows / Linux 会安装它。首次安装会从 GitHub Releases 下载 Electron；如果下载失败：

1. 设置镜像后重新安装：

   ```sh
   # macOS / Linux
   export ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/

   # PowerShell
   $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
   ```

2. 确认可选依赖存在：

   ```sh
   npm ls @chayo55/dsh-notify-electron
   ```

   如果没有，删除后重装插件：

   ```sh
   dsh plugin --profile desktop remove @chayo55/dsh-notify
   dsh plugin --profile desktop add @chayo55/dsh-notify
   ```

## 验证

- 切到别的应用，让当前任务跑完；应出现顶部居中的完成卡片。
- 在 DSH 里发一个需要选择的问题，然后切走；应出现提问卡片，点选项可以直接提交。
- 点卡片空白处应跳回对应会话。
- macOS 可以检查 helper 是否随包带出：

  ```sh
  file ~/.dsh/profiles/desktop/node_modules/@chayo55/dsh-notify/native/bin/DSHPanel
  ```

  应显示 `Mach-O universal binary`，包含 `x86_64` 与 `arm64`。

## 排障

### 完全没有面板

1. 确认插件已启用，并且 DSH 已重启（Host 代码变更需要重启；只有客户端代码会热更新）。
2. 查看 DSH 日志里 `[dsh-notify]` 开头的行：
   - `no panel shell for ...`：平台不支持，或 `DSH_NOTIFY_SHELL=none`。
   - `panel shell unavailable`：壳启动失败，后面通常带原因。
   - `no Electron runtime ...`：Windows/Linux 可选依赖没装上，按上面的镜像步骤重装。
3. macOS 检查 `native/bin/DSHPanel` 是否存在；缺失时 Host 会尝试 `xcrun swiftc`，需要 Xcode CLT。
4. Windows/Linux 第一次启动 Electron 需要 1–2 秒；等待一下再判断。

### 面板出现但点不动 / 键盘无效

- 弹出时面板故意不抢焦点。Windows/Linux 上先点击面板，它才会激活并接收键盘；这是平台限制。
- macOS 原生面板可以直接点击；若仍无效，检查是否有其他置顶窗口或全屏应用覆盖。

### 面板被其他窗口盖住

- Windows：面板使用 `screen-saver` 置顶级别，通常可覆盖最大化与无边框全屏；独占全屏游戏无法保证。
- Linux：X11 一般可用；Wayland 下 GNOME 可能忽略客户端置顶，KDE / Sway 通常正常。可先切到 X11 会话验证。

### 没有声音

面板用 WebAudio 合成提示音，不依赖文件。检查系统输出设备、音量，以及是否启用了静音。部分 Linux 桌面需要 PulseAudio/PipeWire 正常。

### 重复提醒 / 不提醒

- 目标会话有焦点时不弹；完成事件有 1.5 秒去抖。
- 多个页面同时打开时桌面窗口优先，浏览器页面会等待接管。
- 关闭面板只隐藏；切到别的任务后仍未处理会再提醒一次。

### 重置

```sh
rm -rf ~/.dsh/cache/dsh-notify
```

会清掉 macOS 兜底编译产物与 Electron profile；不会改动插件或会话数据。

## 卸载

在插件页卸载，或：

```sh
dsh plugin --profile desktop remove @chayo55/dsh-notify
```

然后重启 DSH。缓存目录可以按上面的方式手动删除。
