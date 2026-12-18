using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Plotema
{
    public sealed class StoryException : Exception
    {
        public string Code { get; }
        internal StoryException(string code, string message) : base(message) { Code = code; }
    }

    // Each turn is sent as one request. A rejected choice also rolls back
    // any inventory, quest flags and language changes supplied with it.
    public sealed class StoryTurn
    {
        private readonly JArray variables = new JArray();
        private readonly JArray flags = new JArray();
        private readonly JObject data = new JObject();

        public StoryTurn SetVariable(string id, int value)
        {
            variables.Add(new JObject { ["id"] = id, ["value"] = value });
            return this;
        }

        public StoryTurn SetFlag(string name, bool value)
        {
            flags.Add(new JObject { ["id"] = name, ["value"] = value });
            return this;
        }

        public StoryTurn SetLocale(string locale)
        {
            data["locale"] = locale ?? throw new ArgumentNullException(nameof(locale));
            return this;
        }

        public StoryTurn Choose(string choiceId)
        {
            data["choice"] = choiceId ?? throw new ArgumentNullException(nameof(choiceId));
            return this;
        }

        internal string Encode()
        {
            data["variables"] = variables;
            data["flags"] = flags;
            return data.ToString(Formatting.None);
        }
    }

    public sealed class StorySession : IDisposable
    {
        private const string Library = "plotema_native";
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);

        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)]
        private static extern uint plotema_abi();

        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)]
        private static extern IntPtr plotema_create();

        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)]
        private static extern void plotema_destroy(IntPtr handle);

        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)]
        private static extern IntPtr plotema_call(
            IntPtr handle, uint command, [In] byte[] data, uint size, out uint length);

        private sealed class Owner : SafeHandle
        {
            internal Owner() : base(IntPtr.Zero, true) { SetHandle(plotema_create()); }
            public override bool IsInvalid => handle == IntPtr.Zero;

            protected override bool ReleaseHandle()
            {
                plotema_destroy(handle);
                return true;
            }
        }

        private sealed class Reply
        {
            public bool Ok { get; set; }
            public string Code { get; set; }
            public string Message { get; set; }
            public StoryFrame Frame { get; set; }
            public string Save { get; set; }
            public string Package { get; set; }
            public JournalEntry[] Entries { get; set; }
        }

        private readonly Owner owner;
        private readonly object gate = new object();
        private readonly JsonSerializer serializer = new JsonSerializer
        {
            DateParseHandling = DateParseHandling.None,
            TypeNameHandling = TypeNameHandling.None,
            MetadataPropertyHandling = MetadataPropertyHandling.Ignore
        };

        public StoryFrame Current { get; private set; }

        public StorySession(byte[] story)
        {
            if (plotema_abi() != 1)
                throw new NotSupportedException("Plotema native ABI 1 is required.");
            owner = new Owner();
            try { Send(1, story); }
            catch { owner.Dispose(); throw; }
        }

        public StoryFrame Apply(StoryTurn turn)
        {
            if (turn == null) throw new ArgumentNullException(nameof(turn));
            return Send(2, Utf8.GetBytes(turn.Encode())).Frame;
        }

        public StoryFrame Choose(string choiceId) => Apply(new StoryTurn().Choose(choiceId));
        public StoryFrame SetVariable(string id, int value) => Apply(new StoryTurn().SetVariable(id, value));
        public StoryFrame SetFlag(string name, bool value) => Apply(new StoryTurn().SetFlag(name, value));
        public StoryFrame SetLocale(string locale) => Apply(new StoryTurn().SetLocale(locale));
        public byte[] Save() => Utf8.GetBytes(Send(3, Array.Empty<byte>()).Save);
        public StoryFrame Resume(byte[] save) => Send(4, save).Frame;
        public StoryFrame Reimport(byte[] story) => Send(5, story).Frame;
        public StoryFrame Restart(string sceneId = "") => Send(6, Utf8.GetBytes(sceneId)).Frame;
        public JournalEntry[] Journal(uint after = 0) =>
            Send(7, Utf8.GetBytes(after.ToString(System.Globalization.CultureInfo.InvariantCulture))).Entries;
        public StoryFrame Refresh() => Send(8, Array.Empty<byte>()).Frame;
        public StoryFrame ApplyUpdate(byte[] update) => Send(9, update).Frame;
        public byte[] ExportStory() => Utf8.GetBytes(Send(10, Array.Empty<byte>()).Package);

        private Reply Send(uint command, byte[] data)
        {
            if (data == null) throw new ArgumentNullException(nameof(data));
            if (data.Length > 16 * 1024 * 1024)
                throw new StoryException("inputTooLarge", "Plotema inputs are limited to 16 MiB.");
            lock (gate)
            {
                if (owner.IsClosed) throw new ObjectDisposedException(nameof(StorySession));
                try
                {
                    var result = plotema_call(owner.DangerousGetHandle(), command, data, (uint)data.Length, out var size);
                    if (result == IntPtr.Zero || size == 0) throw new InvalidDataException("Native call failed.");
                    var bytes = new byte[checked((int)size)];
                    Marshal.Copy(result, bytes, 0, bytes.Length);
                    GC.KeepAlive(owner);

                    using var reader = new JsonTextReader(new StringReader(Utf8.GetString(bytes)));
                    var reply = serializer.Deserialize<Reply>(reader);
                    if (reply == null) throw new InvalidDataException("Missing native response.");
                    if (!reply.Ok) throw new StoryException(reply.Code, reply.Message);
                    if (reply.Frame != null) Current = reply.Frame;
                    return reply;
                }
                catch (StoryException) { throw; }
                catch
                {
                    // Transport failures leave the outcome uncertain. Never
                    // apply the same turn twice to a possibly advanced player.
                    owner.Dispose();
                    throw;
                }
            }
        }

        public void Dispose()
        {
            lock (gate) owner.Dispose();
        }
    }
}
