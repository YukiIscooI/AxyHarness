using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;

namespace AxyHarness;

sealed class Bridge(Form owner, NotifyIcon tray, Action<object> send) : IDisposable
{
    static readonly HttpClient Http = new(new HttpClientHandler
    {
        AllowAutoRedirect = false, UseCookies = false, AutomaticDecompression = DecompressionMethods.All
    }) { Timeout = Timeout.InfiniteTimeSpan };
    readonly Dictionary<string, CancellationTokenSource> requests = [];
    readonly Commands commands = new(owner);
    readonly CancellationTokenSource closing = new();
    readonly HashSet<string> pending = [];
    public async void Receive(string json)
    {
        if (closing.IsCancellationRequested) return;
        string? id = null;
        try
        {
            using var doc = JsonDocument.Parse(json);
            var msg = doc.RootElement;
            var key = msg.Str("id");
            if (!pending.Add(key)) return;
            id = key;
            object? result = await Dispatch(id, msg.Str("op"), msg.GetProperty("args"));
            if (!closing.IsCancellationRequested) send(new { id, result });
        }
        catch (Exception ex)
        {
            string error = ex switch
            {
                FileNotFoundException or DirectoryNotFoundException => "File not found",
                OperationCanceledException => "Operation cancelled or timed out.",
                _ => ex.Message
            };
            if (id != null && !closing.IsCancellationRequested) send(new { id, error });
        }
        finally { if (id != null) pending.Remove(id); }
    }
    async Task<object?> Dispatch(string id, string op, JsonElement a)
    {
        if (a.ValueKind != JsonValueKind.Object) throw new ArgumentException("Expected an argument object.");
        switch (op)
        {
            case "secretGet": return Vault.Get("secret:" + a.Str("key"));
            case "secretSet": return Vault.Set("secret:" + a.Str("key"), a.GetProperty("value").GetString());
            case "pick":
                using (var picker = new FolderBrowserDialog { Description = "Choose an AxyHarness workspace", UseDescriptionForTitle = true })
                {
                    if (picker.ShowDialog(owner) != DialogResult.OK) return null;
                    using var folder = new Workspace();
                    folder.Select(picker.SelectedPath, true);
                    return new { root = folder.Root, name = Path.GetFileName(folder.Root) };
                }
            case "files" or "read" or "write" or "delete":
                return await Task.Run(() =>
                {
                    using var folder = new Workspace();
                    folder.Select(a.Str("root"));
                    return op == "files" ? folder.Files() : folder.Apply(op, a.Str("path"), op == "write" ? a.Str("content") : null);
                });
            case "saveAs":
                using (var save = new SaveFileDialog { FileName = Path.GetFileName(a.Str("name")), RestoreDirectory = true, OverwritePrompt = true })
                {
                    if (save.ShowDialog(owner) != DialogResult.OK) return false;
                    await Task.Run(() => Vault.Atomic(save.FileName, Encoding.UTF8.GetBytes(a.Str("content"))));
                    return true;
                }
            case "notify":
                tray.ShowBalloonTip(5000, a.Str("title"), a.Str("body"), ToolTipIcon.None);
                return true;
            case "shell": return await commands.Terminal(a, closing.Token);
            case "stdio": return await commands.Rpc(a, closing.Token);
            case "request":
                using (var cts = CancellationTokenSource.CreateLinkedTokenSource(closing.Token))
                {
                    cts.CancelAfter(TimeSpan.FromMinutes(15));
                    requests.Add(id, cts);
                    try { return await Request(id, a, cts.Token); }
                    finally { requests.Remove(id); }
                }
            case "cancel":
                if (requests.TryGetValue(a.Str("id"), out var target)) target.Cancel();
                return true;
            default: throw new ArgumentException("Unsupported native operation.");
        }
    }
    async Task<object> Request(string id, JsonElement a, CancellationToken token)
    {
        var url = new Uri(a.Str("url"), UriKind.Absolute);
        if ((url.Scheme != "https" && !(url.Scheme == "http" && url.IsLoopback)) || url.UserInfo.Length != 0 || url.Fragment.Length != 0)
            throw new ArgumentException("Use HTTPS or local HTTP without embedded credentials.");
        using var request = new HttpRequestMessage(new HttpMethod(a.Str("method")), url);
        if (a.TryGetProperty("body", out var body) && body.ValueKind == JsonValueKind.String)
            request.Content = new ByteArrayContent(Encoding.UTF8.GetBytes(body.GetString()!));
        foreach (var entry in a.GetProperty("headers").EnumerateObject())
        {
            string value = entry.Value.GetString() ?? throw new ArgumentException("Invalid header.");
            if (entry.Name.ToLowerInvariant() is "host" or "content-length" or "transfer-encoding" or "connection" || value.IndexOfAny(['\r','\n','\0']) >= 0)
                throw new ArgumentException("Invalid request header.");
            if (!request.Headers.TryAddWithoutValidation(entry.Name, value) && !(request.Content ??= new ByteArrayContent([])).Headers.TryAddWithoutValidation(entry.Name, value))
                throw new ArgumentException("Invalid request header.");
        }
        using var response = await Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
        var headers = new Dictionary<string, string>();
        foreach (var h in response.Headers.Concat(response.Content.Headers)) headers[h.Key.ToLowerInvariant()] = string.Join(", ", h.Value);
        string text = "";
        if (response.IsSuccessStatusCode && a.TryGetProperty("stream", out var stream) && stream.GetBoolean())
        {
            using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(token), Encoding.UTF8);
            char[] buffer = new char[8192];
            int carry = 0;
            while (true)
            {
                var n = await reader.ReadAsync(buffer.AsMemory(carry), token);
                if (n == 0) break;
                n += carry;
                carry = char.IsHighSurrogate(buffer[n - 1]) ? 1 : 0;
                if (n > carry) send(new { id, chunk = new string(buffer, 0, n - carry) });
                if (carry == 1) buffer[0] = buffer[n - 1];
            }
        }
        else text = await response.Content.ReadAsStringAsync(token);
        return new { status = (int)response.StatusCode, body = text, headers };
    }
    public void Dispose() { closing.Cancel(); commands.Dispose(); closing.Dispose(); }
}

static class JsonArgs
{
    public static string Str(this JsonElement a, string key) => a.GetProperty(key).GetString() ?? throw new ArgumentException($"Expected string: {key}.");
}
