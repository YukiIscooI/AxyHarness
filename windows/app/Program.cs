using System.Diagnostics;
using Microsoft.Win32;

namespace AxyHarness;

internal static class Program
{
    internal static readonly string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AxyHarness");
    [STAThread]
    static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        try
        {
#if INSTALLER
            if (Setup.Run(args)) return;
#endif
            Directory.CreateDirectory(Data);
            Application.Run(new MainWindow());
        }
        catch (Exception e) { MessageBox.Show(e.Message, "AxyHarness", MessageBoxButtons.OK, MessageBoxIcon.Error); }
    }
}

#if INSTALLER
internal static class Setup
{
    const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\AxyHarness";
    static readonly string Target = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "AxyHarness", "AxyHarness.exe");
    static readonly string Link = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "AxyHarness.lnk");
    static bool Confirm(string text) => MessageBox.Show(text, "AxyHarness Setup", MessageBoxButtons.YesNo, MessageBoxIcon.Question) == DialogResult.Yes;

    public static bool Run(string[] args)
    {
        if (string.Equals(Environment.ProcessPath, Target, StringComparison.OrdinalIgnoreCase))
        {
            if (!args.Contains("--uninstall")) return false;
            if (!Confirm("Remove AxyHarness and its Start menu shortcut? Preferences and local data will be kept.")) return true;
            var cleanup = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe")) { CreateNoWindow = true, UseShellExecute = false };
            cleanup.ArgumentList.Add("-NoProfile");
            cleanup.ArgumentList.Add("-NonInteractive");
            cleanup.ArgumentList.Add("-Command");
            cleanup.ArgumentList.Add($"Wait-Process -Id {Environment.ProcessId} -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $env:AXY_TARGET -Force; [IO.Directory]::Delete([IO.Path]::GetDirectoryName($env:AXY_TARGET))");
            cleanup.Environment["AXY_TARGET"] = Target;
            Process.Start(cleanup)?.Dispose();
            File.Delete(Link);
            Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false);
            return true;
        }
        if (!Confirm($"Install AxyHarness for your Windows account?\n\n{Target}\n\nClose any running copies before updating.")) return true;
        Directory.CreateDirectory(Path.GetDirectoryName(Target)!);
        string stage = Target + Guid.NewGuid().ToString("N");
        File.Copy(Environment.ProcessPath!, stage);
        try { File.Move(stage, Target, true); } finally { File.Delete(stage); }
        using var key = Registry.CurrentUser.CreateSubKey(UninstallKey);
        key.SetValue("DisplayName", "AxyHarness");
        key.SetValue("DisplayIcon", Target);
        key.SetValue("DisplayVersion", Application.ProductVersion.Split('+')[0]);
        key.SetValue("UninstallString", $"\"{Target}\" --uninstall");
        key.SetValue("NoModify", 1); key.SetValue("NoRepair", 1);
        dynamic wsh = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true)!)!;
        dynamic shortcut = wsh.CreateShortcut(Link);
        shortcut.TargetPath = Target;
        shortcut.WorkingDirectory = Path.GetDirectoryName(Target);
        shortcut.Save();
        if (Confirm("AxyHarness installed. Launch it now?")) Process.Start(Target)?.Dispose();
        return true;
    }
}
#endif
