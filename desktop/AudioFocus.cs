// Built with Windows' .NET Framework C# compiler. All Core Audio calls and all
// changes to the recovery journal are serialized on the helper's MTA thread.
using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;

namespace OnKyou.Focus
{
    internal interface ISession
    {
        string Id { get; }
        string Group { get; }
        bool Own { get; }
        bool SystemSound { get; }
        bool Muted { get; set; }
        bool Expired { get; }
    }

    internal sealed class Original
    {
        internal string Id, Group;
        internal bool Muted;
        // Keep the control alive so we can undo our change even if its app exits.
        internal ISession Session;
    }

    // Never store process names or the opaque session strings (they can contain
    // full executable paths). The group identifies a relaunch on the SAME device.
    internal sealed class Journal
    {
        const int Limit = 4096;
        readonly string file;
        readonly string header = "OnKyou.AudioFocus.v1 " + WindowsIdentity.GetCurrent().User.Value;
        internal Journal(string path)
        {
            if (String.IsNullOrEmpty(path) || path.Length < 4 || path[1] != ':' ||
                (path[2] != '\\' && path[2] != '/') || path.IndexOf(':', 2) >= 0)
                throw new InvalidDataException("Local path required.");
            file = Path.GetFullPath(path);
            DriveType type = new DriveInfo(file.Substring(0, 3)).DriveType;
            if (type != DriveType.Fixed && type != DriveType.Removable && type != DriveType.Ram)
                throw new InvalidDataException("Local drive required.");
            CheckPath();
        }
        void CheckPath()
        {
            for (var dir = new DirectoryInfo(Path.GetDirectoryName(file)); dir != null; dir = dir.Parent)
                if (!dir.Exists || (dir.Attributes & FileAttributes.ReparsePoint) != 0)
                    throw new InvalidDataException("Unsafe directory.");
            try {
                if ((File.GetAttributes(file) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                    throw new InvalidDataException("Unsafe journal.");
            } catch (FileNotFoundException) { }
        }
        internal static string Key(string text)
        {
            using (var hash = SHA256.Create())
                return Convert.ToBase64String(hash.ComputeHash(Encoding.UTF8.GetBytes(text)));
        }
        internal Dictionary<string, Original> Load()
        {
            var records = new Dictionary<string, Original>();
            if (!File.Exists(file)) return records;
            CheckPath();
            using (var input = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var reader = new StreamReader(input, Encoding.ASCII)) {
                if (input.Length > 512 * 1024 || reader.ReadLine() != header) throw new InvalidDataException();
                string line;
                while ((line = reader.ReadLine()) != null) {
                    var fields = line.Split(' ');
                    if (fields.Length != 3 || (fields[0] != "0" && fields[0] != "1") ||
                        fields[1].Length != 44 || fields[2].Length != 44 ||
                        Convert.FromBase64String(fields[1]).Length != 32 ||
                        Convert.FromBase64String(fields[2]).Length != 32 ||
                        records.ContainsKey(fields[1]) || records.Count >= Limit)
                        throw new InvalidDataException();
                    records.Add(fields[1], new Original { Id = fields[1], Group = fields[2], Muted = fields[0] == "1" });
                }
            }
            return records;
        }
        internal void Save(Dictionary<string, Original> records)
        {
            CheckPath();
            if (records.Count > Limit) throw new InvalidDataException("Too many sessions.");
            if (!records.Values.Any(r => !r.Muted)) {
                if (File.Exists(file)) File.Delete(file);
                return;
            }
            var text = new StringBuilder().AppendLine(header);
            foreach (var r in records.Values)
                text.Append(r.Muted ? "1 " : "0 ").Append(r.Id).Append(' ').AppendLine(r.Group);
            byte[] bytes = Encoding.ASCII.GetBytes(text.ToString());
            string temp = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try {
                using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                    output.Write(bytes, 0, bytes.Length);
                    output.Flush(true);
                }
                if (File.Exists(file)) File.Replace(temp, file, null);
                else File.Move(temp, file);
            } finally {
                if (File.Exists(temp)) File.Delete(temp);
            }
        }
    }

    internal sealed class FocusState
    {
        readonly Journal journal;
        readonly Dictionary<string, Original> records;
        internal FocusState(Journal file) { journal = file; records = file.Load(); }
        internal bool Pending { get { return records.Values.Any(r => !r.Muted); } }

