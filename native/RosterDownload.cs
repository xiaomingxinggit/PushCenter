using System;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Automation;

static partial class ReadRoster {
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr w, uint cmd);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr w, uint flags);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr w, IntPtr after, int x, int y, int width, int height, uint flags);

    const string Covered = "排班表下载按钮被遮挡，请检查钉钉文档窗口。";
    const string RecoveryTitle = "是否恢复页面？";
    const uint KeepSizeAndFocus = 0x0001 | 0x0004 | 0x0010 | 0x0200;

    static IntPtr RootAt(Point point) { return GetAncestor(WindowFromPoint(point), 2); } // GA_ROOT

    static bool RecoveryContent(IntPtr popup) {
        try {
            var root = AutomationElement.FromHandle(popup);
            var items = root.FindAll(TreeScope.Descendants, new OrCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button)))
                .Cast<AutomationElement>().Select(e => e.Current).Where(c => !c.IsOffscreen).ToArray();
            return items.Any(c => c.ControlType == ControlType.Text && c.Name == "钉钉文档未正常关闭。") &&
                items.Any(c => c.ControlType == ControlType.Button && c.Name == "恢复") &&
                items.Any(c => c.ControlType == ControlType.Button && c.Name == "不恢复并关闭提示");
        } catch (ElementNotAvailableException) { return false; }
        catch (COMException) { return false; }
    }

    // 关闭恢复提示会丢弃上次会话。只把已确认的同属窗口移出工具栏，不操作其任何按钮。
    static void WithRecoveryAside(IntPtr preview, IntPtr popup, Action check, Action use) {
        int pid = Pid(preview);
        Func<bool> owned = () => pid > 0 && Pid(preview) == pid && Pid(popup) == pid &&
            GetWindow(popup, 4) == preview && IsWindowVisible(popup) && Caption(popup) == RecoveryTitle;
        Rect frame, original;
        if (!owned() || !WaitForState(() => { check(); return owned() && RecoveryContent(popup); }, 1200, 100) ||
            !GetWindowRect(preview, out frame) || !GetWindowRect(popup, out original))
            throw new InvalidOperationException(Covered);
        int x = frame.Left + 24;
        if (x + original.Right - original.Left > frame.Right - 220)
            throw new InvalidOperationException(Covered);
        check();
        if (!owned() || !SetWindowPos(popup, IntPtr.Zero, x, original.Top, 0, 0, KeepSizeAndFocus))
            throw new InvalidOperationException(Covered);
        try {
            use();
        } finally {
            Rect current;
            if (owned() && GetWindowRect(popup, out current) && current.Left == x && current.Top == original.Top)
                SetWindowPos(popup, IntPtr.Zero, original.Left, original.Top, 0, 0, KeepSizeAndFocus);
        }
    }

    static void WithDownloadPoint(IntPtr preview, Action<Point> use) {
        Check(preview);
        Rect frame;
        if (!GetWindowRect(preview, out frame)) throw new InvalidOperationException(Covered);
        double dpi = GetDpiForWindow(preview) / 96.0;
        // 估计位置仅用于查找遮挡的窗口。点击位置必须由实际图标确定。
        var probe = new Point(frame.Right - (int)(83 * dpi), frame.Top + (int)(93 * dpi));
        var cover = RootAt(probe);
        Action locate = () => {
            Point? point = null;
            if (!WaitForState(() => {
                Check(preview);
                if (RootAt(probe) != preview) return false;
                point = DownloadPoint(preview);
                return point.HasValue && RootAt(point.Value) == preview;
            }, 1600, 90)) throw new InvalidOperationException(RootAt(probe) != preview ? Covered :
                "预览里没有识别到下载图标，请确认可下载并放大钉钉文档窗口。");
            Check(preview);
            use(point.Value);
        };
        if (cover == preview) locate();
        else WithRecoveryAside(preview, cover, () => Check(preview), locate);
    }
}
