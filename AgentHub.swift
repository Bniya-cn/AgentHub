import Cocoa
import WebKit

@main
@MainActor
final class Desktop: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate {
    static func main() {
        let app = NSApplication.shared
        let delegate = Desktop()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        withExtendedLifetime(delegate) { app.run() }
    }

    let endpoint = URL(string: "http://127.0.0.1:48739/")!
    var service: Process?
    var window: NSWindow!
    var web: WKWebView!
    var connected = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        func section(_ name: String, _ items: [(String, Selector, String)]) {
            let header = menu.addItem(withTitle: name, action: nil, keyEquivalent: "")
            let sub = NSMenu(title: name)
            for (text, action, key) in items { sub.addItem(withTitle: text, action: action, keyEquivalent: key) }
            header.submenu = sub
        }
        section("AgentHub", [
            ("依赖诊断…",#selector(openDiagnostics),""),
            ("检查更新…",#selector(checkForUpdates),""),
            ("隐藏 AgentHub",#selector(NSApplication.hide(_:)),"h"),
            ("退出 AgentHub",#selector(NSApplication.terminate(_:)),"q")
        ])
        section("编辑", [("撤销",Selector(("undo:")),"z"),("剪切",#selector(NSText.cut(_:)),"x"),("复制",#selector(NSText.copy(_:)),"c"),("粘贴",#selector(NSText.paste(_:)),"v"),("全选",#selector(NSText.selectAll(_:)),"a")])
        section("窗口", [("最小化",#selector(NSWindow.performMiniaturize(_:)),"m"),("重新载入",#selector(reloadPage),"r"),("关闭",#selector(NSWindow.performClose(_:)),"w")])
        NSApp.mainMenu = menu
        let frame = NSScreen.main?.visibleFrame ?? NSRect(x:0,y:0,width:1280,height:800)
        let size = NSRect(x:0,y:0,width:min(1370,frame.width-50),height:min(880,frame.height-75))
        window = NSWindow(contentRect:size,styleMask:[.titled,.resizable,.closable,.miniaturizable],backing:.buffered,defer:false)
        window.title = "AgentHub"
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width:830,height:600)
        web = WKWebView(frame:size)
        web.uiDelegate = self
        web.navigationDelegate = self
        window.contentView = web
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        start()
    }

    // Discover Node.js across standard macOS install locations before spawning the local server.
    func resolveNodePath() -> String? {
        let fm = FileManager.default
        if let bundled = Bundle.main.resourceURL?.appendingPathComponent("runtime/node").path,
           fm.isExecutableFile(atPath: bundled) { return bundled }
        var candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node"]
        for dir in [".volta/bin", ".local/bin"] {
            candidates.append(fm.homeDirectoryForCurrentUser.appendingPathComponent(dir + "/node").path)
        }
        if let rawPath = ProcessInfo.processInfo.environment["PATH"] {
            for dir in rawPath.split(separator: ":") {
                let candidate = String(dir) + "/node"
                if !candidates.contains(candidate) { candidates.append(candidate) }
            }
        }
        return candidates.first { fm.isExecutableFile(atPath: $0) }
    }

    func start() {
        if service?.isRunning != true {
            guard let nodePath = resolveNodePath() else {
                failed("首次使用依赖检查：未检测到本机 Node.js（推荐 Node.js 26+）。请在终端运行 brew install node 后点击「重试」。")
                return
            }
            let process = Process()
            process.executableURL = URL(fileURLWithPath: nodePath)
            let engine = Bundle.main.resourceURL!.appendingPathComponent("engine")
            process.currentDirectoryURL = engine
            process.arguments = [engine.appendingPathComponent("server.mjs").path]
            var env = ProcessInfo.processInfo.environment
            let home = FileManager.default.homeDirectoryForCurrentUser
            let nodeDir = URL(fileURLWithPath: nodePath).deletingLastPathComponent().path
            let pathParts = [
                home.appendingPathComponent(".local/bin").path,
                home.appendingPathComponent(".grok/bin").path,
                home.appendingPathComponent("Library/pnpm").path,
                home.appendingPathComponent(".local/share/pnpm").path,
                nodeDir,
                "/opt/homebrew/bin",
                "/usr/local/bin",
                "/usr/bin",
                "/bin",
                "/usr/sbin",
                "/sbin"
            ]
            let inherited = (env["PATH"] ?? "").split(separator: ":").map(String.init).filter { $0.hasPrefix("/") }
            env["PATH"] = (pathParts + inherited).joined(separator: ":")
            process.environment = env
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            do { try process.run(); service = process }
            catch { failed("无法启动本机 Node.js 服务（" + nodePath + "），请检查 Node.js 安装状态。"); return }
        }
        waitUntilReady(35)
    }

    func waitUntilReady(_ remaining: Int) {
        var request = URLRequest(url:endpoint.appendingPathComponent("health"),cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:1)
        request.httpMethod = "GET"
        URLSession.shared.dataTask(with:request) { [weak self] data,_,_ in
            let obj = try? JSONSerialization.jsonObject(with:data ?? Data()) as? [String:Any]
            let ready = (obj?["app"] as? String) == "AgentHub-M4"
            DispatchQueue.main.async {
                guard let self else { return }
                if ready {
                    self.connected = true
                    self.web.load(URLRequest(url:self.endpoint))
                } else if remaining > 0 {
                    DispatchQueue.main.asyncAfter(deadline:.now()+0.18){self.waitUntilReady(remaining-1)}
                } else { self.failed("本机服务暂时无法启动，请检查端口 48739 是否被占用，以及 Node.js 版本是否符合要求。") }
            }
        }.resume()
    }

    func failed(_ reason:String) {
        let a=NSAlert()
        a.messageText="无法连接 AgentHub"
        a.informativeText=reason
        a.addButton(withTitle:"重试")
        a.addButton(withTitle:"退出")
        if a.runModal() == .alertFirstButtonReturn { start() } else { NSApp.terminate(nil) }
    }

    @objc func reloadPage() { if connected && service?.isRunning == true { web.reload() } else { start() } }
    @objc func openDiagnostics() {
        if connected && service?.isRunning == true {
            web.evaluateJavaScript("window.__agenthubOpenDiagnostics && window.__agenthubOpenDiagnostics()", completionHandler: nil)
        } else { start() }
    }
    @objc func checkForUpdates() {
        if connected && service?.isRunning == true {
            web.evaluateJavaScript("window.__agenthubOpenUpdate && window.__agenthubOpenUpdate()", completionHandler: nil)
        } else { start() }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool { true }
    func applicationWillTerminate(_ notification:Notification) { if service?.isRunning == true {service?.terminate()} }

    // Restrict browser handoff strictly to official GitHub release links or loopback preview URLs.
    func isAllowedExternal(_ url: URL) -> Bool {
        if url.scheme == "https", let host = url.host, ["auth.openai.com","chatgpt.com","accounts.x.ai","grok.com","cursor.com","www.cursor.com","auth.cursor.com","developers.openai.com","code.claude.com","antigravity.google"].contains(host) { return true }
        if url.scheme == "https" && url.host == "github.com" && url.path.hasPrefix("/Bniya-cn/AgentHub/") {
            return true
        }
        if url.scheme == "http" && url.host == "127.0.0.1" && url.port != nil {
            return true
        }
        return false
    }

    func isLoopbackSubframe(_ url: URL) -> Bool {
        if url.scheme == "about" { return true }
        return url.scheme == "http" && url.host == "127.0.0.1" && url.port != nil
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let picker = NSOpenPanel()
        picker.canChooseDirectories = parameters.allowsDirectories
        picker.canChooseFiles = !parameters.allowsDirectories
        picker.allowsMultipleSelection = parameters.allowsMultipleSelection
        picker.beginSheetModal(for:window) { result in completionHandler(result == .OK ? picker.urls : nil) }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url, isAllowedExternal(url) {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if action.shouldPerformDownload {
            if url.scheme == "blob" || (url.host == "127.0.0.1" && url.port == 48739 && url.path.hasPrefix("/api/artifacts/file")) {
                decisionHandler(.download)
                return
            }
        }
        if let target = action.targetFrame, !target.isMainFrame {
            decisionHandler(isLoopbackSubframe(url) ? .allow : .cancel)
            return
        }
        if url == endpoint {
            decisionHandler(.allow)
            return
        }
        if action.navigationType == .linkActivated && isAllowedExternal(url) {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }
}
extension Desktop: WKDownloadDelegate {
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {download.delegate=self}
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for:window) { result in completionHandler(result == .OK ? panel.url : nil) }
    }
}
