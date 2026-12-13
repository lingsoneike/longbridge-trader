using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Longbridge.IsolatedResearch
{
    // Windows local NTFS only. This separates user identities, not processes
    // running as the same Windows SID, SYSTEM or privileged Administrators.
    // Paths must come from the trusted installation plan, never from the wire.
    public static class ResearchWindowsHome
    {
        const uint FileListDirectory = 1, FileReadAttributes = 0x80, ReadControl = 0x00020000;
        const uint FileShareReadWrite = 3, OpenExisting = 3, OwnerAndDacl = 5;
        const int NotFound = 2, PathNotFound = 3, NoMoreFiles = 18, InsufficientBuffer = 122;
        const uint InvalidAttributes = 0xffffffff, DeviceAttribute = 0x40;
        const uint OpenReparsePoint = 0x00200000, BackupSemantics = 0x02000000;
        const uint DirectoryAttribute = 0x10, ReparseAttribute = 0x400;
        const int MaxEntries = 2048, MaxDepth = 32, MaxPlanPath = 210;
        const InheritanceFlags Descendants = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        static readonly SecurityIdentifier SystemSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);

        // Deliberate one-time provisioning. An existing object is never adopted,
        // chmodded or removed by this operation, even if it appears compatible.
        public static void CreatePrivateRoot(string path)
        {
            VerifyPath(path);
            var owner = CurrentUser();
            var pins = PinTree(Path.GetDirectoryName(path));
            try
            {
                MakePrivate(path, owner);
                using (var pin = Pin(path, true)) VerifyPrivate(pin, owner);
            }
            finally { Release(pins); }
        }

        // The exact random name can be conveyed out of band by the trusted
        // launcher before the supervisor starts. The directory must not exist.
        // In particular we must not pre-create it with a transient inherited ACL.
        public static RunHome CreateRun(string root, Guid id)
        {
            VerifyPath(root);
            if (id == Guid.Empty) throw Failed();
            var path = Path.Combine(root, "lb-run-" + id.ToString("N"));
            VerifyPath(path);
            var owner = CurrentUser();
            var pins = PinTree(root, true);
            SafeFileHandle run = null;
            try
            {
                VerifyPrivate(pins[pins.Count - 1], owner);
                MakePrivate(path, owner);
                run = Pin(path, true);
                VerifyPrivate(run, owner);
                return new RunHome(path, owner, pins, run);
            }
            catch
            {
                if (run != null) run.Dispose();
                Release(pins);
                throw;
            }
        }

        public sealed class RunHome : IDisposable
        {
            readonly string path;
            readonly SecurityIdentifier owner;
            readonly List<SafeFileHandle> parents;
            SafeFileHandle run;
            bool sealedRun;
            internal RunHome(string path, SecurityIdentifier owner, List<SafeFileHandle> parents, SafeFileHandle run)
            {
                this.path = path; this.owner = owner; this.parents = parents; this.run = run;
            }
            public string Path { get { return path; } }

            // The supervisor must call this only AFTER it has confirmed that its
            // Job is empty. A stuck/crashed run is not recovered or retried here.
            // The protected root stays pinned while deleting. No reparse point
            // is traversed, and unexpected trees cause a refusal, not a repair.
            public void Complete()
            {
                if (sealedRun || run == null) throw Failed();
                sealedRun = true;
                VerifyPrivate(parents[parents.Count - 1], owner);
                VerifyPrivate(run, owner);
                var entries = new List<Removal>();
                Inspect(path, 0, entries);
                // A pinned directory denies FILE_SHARE_DELETE. Release only the
                // run handle, and only after preflight in its pinned private root.
                run.Dispose(); run = null;
                foreach (var entry in entries)
                {
                    var name = Extended(entry.Path);
                    if (!(entry.Directory ? RemoveDirectoryW(name) : DeleteFileW(name)))
                        throw new Win32Exception(Marshal.GetLastWin32Error(), "remove private research entry");
                }
                // Verify absence without Directory.Exists's catch-all false result.
                if (GetFileAttributesW(Extended(path)) != InvalidAttributes) throw Failed();
                int code = Marshal.GetLastWin32Error();
                if (code != NotFound && code != PathNotFound) throw Failed();
            }

            public void Dispose()
            {
                sealedRun = true;
                if (run != null) { run.Dispose(); run = null; }
                Release(parents); // Release locks only; no unsupervised deletion.
            }
        }

        sealed class Removal
        {
            public readonly string Path;
            public readonly bool Directory;
            public Removal(string path, bool directory) { Path = path; Directory = directory; }
        }

        static void Inspect(string path, int depth, List<Removal> removals)
        {
            int seen = 0;
            InspectEntry(path, depth, removals, ref seen);
        }
        static void InspectEntry(string path, int depth, List<Removal> removals, ref int seen)
        {
            if (depth > MaxDepth || ++seen > MaxEntries) throw Failed();
            // DSH/Electron can create paths beyond .NET Framework's legacy
            // MAX_PATH. Use Unicode Win32 names for descendants without any
            // ambient process/registry long-path switch or path renormalization.
            uint attributes = GetFileAttributesW(Extended(path));
            if (attributes == InvalidAttributes || (attributes & (ReparseAttribute | DeviceAttribute)) != 0) throw Failed();
            bool directory = (attributes & DirectoryAttribute) != 0;
            if (directory)
            {
                FindData entry;
                using (var cursor = FindFirstFileW(Extended(path) + "\\*", out entry))
                {
                    if (cursor.IsInvalid)
                    {
                        if (Marshal.GetLastWin32Error() != NotFound) throw Failed();
                    }
                    else
                    {
                        do
                        {
                            if (entry.Name == "." || entry.Name == "..") continue;
                            if (String.IsNullOrEmpty(entry.Name) || entry.Name.IndexOfAny(new[] { '\\', '/', ':' }) >= 0) throw Failed();
                            InspectEntry(path + "\\" + entry.Name, depth + 1, removals, ref seen);
                        } while (FindNextFileW(cursor, out entry));
                        if (Marshal.GetLastWin32Error() != NoMoreFiles) throw Failed();
                    }
                }
            }
            removals.Add(new Removal(path, directory));
        }

        static SecurityIdentifier CurrentUser()
        {
            using (var identity = WindowsIdentity.GetCurrent())
            {
                if (identity.User == null || identity.IsAnonymous) throw Failed();
                return identity.User;
            }
        }

        static void VerifyPath(string path)
        {
            if (String.IsNullOrEmpty(path) || path.Length < 4 || path.Length > MaxPlanPath ||
                !((path[0] >= 'A' && path[0] <= 'Z') || (path[0] >= 'a' && path[0] <= 'z')) ||
                path[1] != ':' || path[2] != '\\' || path.IndexOf(':', 2) >= 0 || path.IndexOf('/') >= 0 ||
                !String.Equals(Path.GetFullPath(path), path, StringComparison.OrdinalIgnoreCase)) throw Failed();
            foreach (var part in path.Substring(3).Split('\\'))
                if (part.Length == 0 || part.EndsWith(" ", StringComparison.Ordinal) || part.EndsWith(".", StringComparison.Ordinal)) throw Failed();
        }

        internal static List<SafeFileHandle> PinInstallation(string path)
        {
            VerifyPath(path);
            return PinTree(path);
        }
        static List<SafeFileHandle> PinTree(string path, bool privateLeaf = false)
        {
            var chain = new Stack<string>();
            string disk = Path.GetPathRoot(path);
            var drive = new DriveInfo(disk);
            if (drive.DriveType != DriveType.Fixed || !String.Equals(drive.DriveFormat, "NTFS", StringComparison.OrdinalIgnoreCase)) throw Failed();
            for (string name = path; name != null; name = Path.GetDirectoryName(name)) chain.Push(name);
            var pinned = new List<SafeFileHandle>();
            try
            {
                while (chain.Count > 0)
                {
                    var node = chain.Pop();
                    pinned.Add(Pin(node, privateLeaf && chain.Count == 0));
                }
                return pinned;
            }
            catch { Release(pinned); throw; }
        }
        static void Release(List<SafeFileHandle> pins)
        {
            for (int i = pins.Count - 1; i >= 0; --i) pins[i].Dispose();
            pins.Clear();
        }
        static SafeFileHandle Pin(string path, bool readAcl)
        {
            // Attribute-only handles do not enforce the desired share-delete
            // exclusion. A directory-list access anchors the opened name.
            uint access = FileListDirectory | FileReadAttributes | (readAcl ? ReadControl : 0);
            var handle = CreateFileW(path, access, FileShareReadWrite, IntPtr.Zero,
                OpenExisting, OpenReparsePoint | BackupSemantics, IntPtr.Zero);
            if (handle.IsInvalid)
            {
                int code = Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(code, "pin research directory");
            }
            try
            {
                FileInfoByHandle info;
                if (!GetFileInformationByHandle(handle, out info) || (info.Attributes & (DirectoryAttribute | ReparseAttribute)) != DirectoryAttribute) throw Failed();
                var final = new StringBuilder(1024);
                uint count = GetFinalPathNameByHandleW(handle, final, (uint)final.Capacity, 0);
                if (count == 0 || count >= final.Capacity || !String.Equals(final.ToString(), "\\\\?\\" + path, StringComparison.OrdinalIgnoreCase)) throw Failed();
                return handle;
            }
            catch { handle.Dispose(); throw; }
        }

        static void MakePrivate(string path, SecurityIdentifier owner)
        {
            var acl = new DirectorySecurity();
            acl.SetOwner(owner);
            acl.SetAccessRuleProtection(true, false);
            acl.AddAccessRule(Full(owner));
            if (!owner.Equals(SystemSid)) acl.AddAccessRule(Full(SystemSid));
            byte[] descriptor = acl.GetSecurityDescriptorBinaryForm();
            var allocated = GCHandle.Alloc(descriptor, GCHandleType.Pinned);
            try
            {
                var security = new SecurityAttributes { Size = (uint)Marshal.SizeOf(typeof(SecurityAttributes)), Descriptor = allocated.AddrOfPinnedObject() };
                if (!CreateDirectoryW(path, ref security)) throw new Win32Exception(Marshal.GetLastWin32Error(), "create private research directory");
            }
            finally { allocated.Free(); }
        }
        static FileSystemAccessRule Full(SecurityIdentifier sid)
        {
            return new FileSystemAccessRule(sid, FileSystemRights.FullControl, Descendants,
                PropagationFlags.None, AccessControlType.Allow);
        }
        static void VerifyPrivate(SafeFileHandle pin, SecurityIdentifier owner)
        {
            // Inspect the actual opened object and every raw ACE, not a filtered
            // list of known managed rules or a second lookup by name.
            uint size, written;
            if (GetKernelObjectSecurity(pin, OwnerAndDacl, null, 0, out size) ||
                Marshal.GetLastWin32Error() != InsufficientBuffer || size < 20 || size > 65536) throw Failed();
            var bytes = new byte[size];
            if (!GetKernelObjectSecurity(pin, OwnerAndDacl, bytes, size, out written) || written != size) throw Failed();
            var sd = new RawSecurityDescriptor(bytes, 0);
            const ControlFlags flags = ControlFlags.DiscretionaryAclProtected | ControlFlags.DiscretionaryAclPresent;
            if (!owner.Equals(sd.Owner) || (sd.ControlFlags & flags) != flags || sd.DiscretionaryAcl == null) throw Failed();
            bool own = false, system = owner.Equals(SystemSid);
            if (sd.DiscretionaryAcl.Count != (system ? 1 : 2)) throw Failed();
            foreach (GenericAce entry in sd.DiscretionaryAcl)
            {
                var ace = entry as CommonAce;
                if (ace == null || ace.AceType != AceType.AccessAllowed || ace.IsCallback || ace.OpaqueLength != 0 ||
                    ace.AccessMask != (int)FileSystemRights.FullControl || ace.AceFlags != (AceFlags.ContainerInherit | AceFlags.ObjectInherit)) throw Failed();
                if (!own && owner.Equals(ace.SecurityIdentifier)) own = true;
                else if (!system && SystemSid.Equals(ace.SecurityIdentifier)) system = true;
                else throw Failed();
            }
            if (!own || !system) throw Failed();
        }
        static string Extended(string path) { return @"\\?\" + path; }
        static InvalidOperationException Failed() { return new InvalidOperationException("RESEARCH_WINDOWS_HOME"); }

        sealed class FindHandle : SafeHandleZeroOrMinusOneIsInvalid
        {
            FindHandle() : base(true) { }
            protected override bool ReleaseHandle() { return FindClose(handle); }
        }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct FindData
        {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime, LastAccessTime, LastWriteTime;
            public uint SizeHigh, SizeLow, Reserved0, Reserved1;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string AlternateName;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        static extern uint GetFileAttributesW(string path);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        static extern FindHandle FindFirstFileW(string path, out FindData entry);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        static extern bool FindNextFileW(FindHandle cursor, out FindData entry);
        [DllImport("kernel32.dll", ExactSpelling = true)]
        static extern bool FindClose(IntPtr cursor);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        static extern bool DeleteFileW(string path);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        static extern bool RemoveDirectoryW(string path);

        [StructLayout(LayoutKind.Sequential)]
        struct SecurityAttributes { public uint Size; public IntPtr Descriptor; public int Inherit; }
        [StructLayout(LayoutKind.Sequential)]
        struct FileInfoByHandle
        {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime, LastAccessTime, LastWriteTime;
            public uint VolumeSerialNumber, SizeHigh, SizeLow, NumberOfLinks, FileIndexHigh, FileIndexLow;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        static extern bool CreateDirectoryW(string path, ref SecurityAttributes security);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
        [DllImport("advapi32.dll", SetLastError = true, ExactSpelling = true)]
        static extern bool GetKernelObjectSecurity(SafeFileHandle handle, uint flags, [Out] byte[] descriptor, uint length, out uint needed);
        [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
        static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfoByHandle info);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder path, uint length, uint flags);
    }
}
