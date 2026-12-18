using System;
using System.IO;

namespace Longbridge.IsolatedResearch
{
    // Must interoperate with research-windows-wire.js. Frames carry only bytes;
    // JSON DTOs, UTF-8 and SDK RPC are the trusted endpoints' responsibility.
    public static class ResearchWindowsWire
    {
        const int HeaderBytes = 5;
        const int BootBytes = 24 * 1024, RequestBytes = 16 * 1024, OutputFrameBytes = 64 * 1024;
        const int RequestCount = 5, OutputBytes = 256 * 1024, OutputCount = 512;
        // Fixed-length keyless pre-Boot frames: exactly these sizes, once per direction.
        public const int ChallengeBytes = 96, ProofBytes = 64;

        public enum Direction { HostInput, BrokerOutput, SupervisorOutput }
        public enum Kind : byte
        {
            Boot = 0x01, Request = 0x02, Finish = 0x03, Cancel = 0x04, Challenge = 0x05,
            Ready = 0x81, Output = 0x82, End = 0x83, Clean = 0x84, Proof = 0x85,
        }
        public sealed class Frame
        {
            public readonly Kind Type;
            public readonly byte[] Body;
            public Frame(Kind type, byte[] body) { Type = type; Body = body; }
        }

        static InvalidDataException Invalid() { return new InvalidDataException("RESEARCH_WINDOWS_WIRE"); }

        static void Check(Direction direction, Kind kind, uint size)
        {
            int max;
            switch (kind)
            {
                case Kind.Challenge:
                    if (size != ChallengeBytes || direction != Direction.HostInput) throw Invalid();
                    max = ChallengeBytes; break;
                case Kind.Proof:
                    // Broker emits the Proof; the supervisor forwards it to the Host.
                    if (size != ProofBytes || direction == Direction.HostInput) throw Invalid();
                    max = ProofBytes; break;
                case Kind.Boot: max = BootBytes; break;
                case Kind.Request: max = RequestBytes; break;
                case Kind.Output: max = OutputFrameBytes; break;
                case Kind.Finish: case Kind.Cancel: case Kind.Ready: case Kind.End: case Kind.Clean: max = 0; break;
                default: throw Invalid();
            }
            if (size > max || (max > 0 && size == 0)) throw Invalid();
            switch (direction)
            {
                case Direction.HostInput: if (kind >= Kind.Ready) throw Invalid(); break;
                case Direction.BrokerOutput: if (kind < Kind.Ready || kind == Kind.Clean) throw Invalid(); break;
                case Direction.SupervisorOutput: if (kind < Kind.Ready) throw Invalid(); break;
                default: throw Invalid();
            }
        }

        // One owner and reader per stream; blocking so the outer supervisor must
        // give reads a separate pump and terminate the job on a fault/deadline.
        public sealed class Reader
        {
            readonly Direction direction;
            readonly Stream stream;
            readonly byte[] header = new byte[HeaderBytes];
            int count, bytes;
            bool terminal;
            public Reader(Direction direction, Stream stream)
            {
                if (direction != Direction.HostInput && direction != Direction.BrokerOutput && direction != Direction.SupervisorOutput ||
                    stream == null || !stream.CanRead) throw Invalid();
                this.stream = stream;
                this.direction = direction;
            }

