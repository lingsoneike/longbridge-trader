using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;

namespace Longbridge.IsolatedResearch
{
    // Installed once, not compiled by the plugin. The embedding installer owns
    // the trusted Desktop location and the private deployment parent. This is
    // a consistency check, not an OS boundary against the installing user.
    static class ResearchWindowsEntry
    {
        static int Main(string[] args)
        {
            var pins = new Stack<IDisposable>();
            try
            {
                Guid id = Guid.Empty;
                if (args.Length != 1 || (args[0] != "provision" &&
                    (!Guid.TryParseExact(args[0], "D", out id) || id == Guid.Empty || args[0] != id.ToString("D")))) return 2;
                var self = Assembly.GetExecutingAssembly();
                string stage = Path.GetDirectoryName(self.Location);
                string root = Path.Combine(stage, "homes");
                foreach (var pin in ResearchWindowsHome.PinInstallation(stage)) pins.Push(pin);
                string runtime;
                using (var plan = new StreamReader(self.GetManifestResourceStream("ResearchLaunchPlan"), new UTF8Encoding(false, true)))
                {
                    if (plan.ReadLine() != "longbridge-windows-v1" || plan.ReadLine() != self.Location) return 2;
                    runtime = plan.ReadLine();
                    if (Path.GetFileName(runtime) != "DeepSeek Harness.exe" || Path.GetFullPath(runtime) != runtime) return 2;
                    foreach (var pin in ResearchWindowsHome.PinInstallation(Path.GetDirectoryName(runtime))) pins.Push(pin);
                    string line;
                    int count = 0;
                    var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    using (var sha = SHA256.Create())
                    {
                        while ((line = plan.ReadLine()) != null)
                        {
                            var fields = line.Split('|');
                            if (++count > 32 || fields.Length != 2 || fields[0] != Path.GetFileName(fields[0]) || !names.Add(fields[0])) return 2;
                            var path = Path.Combine(stage, fields[0]);
                            if ((File.GetAttributes(path) & (FileAttributes.Device | FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0) return 2;
                            var file = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
                            pins.Push(file);
                            if (file.Length > 1024 * 1024 || Convert.ToBase64String(sha.ComputeHash(file)) != fields[1]) return 2;
                        }
                    }
                    if (!names.Contains("research-windows-broker-entry.js") || !names.Contains("research-native-sdk.patch.yml") ||
                        !names.Contains("research-native-sdk-entry.js") || !names.Contains("package.json")) return 2;
                }
                if (args[0] == "provision")
                {
                    ResearchWindowsHome.CreatePrivateRoot(root);
                    return 0;
                }
                using (var run = ResearchWindowsHome.CreateRun(root, id))
                {
                    var env = new Hashtable { { "ELECTRON_RUN_AS_NODE", "1" }, { "SystemRoot", Environment.GetFolderPath(Environment.SpecialFolder.Windows) } };
                    foreach (string key in new[] { "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR", "DSH_HOME" }) env.Add(key, run.Path);
                    var script = Path.Combine(stage, "research-windows-broker-entry.js");
                    bool clean = ResearchWindowsSupervisor.Relay(Console.OpenStandardInput(), Console.OpenStandardOutput(),
                        runtime, new[] { script }, run.Path, env, 50000, run.Complete);
                    return clean ? 0 : 3;
                }
            }
            catch (Exception) { return 2; }
            finally { while (pins.Count > 0) pins.Pop().Dispose(); }
        }
    }
}
