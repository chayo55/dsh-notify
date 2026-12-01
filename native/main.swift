import AppKit
import WebKit

private let panelWidth: CGFloat = 520

/// Non-activating panel: it can become key (for keyboard handling) without
/// activating this accessory app or stealing the foreground app's activation.
final class PanelWindow: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

final class PanelWebView: WKWebView {
    // Let the very first click reach the page even while the panel is not key.
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private var window: PanelWindow!
    private var web: PanelWebView!
    private var screen: NSScreen = NSScreen.main ?? NSScreen.screens[0]
    private var contentHeight: CGFloat = 220
    private var shown = false
    private var pendingShow = false
    private var pageReady = false
    private var deferredFrames: [String] = []
    private var htmlPath = ""
    private var demoMode = false
    private var demoDuration: TimeInterval = 900
    private var startItem: Int?
    private var startPage = 0

    // MARK: - Process plumbing

    private func debug(_ text: String) {
        let line = "[panel] \(text)\n"
        if let data = line.data(using: .utf8) {
            FileHandle.standardError.write(data)
        }
    }

    private func writeFrame(_ object: [String: Any]) {
        guard
            let data = try? JSONSerialization.data(withJSONObject: object),
            let text = String(data: data, encoding: .utf8),
            let bytes = (text + "\n").data(using: .utf8)
        else { return }
        FileHandle.standardOutput.write(bytes)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        parseArguments()
        buildWindow()

        let url = URL(fileURLWithPath: htmlPath)
        debug("launch html=\(htmlPath) demo=\(demoMode)")
        web.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())

        startStdinReader()

