using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace AxyHarness;

static class Vault
{
    static string Location(string key) => Path.Combine(Program.Data, "vault", Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key))));
    public static string? Get(string key)
    {
        try { return Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(Location(key)), Encoding.UTF8.GetBytes(key), DataProtectionScope.CurrentUser)); }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { return null; }
    }
    public static bool Set(string key, string? value)
    {
        var path = Location(key);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        if (value == null) File.Delete(path);
        else Atomic(path, ProtectedData.Protect(Encoding.UTF8.GetBytes(value), Encoding.UTF8.GetBytes(key), DataProtectionScope.CurrentUser));
        return true;
    }
    public static void Atomic(string path, byte[] content)
    {
        var tmp = Path.Combine(Path.GetDirectoryName(path)!, $".axy-{Guid.NewGuid():N}.tmp");
        using (var file = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            try { file.Write(content); file.Flush(true); }
            catch { file.Dispose(); File.Delete(tmp); throw; }
        }
        try { File.Move(tmp, path, true); } finally { File.Delete(tmp); }
    }
}

// Pin every ancestor without FILE_SHARE_DELETE and open links themselves rather
// than following them. Keep the chain alive until the operation completes.
sealed class Workspace : IDisposable
{
    static readonly Regex Blocked = new(@"^(?:\.git|\.hg|\.svn|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.config|\.harness|\.npmrc|\.pypirc|\.?netrc|\.git-credentials|\.env(?:[.-].*)?|\.envrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|(?:\.?credentials?|\.?secrets?|service[-_]?account|client[-_]?secret|private[-_]?key)(?:[._-].*)?|google-services\.json|local\.properties|.+\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk|env)|node_modules|vendor|\.venv|venv|__pycache__|\.next|\.cache|\.gradle|\.vs|\.idea|\.tools|build|dist|out|bin|obj|target|coverage|\.axy-.*\.tmp)$|^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)|~\d+(?:\.|$)|%(?:00|25|2e|2f|5c)|[\x7f\u202a-\u202e\u2066-\u2069]", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    static readonly char[] Invalid = Path.GetInvalidFileNameChars();
    static readonly UTF8Encoding Utf8 = new(false, true);
    static bool Allowed(string part) => part.Length is > 0 and <= 255 && !part.EndsWith('.') && !part.EndsWith(' ') && part.IndexOfAny(Invalid) < 0 && !Blocked.IsMatch(part);
    readonly List<SafeFileHandle> handles = [];
    public string Root { get; private set; } = "";
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, FileShare share, IntPtr security, FileMode mode, uint flags, IntPtr template);
    [StructLayout(LayoutKind.Sequential)]
    struct Info { public FileAttributes Attributes; public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Modified; public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow; }
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
    static SafeFileHandle Open(string path, bool directory, out Info info, bool read = false)
    {
        var h = CreateFileW(path, read ? 0x80000000u : 0x80u, FileShare.ReadWrite, IntPtr.Zero, FileMode.Open, 0x02200000, IntPtr.Zero);
        try
        {
            if (h.IsInvalid || !GetFileInformationByHandle(h, out info))
            {
                int err = Marshal.GetLastWin32Error();
                if (err is 2 or 3) throw new FileNotFoundException("File not found");
                throw new IOException(new Win32Exception(err).Message);
            }
            if (info.Attributes.HasFlag(FileAttributes.ReparsePoint) || info.Attributes.HasFlag(FileAttributes.Directory) != directory || (!directory && info.Links != 1))
                throw new IOException("Links and unexpected file types are not supported.");
            return h;
        }
        catch { h.Dispose(); throw; }
    }
    public void Select(string root, bool grant = false)
    {
        if (!grant && Vault.Get("folder:" + root) is not "allowed") throw new UnauthorizedAccessException("Choose this workspace in the folder picker first.");
        if (root.Length <= 3 || !char.IsAsciiLetter(root[0]) || root[1..3] != ":\\" || Path.GetFullPath(root) != root || new DriveInfo(root[..3]).DriveType == DriveType.Network)
            throw new IOException("Select a folder on a local drive, not a drive root or network share.");
        var path = root[..3];
        foreach (var part in root[3..].Split('\\'))
        {
            path = Path.Combine(path, part);
            handles.Add(Open(path, true, out _));
        }
        if (grant) Vault.Set("folder:" + root, "allowed");
        Root = root;
    }
    public List<string> Files()
    {
        List<string> files = [];
        void Walk(string dir, int depth)
        {
            if (depth > 128) throw new IOException("Workspace nesting limit exceeded.");
            foreach (var item in new DirectoryInfo(dir).EnumerateFileSystemInfos())
            {
                if (!Allowed(item.Name) || item.Attributes.HasFlag(FileAttributes.ReparsePoint)) continue;
                if (item is DirectoryInfo)
                {
                    try { using var pin = Open(item.FullName, true, out _); Walk(item.FullName, depth + 1); }
                    catch (UnauthorizedAccessException) { }
                    catch (FileNotFoundException) { }
                }
                else files.Add(Path.GetRelativePath(Root, item.FullName).Replace('\\', '/'));
            }
        }
        Walk(Root, 0);
        return files;
    }
    public object Apply(string op, string relative, string? content)
    {
        var parts = relative.Split('/');
        if (relative.Length > 4096 || !parts.All(Allowed)) throw new IOException("Unsafe or private workspace path.");
        string path = Root;
        foreach (string part in parts[..^1])
        {
            path = Path.Combine(path, part);
            if (op == "write") Directory.CreateDirectory(path);
            handles.Add(Open(path, true, out _));
        }
        path = Path.Combine(path, parts[^1]);
        try
        {
            using var pin = Open(path, false, out var info, op == "read");
            if (op == "read")
            {
                if (info.SizeHigh > 0 || info.SizeLow > 16 * 1024 * 1024) throw new IOException("Text file exceeds 16 MiB.");
                using var file = new FileStream(pin, FileAccess.Read);
                byte[] bytes = new byte[info.SizeLow];
                file.ReadExactly(bytes);
                var text = Utf8.GetString(bytes);
                if (text.Contains('\0')) throw new IOException("Only text files are supported.");
                return text;
            }
        }
        catch (FileNotFoundException) when (op == "write") { }
        if (op == "delete") File.Delete(path);
        else if (op == "write")
        {
            var data = Utf8.GetBytes(content!);
            if (data.Length > 16 * 1024 * 1024 || content!.Contains('\0')) throw new IOException("Expected text up to 16 MiB.");
            Vault.Atomic(path, data);
        }
        else throw new InvalidOperationException();
        return true;
    }
    public void Dispose() { foreach (var h in handles) h.Dispose(); }
}