            // null is physical EOF before a frame, never a protocol receipt.
            public Frame Read()
            {
                if (terminal) throw Invalid();
                try
                {
                    int first = stream.ReadByte();
                    if (first < 0) { terminal = true; return null; }
                    Fill(stream, header, 1, HeaderBytes - 1);
                    var kind = (Kind)first;
                    uint size = (uint)header[1] << 24 | (uint)header[2] << 16 | (uint)header[3] << 8 | header[4];
                    Check(direction, kind, size);
                    bool incoming = direction == Direction.HostInput;
                    // Pre-Boot frames carry their own fixed budget; original budgets are unchanged.
                    if (++count > (incoming ? 2 + RequestCount + 2 : OutputCount + 4) ||
                        (bytes += (int)size) > (incoming ? BootBytes + RequestCount * RequestBytes + ChallengeBytes : OutputBytes + ProofBytes)) throw Invalid();
                    var body = new byte[(int)size];
                    try { Fill(stream, body, 0, body.Length); }
                    catch { Array.Clear(body, 0, body.Length); throw; }
                    return new Frame(kind, body);
                }
                catch (InvalidDataException) { terminal = true; throw; }
                catch (IOException) { terminal = true; throw Invalid(); }
            }
        }

        static void Fill(Stream stream, byte[] target, int offset, int count)
        {
            while (count != 0)
            {
                int got = stream.Read(target, offset, count);
                if (got <= 0 || got > count) throw Invalid();
                offset += got;
                count -= got;
            }
        }

        public static void Write(Direction direction, Stream stream, Frame frame)
        {
            if (stream == null || !stream.CanWrite || frame == null || frame.Body == null) throw Invalid();
            uint size = (uint)frame.Body.Length;
            Check(direction, frame.Type, size);
            var header = new[] { (byte)frame.Type, (byte)(size >> 24), (byte)((size >> 16) & 255),
                (byte)((size >> 8) & 255), (byte)(size & 255) };
            try
            {
                stream.Write(header, 0, header.Length);
                if (size != 0) stream.Write(frame.Body, 0, frame.Body.Length);
                stream.Flush();
            }
            catch (IOException) { throw Invalid(); }
        }

        public sealed class Gate
        {
            readonly bool allowSupervisorClean;
            readonly object sync = new object();
            bool challenge, proof, boot, ready, finish, end, clean, rejected;
            int requests, outputFrames, outputBytes;
            // Every leg sees the full handshake: Challenge in, Proof out or
            // forwarded, then Boot. There is no path that skips it.
            public Gate(bool allowSupervisorClean) { this.allowSupervisorClean = allowSupervisorClean; }

            // Process both directions before forwarding; the caller must not
            // let a side observe a frame before its transition is committed here.
            public void Accept(Direction direction, Kind kind, int size)
            {
                lock (sync)
                {
                    try
                    {
                        if (size < 0) throw Invalid();
                        Check(direction, kind, (uint)size);
                        if (rejected || clean || (end && kind != Kind.Clean && kind != Kind.Cancel)) throw Invalid();
                        switch (kind)
                        {
                            case Kind.Challenge: if (challenge || proof || boot) throw Invalid(); challenge = true; break;
                            case Kind.Proof: if (!challenge || proof || boot) throw Invalid(); proof = true; break;
                            case Kind.Boot: if (!proof || boot) throw Invalid(); boot = true; break;
                            case Kind.Ready: if (!boot || ready) throw Invalid(); ready = true; break;
                            case Kind.Request: if (!ready || finish || ++requests > RequestCount) throw Invalid(); break;
                            case Kind.Output:
                                if (!ready || requests == 0 || ++outputFrames > OutputCount || (outputBytes += size) > OutputBytes) throw Invalid();
                                break;
                            case Kind.Finish: if (!ready || finish || requests != RequestCount) throw Invalid(); finish = true; break;
                            case Kind.End: if (!finish || outputFrames == 0) throw Invalid(); end = true; break;
                            case Kind.Clean: if (!allowSupervisorClean || !end) throw Invalid(); clean = true; break;
                            case Kind.Cancel: rejected = true; break;
                            default: throw Invalid();
                        }
                    }
                    catch (InvalidDataException) { rejected = true; throw; }
                }
            }

            public void RequireComplete()
            {
                lock (sync)
                {
                    if (!rejected && (allowSupervisorClean ? clean : end)) return;
                    rejected = true;
                    throw Invalid();
                }
            }
        }
    }
}
