using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace AxyHarness;

sealed class MainWindow : Form
{
    const string Home = "https://app.axyharness.invalid/";
    const string Policy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-src 'self' about:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; worker-src 'none'";
    readonly WebView2 web = new() { Dock = DockStyle.Fill, AllowExternalDrop = false };
    readonly NotifyIcon tray = new() { Text = "AxyHarness" };
    readonly ZipArchive assets = new(Assembly.GetExecutingAssembly().GetManifestResourceStream("ui.zip")!);
    readonly Bridge bridge;

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int val, int size);
    void Theme()
    {
        int dark = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1) is 0 ? 1 : 0;
        DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
        BackColor = web.DefaultBackgroundColor = dark == 1 ? Color.FromArgb(14, 15, 19) : Color.White;
    }
    protected override void WndProc(ref Message m)
    {
        base.WndProc(ref m);
        if (m.Msg == 0x1a && IsHandleCreated && !IsDisposed) Theme();
    }
    public MainWindow()
    {
        Text = "AxyHarness";
        Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath!);
        MinimumSize = new Size(660, 480);
        Size = new Size(1340, 860);
        StartPosition = FormStartPosition.CenterScreen;
        Controls.Add(web);
        tray.Icon = Icon;
        tray.DoubleClick += (_, _) => Restore();
        tray.BalloonTipClicked += (_, _) => Restore();
        var menu = new ContextMenuStrip();
        menu.Items.Add("Show AxyHarness", null, (_, _) => Restore());
        menu.Items.Add("Hide to tray", null, (_, _) => Hide());
        menu.Items.Add("Quit", null, (_, _) => Close());
        tray.ContextMenuStrip = menu;
        tray.Visible = true;
        bridge = new(this, tray, Send);
        Shown += Start;
        FormClosed += (_, _) => { tray.Dispose(); menu.Dispose(); bridge.Dispose(); web.Dispose(); assets.Dispose(); };
    }
    void Restore()
    {
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
    }
    static bool IsHome(string url) => url.Split('#', 2)[0] == Home;
    async void Start(object? sender, EventArgs args)
    {
        try
        {
            Theme();
            var env = await CoreWebView2Environment.CreateAsync(userDataFolder: Path.Combine(Program.Data, "WebView2"));
            await web.EnsureCoreWebView2Async(env);
            var core = web.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.AreDefaultScriptDialogsEnabled = true;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.IsWebMessageEnabled = true;
            core.NavigationStarting += (_, e) => e.Cancel = !IsHome(e.Uri);
            core.FrameNavigationStarting += (_, e) => e.Cancel = e.Uri is not ("about:srcdoc" or "about:blank");
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
            core.LaunchingExternalUriScheme += (_, e) => e.Cancel = true;
            core.DownloadStarting += (_, e) => e.Cancel = true;
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += Serve;
            core.WebMessageReceived += (_, e) =>
            {
                if (!IsHome(e.Source) || !IsHome(core.Source)) return;
                string msg = e.WebMessageAsJson;
                // Leave the WebView2 COM callback before opening native modal dialogs.
                BeginInvoke(() => bridge.Receive(msg));
            };
            core.Navigate(Home);
        }
        catch (Exception e)
        {
            if (IsDisposed) return;
            MessageBox.Show(this, "AxyHarness could not start. Windows 11 with Microsoft Edge WebView2 Runtime is required.\n\n" + e.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }
    void Serve(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var env = web.CoreWebView2.Environment;
        string uri = e.Request.Uri;
        if (e.Request.Method == "GET" && uri.StartsWith(Home, StringComparison.Ordinal))
        {
            string path = Uri.UnescapeDataString(new Uri(uri).AbsolutePath[1..]);
            if (path == "") path = "index.html";
            var entry = assets.GetEntry(path) ?? assets.GetEntry(path.Replace('/', '\\'));
            if (entry != null)
            {
                string type = Path.GetExtension(path).ToLowerInvariant() switch
                {
                    ".js" or ".mjs" => "text/javascript", ".css" => "text/css", ".html" => "text/html; charset=utf-8",
                    ".svg" => "image/svg+xml", ".png" => "image/png", ".jpeg" or ".jpg" => "image/jpeg",
                    ".webp" => "image/webp", ".gif" => "image/gif", ".ico" => "image/x-icon",
                    ".woff2" => "font/woff2", ".woff" => "font/woff", ".ttf" => "font/ttf", ".json" => "application/json",
                    _ => "application/octet-stream"
                };
                var stream = new MemoryStream();
                using (var input = entry.Open()) input.CopyTo(stream);
                stream.Position = 0;
                e.Response = env.CreateWebResourceResponse(stream, 200, "OK", $"Content-Type: {type}\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nContent-Security-Policy: {Policy}");
                return;
            }
        }
        e.Response = env.CreateWebResourceResponse(null, 404, "Not Found", "");
    }
    void Send(object message)
    {
        if (!web.IsDisposed && web.CoreWebView2 is { } core && IsHome(core.Source))
            core.PostWebMessageAsJson(JsonSerializer.Serialize(message));
    }
}
