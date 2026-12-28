import Cocoa
import CryptoKit
import Security
import WebKit

private final class HealthSessionDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct ActivityCounts: Equatable {
    let pending: Int
    let running: Int

    init?(_ value: Any) {
        guard let input = value as? [String:Any], input.count == 2 else { return nil }
        func count(_ key: String) -> Int? {
            guard let n = input[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
                  let i = Int(exactly:n), i >= 0 else { return nil }
            return i
        }
        guard let pending = count("pending"), let running = count("running") else { return nil }
        self.pending = pending
        self.running = running
    }

    var label: String { "任务动态 · 待处理 \(pending) · 进行中 \(running)" }
    var badge: String { pending > 99 ? "99+" : pending > 0 ? String(pending) : running > 0 ? "•" : "" }
}

enum ShellCommand: String {
    case activity = "__agenthubOpenActivity"
    case find = "__agenthubFind"
    var script: String {
        "typeof window.\(rawValue)==='function' && (window.\(rawValue)(),true)"
    }
}

#if AGENTHUB_LAB
// A separate build identity is required even when the trial is copied beside another bundle.
struct LabRuntime {
    static let identifier = "local.agenthub.lab.singlewindow"
    static let marker = "agenthub-lab-data-1\n"
    static let node = "/opt/homebrew/bin/node"
    let cwd: URL
    let entry: URL
    let port: Int
    var endpoint: URL { URL(string:"http://127.0.0.1:\(port)/")! }
    var log: URL { cwd.appendingPathComponent("logs/engine.log") }

    enum Failure: Error { case wrongBundle, invalidLocation, wrongData, invalidPort, unexpectedFile }

    static func type(_ url: URL) throws -> FileAttributeType {
        let values = try FileManager.default.attributesOfItem(atPath:url.path)
        guard let kind = values[.type] as? FileAttributeType,
              kind == .typeDirectory || (kind == .typeRegular && (values[.referenceCount] as? NSNumber)?.intValue == 1),
              url.resolvingSymlinksInPath().path == url.standardizedFileURL.path else { throw Failure.unexpectedFile }
        return kind
    }

