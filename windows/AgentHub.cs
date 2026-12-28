using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("AgentHub")]
[assembly: AssemblyProduct("AgentHub")]
[assembly: AssemblyVersion("1.3.0.0")]
[assembly: AssemblyFileVersion("1.3.0.0")]
[assembly: AssemblyInformationalVersion("1.3.0")]

internal sealed class AgentHub : Form
{
    const string Origin = "http://127.0.0.1:48739";
    const string AppVersion = "1.3.0";
    readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
    readonly object logLock = new object();
    readonly List<DateTime> restartTimes = new List<DateTime>();
    Process engine;
    string launchToken = "";
    string expectedProof = "";
    bool started, closing, webReady;

    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool owner;
        using (var gate = new Mutex(true, @"Local\AgentHub.Desktop", out owner)) {
            if (!owner) {
                MessageBox.Show("AgentHub 已经打开，请从任务栏切回。", "AgentHub");
                return;
            }
            Application.Run(new AgentHub());
        }
    }

    AgentHub()
    {
        Text = "AgentHub";
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        MinimumSize = new Size(830, 600);
        var area = Screen.PrimaryScreen.WorkingArea;
        Size = new Size(Math.Min(1370,area.Width-40), Math.Min(900,area.Height-40));
        Controls.Add(view);
        Shown += Start;
        FormClosing += Stop;
    }

    static string DataDir()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AgentHub");
    }

    static string LogPath()
    {
        string dir = Path.Combine(DataDir(), "logs");
        Directory.CreateDirectory(dir);
        return Path.Combine(dir, "engine.log");
    }

    void AppendLog(string message)
    {
        try {
            lock (logLock) {
                string file = LogPath();
                if (File.Exists(file) && new FileInfo(file).Length >= 2 * 1024 * 1024) {
                    string rotated = file + ".1";
                    if (File.Exists(rotated)) File.Delete(rotated);
                    File.Move(file, rotated);
                }
                File.AppendAllText(file, "[" + DateTime.UtcNow.ToString("o") + "] [win32] " + message + Environment.NewLine, Encoding.UTF8);
            }
        } catch { }
    }

    static string GenerateLaunchToken()
    {
        var bytes = new byte[32];
        using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
        var sb = new StringBuilder(64);
        foreach (var b in bytes) sb.Append(b.ToString("x2"));
        return sb.ToString();
    }

    static string Sha256Hex(string text)
    {
        using (var sha = SHA256.Create()) {
            var hash = sha.ComputeHash(Encoding.UTF8.GetBytes(text));
            var sb = new StringBuilder(64);
            foreach (var b in hash) sb.Append(b.ToString("x2"));
            return sb.ToString();
        }
    }

    // Restrict external browser handoff to official GitHub releases and local loopback previews.
    static bool IsAllowedExternalUrl(string raw)
    {
        Uri parsed;
        if (!Uri.TryCreate(raw, UriKind.Absolute, out parsed)) return false;
        if (parsed.Scheme == Uri.UriSchemeHttps && Array.IndexOf(new [] { "auth.openai.com", "chatgpt.com", "accounts.x.ai", "grok.com", "cursor.com", "www.cursor.com", "auth.cursor.com", "developers.openai.com", "code.claude.com","claude.ai","platform.claude.com","console.anthropic.com", "antigravity.google" },parsed.Host)>=0) return true;
        if (parsed.Scheme == Uri.UriSchemeHttps && string.Equals(parsed.Host, "github.com", StringComparison.OrdinalIgnoreCase) && parsed.AbsolutePath.StartsWith("/Bniya-cn/AgentHub/", StringComparison.Ordinal)) {
            return true;
        }
        if (parsed.Scheme == Uri.UriSchemeHttp && parsed.Host == "127.0.0.1" && parsed.Port > 0) {
            return true;
        }
        return false;
    }

    async Task<bool> VerifyHealthHandshake()
    {
        using (var client = new HttpClient { Timeout = TimeSpan.FromSeconds(2) }) {
            for (int i = 0; i < 30; i++) {
                if (closing) return false;
                try {
                    string body = await client.GetStringAsync(Origin + "/health");
                    if (body.Contains("\"app\":\"AgentHub-M4\"")
                        && body.Contains("\"version\":\"" + AppVersion + "\"")
                        && body.Contains("\"tokenProof\":\"" + expectedProof + "\"")) {
                        return true;
                    }
                } catch { }
                await Task.Delay(200);
            }
        }
        return false;
    }

    async Task<bool> LaunchEngine()
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string nodeExe = Path.Combine(root, "runtime", "node.exe");
        string serverEntry = Path.Combine(root, "engine", "server.mjs");
        if (!File.Exists(nodeExe) || !File.Exists(serverEntry)) {
            Fail("首次使用依赖检查：缺少内置 Node.js 或服务文件，请确认已完整解压 Windows 压缩包，也可运行 Check.cmd 诊断。");
            return false;
        }
        launchToken = GenerateLaunchToken();
        expectedProof = Sha256Hex("agenthub-health:" + launchToken);
        var proc = new Process();
        var info = new ProcessStartInfo(nodeExe,"server.mjs") {
            WorkingDirectory = Path.Combine(root,"engine"),
            CreateNoWindow = true, UseShellExecute = false,
            RedirectStandardInput = true, RedirectStandardOutput = true,
            RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        info.EnvironmentVariables["AGENTHUB_DESKTOP"] = "win32";
        info.EnvironmentVariables["AGENTHUB_PORT"] = "48739";
        info.EnvironmentVariables["AGENTHUB_LAUNCH_TOKEN_STDIN"] = "1";
        info.EnvironmentVariables["PATH"] = Path.Combine(root,"runtime")+";"+Environment.GetEnvironmentVariable("PATH");
        proc.StartInfo = info;
        proc.EnableRaisingEvents = true;
        proc.SynchronizingObject = this;
        proc.ErrorDataReceived += (s,e) => {
            if (!string.IsNullOrWhiteSpace(e.Data)) AppendLog("stderr: " + e.Data);
        };
        proc.Exited += async (s,e) => {
            if (closing || proc != engine) return;
            AppendLog("server exited unexpectedly (code=" + proc.ExitCode + ")");
            var cutoff = DateTime.UtcNow.AddMinutes(-10);
            restartTimes.RemoveAll(t => t < cutoff);
            if (restartTimes.Count < 1) {
                restartTimes.Add(DateTime.UtcNow);
                AppendLog("attempting automatic recovery restart");
                if (await LaunchEngine() && webReady && !closing) {
                    var notice = "本机引擎意外退出（退出码 " + proc.ExitCode + "），已自动重启恢复。日志：" + LogPath();
                    EventHandler<CoreWebView2NavigationCompletedEventArgs> onNav = null;
                    onNav = async (ns, ne) => {
                        view.CoreWebView2.NavigationCompleted -= onNav;
                        try {
                            var escaped = notice.Replace("\\", "\\\\").Replace("\"", "\\\"");
                            await view.CoreWebView2.ExecuteScriptAsync("window.__agenthubShellNotice&&window.__agenthubShellNotice(\"" + escaped + "\");");
                        } catch {}
                    };
                    view.CoreWebView2.NavigationCompleted += onNav;
                    view.CoreWebView2.Navigate(Origin + "/");
                }
                return;
            }
            Fail("本机服务意外退出（退出码 " + proc.ExitCode + "）。详细日志已写入：" + Environment.NewLine + LogPath());
        };
        engine = proc;
        started = proc.Start();
        proc.BeginErrorReadLine();
        proc.StandardInput.WriteLine(launchToken);
        proc.StandardInput.Flush();
        AppendLog("launched server pid=" + proc.Id + " version=" + AppVersion);
        var ready = proc.StandardOutput.ReadLineAsync();
        if (await Task.WhenAny(ready,Task.Delay(15000)) != ready || await ready != Origin) {
            AppendLog("engine failed startup stdout handshake");
            Fail("无法启动本机服务，请检查端口 48739 与安装目录，日志位于：" + Environment.NewLine + LogPath());
            return false;
        }
        if (!await VerifyHealthHandshake()) {
            AppendLog("engine failed /health tokenProof handshake");
            Fail("端口 48739 校验失败（可能被旧版本进程占用），日志位于：" + Environment.NewLine + LogPath());
            return false;
        }
        return true;
    }

    async void Start(object sender, EventArgs args)
    {
        try {
            if (!await LaunchEngine()) return;
            if (closing) return;
            var env = await CoreWebView2Environment.CreateAsync(null,Path.Combine(DataDir(),"WebView2"));
            if (closing) return;
            await view.EnsureCoreWebView2Async(env);
            if (closing) return;
            webReady = true;
            view.CoreWebView2.WebMessageReceived += (s,e) => {
                try {
                    if (e.Source != Origin + "/") return;
                    if (e.TryGetWebMessageAsString() == "agenthubToken") {
                        view.CoreWebView2.PostWebMessageAsString("agenthubToken:" + launchToken);
                    }
                } catch { }
            };
            view.CoreWebView2.NavigationStarting += (s,e) => {
                bool allowed = e.Uri == Origin+"/"
                    || e.Uri.StartsWith("blob:"+Origin+"/",StringComparison.Ordinal)
                    || e.Uri.StartsWith(Origin+"/api/artifacts/file",StringComparison.Ordinal);
                if (!allowed) e.Cancel=true;
            };
            view.CoreWebView2.NewWindowRequested += (s,e) => {
                e.Handled=true;
                if (e.IsUserInitiated && IsAllowedExternalUrl(e.Uri)) {
                    try { Process.Start(new ProcessStartInfo(e.Uri) { UseShellExecute = true }); } catch { }
                }
            };
            view.CoreWebView2.Navigate(Origin+"/");
        } catch (WebView2RuntimeNotFoundException) {
            Fail("首次使用依赖检查：未找到 Microsoft Edge WebView2 Runtime。请安装 Evergreen Runtime 后重试。");
        } catch (Exception error) {
            AppendLog("startup exception: " + error);
            Fail("启动失败，请确认完整解压了 Windows 版。"+Environment.NewLine+error.Message);
        }
    }

    void Fail(string message)
    {
        if(closing) return;
        closing = true;
        MessageBox.Show(this,message,"AgentHub",MessageBoxButtons.OK,MessageBoxIcon.Error);
        Close();
    }

    void Stop(object sender,FormClosingEventArgs args)
    {
        closing=true;
        if(started && engine != null && !engine.HasExited) {
            try { engine.StandardInput.Close(); } catch { }
            if (!engine.WaitForExit(5000) && !engine.HasExited) {
                try { engine.Kill(); } catch { }
            }
        }
        try { engine?.Dispose(); } catch { }
    }
}
