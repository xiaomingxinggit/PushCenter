using System;

static partial class ReadRoster {
    static bool MainReady() {
        if (mainLayout.Handle != main || Pid(main) != mainPid || Caption(main) != "钉钉")
            throw new Exception("钉钉主窗口已切换，已停止。");
        return IsWindowVisible(main) && IsWindowEnabled(main) && !IsIconic(main) && GetForegroundWindow() == main;
    }

    // 每次实际发现窗口后才计算激活次数。只在任务开始时恢复、请求前台，之后留时间给用户确认。
    static bool WaitForMain(int timeout) {
        const int pollMs = 100;
        int polls = 0, restoreMs = 0, availableMs = 0;
        bool focused = false;
        return WaitForState(() => {
            if (++polls * pollMs == 2000) Console.WriteLine("FOCUS");
            if (main == IntPtr.Zero) main = MainWindow();
            if (main == IntPtr.Zero) return false;
            if (MainReady()) {
                // 系统恢复窗口、启动器退出时前台可能短暂变化，连续两次确认才开始操作。
                if (focused) return true;
                focused = true;
                return false;
            }
            focused = false;
            if (!IsWindowVisible(main)) return false;
            // 最小化时主窗口可能暂不可用。恢复后仍有对话框阻塞就等待，不对它做输入。
            if (IsIconic(main)) {
                if (restoreMs < 2000 && restoreMs % 400 == 0) ShowWindowAsync(main, 9);
                restoreMs += pollMs;
                return false;
            }
            if (!IsWindowEnabled(main)) return false;
            if (availableMs < 2000 && availableMs % 400 == 0) SetForegroundWindow(main);
            availableMs += pollMs;
            return false;
        }, timeout, pollMs);
    }

    static void Launch() {
        // 已激活的批次不再抢焦点。中途用户切换窗口或钉钉重启时中止。
        if (mainLayout != null) {
            Check(main);
            if (!MainReady()) throw new Exception("钉钉主窗口已切换，已停止。");
            return;
        }
        Stage("launch");
        main = MainWindow();
        if (main == IntPtr.Zero || !WaitForMain(1000)) {
            // 末次轮询才拿到前台时，只需再确认稳定，避免启动器把焦点抢走。
            if (main == IntPtr.Zero || (!MainReady() && IsWindowEnabled(main))) OpenClient();
            if (!WaitForMain(20000)) {
                if (main == IntPtr.Zero) throw new Exception("未找到钉钉主窗口，请完成登录后重试。");
                throw new Exception("钉钉未进入前台，请打开钉钉主窗口后重试。");
            }
        }
        Check(main);
        mainLayout.Center(GetDpiForWindow(main));
        // 窗口布局调整完成后，第一次搜索或核对会话之前再确认一次。
        if (!MainReady() && !WaitForMain(1200))
            throw new Exception("钉钉未能保持前台，请打开钉钉主窗口后重试。");
        Check(main);
        signals = new WindowSignals(mainPid);
    }
}
