using System;

// 用可控的主窗口和前台状态运行实际 Launch，不调用真实 Windows 输入接口。
static partial class ReadRoster {
    const int mainPid = 7;
    static readonly IntPtr window = (IntPtr)123;
    static IntPtr main, foreground;
    static Layout mainLayout;
    static WindowSignals signals;
    static int ticks, attempts, launched, centered, restored, polls;
    static string scenario;
    static bool minimized;
    static void Stage(string name) {}
    static void OpenClient() { launched++; }
    static IntPtr MainWindow() {
        if (scenario == "late" && ++ticks < 7) return IntPtr.Zero;
        if (ticks > 12) throw new Exception("主窗口已出现却没有请求前台");
        if (mainLayout == null) mainLayout = new Layout();
        return window;
    }
    static bool WaitForState(Func<bool> ready, int timeout, int poll) {
        for (int i = 0; i < timeout; i += poll) {
            polls++;
            if (scenario == "boundary" && polls == 10) foreground = window;
            if (scenario == "transient" && polls == 3) foreground = IntPtr.Zero;
            if (ready()) return true;
        }
        return false;
    }
    static int Pid(IntPtr w) { return scenario == "reused" && attempts > 0 ? 42 : mainPid; }
    static string Caption(IntPtr w) { return "钉钉"; }
    static bool IsIconic(IntPtr w) { return minimized; }
    static bool IsWindowVisible(IntPtr w) { return true; }
    static bool IsWindowEnabled(IntPtr w) {
        return scenario != "disabled" && scenario != "modal" && !(scenario == "covered" && minimized);
    }
    static IntPtr GetForegroundWindow() { return foreground; }
    static uint GetDpiForWindow(IntPtr w) { return 96; }
    static void ShowWindowAsync(IntPtr w, int cmd) {
        Must(w == window && cmd == 9);
        minimized = false;
        restored++;
    }
    static bool SetForegroundWindow(IntPtr w) {
        Must(w == window && !minimized && Pid(w) == mainPid && IsWindowEnabled(w));
        attempts++;
        if (scenario == "denied" || scenario == "boundary" || scenario == "reused" ||
            (scenario == "retry" && attempts == 1) || (scenario == "launcher" && launched == 0)) return false;
        foreground = window;
        return true;
    }
    static void Check(IntPtr w) {
        if (w != window || w != foreground || Pid(w) != mainPid) throw new Exception("窗口切换");
    }
    class Layout {
        public IntPtr Handle = window;
        public void Center(uint dpi) {
            Must(foreground == window && !minimized && signals == null);
            centered++;
            if (scenario == "layout") foreground = IntPtr.Zero;
        }
    }
    class WindowSignals {
        public WindowSignals(int pid) { Must(pid == mainPid && centered == 1 && foreground == window); }
    }
    static void Must(bool ok, [System.Runtime.CompilerServices.CallerLineNumber] int line=0) {
        if (!ok) throw new InvalidOperationException(scenario + " at " + line);
    }
    static void Blocked() {
        try { Launch(); }
        catch (InvalidOperationException) { throw; }
        catch (Exception) { return; }
        Must(false);
    }
    static int Main(string[] args) {
        scenario = args[0];
        minimized = scenario == "minimized" || scenario == "covered" || scenario == "modal";
        if (scenario == "active") foreground = window;
        try {
            if (scenario == "denied" || scenario == "disabled" || scenario == "modal" || scenario == "reused") {
                Blocked();
                Must(signals == null && centered == 0);
                Must(scenario != "reused" || attempts == 1);
                Must(scenario != "disabled" || (attempts == 0 && launched == 0));
                Must(scenario != "modal" || (restored == 1 && attempts == 0 && launched == 0));
                Must(scenario != "denied" || (attempts >= 2 && attempts <= 12));
            } else {
                Launch();
                Must(signals != null && centered == 1 && foreground == main);
                Must(launched == (scenario == "late" || scenario == "launcher" ? 1 : 0));
                Must(restored == (scenario == "minimized" || scenario == "covered" ? 1 : 0));
                Must(scenario != "active" || attempts == 0);
                Must((scenario != "retry" && scenario != "transient") || attempts == 2);
                int first = attempts;
                Launch();
                foreground = IntPtr.Zero;
                Blocked();
                Must(attempts == first && centered == 1);
            }
            return 0;
        } catch (Exception ex) { Console.Error.WriteLine(ex); return 1; }
    }
}
