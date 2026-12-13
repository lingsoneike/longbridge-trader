using System;
using System.Collections;
using System.Diagnostics;
using System.IO;
using System.Threading;
using Direction = Longbridge.IsolatedResearch.ResearchWindowsWire.Direction;
using Frame = Longbridge.IsolatedResearch.ResearchWindowsWire.Frame;
using Gate = Longbridge.IsolatedResearch.ResearchWindowsWire.Gate;
using Kind = Longbridge.IsolatedResearch.ResearchWindowsWire.Kind;
using Reader = Longbridge.IsolatedResearch.ResearchWindowsWire.Reader;

namespace Longbridge.IsolatedResearch
{
    // A single invocation in a dedicated, outside-the-Job process. The caller
    // supplies a trusted launch plan, not command data from the wire. The entry
    // point MUST exit promptly with a nonzero code on false, including if an
    // external pipe is stuck: its blocked background threads are not reusable.
    // This component neither selects a security identity nor authorizes a run.
    public static class ResearchWindowsSupervisor
    {
        const int ErrorBudget = 32 * 1024;
        const int StopBudgetMs = 2000;
        static InvalidOperationException Failed() { return new InvalidOperationException("RESEARCH_WINDOWS_SUPERVISOR"); }

        // cleanup is trusted and must succeed after normal, verified tree exit
        // before a receipt may be written. Failed-run filesystem recovery is
        // the caller's responsibility, not a signal to relaunch the same run.
        public static bool Relay(Stream hostInput, Stream hostOutput, string executable, string[] arguments,
            string cwd, IDictionary environment, int timeoutMs, Action cleanup)
        {
            if (hostInput == null || !hostInput.CanRead || hostOutput == null || !hostOutput.CanWrite ||
                Object.ReferenceEquals(hostInput, hostOutput) || timeoutMs < 1 || timeoutMs > 60000 || cleanup == null) return false;
            var watch = Stopwatch.StartNew();
            var gate = new Gate(false);
            var failure = new Failure();
            try
            {
                using (var job = new ResearchWindowsJob())
                {
                    bool exited = false;
                    ResearchWindowsJob.PipedProcess child = null;
                    try
                    {
                        child = job.StartPiped(executable, arguments, cwd, environment);
                        var pumps = new[] {
                            new Pump(failure, delegate { Requests(gate, hostInput, child.Input); }),
                            new Pump(failure, delegate { Responses(gate, child.Output, hostOutput); }),
                            new Pump(failure, delegate { DiscardErrors(child.Error); }),
                        };
                        foreach (var pump in pumps) pump.Start();
                        Wait(watch, timeoutMs, failure, pumps);
                        gate.RequireComplete();
                        while (!job.WaitForEmpty(0)) Pause(watch, timeoutMs, failure);
                        if (job.RootExitCode() != 0) throw Failed();
                        exited = true;
                    }
                    finally
                    {
                        // Stop before disposing child pipes, to unblock the
                        // pumps on these pipes. Host pipes may remain stuck.
                        if (!exited) Stop(job);
                        if (child != null) child.Dispose();
                    }
                }
                Check(watch, timeoutMs, failure);
                var release = new Pump(failure, cleanup);
                release.Start();
                Wait(watch, timeoutMs, failure, new[] { release });
                var receipt = new Pump(failure, delegate {
                    ResearchWindowsWire.Write(Direction.SupervisorOutput, hostOutput, new Frame(Kind.Clean, new byte[0]));
                });
                receipt.Start();
                Wait(watch, timeoutMs, failure, new[] { receipt });
                return true;
            }
            catch (Exception) { return false; }
        }

        static void Requests(Gate gate, Stream host, Stream broker)
        {
            var reader = new Reader(Direction.HostInput, host);
            Frame frame;
            bool finished = false;
            while ((frame = reader.Read()) != null)
            {
                try
                {
                    gate.Accept(Direction.HostInput, frame.Type, frame.Body.Length);
                    if (frame.Type == Kind.Cancel) throw Failed();
                    ResearchWindowsWire.Write(Direction.HostInput, broker, frame);
                    finished = frame.Type == Kind.Finish;
                }
                finally { Array.Clear(frame.Body, 0, frame.Body.Length); }
            }
            if (!finished) throw Failed();
            broker.Dispose(); // Only actual Host EOF after Finish conveys broker EOF.
        }

        static void Responses(Gate gate, Stream broker, Stream host)
        {
            var reader = new Reader(Direction.BrokerOutput, broker);
            Frame frame;
            while ((frame = reader.Read()) != null)
            {
                try
                {
                    gate.Accept(Direction.BrokerOutput, frame.Type, frame.Body.Length);
                    ResearchWindowsWire.Write(Direction.SupervisorOutput, host, frame);
                }
                finally { Array.Clear(frame.Body, 0, frame.Body.Length); }
            }
            gate.RequireComplete(); // Requires End followed by physical EOF.
        }

        static void DiscardErrors(Stream stream)
        {
            var buffer = new byte[4096];
            int total = 0, size;
            try
            {
                while ((size = stream.Read(buffer, 0, buffer.Length)) > 0)
                    if ((total += size) > ErrorBudget) throw Failed();
            }
            finally { Array.Clear(buffer, 0, buffer.Length); }
        }

        static void Wait(Stopwatch watch, int limit, Failure failure, Pump[] pumps)
        {
            while (true)
            {
                Check(watch, limit, failure);
                bool all = true;
                foreach (var pump in pumps) if (!pump.Join()) all = false;
                if (all) { Check(watch, limit, failure); return; }
                Thread.Sleep(5);
            }
        }
        static void Check(Stopwatch watch, int limit, Failure failure)
        {
            if (failure.HasError || watch.ElapsedMilliseconds >= limit) throw Failed();
        }
        static void Pause(Stopwatch watch, int limit, Failure failure)
        {
            Check(watch, limit, failure);
            Thread.Sleep(5);
        }
        static void Stop(ResearchWindowsJob job)
        {
            // If termination cannot be proved, scope still fails; releasing the
            // last Job handle is a kernel-owned backstop, not a clean receipt.
            try { job.Stop(StopBudgetMs); } catch (Exception) { }
        }
        sealed class Failure
        {
            int bad;
            public bool HasError { get { return Interlocked.CompareExchange(ref bad, 0, 0) != 0; } }
            public void Fail() { Interlocked.Exchange(ref bad, 1); }
        }
        sealed class Pump
        {
            readonly Thread thread;
            public Pump(Failure failure, Action run)
            {
                thread = new Thread(delegate() {
                    try { run(); } catch (Exception) { failure.Fail(); }
                });
                thread.IsBackground = true;
            }
            public void Start() { thread.Start(); }
            public bool Join() { return thread.Join(0); }
        }
    }
}
