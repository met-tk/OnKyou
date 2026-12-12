// Optional, silent integration check. Only two brand-new sessions belonging to
// this test process are ever passed to FocusState. No audio samples are played.
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;

namespace OnKyou.Focus
{
    internal static class AudioFocusSessionTests
    {
        [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioClient
        {
            void Initialize(int mode, uint flags, long duration, long period, IntPtr format, ref Guid session);
            void GetBufferSize();
            void GetStreamLatency();
            void GetCurrentPadding();
            void IsFormatSupported();
            void GetMixFormat(out IntPtr format);
        }

        static IAudioClient CreateClient(IDevice device)
        {
            var iid = typeof(IAudioClient).GUID;
            object obj;
            device.Activate(ref iid, 23, IntPtr.Zero, out obj);
            var client = (IAudioClient)obj;
            IntPtr format;
            client.GetMixFormat(out format);
            try {
                var id = Guid.NewGuid();
                // Shared, AUDCLNT_STREAMFLAGS_NOPERSIST. Do not call Start().
                client.Initialize(0, 0x00080000, 1000000, 0, format, ref id);
                return client;
            } finally { Marshal.FreeCoTaskMem(format); }
        }

        static void Check(bool condition, string message)
        {
            if (!condition) throw new Exception(message);
        }

        [MTAThread]
        public static int Main(string[] args)
        {
            var devices = (IDevices)new MMDeviceEnumerator();
            IDeviceCollection outputs;
            devices.EnumAudioEndpoints(0, 1, out outputs);
            uint count;
            outputs.GetCount(out count);
            Check(count > 0, "No playback device.");
            IDevice output;
            outputs.Item(0, out output);
            using (var own = new Mixer(Process.GetCurrentProcess().Id))
            using (var outside = new Mixer(Int32.Parse(args[0]))) {
                Check(!own.Scan().Any(s => s.Own), "Unexpected pre-existing session in test process.");
                outside.Scan();
                var first = CreateClient(output);
                var second = CreateClient(output);
                Check(own.Wake.WaitOne(3000), "No new-session notification.");
                var created = own.Scan().Where(s => s.Own && !s.SystemSound).ToList();
                Check(created.Count == 2, "Could not identify both private sessions.");
                var targets = outside.Scan().Where(s => !s.Own && !s.SystemSound && created.Any(c => c.Id == s.Id)).ToList();
                Check(targets.Count == 2, "Process exclusion failed.");
                Check(targets.All(s => !s.Muted), "Fresh sessions should not be muted.");
                string file = Path.Combine(Path.GetTempPath(), "test-session.state");
                var state = new FocusState(new Journal(file));
                try {
                    state.Apply(created);
                    Check(created.All(s => !s.Muted), "Own playback was muted.");
                    targets[1].Muted = true;
                    state.Apply(targets);
                    Check(created.All(s => s.Muted), "Core Audio did not mute test sessions.");
                    Check(File.Exists(file), "Missing journal.");
                    // Read back through another Mixer and simulate a helper restart.
                    var recovered = new FocusState(new Journal(file));
                    Check(recovered.Restore(targets), "Journal recovery failed.");
                    Check(!targets[0].Muted && targets[1].Muted, "Mute states were not restored.");
                    Check(!File.Exists(file), "Recovery did not clear the journal.");
                    state = new FocusState(new Journal(file));
                    state.Apply(targets);
                    Check(state.Restore(targets) && !targets[0].Muted && targets[1].Muted, "Normal stop failed.");
                } finally {
                    foreach (var s in targets) s.Muted = false;
                    GC.KeepAlive(first);
                    GC.KeepAlive(second);
                }
                Console.WriteLine("Two non-persistent private sessions passed mute, exclusion, notification, stop and recovery checks.");
            }
            return 0;
        }
    }
}
