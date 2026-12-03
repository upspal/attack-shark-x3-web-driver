// Attack Shark X3 helper for Windows.
//
// Chrome on Windows will not send feature reports to the X3's settings
// channel (the firmware's HID descriptor declares no feature-report fields),
// so the web page sends its packets here and this calls HidD_SetFeature, the
// same Win32 call the vendor app uses.
//
// Listens on 127.0.0.1 only, answers only allow-listed web origins, and only
// forwards the five known settings reports with their exact lengths.
//
// Written for C# 5 so Windows PowerShell 5.1's Add-Type can compile it.

using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public static class X3Helper
{
    const ushort VID = 0x1D57;
    const ushort PID_WIRED = 0xFA61;
    const ushort CONFIG_PAGE = 0x000B;
    const ushort STATUS_PAGE = 0x000A;
    const int MAX_FRAMES = 64;

    // report id -> exact length (byte 1 of every report repeats it)
    static readonly Dictionary<int, int> ReportLength = new Dictionary<int, int> {
        { 0x04, 56 }, { 0x05, 15 }, { 0x06, 9 }, { 0x08, 59 }, { 0x0C, 10 }
    };

    static string[] allowedOrigins = new string[0];
    static bool simulate;
    static readonly object writeGate = new object();
    static readonly object eventGate = new object();
    static readonly object logGate = new object();
    static readonly List<string> frames = new List<string>();
    static long seq;

    class Iface { public string Path; public ushort Pid; public ushort Page; public int InputLen; }

    // ------------------------------------------------------------ Win32 --
    [StructLayout(LayoutKind.Sequential)]
    struct HIDD_ATTRIBUTES { public int Size; public ushort VendorID; public ushort ProductID; public ushort VersionNumber; }

    [StructLayout(LayoutKind.Sequential)]
    struct HIDP_CAPS
    {
        public ushort Usage; public ushort UsagePage;
        public ushort InputReportByteLength; public ushort OutputReportByteLength; public ushort FeatureReportByteLength;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 27)] public ushort[] Rest;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SP_DEVICE_INTERFACE_DATA { public int cbSize; public Guid InterfaceClassGuid; public int Flags; public IntPtr Reserved; }

    [DllImport("hid.dll")] static extern void HidD_GetHidGuid(out Guid guid);
    [DllImport("hid.dll", SetLastError = true)] static extern bool HidD_GetAttributes(SafeFileHandle h, ref HIDD_ATTRIBUTES a);
    [DllImport("hid.dll", SetLastError = true)] static extern bool HidD_GetPreparsedData(SafeFileHandle h, out IntPtr pp);
    [DllImport("hid.dll")] static extern bool HidD_FreePreparsedData(IntPtr pp);
    [DllImport("hid.dll")] static extern int HidP_GetCaps(IntPtr pp, out HIDP_CAPS caps);
    [DllImport("hid.dll", SetLastError = true)] static extern bool HidD_SetFeature(SafeFileHandle h, byte[] buf, int len);
    [DllImport("setupapi.dll", SetLastError = true)] static extern IntPtr SetupDiGetClassDevs(ref Guid g, IntPtr enumerator, IntPtr hwnd, int flags);
    [DllImport("setupapi.dll", SetLastError = true)] static extern bool SetupDiEnumDeviceInterfaces(IntPtr set, IntPtr devInfo, ref Guid g, int index, ref SP_DEVICE_INTERFACE_DATA data);
    [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr set, ref SP_DEVICE_INTERFACE_DATA data, IntPtr detail, int size, out int required, IntPtr devInfo);
    [DllImport("setupapi.dll")] static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadFile(SafeFileHandle h, byte[] buf, int len, out int read, IntPtr overlapped);

    const int DIGCF_PRESENT = 0x02, DIGCF_DEVICEINTERFACE = 0x10;
    const uint GENERIC_RW = 0xC0000000, SHARE_RW = 3, OPEN_EXISTING = 3;

    static SafeFileHandle Open(string path, bool readWrite)
    {
        SafeFileHandle h = CreateFile(path, readWrite ? GENERIC_RW : 0, SHARE_RW, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
        if (h.IsInvalid) { h.Dispose(); return null; }
        return h;
    }

    static Iface Describe(string path)
    {
        using (SafeFileHandle h = Open(path, false))
        {
            if (h == null) return null;
            HIDD_ATTRIBUTES a = new HIDD_ATTRIBUTES();
            a.Size = Marshal.SizeOf(typeof(HIDD_ATTRIBUTES));
            if (!HidD_GetAttributes(h, ref a) || a.VendorID != VID) return null;
            IntPtr pp;
            if (!HidD_GetPreparsedData(h, out pp)) return null;
            try
            {
                HIDP_CAPS caps;
                HidP_GetCaps(pp, out caps);
                Iface f = new Iface();
                f.Path = path; f.Pid = a.ProductID; f.Page = caps.UsagePage; f.InputLen = caps.InputReportByteLength;
                return f;
            }
            finally { HidD_FreePreparsedData(pp); }
        }
    }

    static List<Iface> Enumerate()
    {
        List<Iface> list = new List<Iface>();
        if (simulate)
        {
            Iface f = new Iface(); f.Path = "simulated"; f.Pid = 0xFA60; f.Page = CONFIG_PAGE;
            list.Add(f);
            return list;
        }
        Guid g;
        HidD_GetHidGuid(out g);
        IntPtr set = SetupDiGetClassDevs(ref g, IntPtr.Zero, IntPtr.Zero, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
        if (set == new IntPtr(-1)) return list;
        try
        {
            for (int i = 0; ; i++)
            {
                SP_DEVICE_INTERFACE_DATA did = new SP_DEVICE_INTERFACE_DATA();
                did.cbSize = Marshal.SizeOf(typeof(SP_DEVICE_INTERFACE_DATA));
                if (!SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref g, i, ref did)) break;
                int need;
                SetupDiGetDeviceInterfaceDetail(set, ref did, IntPtr.Zero, 0, out need, IntPtr.Zero);
                if (need <= 0) continue;
                IntPtr buf = Marshal.AllocHGlobal(need);
                try
                {
                    Marshal.WriteInt32(buf, IntPtr.Size == 8 ? 8 : 6);
                    if (!SetupDiGetDeviceInterfaceDetail(set, ref did, buf, need, out need, IntPtr.Zero)) continue;
                    string path = Marshal.PtrToStringUni(new IntPtr(buf.ToInt64() + 4));
                    if (path == null || path.ToLowerInvariant().IndexOf("vid_1d57&pid_fa6") < 0) continue;
                    Iface f = Describe(path);
                    if (f != null) list.Add(f);
                }
                finally { Marshal.FreeHGlobal(buf); }
            }
        }
        finally { SetupDiDestroyDeviceInfoList(set); }
        return list;
    }

    // Prefers the cable over the receiver when both are plugged in.
    static Iface Find(ushort page)
    {
        Iface best = null;
        foreach (Iface f in Enumerate())
        {
            if (f.Page != page) continue;
            if (best == null || f.Pid == PID_WIRED) best = f;
        }
        return best;
    }

    // ---------------------------------------------------------- device --
    static void SendPackets(List<byte[]> packets)
    {
        lock (writeGate)
        {
            Iface cfg = Find(CONFIG_PAGE);
            if (cfg == null) throw new InvalidOperationException("Attack Shark X3 not found. Plug in the receiver or the cable.");
            if (simulate)
            {
                foreach (byte[] p in packets)
                {
                    Log("-> " + Hex(p, p.Length));
                    if (p[0] == 0x0C) PushFrame("03 10 40 01 09");
                }
                return;
            }
            SafeFileHandle h = Open(cfg.Path, true) ?? Open(cfg.Path, false);
            if (h == null) throw new InvalidOperationException("Could not open the mouse (Win32 error " + Marshal.GetLastWin32Error() + "). Is the vendor app running? Close it and try again.");
            using (h)
            {
                foreach (byte[] p in packets)
                {
                    if (!HidD_SetFeature(h, p, p.Length))
                        throw new InvalidOperationException("Writing report 0x" + p[0].ToString("x2") + " failed (Win32 error " + Marshal.GetLastWin32Error() + ")");
                    Log("-> " + Hex(p, p.Length));
                    Thread.Sleep(20);
                }
            }
        }
    }

    // Battery and DPI-button reports arrive on the 0x000A collection whenever
    // the mouse feels like sending them, so one thread reads it continuously.
    static void StatusReader()
    {
        while (true)
        {
            try
            {
                Iface s = Find(STATUS_PAGE);
                SafeFileHandle h = s == null ? null : Open(s.Path, true);
                if (h != null)
                {
                    using (h)
                    {
                        byte[] buf = new byte[s.InputLen > 0 ? s.InputLen : 64];
                        int n;
                        while (ReadFile(h, buf, buf.Length, out n, IntPtr.Zero) && n > 0) PushFrame(Hex(buf, n));
                    }
                }
            }
            catch (Exception e) { Log("Status reader: " + e.Message); }
            Thread.Sleep(2000);
        }
    }

    static void PushFrame(string hex)
    {
        lock (eventGate)
        {
            frames.Add(hex);
            if (frames.Count > MAX_FRAMES) frames.RemoveAt(0);
            seq++;
            Monitor.PulseAll(eventGate);
        }
        Log("<- " + hex);
    }

    // ------------------------------------------------------------ HTTP --
    public static void Start(int port, string[] origins, bool sim)
    {
        allowedOrigins = origins;
        simulate = sim;
        TcpListener listener = new TcpListener(IPAddress.Loopback, port);
        listener.Start(); // throws if the port is taken, e.g. helper already running

        if (!simulate)
        {
            Thread reader = new Thread(StatusReader);
            reader.IsBackground = true;
            reader.Start();
        }
        Thread accept = new Thread(delegate ()
        {
            while (true)
            {
                TcpClient c = listener.AcceptTcpClient();
                ThreadPool.QueueUserWorkItem(Handle, c);
            }
        });
        accept.IsBackground = true;
        accept.Start();

        Iface cfg = Find(CONFIG_PAGE);
        Log("Listening on http://127.0.0.1:" + port + (simulate ? " (SIMULATION, no mouse used)" : ""));
        Log(cfg == null ? "Mouse not found yet. Plug in the receiver or the cable." : "Found the mouse (" + Mode(cfg.Pid) + ").");
    }

    static string Mode(ushort pid) { return pid == PID_WIRED ? "Wired" : "2.4 GHz"; }

    static bool OriginAllowed(string origin)
    {
        foreach (string o in allowedOrigins) if (string.Equals(o, origin, StringComparison.OrdinalIgnoreCase)) return true;
        Uri u;
        return Uri.TryCreate(origin, UriKind.Absolute, out u) && u.Scheme == "http" && (u.Host == "localhost" || u.Host == "127.0.0.1");
    }

    static void Handle(object state)
    {
        TcpClient client = (TcpClient)state;
        try
        {
            using (client)
            {
                NetworkStream ns = client.GetStream();
                ns.ReadTimeout = 10000;
                string head = ReadHead(ns);
                if (head == null) return;
                string[] lines = head.Split(new string[] { "\r\n" }, StringSplitOptions.None);
                string[] requestLine = lines[0].Split(' ');
                if (requestLine.Length < 2) return;
                string method = requestLine[0], target = requestLine[1];
                Dictionary<string, string> headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                for (int i = 1; i < lines.Length; i++)
                {
                    int k = lines[i].IndexOf(':');
                    if (k > 0) headers[lines[i].Substring(0, k).Trim()] = lines[i].Substring(k + 1).Trim();
                }
                string origin;
                headers.TryGetValue("Origin", out origin);
                if (origin != null && !OriginAllowed(origin))
                {
                    Log("Refused a request from " + origin);
                    Reply(ns, 403, null, "{\"ok\":false,\"error\":\"origin not allowed\"}");
                    return;
                }
                if (method == "OPTIONS") { Reply(ns, 204, origin, null); return; }

                string body = "";
                string cl;
                if (headers.TryGetValue("Content-Length", out cl))
                {
                    int n;
                    if (!int.TryParse(cl, out n) || n < 0 || n > 16384) { Reply(ns, 400, origin, Err("bad length")); return; }
                    body = ReadBody(ns, n);
                }

                string path = target, query = "";
                int q = target.IndexOf('?');
                if (q >= 0) { path = target.Substring(0, q); query = target.Substring(q + 1); }

                if (method == "GET" && path == "/info") Reply(ns, 200, origin, Info());
                else if (method == "POST" && path == "/send") HandleSend(ns, origin, body);
                else if (method == "GET" && path == "/events") Reply(ns, 200, origin, Events(query));
                else Reply(ns, 404, origin, Err("not found"));
            }
        }
        catch (Exception e) { Log("Request failed: " + e.Message); }
    }

    static string Info()
    {
        Iface cfg = Find(CONFIG_PAGE);
        return "{\"ok\":true,\"helper\":1,\"connected\":" + (cfg != null ? "true" : "false") +
               ",\"productId\":" + (cfg != null ? cfg.Pid : 0) + "}";
    }

    static void HandleSend(NetworkStream ns, string origin, string body)
    {
        List<byte[]> packets = new List<byte[]>();
        foreach (string raw in body.Split('\n'))
        {
            string line = raw.Trim();
            if (line.Length == 0) continue;
            byte[] p;
            try
            {
                string[] parts = line.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
                p = new byte[parts.Length];
                for (int i = 0; i < parts.Length; i++) p[i] = Convert.ToByte(parts[i], 16);
            }
            catch { Reply(ns, 400, origin, Err("packets must be hex bytes")); return; }
            int len;
            if (p.Length < 2 || !ReportLength.TryGetValue(p[0], out len) || p.Length != len || p[1] != len)
            {
                Reply(ns, 400, origin, Err("refused: not a known X3 settings report"));
                return;
            }
            packets.Add(p);
        }
        if (packets.Count == 0 || packets.Count > 10) { Reply(ns, 400, origin, Err("send 1 to 10 packets")); return; }
        try
        {
            SendPackets(packets);
            Reply(ns, 200, origin, "{\"ok\":true}");
        }
        catch (Exception e)
        {
            Log(e.Message);
            Reply(ns, 503, origin, Err(e.Message));
        }
    }

    // Long poll: waits up to 20 s for frames newer than ?after=N.
    // after=-1 just returns the current position.
    static string Events(string query)
    {
        long after = -1;
        foreach (string kv in query.Split('&'))
            if (kv.StartsWith("after=")) long.TryParse(kv.Substring(6), out after);
        StringBuilder sb = new StringBuilder();
        lock (eventGate)
        {
            if (after >= 0)
            {
                DateTime end = DateTime.UtcNow.AddSeconds(20);
                while (seq == after)
                {
                    int ms = (int)(end - DateTime.UtcNow).TotalMilliseconds;
                    if (ms <= 0) break;
                    Monitor.Wait(eventGate, ms);
                }
            }
            sb.Append("{\"seq\":").Append(seq).Append(",\"frames\":[");
            long first = seq - frames.Count + 1;
            bool any = false;
            for (int i = 0; i < frames.Count; i++)
            {
                if (after < 0 || first + i <= after) continue;
                if (any) sb.Append(',');
                sb.Append('"').Append(frames[i]).Append('"');
                any = true;
            }
            sb.Append("]}");
        }
        return sb.ToString();
    }

    static string ReadHead(NetworkStream ns)
    {
        StringBuilder sb = new StringBuilder();
        while (sb.Length < 8192)
        {
            int b = ns.ReadByte();
            if (b < 0) return null;
            sb.Append((char)b);
            if (sb.Length >= 4 && sb[sb.Length - 1] == '\n' && sb[sb.Length - 2] == '\r' && sb[sb.Length - 3] == '\n' && sb[sb.Length - 4] == '\r')
                return sb.ToString(0, sb.Length - 4);
        }
        return null;
    }

    static string ReadBody(NetworkStream ns, int n)
    {
        byte[] buf = new byte[n];
        int got = 0;
        while (got < n)
        {
            int r = ns.Read(buf, got, n - got);
            if (r <= 0) break;
            got += r;
        }
        return Encoding.ASCII.GetString(buf, 0, got);
    }

    static void Reply(NetworkStream ns, int status, string origin, string json)
    {
        string reason = status == 200 ? "OK" : status == 204 ? "No Content" : status == 400 ? "Bad Request" :
                        status == 403 ? "Forbidden" : status == 404 ? "Not Found" : "Service Unavailable";
        byte[] body = Encoding.UTF8.GetBytes(json ?? "");
        StringBuilder h = new StringBuilder();
        h.Append("HTTP/1.1 ").Append(status).Append(' ').Append(reason).Append("\r\n");
        h.Append("Content-Type: application/json\r\nCache-Control: no-store\r\nConnection: close\r\n");
        h.Append("Content-Length: ").Append(body.Length).Append("\r\n");
        if (origin != null)
        {
            h.Append("Access-Control-Allow-Origin: ").Append(origin).Append("\r\n");
            h.Append("Vary: Origin\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
            h.Append("Access-Control-Allow-Headers: Content-Type\r\nAccess-Control-Allow-Private-Network: true\r\nAccess-Control-Max-Age: 600\r\n");
        }
        h.Append("\r\n");
        byte[] head = Encoding.ASCII.GetBytes(h.ToString());
        ns.Write(head, 0, head.Length);
        ns.Write(body, 0, body.Length);
    }

    static string Err(string msg)
    {
        return "{\"ok\":false,\"error\":\"" + msg.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"}";
    }

    static string Hex(byte[] b, int n)
    {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < n; i++) { if (i > 0) sb.Append(' '); sb.Append(b[i].ToString("x2")); }
        return sb.ToString();
    }

    static void Log(string msg)
    {
        lock (logGate) Console.WriteLine(DateTime.Now.ToString("HH:mm:ss") + "  " + msg);
    }
}
