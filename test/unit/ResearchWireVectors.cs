using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;

namespace Longbridge.IsolatedResearch
{
    // Independent C# acceptance of the shared wire vectors produced by
    // test/unit/research-wire-v2.mjs. The vectors file is the only input; the
    // expectations are never taken from the JS module. Line format:
    //   G|name|host-or-broker|dir:type:size,...|ok|complete-or-incomplete
    //   G|name|host-or-broker|dir:type:size,...|reject|n     n-th frame (0-based) rejected, gate sealed
    //   R|name|dir|hexstream|tt,tt,...                        reader parses exactly these type bytes
    //   R|name|dir|hexstream|reject:n                        reader fails after n frames and stays failed
    //   W|name|dir|type|size|hex                             Write yields exactly these bytes
    //   W|name|dir|type|size|reject                          that frame is not writable in that direction
    // dir/type/size are hex; directions H = HostInput, B = BrokerOutput,
    // S = SupervisorOutput. Compiles with the .NET Framework 4 csc (C# 5).
    public static class ResearchWireVectors
    {
        static readonly Action<string> Log = Console.WriteLine;

        static int Fail(string name, string detail)
        {
            Log("FAIL " + name + " " + detail);
            return 1;
        }

        static ResearchWindowsWire.Direction ParseDirection(string code)
        {
            switch (code)
            {
                case "H": return ResearchWindowsWire.Direction.HostInput;
                case "B": return ResearchWindowsWire.Direction.BrokerOutput;
                case "S": return ResearchWindowsWire.Direction.SupervisorOutput;
                default: throw new InvalidDataException("direction");
            }
        }

        static int Hex(string text) { return Convert.ToInt32(text, 16); }

        static bool Rejects(Action action)
        {
            try { action(); return false; }
            catch (InvalidDataException) { return true; }
        }

        static int Gate(string[] f)
        {
            // host => allowSupervisorClean (Host gate); broker => plain gate.
            var gate = new ResearchWindowsWire.Gate(f[2] == "host");
            var steps = f[3].Split(',');
            int rejectAt = f[4] == "reject" ? int.Parse(f[5], CultureInfo.InvariantCulture) : -1;
            for (int i = 0; i < steps.Length; i++)
            {
                var p = steps[i].Split(':');
                var direction = ParseDirection(p[0]);
                var kind = (ResearchWindowsWire.Kind)Hex(p[1]);
                // Header size is an unsigned 32-bit field; 0xFFFFFFFF must reach the gate as such.
                int size = unchecked((int)Convert.ToUInt32(p[2], 16));
                bool failed = Rejects(delegate { gate.Accept(direction, kind, size); });
                if (i == rejectAt)
                {
                    if (!failed) return Fail(f[1], "frame " + i + " accepted but must be rejected");
                    if (!Rejects(delegate { gate.Accept(direction, kind, size); })) return Fail(f[1], "gate kept accepting after rejection");
                    return 0;
                }
                if (failed) return Fail(f[1], "frame " + i + " rejected but must be accepted");
            }
            if (f[4] != "ok") return Fail(f[1], "no frame rejected");
            bool complete = !Rejects(delegate { gate.RequireComplete(); });
            if (complete != (f[5] == "complete")) return Fail(f[1], "RequireComplete mismatch");
            return 0;
        }

        static int Reader(string[] f)
        {
            var direction = ParseDirection(f[2]);
            var hex = f[3];
            var bytes = new byte[hex.Length / 2];
            for (int i = 0; i < bytes.Length; i++) bytes[i] = byte.Parse(hex.Substring(i * 2, 2), NumberStyles.HexNumber);
            var reader = new ResearchWindowsWire.Reader(direction, new MemoryStream(bytes));
            var parsed = new List<string>();
            bool expectReject = f[4].StartsWith("reject:", StringComparison.Ordinal);
            while (true)
            {
                ResearchWindowsWire.Frame frame;
                try { frame = reader.Read(); }
                catch (InvalidDataException)
                {
                    if (!expectReject) return Fail(f[1], "unexpected reject after " + parsed.Count);
                    if (int.Parse(f[4].Substring(7), CultureInfo.InvariantCulture) != parsed.Count)
                        return Fail(f[1], "rejected after " + parsed.Count + " frames, expected " + f[4]);
                    if (!Rejects(delegate { reader.Read(); })) return Fail(f[1], "reader kept reading after rejection");
                    return 0;
                }
                if (frame == null)
                {
                    if (expectReject) return Fail(f[1], "EOF before expected rejection");
                    if (string.Join(",", parsed.ToArray()) != f[4])
                        return Fail(f[1], "parsed " + string.Join(",", parsed.ToArray()) + " expected " + f[4]);
                    return 0;
                }
                parsed.Add(((byte)frame.Type).ToString("x2"));
            }
        }

        static int Write(string[] f)
        {
            var direction = ParseDirection(f[2]);
            var kind = (ResearchWindowsWire.Kind)Hex(f[3]);
            var body = new byte[Hex(f[4])];
            var stream = new MemoryStream();
            if (Rejects(delegate { ResearchWindowsWire.Write(direction, stream, new ResearchWindowsWire.Frame(kind, body)); }))
                return f[5] == "reject" ? 0 : Fail(f[1], "Write rejected");
            if (f[5] == "reject") return Fail(f[1], "Write accepted but must be rejected");
            var text = new StringBuilder();
            foreach (byte b in stream.ToArray()) text.Append(b.ToString("x2"));
            if (text.ToString() != f[5]) return Fail(f[1], "wrote " + text + " expected " + f[5]);
            return 0;
        }

        public static int Main(string[] args)
        {
            if (args.Length != 1) { Log("FAIL usage: ResearchWireVectors <vectors-file>"); return 2; }
            int failed = 0, passed = 0;
            foreach (var raw in File.ReadAllLines(args[0]))
            {
                var line = raw.Trim();
                if (line.Length == 0 || line.StartsWith("#", StringComparison.Ordinal)) continue;
                var f = line.Split('|');
                int result;
                try
                {
                    switch (f[0])
                    {
                        case "G": result = Gate(f); break;
                        case "R": result = Reader(f); break;
                        case "W": result = Write(f); break;
                        default: result = Fail(line, "unknown kind"); break;
                    }
                }
                catch (Exception error) { result = Fail(f.Length > 1 ? f[1] : line, error.GetType().Name); }
                if (result == 0) { passed++; Log("ok " + f[0] + " " + f[1]); }
                else failed++;
            }
            Log((failed == 0 ? "PASS " : "FAILED ") + passed + " passed " + failed + " failed");
            return failed == 0 ? 0 : 1;
        }
    }
}
