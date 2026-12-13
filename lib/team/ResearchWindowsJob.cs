using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

namespace Longbridge.IsolatedResearch
{
    // Windows 10+ primitive. The supervisor remains outside the unnamed job;
    // only the explicitly launched image and its descendants belong to it.
    // No host environment or pre-existing standard handles are inherited.
    // Use in a dedicated supervisor with no unrelated inheriting launches.
    // This supplies byte transport, not credential routing, a security token,
    // filesystem ACLs, or network policy.
    public sealed class ResearchWindowsJob : IDisposable
    {
        const uint KillOnClose = 0x00002000;
        const int ExtendedLimit = 9, BasicAccounting = 1;
        const int JobList = 0x0002000D, HandleList = 0x00020002;
        const uint StartUseStdHandles = 0x00000100, DuplicateSameAccess = 0x00000002;
        const uint CreateSuspended = 0x00000004, CreateUnicodeEnvironment = 0x00000400;
        const uint ExtendedStartupInfoPresent = 0x00080000, CreateNoWindow = 0x08000000;
        const uint CreateFlags = CreateSuspended | CreateUnicodeEnvironment | ExtendedStartupInfoPresent | CreateNoWindow;
        const uint WaitObject = 0, WaitTimeout = 258;
        readonly object gate = new object();
        SafeFileHandle job, root;
        bool used;

        public ResearchWindowsJob()
        {
            job = CreateJobObject(IntPtr.Zero, null);
            if (job.IsInvalid) throw Error("create job");
            try
            {
                var limits = new ExtendedLimits();
                limits.Basic.LimitFlags = KillOnClose;
                if (!SetInformationJobObject(job, ExtendedLimit, ref limits, Size<ExtendedLimits>())) throw Error("set job limits");
                uint returned;
                if (!QueryInformationJobObject(job, ExtendedLimit, out limits, Size<ExtendedLimits>(), out returned)) throw Error("query job limits");
                if (limits.Basic.LimitFlags != KillOnClose) throw new InvalidOperationException("unexpected job limits");
            }
            catch { Dispose(); throw; }
        }

        public sealed class PipedProcess : IDisposable
        {
            readonly AnonymousPipeServerStream input, output, error;
            internal PipedProcess(AnonymousPipeServerStream input, AnonymousPipeServerStream output, AnonymousPipeServerStream error)
            {
                this.input = input;
                this.output = output;
                this.error = error;
            }
            public Stream Input { get { return input; } }
            public Stream Output { get { return output; } }
            public Stream Error { get { return error; } }
            public uint Pid { get; internal set; } // Diagnostic only; stop by job handle.
            public void Dispose()
            {
                try { input.Dispose(); }
                finally { try { output.Dispose(); } finally { error.Dispose(); } }
            }
        }

        // These are blocking byte pipes. Drain stdout and stderr independently;
        // this primitive does not implement framing, cancellation of I/O or budgets.
        public PipedProcess StartPiped(string executable, string[] arguments, string cwd, IDictionary environment)
        {
            AnonymousPipeServerStream input = null, output = null, error = null;
            lock (gate)
            {
                Consume();
                try
                {
                    input = new AnonymousPipeServerStream(PipeDirection.Out, HandleInheritability.None);
                    output = new AnonymousPipeServerStream(PipeDirection.In, HandleInheritability.None);
                    error = new AnonymousPipeServerStream(PipeDirection.In, HandleInheritability.None);
                    var channels = new PipedProcess(input, output, error);
                    channels.Pid = StartCore(executable, arguments, cwd, environment, new[] { input, output, error });
                    return channels;
                }
                catch
                {
                    try { if (input != null) input.Dispose(); }
                    finally { try { if (output != null) output.Dispose(); } finally { if (error != null) error.Dispose(); } }
                    throw;
                }
            }
        }

        public uint Start(string executable, string[] arguments, string cwd, IDictionary environment)
        {
            lock (gate)
            {
                Consume();
                return StartCore(executable, arguments, cwd, environment, null);
            }
        }

        void Consume()
        {
            OpenJob();
            if (used) throw new InvalidOperationException("job already used");
            used = true;
        }

