using System;
using System.Collections;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading;
using Longbridge.IsolatedResearch;
using Wire = Longbridge.IsolatedResearch.ResearchWindowsWire;
using Kind = Longbridge.IsolatedResearch.ResearchWindowsWire.Kind;

// One test image, three processes. No desktop, SDK or credential required.
static class ResearchJobProbe
{
    static readonly string Self = Assembly.GetExecutingAssembly().Location;

    static int Main(string[] args)
    {
        if (args.Length != 1 || Path.GetDirectoryName(Self) != Environment.CurrentDirectory) return 10;
        string mode = args[0];
        if (mode == "leaf") { Thread.Sleep(15000); return 11; }
        if (mode.StartsWith("broker-")) return Broker(mode.Substring(7));
        using (var first = File.OpenRead("desktop.fixture"))
        using (var second = File.OpenRead("archive.fixture"))
        {
            var env = new Hashtable { { "SystemRoot", Environment.GetFolderPath(Environment.SpecialFolder.Windows) } };
            bool ok = ResearchWindowsSupervisor.Relay(Console.OpenStandardInput(), Console.OpenStandardOutput(),
                Self, new[] { "broker-" + mode }, Environment.CurrentDirectory, env, 2500,
                delegate {
                    File.WriteAllText("cleanup-" + mode, "attempted");
                    if (mode == "cleanup") throw new IOException();
                }, first.SafeFileHandle, second.SafeFileHandle);
            if (mode == "tree" || mode == "cancel")
            {
                int pid = int.Parse(File.ReadAllText("pid-" + mode));
                try { using (var leaf = Process.GetProcessById(pid)) if (!leaf.WaitForExit(1000)) return 12; }
                catch (ArgumentException) { /* already gone */ }
            }
            return ok ? 0 : 3;
        }
    }

    static int Broker(string mode)
    {
        var input = new Wire.Reader(Wire.Direction.HostInput, Console.OpenStandardInput());
        var output = Console.OpenStandardOutput();
        var challenge = input.Read();
        if (challenge.Type != Kind.Challenge) return 14;
        var proof = new byte[64];
        Buffer.BlockCopy(challenge.Body, 0, proof, 0, 32);
        if (mode == "replay") proof[0] ^= 1;
        Wire.Write(Wire.Direction.BrokerOutput, output, new Wire.Frame(Kind.Proof, proof));
        if (mode == "replay") return 15;
        if (input.Read().Type != Kind.Boot) return 16;
        if (mode == "tree" || mode == "cancel")
        {
            var start = new ProcessStartInfo(Self, "leaf") { UseShellExecute = false, CreateNoWindow = true };
            using (var child = Process.Start(start)) File.WriteAllText("pid-" + mode, child.Id.ToString());
        }
        Wire.Write(Wire.Direction.BrokerOutput, output, new Wire.Frame(Kind.Ready, new byte[0]));
        if (mode == "cancel") { Thread.Sleep(15000); return 17; }
        for (int i = 0; i < 5; ++i) if (input.Read().Type != Kind.Request) return 18;
        if (input.Read().Type != Kind.Finish || input.Read() != null) return 19;
        Wire.Write(Wire.Direction.BrokerOutput, output, new Wire.Frame(Kind.Output, new byte[] { 1 }));
        Wire.Write(Wire.Direction.BrokerOutput, output, new Wire.Frame(Kind.End, new byte[0]));
        return mode == "exit" ? 7 : 0;
    }
}