    static func ensureDirectory(_ url: URL) throws {
        let fm = FileManager.default
        if !fm.fileExists(atPath:url.path) {
            try fm.createDirectory(at:url,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
        }
        guard try type(url) == .typeDirectory else { throw Failure.invalidLocation }
    }

    static func readLabel(_ url: URL) throws -> String {
        guard try type(url) == .typeRegular,
              let length = try FileManager.default.attributesOfItem(atPath:url.path)[.size] as? NSNumber,
              length.intValue <= 128 else { throw Failure.wrongData }
        return try String(contentsOf:url,encoding:.utf8)
    }

    static func prepare(appURL: URL, resourceURL: URL?, identifier: String?) throws -> LabRuntime {
        guard identifier == Self.identifier, appURL.pathExtension == "app",
              try type(appURL) == .typeDirectory,
              let resources = resourceURL,
              resources.path == appURL.appendingPathComponent("Contents/Resources").path else { throw Failure.wrongBundle }
        let entry = resources.appendingPathComponent("LabKit/quality/fixture/desktop.mjs")
        guard try type(entry) == .typeRegular else { throw Failure.wrongBundle }

        let fm = FileManager.default
        let root = appURL.deletingLastPathComponent().appendingPathComponent("AgentHub Lab Data",isDirectory:true)
        try ensureDirectory(root)
        let runName = "run-studio-desktop"
        for name in try fm.contentsOfDirectory(atPath:root.path) {
            let kind = try type(root.appendingPathComponent(name))
            guard (name == ".DS_Store" && kind == .typeRegular) ||
                  (name == runName && kind == .typeDirectory) else { throw Failure.wrongData }
        }
        let cwd = root.appendingPathComponent(runName,isDirectory:true)
        try ensureDirectory(cwd)
        let labels = try fm.contentsOfDirectory(atPath:cwd.path)
        let mark = cwd.appendingPathComponent(".agenthub-lab-data")
        if labels.isEmpty { try Data(marker.utf8).write(to:mark,options:.withoutOverwriting) }
        guard try readLabel(mark) == marker else { throw Failure.wrongData }
        let folders = ["home","tmp","logs","data","capsule"]
        let files = [".agenthub-lab-data",".DS_Store","lab-port",".lab-writer.lock",".lab-probe"]
        for name in labels {
            let kind = try type(cwd.appendingPathComponent(name))
            guard (folders.contains(name) && kind == .typeDirectory) ||
                  (files.contains(name) && kind == .typeRegular) else { throw Failure.wrongData }
        }
        for name in ["home","tmp","logs"] { try ensureDirectory(cwd.appendingPathComponent(name,isDirectory:true)) }
        let portURL = cwd.appendingPathComponent("lab-port")
        if !labels.contains("lab-port") {
            try Data("\(Int.random(in:52000...60999))\n".utf8).write(to:portURL,options:.withoutOverwriting)
        }
        let value = try readLabel(portURL)
        guard let port = Int(value.dropLast()), (52000...60999).contains(port), "\(port)\n" == value else {
            throw Failure.invalidPort
        }
        let runtime = LabRuntime(cwd:cwd,entry:entry,port:port)
        try runtime.validateLogs()
        return runtime
    }

    func validateLogs() throws {
        let directory = log.deletingLastPathComponent()
        guard try Self.type(directory) == .typeDirectory else { throw Failure.unexpectedFile }
        for name in try FileManager.default.contentsOfDirectory(atPath:directory.path) {
            guard try Self.type(directory.appendingPathComponent(name)) == .typeRegular else { throw Failure.unexpectedFile }
        }
    }

    func configure(_ process: Process) {
        process.executableURL = URL(fileURLWithPath:Self.node)
        process.currentDirectoryURL = cwd
        process.arguments = [entry.path, String(port)]
        let home = cwd.appendingPathComponent("home").path, tmp = cwd.appendingPathComponent("tmp").path
        process.environment = [
            "HOME":home,"TMPDIR":tmp,"TMP":tmp,"TEMP":tmp,"PATH":"/usr/bin:/bin:/opt/homebrew/bin",
            "LANG":"en_US.UTF-8","AGENTHUB_DATA":cwd.appendingPathComponent("data").path,
            "AGENTHUB_DESKTOP":"darwin","AGENTHUB_LAUNCH_TOKEN_STDIN":"1",
            "GIT_CONFIG_NOSYSTEM":"1","GIT_CONFIG_GLOBAL":"/dev/null","GIT_TERMINAL_PROMPT":"0"
        ]
    }
}
#endif

#if !AGENTHUB_NATIVE_CHECKS
@main
#endif
@MainActor
final class Desktop: NSObject, NSApplicationDelegate, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    static func main() {
        let app = NSApplication.shared
        let delegate = Desktop()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        withExtendedLifetime(delegate) { app.run() }
    }

    #if AGENTHUB_LAB
    static let displayName = "AgentHub Lab"
    var trial: LabRuntime?
    var endpoint: URL? { trial?.endpoint }
    #else
    static let displayName = "AgentHub"
    let endpoint = URL(string:"http://127.0.0.1:48739/")
    #endif
    var statusItem: NSStatusItem?
    weak var activityItem: NSMenuItem?
    var activityCounts: ActivityCounts?
    var pendingCommand: ShellCommand?
    var awaitingShutdown = false
    private var shutdownTimer: Timer?
    var healthGeneration: UInt = 0
    var healthRequest: URLSessionDataTask?
    let expectedVersion = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "1.3.0"
    var service: Process?
    var stdinPipe: Pipe?
    var stderrPipe: Pipe?
    var launchToken: String = ""
    var expectedTokenProof: String = ""
    var window: NSWindow!
    var web: WKWebView!
    var connected = false
    var terminating = false
    var restartTimestamps: [Date] = []
    var pendingRestartNotice: String?

