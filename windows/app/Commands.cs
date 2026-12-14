using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace AxyHarness;

sealed class Commands(Form owner) : IDisposable
{
    readonly Dictionary<string, Server> servers = [];
    static ProcessStartInfo StartInfo(string file, string directory) => new(file)
    {
        UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = directory,
        RedirectStandardOutput = true, RedirectStandardError = true, RedirectStandardInput = true,
        StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8, StandardInputEncoding = new UTF8Encoding(false)
    };
    static void Stop(Process process)
    {
        try { if (!process.HasExited) process.Kill(entireProcessTree: true); }
        catch (Exception e) when (e is InvalidOperationException or System.ComponentModel.Win32Exception) { }
    }
    void Confirm(string title, string details)
    {
        if (details.Length > 30000 || details.Contains('\0')) throw new ArgumentException("Invalid command.");
        using var prompt = new Form { Text = title, Size = new(610, 340), MinimumSize = new(460, 260), StartPosition = FormStartPosition.CenterParent, MinimizeBox = false, ShowInTaskbar = false, Icon = owner.Icon };
        var buttons = new FlowLayoutPanel { Dock = DockStyle.Bottom, FlowDirection = FlowDirection.RightToLeft, Height = 48, Padding = new(5) };
        var cancel = new Button { Text = "Cancel", DialogResult = DialogResult.Cancel, AutoSize = true };
        var run = new Button { Text = "Run once", DialogResult = DialogResult.OK, AutoSize = true };
        buttons.Controls.AddRange([cancel, run]);
        prompt.Controls.Add(new TextBox { Dock = DockStyle.Fill, Multiline = true, ReadOnly = true, Font = new("Consolas", 10), ScrollBars = ScrollBars.Vertical, Text = details.ReplaceLineEndings() });
        prompt.Controls.Add(new Label { Dock = DockStyle.Top, Height = 52, Padding = new(8), Text = "Only run commands you requested and trust. They have full access to your Windows account, including files outside the workspace." });
        prompt.Controls.Add(buttons);
        prompt.AcceptButton = prompt.CancelButton = cancel;
        prompt.ActiveControl = cancel;
        if (prompt.ShowDialog(owner) != DialogResult.OK) throw new OperationCanceledException();
    }
    public async Task<string> Terminal(JsonElement a, CancellationToken closing)
    {
        using var folder = new Workspace();
        folder.Select(a.Str("root"));
        string command = a.Str("command");
        string shell = a.TryGetProperty("shell", out var s) ? s.GetString()?.ToLowerInvariant() ?? "powershell" : "powershell";
        ProcessStartInfo info;
        switch (shell)
        {
            case "powershell" or "powershell.exe" or "pwsh" or "pwsh.exe":
                var exe = shell.StartsWith("pwsh") ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"PowerShell\7\pwsh.exe") : Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
                info = StartInfo(exe, folder.Root);
                info.ArgumentList.Add("-NoProfile"); info.ArgumentList.Add("-NonInteractive"); info.ArgumentList.Add("-Command");
                info.ArgumentList.Add("[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);\n" + command);
                break;
            case "cmd" or "cmd.exe":
                info = StartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"), folder.Root);
                info.Arguments = "/d /s /c \"chcp 65001>nul & " + command + "\"";
                break;
            default: throw new ArgumentException("Use PowerShell, pwsh or cmd.");
        }
        Confirm("AxyHarness • User terminal", $"{shell} in {folder.Root}\n\n{command}");
        using var process = Process.Start(info) ?? throw new IOException("Cannot start shell.");
        process.StandardInput.Close();
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(closing);
        timeout.CancelAfter(TimeSpan.FromSeconds(60));
        using var kill = timeout.Token.Register(() => Stop(process));
        var output = new StringBuilder();
        const int limit = 2 * 1024 * 1024;
        async Task Pump(StreamReader reader)
        {
            char[] data = new char[4096];
            int n;
            while ((n = await reader.ReadAsync(data, timeout.Token)) > 0)
            {
                lock (output)
                {
                    if (output.Length < limit) output.Append(data, 0, Math.Min(n, limit - output.Length));
                }
            }
        }
        try
        {
            await Task.WhenAll(Pump(process.StandardOutput), Pump(process.StandardError), process.WaitForExitAsync(timeout.Token)).WaitAsync(timeout.Token);
            if (output.Length == limit) output.AppendLine("\n[output truncated]");
            if (process.ExitCode != 0) output.Append($"\n[exit {process.ExitCode}]");
            return output.ToString();
        }
        finally { Stop(process); }
    }
    sealed class Server : IDisposable
    {
        public readonly SemaphoreSlim Gate = new(1);
        public Process? Child;
        public string? Launch;
        public void Dispose()
        {
            if (Child == null) return;
            Stop(Child); Child.Dispose(); Child = null;
        }
    }
    public async Task<object?> Rpc(JsonElement a, CancellationToken closing)
    {
        string name = a.Str("server"), command = a.Str("command");
        string[] args = a.GetProperty("args").Deserialize<string[]>() ?? throw new ArgumentException("Expected argument array.");
        string launch = JsonSerializer.Serialize(new { command, args });
        JsonElement message = a.GetProperty("message");
        if (message.Str("jsonrpc") != "2.0") throw new ArgumentException("Expected JSON-RPC 2.0.");
        if (!servers.TryGetValue(name, out var session)) servers[name] = session = new Server();
        await session.Gate.WaitAsync(closing);
        try
        {
            if (session.Child == null || session.Child.HasExited || session.Launch != launch)
            {
                session.Dispose();
                Confirm("AxyHarness • Start MCP server", $"Server: {name}\n\n{launch}");
                var info = StartInfo(command, Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
                foreach (string arg in args) info.ArgumentList.Add(arg);
                session.Child = Process.Start(info) ?? throw new IOException("Cannot start MCP server.");
                session.Launch = launch;
                session.Child.ErrorDataReceived += (_, _) => { };
                session.Child.BeginErrorReadLine();
            }
            var child = session.Child;
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(closing);
            timeout.CancelAfter(TimeSpan.FromSeconds(90));
            var token = timeout.Token;
            await child.StandardInput.WriteLineAsync(JsonSerializer.Serialize(message).AsMemory(), token);
            if (!message.TryGetProperty("id", out var id)) return null;
            while (true)
            {
                var line = await child.StandardOutput.ReadLineAsync(token) ?? throw new IOException("MCP server closed its output.");
                if (string.IsNullOrWhiteSpace(line)) continue;
                using var doc = JsonDocument.Parse(line);
                var result = doc.RootElement;
                if (!result.TryGetProperty("id", out var replyId)) continue;
                if (result.TryGetProperty("method", out var method))
                {
                    object reply = method.GetString() == "ping" ? new { jsonrpc = "2.0", id = replyId, result = new { } } : new { jsonrpc = "2.0", id = replyId, error = new { code = -32601, message = "Method not found" } };
                    await child.StandardInput.WriteLineAsync(JsonSerializer.Serialize(reply).AsMemory(), token);
                }
                else if (JsonElement.DeepEquals(id, replyId)) return result.Clone();
            }
        }
        catch { session.Dispose(); throw; }
        finally { session.Gate.Release(); }
    }
    public void Dispose() { foreach (var session in servers.Values) session.Dispose(); }
}
