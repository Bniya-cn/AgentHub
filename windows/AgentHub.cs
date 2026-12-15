using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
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
    readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
    readonly Process engine = new Process();
    bool started, closing;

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

    // Restrict external browser handoff to official GitHub releases and local loopback previews.
    static bool IsAllowedExternalUrl(string raw)
    {
        Uri parsed;
        if (!Uri.TryCreate(raw, UriKind.Absolute, out parsed)) return false;
        if (parsed.Scheme == Uri.UriSchemeHttps && Array.IndexOf(new [] { "auth.openai.com", "chatgpt.com", "accounts.x.ai", "grok.com", "cursor.com", "www.cursor.com", "auth.cursor.com", "developers.openai.com", "code.claude.com", "antigravity.google" },parsed.Host)>=0) return true;
        if (parsed.Scheme == Uri.UriSchemeHttps && string.Equals(parsed.Host, "github.com", StringComparison.OrdinalIgnoreCase) && parsed.AbsolutePath.StartsWith("/Bniya-cn/AgentHub/", StringComparison.Ordinal)) {
            return true;
        }
        if (parsed.Scheme == Uri.UriSchemeHttp && parsed.Host == "127.0.0.1" && parsed.Port > 0) {
            return true;
        }
        return false;
    }

    async void Start(object sender, EventArgs args)
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string nodeExe = Path.Combine(root, "runtime", "node.exe");
        string serverEntry = Path.Combine(root, "engine", "server.mjs");
        if (!File.Exists(nodeExe) || !File.Exists(serverEntry)) {
            Fail("首次使用依赖检查：缺少内置 Node.js 或服务文件，请确认已完整解压 Windows 压缩包，也可运行 Check.cmd 诊断。");
            return;
        }
        string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AgentHub");
        try {
            var info = new ProcessStartInfo(nodeExe,"server.mjs") {
                WorkingDirectory = Path.Combine(root,"engine"),
                CreateNoWindow = true, UseShellExecute = false,
                RedirectStandardInput = true, RedirectStandardOutput = true,
                RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8
            };
            info.EnvironmentVariables["AGENTHUB_DESKTOP"] = "win32";
            info.EnvironmentVariables["AGENTHUB_PORT"] = "48739";
            info.EnvironmentVariables["PATH"] = Path.Combine(root,"runtime")+";"+Environment.GetEnvironmentVariable("PATH");
            engine.StartInfo = info;
            engine.EnableRaisingEvents = true;
            engine.SynchronizingObject = this;
            engine.Exited += (s,e) => {
                if (!closing) Fail("本机服务已退出。请检查端口 48739 是否被占用，或数据目录是否可写。");
            };
            started = engine.Start();
            engine.BeginErrorReadLine();
            var ready = engine.StandardOutput.ReadLineAsync();
            if (await Task.WhenAny(ready,Task.Delay(15000)) != ready || await ready != Origin) {
                Fail("无法启动本机服务，请检查端口 48739 与安装目录，可运行 Check.cmd 诊断。");
                return;
            }
            if (closing) return;
            var env = await CoreWebView2Environment.CreateAsync(null,Path.Combine(data,"WebView2"));
            if (closing) return;
            await view.EnsureCoreWebView2Async(env);
            if (closing) return;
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
        if(started && !engine.HasExited) {
            engine.StandardInput.Close();
            if (!engine.WaitForExit(5000) && !engine.HasExited) engine.Kill();
        }
        engine.Dispose();
    }
}
