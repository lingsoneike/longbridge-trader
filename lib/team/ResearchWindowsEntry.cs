using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Longbridge.IsolatedResearch
{
    // Installed once, not compiled by the plugin. The embedding installer owns
    // the trusted Desktop location and the private deployment parent. This is
    // a consistency check, not an OS boundary against the installing user.
    static class ResearchWindowsEntry
    {
        const uint FileReadData = 0x0001, FileReadAttributes = 0x80;
        // Read-only, no write/delete sharing: while held the file cannot be
        // modified or replaced, and an existing writer/deleter blocks the pin.
        const uint FileShareRead = 1, OpenExisting = 3;
        const uint OpenReparsePoint = 0x00200000, BackupSemantics = 0x02000000;
        const uint DirectoryAttribute = 0x10, ReparseAttribute = 0x400, DeviceAttribute = 0x40;
        const uint DuplicateSameAccess = 0x00000002;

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
                string runtime, archive;
                SafeFileHandle desktopPin = null, asarPin = null;
                using (var plan = new StreamReader(self.GetManifestResourceStream("ResearchLaunchPlan"), new UTF8Encoding(false, true)))
                {
                    // v2 carries only paths for the Desktop executable and its
                    // archive; their content digests are measured at run time,
                    // never embedded, so one build serves every approved runtime.
                    if (plan.ReadLine() != "longbridge-windows-v2" || plan.ReadLine() != self.Location) return 2;
                    runtime = plan.ReadLine();
                    if (Path.GetFileName(runtime) != "DeepSeek Harness.exe" || Path.GetFullPath(runtime) != runtime) return 2;
                    archive = plan.ReadLine();
                    if (Path.GetFileName(archive) != "app.asar" || Path.GetFullPath(archive) != archive ||
                        Path.GetDirectoryName(archive) != Path.Combine(Path.GetDirectoryName(runtime), "resources")) return 2;
                    foreach (var pin in ResearchWindowsHome.PinInstallation(Path.GetDirectoryName(runtime))) pins.Push(pin);
                    foreach (var pin in ResearchWindowsHome.PinInstallation(Path.GetDirectoryName(archive))) pins.Push(pin);
                    desktopPin = PinFile(runtime); pins.Push(desktopPin);
                    asarPin = PinFile(archive); pins.Push(asarPin);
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
                            // Pin every companion asset (JS/package) replace-refusing
                            // and reject hard links, directories, reparse points and
                            // devices exactly like the Desktop executable and archive.
                            var file = PinFile(path);
                            pins.Push(file);
                            SafeFileHandle duplicate;
                            if (!DuplicateHandle(GetCurrentProcess(), file, GetCurrentProcess(), out duplicate, 0, false, DuplicateSameAccess)) return 2;
                            using (var stream = new FileStream(duplicate, FileAccess.Read))
                                if (stream.Length > 1024 * 1024 || Convert.ToBase64String(sha.ComputeHash(stream)) != fields[1]) return 2;
                        }
                    }
                    if (!names.Contains("research-windows-broker-entry.js") || !names.Contains("research-native-sdk.patch.yml") ||
                        !names.Contains("research-native-sdk-entry.js") || !names.Contains("package.json")) return 2;
                }
                // Refuse to adopt a non-empty private root: legacy run content is
                // preserved, never silently reused or cleared, before any CreateRun.
                if (Directory.Exists(root) && Directory.GetFileSystemEntries(root).Length != 0) return 2;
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
                        runtime, new[] { script }, run.Path, env, 50000, run.Complete, desktopPin, asarPin);
                    return clean ? 0 : 3;
                }
            }
            catch (Exception) { return 2; }
            finally { while (pins.Count > 0) pins.Pop().Dispose(); }
        }

        // Pin one regular file by an anchored, replace-refusing read handle and
        // verify the opened object (not a second name lookup): no directory,
        // reparse point or device, exactly one hard link, and the final path
        // must still be the planned name. The handle stays open for the run.
        static SafeFileHandle PinFile(string path)
        {
            var handle = CreateFileW(path, FileReadData | FileReadAttributes, FileShareRead, IntPtr.Zero,
                OpenExisting, OpenReparsePoint | BackupSemantics, IntPtr.Zero);
            if (handle.IsInvalid)
            {
                int code = Marshal.GetLastWin32Error(); handle.Dispose();
                throw new Win32Exception(code, "pin research file");
            }
            try
            {
                FileInfoByHandle info;
                if (!GetFileInformationByHandle(handle, out info) ||
                    (info.Attributes & (DirectoryAttribute | ReparseAttribute | DeviceAttribute)) != 0 ||
                    info.NumberOfLinks != 1) throw Failed();
                var final = new StringBuilder(1024);
                uint count = GetFinalPathNameByHandleW(handle, final, (uint)final.Capacity, 0);
                if (count == 0 || count >= final.Capacity ||
                    !String.Equals(final.ToString(), "\\\\?\\" + path, StringComparison.OrdinalIgnoreCase)) throw Failed();
                return handle;
            }
            catch { handle.Dispose(); throw; }
        }

        static InvalidOperationException Failed() { return new InvalidOperationException("RESEARCH_WINDOWS_ENTRY"); }

        [StructLayout(LayoutKind.Sequential)]
        struct FileInfoByHandle
        {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime, LastAccessTime, LastWriteTime;
            public uint VolumeSerialNumber, SizeHigh, SizeLow, NumberOfLinks, FileIndexHigh, FileIndexLow;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
        static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfoByHandle info);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder path, uint length, uint flags);
        [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
        static extern bool DuplicateHandle(IntPtr sourceProcess, SafeFileHandle source, IntPtr targetProcess,
            out SafeFileHandle target, uint desiredAccess, bool inherit, uint options);
        [DllImport("kernel32.dll", ExactSpelling = true)]
        static extern IntPtr GetCurrentProcess();
    }
}