        if demoMode {
            DispatchQueue.main.asyncAfter(deadline: .now() + demoDuration) {
                self.debug("demo duration reached")
                NSApp.terminate(nil)
            }
        }
    }

    private func startStdinReader() {
        Thread.detachNewThread { [weak self] in
            while let line = readLine(strippingNewline: true) {
                guard let self else { return }
                if line.trimmingCharacters(in: .whitespaces).isEmpty { continue }
                DispatchQueue.main.async { self.receive(line: line) }
            }
            DispatchQueue.main.async {
                self?.debug("stdin closed")
                NSApp.terminate(nil)
            }
        }
    }

    private func receive(line: String) {
        guard
            let data = line.data(using: .utf8),
            let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let type = object["t"] as? String
        else {
            debug("bad stdin frame: \(line.prefix(200))")
            return
        }

        switch type {
        case "show":
            pendingShow = true
            if let item = object["item"] as? [String: Any],
               let kind = item["kind"] as? String {
                playSound(for: kind)
            }
            evaluate(line)
        case "hide":
            pendingShow = false
            evaluate(line)
            hide()
        case "demo":
            evaluate(line)
        case "quit":
            NSApp.terminate(nil)
        default:
            debug("unknown stdin frame \(type)")
        }
    }

    private func playSound(for kind: String) {
        let interactive = kind == "question" || kind == "approval" || kind == "plan-review"
        let name = interactive ? "Glass" : "Tink"
        if let sound = NSSound(named: name) {
            sound.play()
        } else {
            NSSound.beep()
        }
    }

    private func evaluate(_ line: String) {
        guard pageReady else {
            if deferredFrames.count < 20 { deferredFrames.append(line) }
            return
        }
        web.evaluateJavaScript("window.panel && window.panel.receive(\(line))", completionHandler: nil)
    }

    // MARK: - Setup

    private func parseArguments() {
        let exeDir = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
        htmlPath = exeDir.appendingPathComponent("panel.html").path

        var i = 1
        let args = CommandLine.arguments
        while i < args.count {
            switch args[i] {
            case "--html" where i + 1 < args.count:
                htmlPath = args[i + 1]
                i += 1
            case "--demo":
                demoMode = true
            case "--duration" where i + 1 < args.count:
                demoDuration = TimeInterval(Double(args[i + 1]) ?? 900)
                i += 1
            case "--item" where i + 1 < args.count:
                startItem = Int(args[i + 1])
                demoMode = true
                i += 1
            case "--page" where i + 1 < args.count:
                startPage = Int(args[i + 1]) ?? 0
                i += 1
            default:
                break
            }
            i += 1
        }
    }

    private func buildWindow() {
        let frame = NSRect(x: 0, y: 0, width: panelWidth, height: contentHeight)
        window = PanelWindow(
            contentRect: frame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        window.level = .statusBar
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = true
        window.isMovable = false
        window.isMovableByWindowBackground = false
        window.hidesOnDeactivate = false
        window.isFloatingPanel = true
        window.becomesKeyOnlyIfNeeded = false
        window.animationBehavior = .none
        window.isReleasedWhenClosed = false

        let effect = NSVisualEffectView(frame: frame)
        let dark = NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        effect.material = dark ? .hudWindow : .popover
        effect.blendingMode = .behindWindow
        effect.state = .active
        effect.wantsLayer = true
        effect.layer?.cornerRadius = 18
        effect.layer?.cornerCurve = .continuous
        effect.layer?.masksToBounds = true
        window.contentView = effect

        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "bridge")
        config.suppressesIncrementalRendering = false
        config.websiteDataStore = .nonPersistent()

        web = PanelWebView(frame: effect.bounds, configuration: config)
        web.autoresizingMask = [.width, .height]
        web.navigationDelegate = self
        if #available(macOS 12.0, *) {
            web.underPageBackgroundColor = .clear
        }
        web.layer?.backgroundColor = NSColor.clear.cgColor
        web.layer?.isOpaque = false
        // WKWebView always paints its own background; the private setter is the
        // only way to let the NSVisualEffectView behind it show through.
        let transparent = NSSelectorFromString("_setDrawsBackground:")
        if web.responds(to: transparent) {
            web.perform(transparent, with: NSNumber(value: false))
        } else {
            debug("web transparency setter unavailable")
        }
        effect.addSubview(web)
    }

    // MARK: - Window geometry & animation

    private func targetFrame(for height: CGFloat) -> NSRect {
        let visible = screen.visibleFrame
        let maxHeight = max(160, visible.height * 0.72)
        let h = min(max(height, 96), maxHeight)
        return NSRect(
            x: visible.midX - panelWidth / 2,
            y: visible.maxY - 8 - h,
            width: panelWidth,
            height: h
        )
    }

    private func show() {
        guard !shown else {
            resize()
            return
        }
        pendingShow = false
        let target = targetFrame(for: contentHeight)
        var start = target
        start.origin.y = screen.frame.maxY + 30

        window.setFrame(start, display: false)
        window.orderFrontRegardless()
        window.invalidateShadow()
        shown = true

        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.46
            context.timingFunction = CAMediaTimingFunction(controlPoints: 0.34, 1.32, 0.52, 1.0)
            window.animator().setFrame(target, display: true)
        } completionHandler: {
            self.window.invalidateShadow()
        }
    }

    private func resize() {
        let target = targetFrame(for: contentHeight)
        guard shown else {
            window.setFrame(target, display: false)
            return
        }
        guard abs(window.frame.height - target.height) > 0.5 else { return }

        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.20
            context.timingFunction = CAMediaTimingFunction(controlPoints: 0.30, 0.90, 0.30, 1.0)
            window.animator().setFrame(target, display: true)
        } completionHandler: {
            self.window.invalidateShadow()
        }
    }

    private func hide() {
        guard shown else { return }
        shown = false
        let frame = window.frame
        var end = frame
        end.origin.y = screen.frame.maxY + 30
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.24
            context.timingFunction = CAMediaTimingFunction(controlPoints: 0.4, 0.0, 1.0, 1.0)
            window.animator().setFrame(end, display: true)
        } completionHandler: {
            self.window.orderOut(nil)
        }
    }

    // MARK: - Navigation

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        debug("didFinish")
        pageReady = true
        writeFrame(["t": "ready"])
        for line in deferredFrames {
            evaluate(line)
        }
        deferredFrames.removeAll()

        if demoMode {
            if let item = startItem {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
                    guard let self else { return }
                    self.web.evaluateJavaScript(
                        "window.panel && window.panel.showIndex(\(item), \(self.startPage))",
                        completionHandler: nil
                    )
                }
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
                    self?.web.evaluateJavaScript("window.panel && window.panel.startDemo()", completionHandler: nil)
                }
            }
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        debug("didFail \(error)")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        debug("didFailProvisional \(error)")
    }

    // MARK: - Page bridge

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard
            message.name == "bridge",
            let body = message.body as? [String: Any],
            let type = body["t"] as? String
        else { return }

        switch type {
        case "height":
            let h = (body["h"] as? NSNumber)?.doubleValue ?? 220
            contentHeight = CGFloat(h)
            if pendingShow && !shown {
                show()
            } else if shown {
                resize()
            }
        case "answer", "approval", "close", "jump", "timeout":
            writeFrame(body)
        case "quit":
            if demoMode { NSApp.terminate(nil) }
        default:
            break
        }
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