        uint StartCore(string executable, string[] arguments, string cwd, IDictionary environment, AnonymousPipeServerStream[] pipes)
        {
            // The public one-shot operations hold gate throughout this method.
            if (!LocalFullPath(executable) || !File.Exists(executable) || !LocalFullPath(cwd) || !Directory.Exists(cwd) ||
                arguments == null || arguments.Length > 32 || environment == null || environment.Count > 32)
                throw new ArgumentException("invalid launch inputs");
            var command = new StringBuilder(Quote(executable));
            foreach (string argument in arguments) command.Append(' ').Append(Quote(argument));
            if (command.Length > 16000) throw new ArgumentException("invalid command length");
            command.EnsureCapacity(command.Length + 1); // CreateProcessW may modify its command-line buffer.
            int attributeCount = pipes == null ? 1 : 2;
            string environmentBlock = EnvironmentBlock(environment);
            using (var startupPipes = pipes == null ? null : new StartupPipes(pipes))
            {
                IntPtr attributes = IntPtr.Zero, handles = IntPtr.Zero, env = IntPtr.Zero;
                bool initialized = false;
                var process = new ProcessInformation();
                try
                {
                    IntPtr bytes = IntPtr.Zero;
                    if (InitializeProcThreadAttributeList(IntPtr.Zero, attributeCount, 0, ref bytes) || Marshal.GetLastWin32Error() != 122 ||
                        bytes.ToInt64() <= 0 || bytes.ToInt64() > 65536) throw Error("size startup attributes");
                    attributes = Marshal.AllocHGlobal(bytes);
                    if (!InitializeProcThreadAttributeList(attributes, attributeCount, 0, ref bytes)) throw Error("initialize startup attributes");
                    initialized = true;
                    handles = Marshal.AllocHGlobal(IntPtr.Size);
                    // The owner's lock prevents handle disposal until creation returns.
                    Marshal.WriteIntPtr(handles, job.DangerousGetHandle());
                    if (!UpdateProcThreadAttribute(attributes, 0, new IntPtr(JobList), handles, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero))
                        throw Error("assign startup job attribute");
                    env = Marshal.StringToHGlobalUni(environmentBlock);
                    var startup = new StartupInfoEx();
                    startup.Info.Cb = Size<StartupInfoEx>();
                    startup.Attributes = attributes;
                    if (startupPipes != null) startupPipes.Apply(ref startup);
                    if (!CreateProcess(executable, command, IntPtr.Zero, IntPtr.Zero, pipes != null, CreateFlags, env, cwd, ref startup, out process))
                        throw Error("create assigned process");
                    root = new SafeFileHandle(process.Process, true);
                    process.Process = IntPtr.Zero;
                    // Close local child-side copies before allowing any worker code to run.
                    if (startupPipes != null) startupPipes.CloseChildSideCopies();
                    bool isAssigned;
                    if (!IsProcessInJob(root, job, out isAssigned)) throw Error("verify process job");
                    if (!isAssigned || ActiveProcesses() != 1) throw new InvalidOperationException("invalid job membership before resume");
                    if (ResumeThread(process.Thread) != 1) throw Error("resume assigned process");
                    return process.ProcessId;
                }
                catch
                {
                    // Never resume an unverified image. Retain the root handle to confirm cleanup.
                    if (root != null) TerminateTrackedProcess(root, 1);
                    else if (process.Process != IntPtr.Zero) TerminateProcess(process.Process, 1);
                    if (root != null || process.Process != IntPtr.Zero) TerminateJobObject(job, 1);
                    throw;
                }
                finally
                {
                    Close(process.Thread);
                    Close(process.Process);
                    if (initialized) DeleteProcThreadAttributeList(attributes);
                    if (attributes != IntPtr.Zero) Marshal.FreeHGlobal(attributes);
                    if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
                    if (env != IntPtr.Zero) Marshal.FreeHGlobal(env);
                }
            }
        }

        sealed class StartupPipes : IDisposable
        {
            readonly AnonymousPipeServerStream[] pipes;
            readonly SafeFileHandle[] inherited = new SafeFileHandle[3];
            IntPtr handles;
            public StartupPipes(AnonymousPipeServerStream[] pipes) { this.pipes = pipes; }

