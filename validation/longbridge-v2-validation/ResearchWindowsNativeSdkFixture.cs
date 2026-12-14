using System;
using System.Collections;
using System.IO;
using Longbridge.IsolatedResearch;

// Temporary validation executable only, not the production entry point or launch plan.
static class ResearchWindowsNativeSdkFixture
{
    static int Main(string[] args)
    {
        try
        {
            var build = new DirectoryInfo(Directory.GetCurrentDirectory());
            if (!build.Name.StartsWith("lb-windows-native-fixture-", StringComparison.Ordinal)) return 2;
            string root = Path.Combine(build.FullName, "homes");
            if (args.Length == 1 && args[0] == "provision")
            {
                ResearchWindowsHome.CreatePrivateRoot(root);
                return 0;
            }

            Guid id;
            if (args.Length != 4 || !Guid.TryParseExact(args[3], "D", out id)) return 2;
            using (var run = ResearchWindowsHome.CreateRun(root, id))
            {
                string cwd = run.Path;
                var env = new Hashtable {
                    { "ELECTRON_RUN_AS_NODE", "1" },
                    { "SystemRoot", Environment.GetEnvironmentVariable("SystemRoot") },
                    { "DSH_HOME", cwd }, { "HOME", cwd }, { "USERPROFILE", cwd },
                    { "APPDATA", cwd }, { "LOCALAPPDATA", cwd }, { "TEMP", cwd }, { "TMP", cwd }, { "TMPDIR", cwd },
                };
                // Relay alone authorizes successful cleanup, after proving the whole Job is empty.
                bool ok = ResearchWindowsSupervisor.Relay(Console.OpenStandardInput(), Console.OpenStandardOutput(),
                    args[0], new[] { args[1], args[2] }, cwd, env, 20000, run.Complete);
                if (ok) return 0;
            }
            Console.Error.WriteLine("RESEARCH_WINDOWS_NATIVE_FIXTURE");
            return 3;
        }
        catch (Exception)
        {
            Console.Error.WriteLine("RESEARCH_WINDOWS_NATIVE_FIXTURE_SETUP");
            return 2;
        }
    }
}