        // Snapshot the complete batch before changing anything. Never treat two
        // simultaneously running instances of an app as the same volume control.
        internal void Apply(IList<ISession> all)
        {
            var targets = all.Where(s => s.SystemSound || !s.Own).ToList();
            var active = new HashSet<string>(targets.Where(s => !s.Expired).Select(s => s.Id));
            var newEntries = new List<Original>();
            var toMute = new List<ISession>();
            foreach (var s in targets) {
                Original original;
                bool muted = s.Muted;
                if (records.TryGetValue(s.Id, out original)) original.Session = s;
                else {
                    bool inherited = false;
                    if (muted) {
                        var previous = records.Values.Where(r => r.Group == s.Group).ToList();
                        inherited = previous.Count != 0 && previous.All(r => !r.Muted && !active.Contains(r.Id));
                    }
                    newEntries.Add(new Original { Id = s.Id, Group = s.Group, Muted = muted && !inherited, Session = s });
                }
                if (!muted) toMute.Add(s);
            }
            foreach (var item in newEntries) records[item.Id] = item;
            // Write ahead: an abrupt exit immediately after SetMute is recoverable.
            if (newEntries.Count != 0) journal.Save(records);
            foreach (var s in toMute) s.Muted = true;
        }

        // Restore exact instances first. A restarted app can inherit a muted
        // preference from an exited session. Only use its group when unambiguous.
        internal bool Restore(IList<ISession> live)
        {
            var byId = new Dictionary<string, ISession>();
            foreach (var s in live) if (s.SystemSound || !s.Own) byId[s.Id] = s;
            var restored = new List<string>();
            var byGroup = byId.Values.ToLookup(s => s.Group);
            var protectedGroups = new HashSet<string>(records.Values.Where(r => r.Muted).Select(r => r.Group));
            foreach (var row in records.Values.Where(r => !r.Muted)) {
                ISession target;
                bool present = byId.TryGetValue(row.Id, out target);
                bool exact = TryRestore(present ? target : row.Session);
                if (!present && !protectedGroups.Contains(row.Group)) {
                    // Even a previously observed replacement may be the only
                    // remaining control for a stale, disconnected instance.
                    var replacements = byGroup[row.Group].ToList();
                    if (replacements.Count == 1) exact = TryRestore(replacements[0]);
                }
                if (exact) restored.Add(row.Id);
            }
            foreach (string id in restored) records.Remove(id);
            if (!Pending) records.Clear();
            journal.Save(records);
            return !Pending;
        }
        static bool TryRestore(ISession s)
        {
            if (s == null) return false;
            try {
                if (s.Muted) s.Muted = false;
                return !s.Muted;
            } catch (COMException) { return false; }
            catch (InvalidComObjectException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
        }
    }

    internal sealed class ProcessTree
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct Entry
        {
            internal uint size, usage, pid;
            internal UIntPtr heap;
            internal uint module, threads, parent;
            internal int priority;
            internal uint flags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] internal string image;
        }
        [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool Process32FirstW(IntPtr handle, ref Entry entry);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool Process32NextW(IntPtr handle, ref Entry entry);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

        readonly uint root;
        readonly Dictionary<uint, Entry> snapshot = new Dictionary<uint, Entry>();
        internal ProcessTree(int pid)
        {
            root = (uint)pid;
            var handle = CreateToolhelp32Snapshot(2, 0);
            if (handle == new IntPtr(-1)) throw new InvalidOperationException("Process snapshot failed.");
            try {
                Entry e = new Entry { size = (uint)Marshal.SizeOf(typeof(Entry)) };
                if (!Process32FirstW(handle, ref e)) throw new InvalidOperationException("Process snapshot failed.");
                do { snapshot[e.pid] = e; } while (Process32NextW(handle, ref e));
            } finally { CloseHandle(handle); }
        }
        internal bool? Contains(uint pid)
        {
            Entry parent, e;
            if (pid == 0) return false;
            if (pid == root) return true;
            if (!snapshot.ContainsKey(pid)) return null;
            if (!snapshot.TryGetValue(root, out parent)) return false;
            for (int hops = 0; hops < 64; hops++) {
                if (pid == root) return true;
                // Exclude Chromium's renderers and audio utility process, but
                // don't exempt a browser launched through shell.openExternal.
                if (!snapshot.TryGetValue(pid, out e) ||
                    !String.Equals(e.image, parent.image, StringComparison.OrdinalIgnoreCase)) return false;
                pid = e.parent;
            }
            return false;
        }
        internal bool? Resolve(uint pid)
        {
            // OnSessionCreated can race the first snapshot of a scan. Don't
            // permanently classify a newly spawned audio process as foreign.
            return Contains(pid) ?? new ProcessTree((int)root).Contains(pid);
        }
    }

