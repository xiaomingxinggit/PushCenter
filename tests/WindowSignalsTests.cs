using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

static partial class ReadRoster {
    [DllImport("user32.dll")] static extern void NotifyWinEvent(uint id, IntPtr window, int obj, int child);
    static bool timedOut = false;
    [STAThread]
    static void Main() {
        if (!WaitForState(() => true, 120, 50)) throw new Exception("初始状态已满足");
        int polls = 0;
        if (!WaitForState(() => ++polls == 3, 700, 50)) throw new Exception("无事件时也必须轮询");
        if (WaitForState(() => false, 60, 100)) throw new Exception("不满足条件时不得继续");
        if (WaitForState(() => { Thread.Sleep(90); return true; }, 40, 50))
            throw new Exception("单次读取已超时，不得继续");
        using (var window = new Form())
        using (signals = new WindowSignals(Process.GetCurrentProcess().Id)) {
            var hwnd = window.Handle;
            int count = 0;
            // 门限远大于事件间隔，若等到轮询才返回则判为未收到事件。
            using (var timer = new System.Threading.Timer(_ => NotifyWinEvent(0x800A, hwnd, -4, 0), null, 50, 50)) {
                if (!WaitForState(() => ++count == 3, 1800, 2400)) throw new Exception("未被多次控件事件唤醒");
                if (WaitForState(() => false, 160, 250)) throw new Exception("不得把通知当作操作成功");
            }
        }
        signals = null;
        timedOut = true;
        try { WaitForState(() => true, 100, 50); }
        catch (Exception) { return; }
        throw new Exception("任务超时后必须中止");
    }
}
