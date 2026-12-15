// scripts/c2c-spike/TreeScan.cs - process snapshot, tree walk and per-process handle inspection (NtQueryInformationProcess 51, DuplicateHandle, PeekNamedPipe) for the TODO 023 stage 6 spike.
using System; using System.Collections.Generic; using System.Diagnostics; using System.Runtime.InteropServices; using System.Text;
public static class TreeScan {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct PE32 { public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID; public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string szExeFile; }
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateToolhelp32Snapshot(uint f, uint p);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool Process32FirstW(IntPtr s, ref PE32 e);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool Process32NextW(IntPtr s, ref PE32 e);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint a, bool i, uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern bool DuplicateHandle(IntPtr sp, IntPtr sh, IntPtr tp, out IntPtr th, uint a, bool i, uint o);
  [DllImport("kernel32.dll")] static extern uint GetFileType(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool PeekNamedPipe(IntPtr h, byte[] b, uint s, out uint r, out uint a, IntPtr l);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr p, int c, IntPtr b, int l, out int rl);
  public static Dictionary<uint,KeyValuePair<uint,string>> Snapshot() {
    var d = new Dictionary<uint,KeyValuePair<uint,string>>(); var s = CreateToolhelp32Snapshot(2, 0);
    var e = new PE32(); e.dwSize = (uint)Marshal.SizeOf(typeof(PE32));
    if (Process32FirstW(s, ref e)) do { d[e.th32ProcessID] = new KeyValuePair<uint,string>(e.th32ParentProcessID, e.szExeFile); } while (Process32NextW(s, ref e));
    CloseHandle(s); return d;
  }
  public static List<uint> Tree(Dictionary<uint,KeyValuePair<uint,string>> d, uint root) {
    var r = new List<uint>{root}; for (int i = 0; i < r.Count; i++) foreach (var kv in d) if (kv.Value.Key == r[i] && !r.Contains(kv.Key)) r.Add(kv.Key); return r;
  }
  // For a pid: does it hold a pipe whose peeked data starts with prefix, and is that handle inheritable?
  public static string Holds(uint pid, string prefix) {
    var ph = OpenProcess(0x0040 | 0x0400, false, pid); if (ph == IntPtr.Zero) return "open-failed";
    int len = 1 << 20; var buf = Marshal.AllocHGlobal(len); int rl;
    try {
      if (NtQueryInformationProcess(ph, 51, buf, len, out rl) != 0) return "query-failed";
      long n = Marshal.ReadIntPtr(buf).ToInt64(); int sz = IntPtr.Size == 8 ? 40 : 28; int off = IntPtr.Size * 2;
      var hits = new StringBuilder(); int hung = 0;
      for (long i = 0; i < n; i++) {
        IntPtr hv = Marshal.ReadIntPtr(buf, off + (int)(i * sz)); uint attrs = (uint)Marshal.ReadInt32(buf, off + (int)(i * sz) + IntPtr.Size * 3 + 8);
        IntPtr dup; if (!DuplicateHandle(ph, hv, GetCurrentProcess(), out dup, 0, false, 2)) continue;
        bool hit = false; var d2 = dup;
        var th = new System.Threading.Thread(() => { uint r, a; var lb = new byte[128]; if (GetFileType(d2) == 3 && PeekNamedPipe(d2, lb, 128, out r, out a, IntPtr.Zero) && r > 0 && Encoding.ASCII.GetString(lb, 0, (int)r).StartsWith(prefix)) hit = true; });
        th.IsBackground = true; th.Start();
        if (!th.Join(150)) { hung++; continue; }
        CloseHandle(dup);
        if (hit) hits.Append("0x" + hv.ToInt64().ToString("x") + ((attrs & 2) != 0 ? ":inherit " : ":no-inherit "));
      }
      return (hits.Length > 0 ? hits.ToString().Trim() : "none") + (hung > 0 ? " (skipped " + hung + " blocking handles)" : "");
    } finally { Marshal.FreeHGlobal(buf); CloseHandle(ph); }
  }
}
