// Compile together with desktop/AudioFocus.cs using /main:OnKyou.Focus.AudioFocusTests.
// Standalone offline tests. No COM devices, live mixer or other processes are used.
using System;
using System.IO;
using System.Runtime.InteropServices;

namespace OnKyou.Focus
{
    internal static class AudioFocusTests
    {
        sealed class Fake : ISession
        {
            public string Id { get; private set; }
            public string Group { get; private set; }
            public bool Own { get; set; }
            public bool SystemSound { get; set; }
            public bool Expired { get; set; }
            public bool Disconnected, FailMute;
            public int Changes;
            public Action BeforeMute;
            bool muted;
            public bool Muted
            {
                get { if (Disconnected) throw new COMException(); return muted; }
                set {
                    if (Disconnected || (value && FailMute)) throw new COMException();
                    if (value && BeforeMute != null) BeforeMute();
                    muted = value;
                    Changes++;
                }
            }
            public Fake(string instance, string group, bool initial = false)
            {
                Id = Journal.Key(instance);
                Group = Journal.Key(group);
                muted = initial;
            }
        }

        static int checks;
        static void Check(bool value, string message)
        {
            if (!value) throw new Exception(message);
            checks++;
        }

        public static int Main()
        {
            string folder = Path.Combine(Path.GetTempPath(), "onkyou-focus-tests-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(folder);
            string file = Path.Combine(folder, "audio-focus.state");
            try {
                var journal = new Journal(file);
                var state = new FocusState(journal);
                var own = new Fake("own", "player") { Own = true };
                var app = new Fake("unmuted", "browser");
                var other = new Fake("muted", "browser", true);
                // Even when PID information is ambiguous the system session must win.
                var system = new Fake("sys1", "speaker1") { SystemSound = true, Own = true };
                var system2 = new Fake("sys2", "speaker2", true) { SystemSound = true };
                app.BeforeMute = () => Check(journal.Load().ContainsKey(app.Id), "mute before journal commit");
                var initial = new[] { own, app, other, system, system2 };
                state.Apply(initial);
                Check(app.Muted && system.Muted && !own.Muted, "wrong playback exclusions");
                Check(own.Changes == 0 && other.Changes == 0 && system2.Changes == 0, "pre-muted or own session changed");
                Check(!File.ReadAllText(file).Contains("browser"), "raw session name in journal");
                state.Apply(initial);
                Check(app.Changes == 1 && system.Changes == 1, "duplicate mute");
                app.Muted = false;
                state.Apply(initial);
                Check(app.Muted, "external unmute was not suppressed");
                var late = new Fake("new", "other device");
                state.Apply(new[] { late });
                Check(late.Muted && journal.Load().Count == 5, "new session not added");
                Check(state.Restore(initial), "retained session restore failed");
                Check(!app.Muted && !system.Muted && !late.Muted && other.Muted && system2.Muted, "incorrect restored state");
                Check(!File.Exists(file), "journal leaked after restore");
                Check(state.Restore(initial), "second stop failed");

                var original = new Fake("first", "speaker1|app");
                var restarted = new Fake("second", "speaker1|app", true);
                state.Apply(new[] { original });
                original.Disconnected = true;
                state.Apply(new[] { restarted });
                Check(state.Restore(new[] { restarted }) && !restarted.Muted, "relaunch left a dead instance pending");

                var disconnected = new Fake("on-usb", "usb|app");
                var stillPresent = new Fake("headphones", "headphones|app");
                state.Apply(new[] { disconnected, stillPresent });
                disconnected.Disconnected = true;
                var unrelated = new Fake("on-speaker", "speaker|app", true);
                Check(!state.Restore(new[] { unrelated, stillPresent }), "lost recovery after unplug");
                Check(!stillPresent.Muted && journal.Load().Count == 1, "dead device prevented partial recovery");
                Check(unrelated.Changes == 0 && File.Exists(file), "touched the wrong device or lost journal");
                var recovered = new FocusState(journal);
                var reconnected = new Fake("new-usb", "usb|app", true);
                Check(recovered.Restore(new[] { reconnected }) && !reconnected.Muted, "failed reconnect recovery");

                // Simulate stale saved controls after both the player and the
                // audio-producing application were terminated together.
                var beforeCrash = new Fake("old-process", "app-restart");
                state = new FocusState(journal);
                state.Apply(new[] { beforeCrash });
                var afterCrash = new Fake("new-process", "app-restart", true);
                recovered = new FocusState(journal);
                Check(recovered.Restore(new[] { afterCrash }) && !afterCrash.Muted, "lost inherited mute after crash");

                // Simulate a helper crash. Exact instance state takes precedence
                // over any group match, especially for a multi-instance application.
                var a = new Fake("a", "group");
                var b = new Fake("b", "group", true);
                state = new FocusState(journal);
                state.Apply(new[] { a, b });
                var unknown = new Fake("unknown", "group", true);
                recovered = new FocusState(journal);
                Check(!recovered.Restore(new[] { b, unknown }), "ambiguous restore must stay pending");
                Check(b.Changes == 0 && unknown.Changes == 0, "pre-muted or unowned instance was unmuted");
                Check(recovered.Restore(new[] { a, b, unknown }) && !a.Muted, "exact recovery failed");
                Check(b.Muted && unknown.Muted && !File.Exists(file), "recovery affected other sessions");

                state = new FocusState(journal);
                var good = new Fake("one", "1");
                var bad = new Fake("two", "2") { FailMute = true };
                bool failed = false;
                try { state.Apply(new[] { good, bad }); } catch (COMException) { failed = true; }
                Check(failed && good.Muted && !bad.Muted, "partial failure not simulated");
                Check(state.Restore(new[] { good, bad }) && !good.Muted && bad.Changes == 0, "partial failure not rolled back");

                state = new FocusState(journal);
                state.Apply(new[] { b, own });
                Check(!File.Exists(file) && !state.Pending, "unnecessary recovery state");
                File.WriteAllText(file, "foreign data");
                failed = false;
                try { journal.Load(); } catch (InvalidDataException) { failed = true; }
                Check(failed && File.ReadAllText(file) == "foreign data", "foreign journal not rejected");
                failed = false;
                try { new Journal(@"\\server\share\audio-focus.state"); } catch (InvalidDataException) { failed = true; }
                Check(failed, "network path accepted");
                Console.WriteLine("AudioFocus offline checks passed: " + checks);
                return 0;
            } finally {
                if (File.Exists(file)) File.Delete(file);
                Directory.Delete(folder);
            }
        }
    }
}
