using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// 只在独立且不可见的 Windows 桌面创建测试窗，无需钉钉、鼠标、键盘或真实联系人。
class WindowTests {
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, int flags, int access, IntPtr security);
    [DllImport("user32.dll", SetLastError=true)] static extern bool SetThreadDesktop(IntPtr desk);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr w, int command);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr w);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);

    static void Must(bool passed, [System.Runtime.CompilerServices.CallerLineNumber] int line=0) {
        if (!passed) throw new Exception("Window test failed at line " + line);
    }

    static void Verify(Form form, bool maximized, bool minimized) {
        IntPtr w = form.Handle;
        Rectangle original = form.Bounds;
        Rectangle area = Screen.FromHandle(w).WorkingArea;
        if (maximized) ShowWindow(w,3);
        if (minimized) ShowWindow(w,7);
        try {
            using (var task = new DingTalkWindow(w, () => form.Handle == w)) {
                if (IsIconic(w)) ShowWindow(w,9);
                task.Center(96);
                Must(!IsZoomed(w) && !IsIconic(w));
                Must(form.Bounds == DingTalkWindow.CenteredBounds(area,96));
                if (minimized) throw new OperationCanceledException();
            }
        } catch (OperationCanceledException) { }
        Must(IsIconic(w));
        ShowWindow(w,9);
        Must(IsZoomed(w) == maximized);
        if (maximized) ShowWindow(w,9);
        Must(form.Bounds == original);
    }

    // 模拟用户窗口的消息循环暂时阻塞。超时线程必须能够排入还原请求并退出。
    static void VerifyTimeout(Form form, IntPtr desktop, bool maximized) {
        IntPtr w = form.Handle;
        var original = form.Bounds;
        if (maximized) ShowWindow(w,3);
        using (var task = new DingTalkWindow(w, () => true)) {
            task.Center(96);
            bool dispatched = false;
            var deadline = new Thread(() => {
                if (!SetThreadDesktop(desktop)) return;
                task.Dispose();
                dispatched = true;
            }) { IsBackground=true };
            deadline.Start();
            bool ready = deadline.Join(1200);
            for (int i=0; i<20 && !IsIconic(w); i++) {
                Application.DoEvents();
                Thread.Sleep(25);
            }
            Must(ready && dispatched && IsIconic(w));
            ShowWindow(w,9);
            Must(IsZoomed(w) == maximized);
            if (maximized) ShowWindow(w,9);
            Must(form.Bounds == original);
        }
        Must(!IsIconic(w));
    }

    [MTAThread]
    static int Main() {
        try { Run(); return 0; }
        catch (Exception e) { Console.Error.WriteLine(e); return 1; }
    }

    static void Run() {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        IntPtr desktop = CreateDesktop("PushCenter-test-" + Guid.NewGuid().ToString("N"),
            IntPtr.Zero, IntPtr.Zero, 0, 0x0001 | 0x0002 | 0x0080, IntPtr.Zero);
        if (desktop == IntPtr.Zero || !SetThreadDesktop(desktop))
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        Must(DingTalkWindow.CenteredBounds(new Rectangle(-2560,-50,2560,1440),144) ==
            new Rectangle(-2180,70,1800,1200));
        var small = new Rectangle(120,48,1000,660);
        var bounds = DingTalkWindow.CenteredBounds(small,120);
        Must(small.Contains(bounds) && bounds.Width >= 900 && bounds.Height >= 590);
        Must(bounds.Left - small.Left == small.Right - bounds.Right);
        Must(bounds.Top - small.Top == small.Bottom - bounds.Bottom);
        using (var main = new Form {StartPosition=FormStartPosition.Manual, Bounds=new Rectangle(52,66,650,448)}) {
            main.Show();
            Verify(main,false,false);
            Verify(main,false,true);
            Verify(main,true,false);
            Verify(main,true,true);
            VerifyTimeout(main,desktop,false);
            VerifyTimeout(main,desktop,true);
            Verify(main,false,false);
            bool valid = true;
            using (var session = new DingTalkWindow(main.Handle, () => valid)) {
                session.Center(96);
                valid = false;
            }
            Must(!IsIconic(main.Handle));
            using (var doc = new Form()) {
                doc.Show();
                DingTalkWindow.MaximizeDocument(doc.Handle);
                Must(IsZoomed(doc.Handle) && !IsZoomed(main.Handle));
                DingTalkWindow.MaximizeDocument(doc.Handle);
                Must(IsZoomed(doc.Handle));
            }
        }
    }
}