            public void Apply(ref StartupInfoEx startup)
            {
                handles = Marshal.AllocHGlobal(IntPtr.Size * inherited.Length);
                var self = GetCurrentProcess(); // Borrowed pseudo-handle; do not close it.
                for (int i = 0; i < inherited.Length; ++i)
                {
                    if (!DuplicateHandle(self, pipes[i].ClientSafePipeHandle, self, out inherited[i], 0, true, DuplicateSameAccess))
                        throw Error("duplicate pipe endpoint");
                    Marshal.WriteIntPtr(handles, i * IntPtr.Size, inherited[i].DangerousGetHandle());
                }
                if (!UpdateProcThreadAttribute(startup.Attributes, 0, new IntPtr(HandleList), handles,
                    new IntPtr(IntPtr.Size * inherited.Length), IntPtr.Zero, IntPtr.Zero)) throw Error("allowlist pipe endpoints");
                startup.Info.Flags = StartUseStdHandles;
                startup.Info.StdIn = inherited[0].DangerousGetHandle();
                startup.Info.StdOut = inherited[1].DangerousGetHandle();
                startup.Info.StdErr = inherited[2].DangerousGetHandle();
            }
            public void CloseChildSideCopies()
            {
                foreach (var handle in inherited) handle.Dispose();
                foreach (var pipe in pipes) pipe.DisposeLocalCopyOfClientHandle();
            }
            public void Dispose()
            {
                foreach (var handle in inherited) if (handle != null) handle.Dispose();
                if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
            }
        }

        public uint ActiveProcesses()
        {
            lock (gate)
            {
                OpenJob();
                Accounting info;
                uint returned;
                if (!QueryInformationJobObject(job, BasicAccounting, out info, Size<Accounting>(), out returned)) throw Error("count job processes");
                return info.ActiveProcesses;
            }
        }

        public bool WaitForEmpty(int timeoutMs)
        {
            if (timeoutMs < 0 || timeoutMs > 10000) throw new ArgumentOutOfRangeException("timeoutMs");
            var elapsed = Stopwatch.StartNew();
            do
            {
                lock (gate)
                {
                    // Termination can decrement the job's accounting before
                    // the tracked root handle becomes signaled. Require both.
                    if (ActiveProcesses() == 0 && (root == null || RootHasExited())) return true;
                }
                if (elapsed.ElapsedMilliseconds >= timeoutMs) return false;
                Thread.Sleep(10);
            } while (true);
        }

        public bool Stop(int timeoutMs)
        {
            if (timeoutMs < 0 || timeoutMs > 10000) throw new ArgumentOutOfRangeException("timeoutMs");
            lock (gate)
            {
                OpenJob();
                used = true; // Cancellation before creation also seals this job.
                if (ActiveProcesses() != 0 && !TerminateJobObject(job, 1)) throw Error("terminate job");
            }
            return WaitForEmpty(timeoutMs);
        }

        public uint RootExitCode()
        {
            lock (gate)
            {
                OpenJob();
                if (root == null || ActiveProcesses() != 0) throw new InvalidOperationException("job not empty or not started");
                if (!RootHasExited()) throw new InvalidOperationException("root not exited");
                uint code;
                if (!GetExitCodeProcess(root, out code)) throw Error("read root exit");
                return code;
            }
        }

        public void Dispose()
        {
            lock (gate)
            {
                if (job != null) job.Dispose(); // KILL_ON_JOB_CLOSE also applies if the supervisor crashes.
                if (root != null) root.Dispose();
                job = root = null;
            }
        }

