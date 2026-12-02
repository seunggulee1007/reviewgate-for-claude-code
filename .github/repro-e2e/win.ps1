# Throwaway repro helpers (never merged): windows on screen with their dialog texts, job membership, screenshots.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices; using System.Collections.Generic;
public static class RgW {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint a, bool i, uint pid);
  [DllImport("kernel32.dll")] public static extern bool IsProcessInJob(IntPtr p, IntPtr j, out bool r);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
  static string Text(IntPtr h) { var t = new StringBuilder(1024); GetWindowText(h, t, 1024); return t.ToString(); }
  static string Cls(IntPtr h) { var c = new StringBuilder(256); GetClassName(h, c, 256); return c.ToString(); }
  public static List<string> List() {
    var r = new List<string>(); IntPtr fg = GetForegroundWindow();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      string t = Text(h), c = Cls(h);
      if (t.Length == 0 && c != "#32770") return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      var kids = new List<string>();
      if (c == "#32770") EnumChildWindows(h, (k, l2) => { string kt = Text(k); if (kt.Length > 0 && IsWindowVisible(k)) kids.Add(Cls(k) + ":" + kt.Replace("\r", " ").Replace("\n", " ")); return true; }, IntPtr.Zero);
      r.Add("pid=" + pid + " class=" + c + " title='" + t + "'" + (IsIconic(h) ? " [minimized]" : "") + (h == fg ? " [FOREGROUND]" : "") + (kids.Count > 0 ? " texts=[" + string.Join(" | ", kids) + "]" : ""));
      return true;
    }, IntPtr.Zero);
    return r;
  }
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  // Clicks the button labelled `text` (without '&') in a visible dialog of process `pid`; true when one was found.
  public static bool Click(uint pid, string text) {
    bool done = false;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (done || p != pid || !IsWindowVisible(h) || Cls(h) != "#32770") return true;
      EnumChildWindows(h, (k, l2) => { if (!done && Cls(k) == "Button" && Text(k).Replace("&", "") == text) { PostMessage(k, 0x00F5, IntPtr.Zero, IntPtr.Zero); done = true; } return true; }, IntPtr.Zero);
      return true;
    }, IntPtr.Zero);
    return done;
  }
  public static string InJob(uint pid) {
    IntPtr p = OpenProcess(0x1000, false, pid); if (p == IntPtr.Zero) return "job?";
    bool r; IsProcessInJob(p, IntPtr.Zero, out r); CloseHandle(p); return r ? "in-job" : "no-job";
  }
}
"@
function Shot([string]$path) {
  try {
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    [System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
    $bmp.Save($path)
    $bmp.Dispose()
  } catch { "no screenshot: $_" }
}
