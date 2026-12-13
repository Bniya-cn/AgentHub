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
        section("AgentHub", [("隐藏 AgentHub",#selector(NSApplication.hide(_:)),"h"),("退出 AgentHub",#selector(NSApplication.terminate(_:)),"q")])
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

    func start() {
        if service?.isRunning != true {
            let process = Process()
            process.executableURL = URL(fileURLWithPath:"/opt/homebrew/bin/node")
            let engine = Bundle.main.resourceURL!.appendingPathComponent("engine")
            process.currentDirectoryURL = engine
            process.arguments = [engine.appendingPathComponent("server.mjs").path]
            var env = ProcessInfo.processInfo.environment
            let bin = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".local/bin").path
            env["PATH"] = bin + ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
            process.environment = env
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            do { try process.run(); service = process }
            catch { failed("启动需要 /opt/homebrew/bin/node，请检查 Homebrew Node。"); return }
        }
        waitUntilReady(30)
    }

    func waitUntilReady(_ remaining: Int) {
        var request = URLRequest(url:endpoint.appendingPathComponent("health"),cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:1)
        request.httpMethod = "GET"
        URLSession.shared.dataTask(with:request) { [weak self] data,_,_ in
            let ready = (try? JSONSerialization.jsonObject(with:data ?? Data()) as? [String:String])?["app"] == "AgentHub-M4"
            DispatchQueue.main.async {
                guard let self else { return }
                if ready {
                    self.connected = true
                    self.web.load(URLRequest(url:self.endpoint))
                } else if remaining > 0 {
                    DispatchQueue.main.asyncAfter(deadline:.now()+0.18){self.waitUntilReady(remaining-1)}
                } else { self.failed("本机服务暂时无法启动，请检查端口 48739。") }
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
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool { true }
    func applicationWillTerminate(_ notification:Notification) { if service?.isRunning == true {service?.terminate()} }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let picker = NSOpenPanel()
        picker.canChooseDirectories = parameters.allowsDirectories
        picker.canChooseFiles = !parameters.allowsDirectories
        picker.allowsMultipleSelection = parameters.allowsMultipleSelection
        picker.beginSheetModal(for:window) { result in completionHandler(result == .OK ? picker.urls : nil) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload && action.request.url?.scheme=="blob" { decisionHandler(.download) }
        else { decisionHandler(action.request.url==endpoint ? .allow : .cancel) }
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