        bool RootHasExited()
        {
            uint state = WaitForSingleObject(root, 0);
            if (state == WaitTimeout) return false;
            if (state != WaitObject) throw Error("verify root exit");
            return true;
        }
        void OpenJob() { if (job == null || job.IsInvalid || job.IsClosed) throw new ObjectDisposedException("ResearchWindowsJob"); }
        static bool LocalFullPath(string path)
        {
            return path != null && path.Length >= 3 && path.Length <= 1024 && char.IsLetter(path[0]) &&
                path[0] <= 127 && path[1] == ':' && path[2] == '\\' && path.IndexOf('\0') < 0 && Path.GetFullPath(path) == path;
        }
        static string Quote(string value)
        {
            if (value == null || value.Length > 4096 || value.IndexOf('\0') >= 0) throw new ArgumentException("invalid argument");
            var result = new StringBuilder("\"");
            int slashes = 0;
            foreach (char ch in value)
            {
                if (ch == '\\') { slashes++; continue; }
                if (ch == '"') result.Append('\\', slashes + 1);
                result.Append('\\', slashes).Append(ch);
                slashes = 0;
            }
            return result.Append('\\', slashes * 2).Append('"').ToString();
        }
        static string EnvironmentBlock(IDictionary environment)
        {
            var sorted = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (DictionaryEntry entry in environment)
            {
                string key = entry.Key as string, value = entry.Value as string;
                if (String.IsNullOrEmpty(key) || key.Length > 64 || key.IndexOfAny(new[] { '=', '\0' }) >= 0 ||
                    value == null || value.Length > 4096 || value.IndexOf('\0') >= 0) throw new ArgumentException("invalid environment entry");
                sorted.Add(key, value);
            }
            var block = new StringBuilder();
            foreach (var entry in sorted) block.Append(entry.Key).Append('=').Append(entry.Value).Append('\0');
            return block.Append('\0').ToString(); // StringToHGlobalUni adds the final NUL, including for an empty block.
        }
        static uint Size<T>() { return (uint)Marshal.SizeOf(typeof(T)); }
        static Exception Error(string operation) { return new Win32Exception(Marshal.GetLastWin32Error(), operation); }
        static void Close(IntPtr handle) { if (handle != IntPtr.Zero) CloseHandle(handle); }

        [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
            public long PerProcessUserTime, PerJobUserTime;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSet, MaximumWorkingSet;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass, SchedulingClass;
        }
        [StructLayout(LayoutKind.Sequential)] struct IoCounters {
            public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        }
        [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
            public BasicLimits Basic;
            public IoCounters Io;
            public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
        }
        [StructLayout(LayoutKind.Sequential)] struct Accounting {
            public long TotalUserTime, TotalKernelTime, PeriodUserTime, PeriodKernelTime;
            public uint TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses;
        }
        [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
            public uint Cb;
            public IntPtr Reserved, Desktop, Title;
            public uint X, Y, XSize, YSize, XCountChars, YCountChars, FillAttribute, Flags;
            public ushort ShowWindow, ReservedSize;
            public IntPtr ReservedData, StdIn, StdOut, StdErr;
        }
        [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx { public StartupInfo Info; public IntPtr Attributes; }
        [StructLayout(LayoutKind.Sequential)] struct ProcessInformation { public IntPtr Process, Thread; public uint ProcessId, ThreadId; }
        [DllImport("kernel32.dll", EntryPoint = "CreateJobObjectW", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern SafeFileHandle CreateJobObject(IntPtr attributes, string name);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool SetInformationJobObject(SafeFileHandle job, int type, ref ExtendedLimits info, uint size);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool QueryInformationJobObject(SafeFileHandle job, int type, out ExtendedLimits info, uint size, out uint actual);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool QueryInformationJobObject(SafeFileHandle job, int type, out Accounting info, uint size, out uint actual);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr bytes);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr previousSize);
        [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
        [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool DuplicateHandle(IntPtr sourceProcess, SafePipeHandle source, IntPtr targetProcess,
            out SafeFileHandle target, uint desiredAccess, bool inheritHandle, uint options);
        [DllImport("kernel32.dll", EntryPoint = "CreateProcessW", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool CreateProcess(string app, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes,
            bool inheritHandles, uint flags, IntPtr environment, string cwd, ref StartupInfoEx startup, out ProcessInformation info);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsProcessInJob(SafeFileHandle process, SafeFileHandle job, out bool result);
        [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
        [DllImport("kernel32.dll", EntryPoint = "TerminateProcess", SetLastError = true)]
        static extern bool TerminateTrackedProcess(SafeFileHandle process, uint code);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(SafeFileHandle job, uint code);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(SafeFileHandle process, out uint code);
        [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(SafeFileHandle handle, uint timeoutMs);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
    }
}