    // The unused members are vtable slots. Only render endpoints are enumerated.
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDevices
    {
        void EnumAudioEndpoints(int flow, uint mask, out IDeviceCollection collection);
        void GetDefaultAudioEndpoint();
        void GetDevice();
        void RegisterEndpointNotificationCallback(IEndpointEvents callback);
        void UnregisterEndpointNotificationCallback(IEndpointEvents callback);
    }
    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDeviceCollection
    {
        void GetCount(out uint count);
        void Item(uint index, out IDevice device);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDevice
    {
        void Activate(ref Guid iid, uint context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object result);
        void OpenPropertyStore();
        void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    }
    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IManager
    {
        void GetAudioSessionControl();
        void GetSimpleAudioVolume();
        void GetSessionEnumerator(out ISessions sessions);
        void RegisterSessionNotification(INewSession callback);
        void UnregisterSessionNotification(INewSession callback);
    }
    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ISessions
    {
        void GetCount(out int count);
        void GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
    }
    [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IControl
    {
        void GetState(out int state);
        void GetDisplayName();
        void SetDisplayName();
        void GetIconPath();
        void SetIconPath();
        void GetGroupingParam();
        void SetGroupingParam();
        void RegisterAudioSessionNotification();
        void UnregisterAudioSessionNotification();
        void GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
        void GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
        void GetProcessId(out uint pid);
        [PreserveSig] int IsSystemSoundsSession();
    }
    [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IVolume
    {
        void SetMasterVolume();
        void GetMasterVolume();
        void SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, IntPtr context);
        void GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
    }
    [ComVisible(true), Guid("641DD20B-4D41-49CC-ABA3-174B9477BB08"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface INewSession
    {
        [PreserveSig] int OnSessionCreated([MarshalAs(UnmanagedType.IUnknown)] object session);
    }
    [StructLayout(LayoutKind.Sequential)] public struct PropertyKey { public Guid format; public uint property; }
    [ComVisible(true), Guid("7991EEC9-7E89-4D85-8390-6C703CEC60C0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IEndpointEvents
    {
        [PreserveSig] int OnDeviceStateChanged(IntPtr id, uint state);
        [PreserveSig] int OnDeviceAdded(IntPtr id);
        [PreserveSig] int OnDeviceRemoved(IntPtr id);
        [PreserveSig] int OnDefaultDeviceChanged(int flow, int role, IntPtr id);
        [PreserveSig] int OnPropertyValueChanged(IntPtr id, PropertyKey key);
    }

    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    public sealed class EndpointEvents : IEndpointEvents
    {
        internal AutoResetEvent Signal;
        public int OnDeviceStateChanged(IntPtr id, uint state) { Signal.Set(); return 0; }
        public int OnDeviceAdded(IntPtr id) { Signal.Set(); return 0; }
        public int OnDeviceRemoved(IntPtr id) { Signal.Set(); return 0; }
        public int OnDefaultDeviceChanged(int flow, int role, IntPtr id) { Signal.Set(); return 0; }
        public int OnPropertyValueChanged(IntPtr id, PropertyKey key) { return 0; }
    }

    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    public sealed class NewSession : INewSession
    {
        internal readonly ConcurrentQueue<object> Incoming = new ConcurrentQueue<object>();
        internal AutoResetEvent Signal;
        public int OnSessionCreated(object session)
        {
            // Preserve the RCW until the worker has consumed it. Windows may
            // notify us before this session appears in any enumerator.
            Incoming.Enqueue(session);
            Signal.Set();
            return 0;
        }
    }

    internal sealed class Playback : ISession
    {
        readonly IVolume volume;
        public string Id { get; private set; }
        public string Group { get; private set; }
        public bool Own { get; private set; }
        public bool SystemSound { get; private set; }
        public bool Expired { get; private set; }
        internal bool Unknown { get; private set; }
        public bool Muted
        {
            get { bool value; volume.GetMute(out value); return value; }
            set { volume.SetMute(value, IntPtr.Zero); }
        }
        internal Playback(string endpoint, object session, Lazy<ProcessTree> tree, Dictionary<string, bool> known)
        {
            var control = (IControl)session;
            volume = (IVolume)session;
            int result = control.IsSystemSoundsSession();
            if (result < 0) Marshal.ThrowExceptionForHR(result);
            SystemSound = result == 0;
            int state;
            control.GetState(out state);
            Expired = state == 2 && !SystemSound;
            if (Expired) return;
            string instance, group;
            control.GetSessionInstanceIdentifier(out instance);
            control.GetSessionIdentifier(out group);
            if (String.IsNullOrEmpty(instance) || String.IsNullOrEmpty(group))
                throw new InvalidOperationException("Missing Core Audio session ID.");
            Id = Journal.Key(endpoint + "\0" + instance);
            Group = Journal.Key(endpoint + "\0" + group);
            if (!SystemSound) {
                bool own;
                if (!known.TryGetValue(Id, out own)) {
                    uint pid;
                    control.GetProcessId(out pid);
                    bool? resolved = tree.Value.Resolve(pid);
                    if (!resolved.HasValue) { Unknown = true; return; }
                    known[Id] = own = resolved.Value;
                }
                Own = own;
            }
        }
    }

    internal sealed class Mixer : IDisposable
    {
        sealed class Endpoint : IDisposable
        {
            internal readonly IManager Manager;
            internal readonly NewSession Events;
            internal Endpoint(IDevice device, AutoResetEvent wake)
            {
                Guid iid = typeof(IManager).GUID;
                object manager;
                device.Activate(ref iid, 23, IntPtr.Zero, out manager);
                Manager = (IManager)manager;
                Events = new NewSession { Signal = wake };
                Manager.RegisterSessionNotification(Events);
            }
            public void Dispose()
            {
                try { Manager.UnregisterSessionNotification(Events); } catch (COMException) { }
                Marshal.ReleaseComObject(Manager);
            }
        }
        readonly int parent;
        readonly IDevices devices;
        readonly EndpointEvents events;
        readonly Dictionary<string, Endpoint> watching = new Dictionary<string, Endpoint>();
        readonly Dictionary<string, bool> known = new Dictionary<string, bool>();
        internal readonly AutoResetEvent Wake = new AutoResetEvent(false);
        internal int DeviceCount { get { return watching.Count; } }

        internal Mixer(int pid)
        {
            parent = pid;
            devices = (IDevices)new MMDeviceEnumerator();
            events = new EndpointEvents { Signal = Wake };
            devices.RegisterEndpointNotificationCallback(events);
        }
        internal List<ISession> Scan(bool bestEffort = false)
        {
            var active = new HashSet<string>();
            var found = new Dictionary<string, ISession>();
            var tree = new Lazy<ProcessTree>(() => new ProcessTree(parent));
            IDeviceCollection collection;
            devices.EnumAudioEndpoints(0, 1, out collection); // eRender, DEVICE_STATE_ACTIVE
            try {
                uint n;
                collection.GetCount(out n);
                for (uint i = 0; i < n; i++) {
                    IDevice device = null;
                    try {
                        collection.Item(i, out device);
                        string id;
                        device.GetId(out id);
                        active.Add(id);
                        Endpoint endpoint;
                        if (!watching.TryGetValue(id, out endpoint))
                            watching[id] = endpoint = new Endpoint(device, Wake);
                        try {
                            ISessions sessions;
                            endpoint.Manager.GetSessionEnumerator(out sessions);
                            try {
                                // Required after registration to activate notifications.
                                int count;
                                sessions.GetCount(out count);
                                for (int j = 0; j < count; j++) {
                                    try {
                                        object session;
                                        sessions.GetSession(j, out session);
                                        Add(id, session, tree, found);
                                    } catch (Exception) { if (!bestEffort) throw; }
                                }
                                object incoming;
                                while (endpoint.Events.Incoming.TryDequeue(out incoming)) {
                                    try { Add(id, incoming, tree, found); }
                                    catch (Exception) { if (!bestEffort) throw; }
                                }
                            } finally { Marshal.ReleaseComObject(sessions); }
                        } catch (COMException) {
                            endpoint.Dispose();
                            watching.Remove(id);
                            throw;
                        }
                    } catch (Exception) {
                        // During recovery a failed endpoint must never discard
                        // the working controls already found on other devices.
                        if (!bestEffort) throw;
                    } finally { if (device != null) Marshal.ReleaseComObject(device); }
                }
            } finally { Marshal.ReleaseComObject(collection); }
            foreach (string stale in watching.Keys.Where(k => !active.Contains(k)).ToList()) {
                watching[stale].Dispose();
                watching.Remove(stale);
            }
            return found.Values.ToList();
        }
        void Add(string id, object session, Lazy<ProcessTree> tree, Dictionary<string, ISession> found)
        {
            var item = new Playback(id, session, tree, known);
            if (!item.Expired && !item.Unknown) found[item.Id] = item;
        }
        public void Dispose()
        {
            foreach (var item in watching.Values) item.Dispose();
            try { devices.UnregisterEndpointNotificationCallback(events); } catch (COMException) { }
            Marshal.ReleaseComObject(devices);
            // The OS can complete a queued callback after unregistration. Leave
            // the wait handle to the process rather than closing it under a callback.
        }
    }

    internal static class AudioFocus
    {
        static readonly ManualResetEvent stopped = new ManualResetEvent(false);

        [MTAThread]
        public static int Main(string[] args)
        {
            int pid;
            if ((args.Length != 2 && args.Length != 3) ||
                !Int32.TryParse(args[0], out pid) || pid <= 0 ||
                (args.Length == 3 && args[2] != "--probe" && args[2] != "--recover"))
                return Error("invalid_arguments");
            try {
                if (args.Length == 3 && args[2] == "--probe") {
                    using (var mixer = new Mixer(pid)) {
                        var sessions = mixer.Scan();
                        Console.WriteLine("PROBE devices={0} sessions={1} system={2} own={3} muted={4}",
                            mixer.DeviceCount, sessions.Count, sessions.Count(s => s.SystemSound),
                            sessions.Count(s => s.Own), sessions.Count(s => s.Muted));
                        return 0;
                    }
                }
                string name = @"Local\OnKyou.AudioFocus." + WindowsIdentity.GetCurrent().User.Value;
                using (var owner = new Mutex(false, name)) {
                    try { if (!owner.WaitOne(0)) return Error("already_running"); }
                    catch (AbandonedMutexException) { }
                    try {
                        var state = new FocusState(new Journal(args[1]));
                        if (args.Length == 3 && !state.Pending) return Stopped();
                        using (var mixer = new Mixer(pid)) {
                            if (state.Pending && !Restore(mixer, state)) return Error("restore_pending");
                            if (args.Length == 3) return Stopped();
                            string error = null;
                            try { Listen(pid, mixer, state); }
                            catch (Exception ex) { error = Cause(ex); }
                            finally {
                                if (state.Pending && !Restore(mixer, state)) error = "restore_pending";
                            }
                            return error == null ? Stopped() : Error(error);
                        }
                    } finally { owner.ReleaseMutex(); }
                }
            } catch (Exception ex) { return Error(Cause(ex)); }
        }
        static string Cause(Exception ex)
        {
            if (ex.HResult == unchecked((int)0x80070490)) return "no_devices";
            if (ex is InvalidDataException || ex is IOException || ex is UnauthorizedAccessException)
                return "journal_error";
            if (ex is COMException || ex is InvalidCastException)
                return "core_audio_" + ex.HResult.ToString("X8");
            return "helper_error";
        }
        static int Error(string reason)
        {
            try { Console.WriteLine("ERROR " + reason); } catch (IOException) { }
            return 1;
        }
        static int Stopped()
        {
            try { Console.WriteLine("STOPPED"); } catch (IOException) { }
            return 0;
        }
        static bool Restore(Mixer mixer, FocusState state)
        {
            for (int retry = 0; retry < 3; retry++) {
                IList<ISession> live;
                try { live = mixer.Scan(true); }
                catch (Exception) { live = new ISession[0]; } // retained controls are still worth trying
                if (state.Restore(live)) return true;
                if (retry != 2) Thread.Sleep(150);
            }
            return false;
        }
        static void ReadCommands()
        {
            try {
                string input;
                while ((input = Console.ReadLine()) != null && input != "STOP") { }
            } catch (IOException) { }
            finally { stopped.Set(); }
        }
        static void Listen(int pid, Mixer mixer, FocusState state)
        {
            using (var parent = Process.GetProcessById(pid)) {
                // Acquire a stable handle now. PID reuse after a crash cannot
                // transfer ownership of focus mode to an unrelated application.
                IntPtr handle = parent.Handle;
                var reader = new Thread(ReadCommands) { IsBackground = true };
                reader.Start();
                var signals = new WaitHandle[] { stopped, mixer.Wake };
                int failures = 0;
                bool ready = false;
                while (!parent.HasExited && !stopped.WaitOne(0)) {
                    try {
                        var sessions = mixer.Scan();
                        if (!ready && mixer.DeviceCount == 0) throw new COMException("No render device.", unchecked((int)0x80070490));
                        if (stopped.WaitOne(0) || parent.HasExited) break;
                        state.Apply(sessions);
                        if (!ready) { Console.WriteLine("READY"); ready = true; }
                        failures = 0;
                    } catch (COMException) {
                        // A device can disappear between enumeration and Activate.
                        if (++failures >= 3) throw;
                    }
                    if (WaitHandle.WaitAny(signals, failures == 0 ? 600 : 100) == 0) break;
                }
            }
        }
    }
}