    static func generateLaunchToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { return "" }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    static func sha256Hex(_ text: String) -> String {
        let digest = SHA256.hash(data: Data(text.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    func logFileURL() -> URL {
        #if AGENTHUB_LAB
        return trial?.log ?? URL(fileURLWithPath:"/dev/null")
        #else
        let fm = FileManager.default
        let base = fm.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/AgentHub-M2/logs", isDirectory: true)
        try? fm.createDirectory(at: base, withIntermediateDirectories: true)
        return base.appendingPathComponent("engine.log")
        #endif
    }

    func appendLog(_ message: String) {
        #if AGENTHUB_LAB
        guard let trial, (try? trial.validateLogs()) != nil else { return }
        #endif
        let url = logFileURL()
        let fm = FileManager.default
        if let attrs = try? fm.attributesOfItem(atPath: url.path),
           let size = attrs[.size] as? NSNumber,
           size.int64Value >= 2 * 1024 * 1024 {
            let rotated = url.deletingLastPathComponent().appendingPathComponent("engine.log.1")
            try? fm.removeItem(at: rotated)
            try? fm.moveItem(at: url, to: rotated)
        }
        let stamp = ISO8601DateFormatter().string(from: Date())
        let line = "[\(stamp)] [macOS] \(message)\n"
        guard let data = line.data(using: .utf8) else { return }
        if fm.fileExists(atPath: url.path), let handle = try? FileHandle(forWritingTo: url) {
            _ = try? handle.seekToEnd()
            try? handle.write(contentsOf: data)
            try? handle.close()
        } else {
            try? data.write(to: url, options: .atomic)
        }
    }

    @objc func showWorkbench() {
        guard !terminating, let window else { return }
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        #if !AGENTHUB_NATIVE_CHECKS
        NSApp.activate(ignoringOtherApps:true)
        #endif
    }

    @objc func hideWorkbench() {
        guard !terminating, let window else { return }
        window.orderOut(nil)
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if terminating || sender !== window { return true }
        hideWorkbench()
        return false
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showWorkbench()
        return false
    }

    @objc func openActivity() { requestCommand(.activity) }
    @objc func openFind() { requestCommand(.find) }

    func requestCommand(_ command: ShellCommand) {
        guard !terminating else { return }
        showWorkbench()
        pendingCommand = command
        dispatchPendingCommand()
    }

    func dispatchPendingCommand() {
        guard !terminating, connected, service?.isRunning == true, let web,
              web.url == endpoint, !web.isLoading, let command = pendingCommand else { return }
        pendingCommand = nil
        let proof = expectedTokenProof
        web.evaluateJavaScript(command.script) { [weak self] result, _ in
            guard let self, !self.terminating, self.expectedTokenProof == proof else { return }
            if result as? Bool != true && self.pendingCommand == nil { self.pendingCommand = command }
        }
    }

    func makeStatusMenu() -> NSMenu {
        let menu = NSMenu(title: Self.displayName)
        let show = menu.addItem(withTitle:"打开工作台",action:#selector(showWorkbench),keyEquivalent:"")
        show.target = self
        let activity = menu.addItem(withTitle:activityCounts?.label ?? "任务动态",action:#selector(openActivity),keyEquivalent:"")
        activity.target = self
        activityItem = activity
        let find = menu.addItem(withTitle:"查找当前对话…",action:#selector(openFind),keyEquivalent:"")
        find.target = self
        menu.addItem(.separator())
        let hide = menu.addItem(withTitle:"收起到菜单栏",action:#selector(hideWorkbench),keyEquivalent:"")
        hide.target = self
        let quit = menu.addItem(withTitle:"退出 " + Self.displayName,action:#selector(NSApplication.terminate(_:)),keyEquivalent:"")
        quit.target = NSApp
        return menu
    }

    func installStatusItem() {
        guard statusItem == nil else { return }
        let item = NSStatusBar.system.statusItem(withLength:NSStatusItem.variableLength)
        item.menu = makeStatusMenu()
        let image = NSImage(systemSymbolName:"bubble.left.and.bubble.right",accessibilityDescription:Self.displayName)
        image?.isTemplate = true
        item.button?.image = image
        item.button?.imagePosition = .imageLeading
        statusItem = item
        updateActivity(nil)
    }

    func updateActivity(_ counts: ActivityCounts?) {
        activityCounts = counts
        let title = counts?.label ?? "任务动态"
        activityItem?.title = title
        if let button = statusItem?.button {
            button.title = button.image == nil ? Self.displayName : counts?.badge ?? ""
            button.toolTip = Self.displayName + " · " + title
            button.setAccessibilityLabel(button.toolTip)
        }
    }

    func configureMenu() {
        let menu = NSMenu()
        func section(_ name: String, _ items: [(String, Selector, String)]) {
            let header = menu.addItem(withTitle:name,action:nil,keyEquivalent:"")
            let sub = NSMenu(title:name)
            for (text, action, key) in items {
                let item = sub.addItem(withTitle:text,action:action,keyEquivalent:key)
                if [#selector(openActivity),#selector(openFind),#selector(hideWorkbench),#selector(showWorkbench),
                    #selector(openDiagnostics),#selector(checkForUpdates),#selector(openLogFolder),#selector(reloadPage)].contains(action) {
                    item.target = self
                }
            }
            header.submenu = sub
        }
        var actions: [(String, Selector, String)] = []
        #if !AGENTHUB_LAB
        actions += [
            ("依赖诊断…",#selector(openDiagnostics),""),
            ("检查更新…",#selector(checkForUpdates),""),
            ("打开日志目录",#selector(openLogFolder),"")
        ]
        #endif
        actions += [
            ("收起到菜单栏",#selector(hideWorkbench),"h"),
            ("退出 " + Self.displayName,#selector(NSApplication.terminate(_:)),"q")
        ]
        section(Self.displayName,actions)
        section("编辑", [("撤销",Selector(("undo:")),"z"),("剪切",#selector(NSText.cut(_:)),"x"),("复制",#selector(NSText.copy(_:)),"c"),("粘贴",#selector(NSText.paste(_:)),"v"),("全选",#selector(NSText.selectAll(_:)),"a"),("查找当前对话…",#selector(openFind),"f")])
        section("窗口", [("打开工作台",#selector(showWorkbench),""),("任务动态",#selector(openActivity),""),("最小化",#selector(NSWindow.performMiniaturize(_:)),"m"),("重新载入",#selector(reloadPage),"r"),("收起到菜单栏",#selector(hideWorkbench),"w")])
        NSApp.mainMenu = menu
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        configureMenu()
        installStatusItem()
        let frame = NSScreen.main?.visibleFrame ?? NSRect(x:0,y:0,width:1280,height:800)
        let size = NSRect(x:0,y:0,width:min(1370,frame.width-50),height:min(880,frame.height-75))
        window = NSWindow(contentRect:size,styleMask:[.titled,.resizable,.closable,.miniaturizable],backing:.buffered,defer:false)
        window.delegate = self
        window.title = Self.displayName
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width:830,height:600)
        let config = WKWebViewConfiguration()
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "agenthubToken")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "agenthubActivity")
        web = WKWebView(frame:size, configuration: config)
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
        #if AGENTHUB_LAB
        return FileManager.default.isExecutableFile(atPath:LabRuntime.node) ? LabRuntime.node : nil
        #else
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
        #endif
    }

    func start() {
        guard !terminating else { return }
        if service?.isRunning != true {
            #if AGENTHUB_LAB
            do {
                trial = try LabRuntime.prepare(appURL:Bundle.main.bundleURL,resourceURL:Bundle.main.resourceURL,
                                               identifier:Bundle.main.bundleIdentifier)
            } catch {
                failed("试用包或独立资料夹校验失败。请将完整试用包移到可写的独立目录，保留原有资料。")
                return
            }
            #endif
            guard let nodePath = resolveNodePath() else {
                #if AGENTHUB_LAB
                failed("此试用包需要 /opt/homebrew/bin/node 中现有的 Node.js 26。未安装任何软件。")
                #else
                failed("首次使用依赖检查：未检测到本机 Node.js（推荐 Node.js 26+）。请在终端运行 brew install node 后点击「重试」。")
                #endif
                return
            }
            connected = false
            launchToken = Desktop.generateLaunchToken()
            guard !launchToken.isEmpty else { failed("无法建立本次启动的安全凭据。"); return }
            expectedTokenProof = Desktop.sha256Hex("agenthub-health:" + launchToken)
            let process = Process()
            #if AGENTHUB_LAB
            guard let trial else { return }
            trial.configure(process)
            #else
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
            env["AGENTHUB_DESKTOP"] = "darwin"
            env["AGENTHUB_LAUNCH_TOKEN_STDIN"] = "1"
            process.environment = env
            #endif

            let inPipe = Pipe()
            let errPipe = Pipe()
            process.standardInput = inPipe
            process.standardOutput = FileHandle.nullDevice
            process.standardError = errPipe
            errPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
                let data = handle.availableData
                guard !data.isEmpty, let text = String(data: data, encoding: .utf8) else { return }
                let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    Task { @MainActor in self?.appendLog("stderr: \(trimmed)") }
                }
            }
            process.terminationHandler = { [weak self] proc in
                errPipe.fileHandleForReading.readabilityHandler = nil
                let status = proc.terminationStatus
                let reason = proc.terminationReason.rawValue
                Task { @MainActor in
                    self?.handleServiceExit(proc, status: status, reason: reason)
                }
            }

            do {
                try process.run()
                service = process
                stdinPipe = inPipe
                stderrPipe = errPipe
                if let tokenData = (launchToken + "\n").data(using: .utf8) {
                    try inPipe.fileHandleForWriting.write(contentsOf:tokenData)
                }
                appendLog("launched server pid=\(process.processIdentifier) version=\(expectedVersion)")
            } catch {
                if service === process {
                    service = nil
                    try? inPipe.fileHandleForWriting.close()
                    if process.isRunning { process.terminate() }
                }
                appendLog("failed to spawn server: \(error.localizedDescription)")
                failed("无法启动本机 Node.js 服务（" + nodePath + "），请检查 Node.js 安装状态。")
                return
            }
        }
        healthRequest?.cancel()
        healthGeneration &+= 1
        waitUntilReady(40,generation:healthGeneration)
    }

    func handleServiceExit(_ dead: Process, status: Int32, reason: Int) {
        guard dead === service else { return }
        if terminating { finishShutdown(); return }
        healthGeneration &+= 1
        healthRequest?.cancel()
        healthRequest = nil
        launchToken = ""
        expectedTokenProof = ""
        let wasConnected = connected
        connected = false
        updateActivity(nil)
        try? stdinPipe?.fileHandleForWriting.close()
        stdinPipe = nil
        service = nil
        appendLog("server exited unexpectedly (status=\(status), reason=\(reason))")
        #if AGENTHUB_LAB
        if !wasConnected {
            failed("试用引擎未能启动。请先退出其他试用窗口，并确认试用资料夹可写。不会连接其他进程或切换端口。")
            return
        }
        #endif
        let cutoff = Date().addingTimeInterval(-600)
        restartTimestamps = restartTimestamps.filter { $0 > cutoff }
        if restartTimestamps.count < 1 {
            restartTimestamps.append(Date())
            pendingRestartNotice = "本机引擎意外退出（退出码 \(status)），已自动重启恢复。日志：\(logFileURL().path)"
            appendLog("attempting automatic recovery restart")
            start()
            return
        }
        failed("本机服务意外退出（退出码 \(status)）。详细日志已写入：\n\(logFileURL().path)")
    }

    func ownsHealthCheck(_ generation: UInt, process: Process, proof: String) -> Bool {
        !terminating && generation == healthGeneration && service === process &&
            process.isRunning && !proof.isEmpty && proof == expectedTokenProof
    }

    // A delayed completion must never load a new child through an old endpoint.
    func waitUntilReady(_ remaining: Int, generation: UInt) {
        guard let endpoint, let process = service else { return }
        let proof = expectedTokenProof
        guard ownsHealthCheck(generation,process:process,proof:proof) else { return }
        let url = endpoint.appendingPathComponent("health")
        let request = URLRequest(url:url,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:1)
        let ver = expectedVersion
        let session = URLSession(configuration:.ephemeral,delegate:HealthSessionDelegate(),delegateQueue:nil)
        let probe = session.dataTask(with:request) { [weak self] data,response,_ in
            let obj = try? JSONSerialization.jsonObject(with:data ?? Data()) as? [String:Any]
            let ready = (response as? HTTPURLResponse)?.statusCode == 200 && response?.url == url
                && (obj?["app"] as? String) == "AgentHub-M4"
                && (obj?["version"] as? String) == ver
                && (obj?["tokenProof"] as? String) == proof
            DispatchQueue.main.async {
                guard let self, self.ownsHealthCheck(generation,process:process,proof:proof) else { return }
                self.healthRequest = nil
                if ready {
                    self.connected = true
                    self.web.load(URLRequest(url:endpoint))
                } else if remaining > 0 {
                    DispatchQueue.main.asyncAfter(deadline:.now()+0.18) { [weak self] in
                        self?.waitUntilReady(remaining - 1,generation:generation)
                    }
                } else {
                    self.appendLog("health handshake failed or timed out (expected v\(ver))")
                    self.failed("本机服务没有通过身份验证。请检查端口占用及服务状态。日志位于：\n\(self.logFileURL().path)")
                }
            }
        }
        healthRequest = probe
        probe.resume()
        session.finishTasksAndInvalidate()
    }

    func failed(_ reason:String) {
        let a=NSAlert()
        a.messageText="无法连接 " + Self.displayName
        a.informativeText=reason
        a.addButton(withTitle:"重试")
        a.addButton(withTitle:"退出")
        if a.runModal() == .alertFirstButtonReturn { start() } else { NSApp.terminate(nil) }
    }

    @objc func reloadPage() { if connected && service?.isRunning == true { web.reload() } else { start() } }
    @objc func openLogFolder() {
        #if !AGENTHUB_LAB
        NSWorkspace.shared.activateFileViewerSelecting([logFileURL()])
        #endif
    }
    @objc func openDiagnostics() {
        if connected && service?.isRunning == true {
            web.evaluateJavaScript("window.__agenthubOpenDiagnostics && window.__agenthubOpenDiagnostics()", completionHandler: nil)
        } else { start() }
    }
    @objc func checkForUpdates() {
        #if !AGENTHUB_LAB
        if connected && service?.isRunning == true {
            web.evaluateJavaScript("window.__agenthubOpenUpdate && window.__agenthubOpenUpdate()", completionHandler: nil)
        } else { start() }
        #endif
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool { false }

    func endSession() {
        if terminating { return }
        terminating = true
        connected = false
        pendingRestartNotice = nil
        pendingCommand = nil
        healthRequest?.cancel()
        healthRequest = nil
        healthGeneration &+= 1
        expectedTokenProof = ""
        launchToken = ""
        updateActivity(nil)
        if let statusItem { NSStatusBar.system.removeStatusItem(statusItem) }
        statusItem = nil
        activityItem = nil
        web?.configuration.userContentController.removeScriptMessageHandler(forName:"agenthubToken",contentWorld:.page)
        web?.configuration.userContentController.removeScriptMessageHandler(forName:"agenthubActivity",contentWorld:.page)
        try? stdinPipe?.fileHandleForWriting.close()
        stdinPipe = nil
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        endSession()
        guard let service, service.isRunning else { return .terminateNow }
        if !awaitingShutdown {
            awaitingShutdown = true
            // AppKit can wait for this reply inside a nested modal run loop. A main-queue
            // callback cannot drain there when the original quit action is still on the queue.
            let deadline = DispatchTime.now() + 3
            let timer = Timer(fire:Date(timeIntervalSinceNow:0.05),interval:0.05,repeats:true) { [weak self] timer in
                MainActor.assumeIsolated {
                    guard let self, self.awaitingShutdown, self.service === service else {
                        timer.invalidate()
                        return
                    }
                    if service.isRunning {
                        guard DispatchTime.now() >= deadline else { return }
                        service.terminate()
                    }
                    self.finishShutdown()
                }
            }
            shutdownTimer = timer
            RunLoop.main.add(timer,forMode:.common)
            RunLoop.main.add(timer,forMode:.modalPanel)
        }
        return .terminateLater
    }

    func finishShutdown() {
        shutdownTimer?.invalidate()
        shutdownTimer = nil
        if awaitingShutdown {
            awaitingShutdown = false
            NSApp.reply(toApplicationShouldTerminate:true)
        }
    }

    func applicationWillTerminate(_ notification:Notification) {
        endSession()
        shutdownTimer?.invalidate()
        shutdownTimer = nil
        if service?.isRunning == true { service?.terminate() }
    }

    func acceptsBridge(main: Bool, scheme: String, host: String, port: Int, documentURL: URL?) -> Bool {
        guard !terminating, connected, service?.isRunning == true, !launchToken.isEmpty,
              main, let endpoint, documentURL == endpoint else { return false }
        return scheme == "http" && host == "127.0.0.1" && port == endpoint.port
    }

    func bridgeReply(name: String, body: Any) -> (Any?, String?) {
        if name == "agenthubToken", body as? String == "get" { return (launchToken,nil) }
        if name == "agenthubActivity", let counts = ActivityCounts(body) {
            updateActivity(counts)
            dispatchPendingCommand()
            return (true,nil)
        }
        return (nil,"unknown message")
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.webView === web, acceptsBridge(main:message.frameInfo.isMainFrame,
             scheme:origin.protocol,host:origin.host,port:origin.port,documentURL:message.frameInfo.request.url) else {
            replyHandler(nil, "unauthorized origin")
            return
        }
        let (value,error) = bridgeReply(name:message.name,body:message.body)
        replyHandler(value,error)
    }

    // Recover automatically if WebKit's web content process crashes (F40).
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === web, webView.url == endpoint, connected, !terminating else { return }
        dispatchPendingCommand()
        if let notice = pendingRestartNotice {
            pendingRestartNotice = nil
            if let data = try? JSONSerialization.data(withJSONObject: [notice]),
               let arr = String(data: data, encoding: .utf8) {
                let js = "window.__agenthubShellNotice&&window.__agenthubShellNotice(\(arr)[0]);"
                webView.evaluateJavaScript(js, completionHandler: nil)
            }
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard !terminating, webView === web else { return }
        appendLog("WKWebView web content process terminated; reloading")
        if connected && service?.isRunning == true {
            webView.reload()
        } else {
            start()
        }
    }

    // Restrict browser handoff strictly to official GitHub release links or loopback preview URLs.
    func isAllowedExternal(_ url: URL) -> Bool {
        #if AGENTHUB_LAB
        return false
        #else
        if url.scheme == "https", let host = url.host, ["auth.openai.com","chatgpt.com","accounts.x.ai","grok.com","cursor.com","www.cursor.com","auth.cursor.com","developers.openai.com","code.claude.com","claude.ai","platform.claude.com","console.anthropic.com","antigravity.google"].contains(host) { return true }
        if url.scheme == "https" && url.host == "github.com" && url.path.hasPrefix("/Bniya-cn/AgentHub/") {
            return true
        }
        if url.scheme == "http" && url.host == "127.0.0.1" && url.port != nil {
            return true
        }
        return false
        #endif
    }

    func isLoopbackSubframe(_ url: URL, previewSource: URL? = nil) -> Bool {
        #if AGENTHUB_LAB
        guard let endpoint, let previewSource,
              url.scheme == "http", url.host == "127.0.0.1", let port = url.port,
              (1...65535).contains(port), port != 48739, port != endpoint.port,
              url.user == nil, url.password == nil else { return false }
        return previewSource.absoluteString == "http://127.0.0.1:\(port)/"
        #else
        if url.scheme == "about" { return true }
        return url.scheme == "http" && url.host == "127.0.0.1" && url.port != nil
        #endif
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        #if AGENTHUB_LAB
        completionHandler(nil)
        #else
        let picker = NSOpenPanel()
        picker.canChooseDirectories = parameters.allowsDirectories
        picker.canChooseFiles = !parameters.allowsDirectories
        picker.allowsMultipleSelection = parameters.allowsMultipleSelection
        picker.beginSheetModal(for:window) { result in completionHandler(result == .OK ? picker.urls : nil) }
        #endif
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url, isAllowedExternal(url) {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard !terminating, connected, webView === web, let url = action.request.url else { decisionHandler(.cancel); return }
        #if AGENTHUB_LAB
        if action.shouldPerformDownload || action.targetFrame == nil { decisionHandler(.cancel); return }
        #else
        if action.shouldPerformDownload {
            if url.scheme == "blob" || (url.host == "127.0.0.1" && url.port == 48739 && url.path.hasPrefix("/api/artifacts/file")) {
                decisionHandler(.download)
                return
            }
        }
        #endif
        if let target = action.targetFrame, !target.isMainFrame {
            #if AGENTHUB_LAB
            // A user-controlled localhost URL alone never authorizes a new embedded origin.
            let generation = healthGeneration
            let readSource = "document.querySelector('iframe#vctEmbedFrame')?.src || ''"
            webView.evaluateJavaScript(readSource) { [weak self,weak webView] source,_ in
                guard let self, let webView, webView === self.web, webView.url == self.endpoint,
                      !self.terminating, self.connected, self.healthGeneration == generation,
                      let source = source as? String, let preview = URL(string:source),
                      self.isLoopbackSubframe(url,previewSource:preview) else {
                    decisionHandler(.cancel)
                    return
                }
                decisionHandler(.allow)
            }
            #else
            decisionHandler(isLoopbackSubframe(url) ? .allow : .cancel)
            #endif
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
        #if AGENTHUB_LAB
        completionHandler(nil)
        #else
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for:window) { result in completionHandler(result == .OK ? panel.url : nil) }
        #endif
    }
}
