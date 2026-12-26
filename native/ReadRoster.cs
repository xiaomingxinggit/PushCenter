// Windows 的钉钉全局搜索是独立浮层。收件人优先用 MSAA，排班文件名由本机中文 OCR 验证，
// 输入前校验前台归属。排班同步、复制附件和已确认的图片推送使用独立命令。
using System;
using System.Linq;
using System.Drawing;
using System.Drawing.Imaging;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using System.Runtime.InteropServices;
using Windows.Storage.Streams;
using Microsoft.Win32;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using PreviewIdentity = System.Tuple<System.IntPtr, int, string, string>;
using TabStrip = System.Tuple<string[], int, System.Action>;

static partial class ReadRoster {
    const string Title = "全新直播间排班表";
    static OcrEngine engine;
    static int mainPid;
    static IntPtr main;
    static volatile DingTalkWindow mainLayout;
    static volatile bool timedOut;
    static int scale = 2;

    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Explicit, Size=40)]
    struct Input {
        [FieldOffset(0)] public uint type;
        [FieldOffset(8)] public ushort key;
        [FieldOffset(10)] public ushort scan;
        [FieldOffset(12)] public uint flags;
    }
    delegate bool EnumProc(IntPtr h, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc fn, IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr w, out int pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr w);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr w, int cmd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr w);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] data, int size);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point cursor);
    [DllImport("user32.dll")] static extern void mouse_event(int flags, int x, int y, int data, UIntPtr extra);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr w, uint message, IntPtr wp,
        IntPtr lp, uint flags, uint timeout, out UIntPtr result);

    static int Pid(IntPtr w) { int pid; GetWindowThreadProcessId(w, out pid); return pid; }
    static string Caption(IntPtr w) {
        var sb = new StringBuilder(512);
        GetWindowText(w, sb, sb.Capacity);
        return sb.ToString();
    }
    static string ProcessName(IntPtr w) {
        try { using (var process = Process.GetProcessById(Pid(w))) return process.ProcessName.ToLowerInvariant(); }
        catch { return ""; }
    }
    static IntPtr Find(Func<IntPtr, bool> isTarget) {
        IntPtr result = IntPtr.Zero;
        EnumWindows((h, _) => {
            if (!IsWindowVisible(h) || !isTarget(h)) return true;
            result = h;
            return false;
        }, IntPtr.Zero);
        return result;
    }
    static IntPtr MainWindow() {
        IntPtr window = Find(w => Caption(w) == "钉钉" && ProcessName(w) == "dingtalk");
        if (window == IntPtr.Zero) return window;
        // 恢复最小化窗口之前记录一次原始状态，启动器重试时不可覆盖。
        if (mainLayout == null) {
            var identity = Identity(window);
            if (identity.Item2 <= 0 || identity.Item3 != "dingtalk" || identity.Item4 != "钉钉")
                throw new Exception("无法核实钉钉主窗口，已停止。");
            mainPid = identity.Item2;
            mainLayout = new DingTalkWindow(window, () => identity.Equals(Identity(window)));
        } else if (window != mainLayout.Handle || Pid(window) != mainPid) {
            throw new Exception("钉钉主窗口已切换，已停止。");
        }
        return window;
    }
    static void OpenClient() {
        string command = Registry.GetValue(@"HKEY_CLASSES_ROOT\dingtalk\shell\open\command", "", "") as string;
        var match = Regex.Match(command ?? "", "^\"([^\"]+\\\\DingtalkScheme.exe)\"", RegexOptions.IgnoreCase);
        var root = match.Success ? Path.GetDirectoryName(match.Groups[1].Value) :
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "DingDing");
        var exe = Path.Combine(root, "DingtalkLauncher.exe");
        if (File.Exists(exe)) {
            using (Process.Start(new ProcessStartInfo(exe) { UseShellExecute = false })) { }
        } else if (main == IntPtr.Zero) throw new Exception("没有找到钉钉客户端，请先打开电脑版钉钉。");
    }
    static void Check(IntPtr w) {
        if (timedOut) throw new Exception("钉钉操作超时，已停止。");
        if (w == IntPtr.Zero || GetForegroundWindow() != w || (Pid(w) != mainPid && ProcessName(w) != "dingtalkdoc"))
            throw new Exception("钉钉窗口已切换，操作已停止，请重新同步。");
        if (new[] { 0x10, 0x11, 0x12, 0x5B, 0x5C }.Any(k => GetAsyncKeyState(k) < 0))
            throw new Exception("检测到按键操作，请松开快捷键后重试。");
    }
    static void Send(IntPtr w, List<Input> keys) {
        Check(w);
        if (SendInput((uint)keys.Count, keys.ToArray(), 40) != keys.Count) throw new Exception("钉钉未能接收操作，请检查前台窗口。");
    }
    static void Key(IntPtr w, params ushort[] codes) {
        var keys = new List<Input>();
        foreach (var key in codes) keys.Add(new Input { type=1, key=key });
        foreach (var key in codes.Reverse()) keys.Add(new Input { type=1, key=key, flags=2 });
        Send(w, keys);
    }
    static void Type(IntPtr w, string query) {
        var keys = new List<Input>();
        foreach (char c in query) {
            keys.Add(new Input { type=1, scan=c, flags=4 });
            keys.Add(new Input { type=1, scan=c, flags=6 });
        }
        Send(w, keys);
    }
    static void Click(IntPtr w, Point p, Action beforeClick = null) {
        Check(w);
        if (Pid(WindowFromPoint(p)) != Pid(w)) throw new Exception("搜索结果被其他窗口遮挡，请重新同步。");
        if (!SetCursorPos(p.X, p.Y)) throw new Exception("无法定位钉钉控件，已停止。");
        Check(w);
        if (beforeClick != null) {
            beforeClick();
            Check(w);
        }
        Point cursor;
        if (!GetCursorPos(out cursor) || cursor != p || Pid(WindowFromPoint(cursor)) != Pid(w))
            throw new Exception("鼠标位置或钉钉控件已变化，已停止。");
        mouse_event(2, 0, 0, 0, UIntPtr.Zero);
        mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    }

    class Label {
        public string Text;
        public Point Center;
        public int Top;
    }

    static List<Label> Labels(IntPtr w, int maxHeight, int skipLeft = 0, bool restoreDash = false,
        int groupThreshold = 0) {
        Check(w);
        Rect rect; GetWindowRect(w, out rect);
        rect.Left += skipLeft;
        int width = Math.Min(rect.Right - rect.Left, (int)OcrEngine.MaxImageDimension / scale);
        int height = Math.Min(rect.Bottom - rect.Top, maxHeight);
        if (width < 200 || height < 50) return new List<Label>();
        using (var screen = new Bitmap(width, height, PixelFormat.Format32bppArgb))
        using (var enlarged = new Bitmap(width * scale, height * scale, PixelFormat.Format32bppArgb)) {
            using (var g = Graphics.FromImage(screen)) g.CopyFromScreen(rect.Left, rect.Top, 0, 0, screen.Size);
            using (var g = Graphics.FromImage(enlarged)) g.DrawImage(screen, 0, 0, enlarged.Width, enlarged.Height);
            var bits = enlarged.LockBits(new Rectangle(Point.Empty, enlarged.Size), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            var pixels = new byte[bits.Stride * bits.Height];
            Marshal.Copy(bits.Scan0, pixels, 0, pixels.Length);
            enlarged.UnlockBits(bits);
            // 搜索关键词用浅橙色显示。用颜色中最暗的通道还原文字，避免 OCR 漏掉“全新”。
            for (int i = 0; i < pixels.Length; i += 4) {
                // 群名呈橙色，人数为深色。必要时二值化蓝通道，减轻相邻蓝色徽标对人数的干扰。
                byte dark = groupThreshold > 0 ? (byte)(pixels[i] < groupThreshold ? 0 : 255)
                    : Math.Min(pixels[i], Math.Min(pixels[i + 1], pixels[i + 2]));
                pixels[i] = pixels[i+1] = pixels[i+2] = dark;
                pixels[i+3] = 255;
            }
            IBuffer buffer;
            using (var writer = new DataWriter()) { writer.WriteBytes(pixels); buffer = writer.DetachBuffer(); }
            using (var bitmap = SoftwareBitmap.CreateCopyFromBuffer(buffer, BitmapPixelFormat.Bgra8,
                enlarged.Width, enlarged.Height, BitmapAlphaMode.Ignore)) {
                var op = engine.RecognizeAsync(bitmap);
                while (op.Status == Windows.Foundation.AsyncStatus.Started) Thread.Sleep(20);
                var result = op.GetResults();
                return result.Lines.Where(l => l.Words.Count > 0).Select(l => {
                    var word = l.Words[l.Words.Count / 2].BoundingRect;
                    string text = l.Text;
                    if (restoreDash && text.Contains("一")) {
                        double lineHeight = l.Words.Max(x => x.BoundingRect.Height);
                        text = String.Concat(l.Words.Select(x => ContactMatch.OcrGlyph(
                            x.Text, x.BoundingRect.Width, x.BoundingRect.Height, lineHeight)));
                    }
                    return new Label {
                        Text=Regex.Replace(text, @"\s+", ""),
                        Top=(int)word.Y / scale,
                        Center=new Point(rect.Left + (int)(word.X + word.Width / 2) / scale,
                            rect.Top + (int)(word.Y + word.Height / 2) / scale)
                    };
                }).ToList();
            }
        }
    }

    static void OcrSearch(IntPtr panel, string term) {
        if (engine == null) engine = OcrEngine.TryCreateFromLanguage(new Language("zh-CN"));
        if (engine == null) throw new Exception("请先安装 Windows 简体中文 OCR 语言包。");
        scale = 2;
        if (!WaitForState(() => {
            var labels = Labels(panel, 220);
            return labels.Any(l => l.Text.Contains("聊天记录")) && labels.Any(l => l.Text.Contains("文档"));
        }, 2400, 150))
            throw new Exception("未识别到钉钉全局搜索，请确认已登录且搜索面板没有被遮挡。");
        Key(panel, 0x11, 0x41);
        Type(panel, term);
        // OCR 无法确认异步查询值，给旧结果留出消失时间，再由调用方识别卡片。
        Thread.Sleep(950);
    }

    static HashSet<IntPtr> Search() {
        var panel = OpenSearchPanel();
        var verify = SearchView.Roster(panel, "全新");
        if (verify == null) OcrSearch(panel, "全新");
        else {
            // 输入框的回读可能早于结果刷新。与 OCR 路径一样避免立即点击上一轮的文件。
            Thread.Sleep(950);
            verify();
        }
        for (int i = 0; i < 8; i++) {
            scale = 4 - i % 3;
            var labels = Labels(panel, 410);
            var matches = labels.Where(l => Regex.IsMatch(l.Text, "^" + Title + @"[.。\u00b7]xlsx$", RegexOptions.IgnoreCase)).ToArray();
            if (matches.Length > 1) throw new Exception("发现多份同名排班表，请手动选择正确文件。");
            if (matches.Length == 1) {
                // 旧版单页预览只能关闭新窗口。新版多标签窗口另行核对活动标签。
                var existing = new HashSet<IntPtr>();
                bool complete = EnumWindows((h, _) => { existing.Add(h); return true; }, IntPtr.Zero);
                Click(panel, matches[0].Center, verify);
                return complete ? existing : null;
            }
            Thread.Sleep(500);
        }
        throw new Exception("钉钉没有显示唯一的《全新直播间排班表.xlsx》，请检查文档权限或手动导入。");
    }

    static IntPtr Preview(PreviewIdentity expected = null) {
        for (int i = 0; i < 18; i++) {
            Thread.Sleep(480);
            IntPtr w = GetForegroundWindow();
            var document = Identity(w);
            if (document.Item3 != "dingtalkdoc" || document.Item4 == "另存为" ||
                (expected != null && !expected.Equals(document))) continue;
            // 先最大化文档外壳，避免窄窗口截断文件名。旧版预览要先识别出排班表。
            bool shell = document.Item4 == "钉钉 - 文档";
            Check(w);
            if (shell) DingTalkWindow.MaximizeDocument(w);
            scale = 2 + i % 2;
            var lines = Labels(w, 150);
            if (!lines.Any(l => l.Text.Contains(Title) && l.Top > 40)) continue;
            Check(w);
            if (!document.Equals(Identity(w))) continue;
            if (!shell) DingTalkWindow.MaximizeDocument(w);
            Check(w);
            return w;
        }
        throw new Exception("没有确认到指定的钉钉文档预览，请检查文件访问权限。");
    }

    // 通过箭头、底部托盘和留白核验下载图标。相邻的分享、编辑、菜单都不满足这些条件。
    static Point? DownloadPoint(IntPtr w) {
        Check(w);
        Rect bounds; GetWindowRect(w, out bounds);
        int left = bounds.Right - 220;
        using (var area = new Bitmap(220, 220)) {
            using (var g = Graphics.FromImage(area)) g.CopyFromScreen(left, bounds.Top, 0, 0, area.Size);
            for (int y = 52; y <= 186; y++) {
                double k = y / 85.0;
                int origin = (int)Math.Round(220 - 76 * k);
                for (int x = origin - 12; x <= origin + 12; x++) {
                    int background = area.GetPixel(x + (int)(12 * k), y).G;
                    Func<int, int, bool> ink = (dx, dy) =>
                        Math.Abs(area.GetPixel(x + (int)Math.Round(k * dx), y + (int)Math.Round(k * dy)).G - background) >= 85;
                    if (!ink(0, -5) || !ink(0, 0) || !ink(0, 7)) continue;
                    if (ink(5,-5) || ink(-5,-5) || ink(0,5) || ink(-5,3) || ink(5,3)) continue;
                    if (!ink(-5,7) || !ink(5,7) || !ink(-8,5) || !ink(8,5)) continue;
                    if ((!ink(-3,1) && !ink(-3,0)) || (!ink(3,1) && !ink(3,0))) continue;
                    return new Point(left+x, bounds.Top+y);
                }
            }
        }
        return null;
    }

    static AutomationElement RosterSaveButton(AutomationElement dialog) {
        // 文件分组和列表项也会使用编号 1，必须在按钮中定位唯一的保存操作。
        var buttons = dialog.FindAll(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
            new PropertyCondition(AutomationElement.AutomationIdProperty, "1")));
        if (buttons.Count != 1) return null;
        var button = buttons[0];
        if (!button.Current.IsEnabled || !Regex.IsMatch(button.Current.Name, @"^保存(?:\s*(?:\(&?[Ss]\)|（&?[Ss]）))?$")) return null;
        return button;
    }

    static void SaveAs(IntPtr w, string target) {
        if (ProcessName(w) != "dingtalkdoc" || Caption(w) != "另存为") throw new Exception("未找到钉钉的另存为对话框。");
        var dialog = AutomationElement.FromHandle(w);
        var inputs = dialog.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit));
        var save = RosterSaveButton(dialog);
        ValuePattern field = null;
        foreach (AutomationElement input in inputs) {
            object pattern;
            if (!input.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) continue;
            var value = (ValuePattern)pattern;
            var name = value.Current.Value;
            if (input.Current.AutomationId == "1001" && Regex.IsMatch(name, "^" + Title + @"(?:\s*[（(]\d+[）)])?(?:\.xlsx)?$", RegexOptions.IgnoreCase))
                field = value;
        }
        if (field == null || save == null)
            throw new Exception("下载文件名与目标不符或无法确认保存按钮，已停止。");
        if (File.Exists(target)) throw new Exception("临时文件已存在，请重新同步。");
        Check(w);
        field.SetValue(target);
        Thread.Sleep(160);
        if (!String.Equals(field.Current.Value, target, StringComparison.OrdinalIgnoreCase))
            throw new Exception("未能确认本次下载路径，请重新同步。");
        Check(w);
        ((InvokePattern)save.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
        Console.WriteLine("SAVED");
    }

    static PreviewIdentity Identity(IntPtr w) {
        return Tuple.Create(w, Pid(w), ProcessName(w), Caption(w));
    }

    // 只读取钉钉文档外壳的标签栏，不在工作表、下载面板或钉钉主窗口中找关闭按钮。
    // 返回有序标签名、唯一活动标签的位置及其关闭操作。没有标签时仍需识别文档首页。
    static TabStrip DocumentTabs(PreviewIdentity preview) {
        if (preview.Item3 != "dingtalkdoc" || preview.Item4 != "钉钉 - 文档") return null;
        // 冷启动时第一次 Windows 辅助功能查询才会触发 Chromium 构建文档树。
        for (int attempt = 0; attempt < 5; attempt++) {
            if (attempt != 0) Thread.Sleep(100);
            var tabs = ReadDocumentTabs(preview);
            if (tabs != null && (tabs.Item3 != null || attempt == 4)) return tabs;
        }
        return null;
    }

    static TabStrip ReadDocumentTabs(PreviewIdentity preview) {
        try {
            var w = preview.Item1;
            var shell = AutomationElement.FromHandle(w).FindFirst(TreeScope.Descendants, new AndCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document),
                new PropertyCondition(AutomationElement.NameProperty, "appName")));
            if (shell == null) return null;
            var items = shell.FindAll(TreeScope.Children, Condition.TrueCondition).Cast<AutomationElement>().ToArray();
            var groups = items.Where(item => item.Current.ControlType == ControlType.Group).ToArray();
            if (groups.Length == 0 || groups[0].Current.Name != "文档首页" ||
                !items.Any(item => item.Current.ControlType == ControlType.Button && item.Current.Name == "新建")) return null;
            var titles = groups.Skip(1).Select(item => item.Current.Name).ToArray();
            int selected = -1;
            Action close = null;
            for (int i = 0; i < titles.Length; i++) {
                var buttons = groups[i+1].FindAll(TreeScope.Children,
                    new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
                if (buttons.Count == 0) continue;
                if (buttons.Count != 1 || selected != -1) return null;
                var button = buttons[0];
                selected = i;
                object pattern;
                if (titles[i] != Title + ".xlsx" || !button.Current.IsEnabled || button.Current.IsOffscreen ||
                    !Regex.IsMatch(button.Current.Name, "^(关闭(此?标签页)?)?$") ||
                    !button.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) continue;
                close = () => {
                    Check(w);
                    if (IsWindowEnabled(w) && preview.Equals(Identity(w))) ((InvokePattern)pattern).Invoke();
                };
            }
            return Tuple.Create(titles, selected, close);
        } catch (Exception) { return null; }
    }

    // 标签区以外还可能保留旧页面的辅助功能节点。只接受实际命中点的标题文本，并与它所属的文档核对。
    static string DocumentHeading(AutomationElement text, double x, double y) {
        if (text == null || text.Current.ControlType != ControlType.Text || text.Current.IsOffscreen ||
            !text.Current.BoundingRectangle.Contains(x, y)) return null;
        string name = text.Current.Name;
        var node = text;
        for (int i = 0; i < 8; i++) {
            node = TreeWalker.ControlViewWalker.GetParent(node);
            if (node == null) break;
            if (node.Current.ControlType != ControlType.Document) continue;
            return !node.Current.IsOffscreen && node.Current.BoundingRectangle.Contains(x, y) &&
                name == Title + ".xlsx" && node.Current.Name == name ? name : "";
        }
        return null;
    }

    static string[] RosterHeaders(IntPtr w, bool tabbed) {
        Rect bounds;
        if (tabbed && GetWindowRect(w, out bounds)) {
            // 最大化的文档标题行与下载按钮同高。OCR 有时会把右侧图标识别为文件名的最后一个字符。
            double k = GetDpiForWindow(w) / 96.0;
            var point = new Point(bounds.Left + (int)(120 * k), bounds.Top + (int)(93 * k));
            for (int i = 0; i < 3; i++) {
                if (i > 0) Thread.Sleep(80);
                Check(w);
                if (RootAt(point) != w) return new string[0];
                try {
                    var text = AutomationElement.FromPoint(new System.Windows.Point(point.X, point.Y));
                    string name = DocumentHeading(text, point.X, point.Y);
                    if (name != null) return new[] { name };
                } catch (ElementNotAvailableException) { }
                catch (COMException) { }
            }
        }
        // 旧预览或未提供标题控件时仍要求 OCR 唯一完整命中。
        return Labels(w, 150).Where(l => l.Top > 40).Select(l => l.Text).ToArray();
    }

    enum PreviewClose { WaitingForFile, Keep, Requested }

    // 保存按钮的 Invoke 会先于文件落盘返回。只在文件可读且已没有写入者时收起预览。
    static PreviewClose TryCloseRoster(PreviewIdentity preview, HashSet<IntPtr> existing, string target,
        Func<PreviewIdentity> active, Func<string[]> headers, Action<IntPtr> close, TabStrip before, Func<TabStrip> readTabs) {
        IntPtr w = preview.Item1;
        if (existing == null || w == IntPtr.Zero || w == main ||
            preview.Item2 <= 0 || preview.Item3 != "dingtalkdoc" || !preview.Equals(active())) return PreviewClose.Keep;
        if (before == null && (existing.Contains(w) || preview.Item4 == "钉钉 - 文档")) return PreviewClose.Keep;
        try {
            using (var file = File.Open(target, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                if (file.Length == 0) return PreviewClose.WaitingForFile;
            }
        } catch (IOException) { return PreviewClose.WaitingForFile; }
        // 文档可能在同一窗口内切换，只接受完整文件名，识别后再核对前台窗口。
        if (headers().Count(text => Regex.IsMatch(text, "^" + Title + @"(?:[.。\u00b7]xlsx)?$", RegexOptions.IgnoreCase)) != 1
            || !preview.Equals(active())) return PreviewClose.Keep;
        if (before != null) {
            int index = before.Item2;
            if (index < 0 || index >= before.Item1.Length || before.Item1[index] != Title + ".xlsx") return PreviewClose.Keep;
            TabStrip current = null;
            // “另存为”刚消失时 Chromium 可能尚未恢复标签树，仅重读，已识别为其他标签则立即停止。
            for (int i = 0; i < 5; i++) {
                if (i > 0) Thread.Sleep(100);
                if (!preview.Equals(active())) return PreviewClose.Keep;
                current = readTabs();
                if (current == null) continue;
                if (current.Item2 != index || !current.Item1.SequenceEqual(before.Item1)) return PreviewClose.Keep;
                if (current.Item3 != null) break;
            }
            if (current == null || current.Item3 == null || !preview.Equals(active())) return PreviewClose.Keep;
            var remaining = before.Item1.Where((name, i) => i != index).ToArray();
            current.Item3();
            // 等到本次标签确实消失。末页自动关闭、切换前台或出现保存提示时不再操作。
            for (int i = 0; ; i++) {
                Thread.Sleep(100);
                if (!preview.Equals(active())) return PreviewClose.Keep;
                var after = readTabs();
                if (after != null && after.Item1.SequenceEqual(remaining)) break;
                if (i >= 14 || (after != null && !after.Item1.SequenceEqual(before.Item1))) return PreviewClose.Keep;
            }
            if (!preview.Equals(active())) return PreviewClose.Keep;
        }
        close(w);
        return PreviewClose.Requested;
    }

    static void CloseSavedRoster(PreviewIdentity preview, HashSet<IntPtr> existing, IntPtr dialog, string target, TabStrip before) {
        if (existing == null) return;
        try {
            for (int i = 0; i < 40; i++) {
                Thread.Sleep(250);
                if (IsWindowVisible(dialog) || GetForegroundWindow() == dialog) continue;
                var result = TryCloseRoster(preview, existing, target,
                    () => IsWindowEnabled(preview.Item1) && IsWindowVisible(preview.Item1) ? Identity(GetForegroundWindow()) : null,
                    () => RosterHeaders(preview.Item1, before != null),
                    w => {
                        Check(w);
                        if (!IsWindowEnabled(w) || !preview.Equals(Identity(w))) return;
                        UIntPtr response;
                        // WM_CLOSE 只发给已核验的文档窗口，不向前台发送全局快捷键。
                        SendMessageTimeout(w, 0x0010, IntPtr.Zero, IntPtr.Zero, 2, 1200, out response);
                    }, before, () => ReadDocumentTabs(preview));
                if (result == PreviewClose.Requested) {
                    // Electron 的 WM_CLOSE 异步完成。只观察，不重复关闭或操作保存提示。
                    for (int poll = 0; poll < 15 && IsWindowVisible(preview.Item1); poll++) {
                        if (!preview.Equals(Identity(GetForegroundWindow()))) break;
                        Thread.Sleep(100);
                    }
                }
                if (result != PreviewClose.WaitingForFile) return;
            }
        } catch (Exception) {
            // 切换窗口或无法核验时保留文档，已下载的文件仍交给主进程校验。
        }
    }

    [MTAThread]
    static int Main(string[] args) {
        Console.OutputEncoding = new UTF8Encoding(false);
        Timer deadline = null;
        try {
            if (args.Length == 1 && args[0] == "ocr-screenshot") return RecognizeScreenshot();
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            Console.InputEncoding = new UTF8Encoding(false);
            // UI 自动化若阻塞，宿主强制结束进程不会执行 finally，提前给窗口归还留出时间。
            int timeout;
            if (Int32.TryParse(Environment.GetEnvironmentVariable("PUSHCENTER_DINGTALK_TIMEOUT_MS"), out timeout)
                && timeout >= 5000) {
                deadline = new Timer(_ => {
                    timedOut = true;
                    if (mainLayout != null) mainLayout.Dispose();
                }, null, timeout - 2000, Timeout.Infinite);
            }
            if (args.Length == 3 && args[0] == "send-batch")
                return DeliveryBatch(args[1], args[2], deadline, timeout);
            if (args.Length == 3 && (args[0] == "contact" || args[0] == "send-picture"))
                return PrepareContact(args[1], args[2], args[0] == "send-picture");
            if (args.Length == 1 && args[0] == "check-studio-group") return GroupDelivery(null, true);
            if (args.Length == 3 && args[0] == "send-studio-group" && ContactMatch.StudioPicture(args[2]))
                return GroupDelivery(ReportFile(args[1], args[2]), true);
            if (args.Length == 1 && args[0] == "check-report-group") return GroupDelivery(null, false);
            if (args.Length == 3 && args[0] == "send-report-group" && ContactMatch.ReportPicture(args[2]))
                return GroupDelivery(ReportFile(args[1], args[2]), false);
            string folder = Path.Combine(Path.GetTempPath(), "PushCenter", "roster");
            Directory.CreateDirectory(folder);
            if (args.Length != 1 || !Regex.IsMatch(args[0], @"^roster-[0-9a-f]{32}\.xlsx$"))
                throw new Exception("下载文件名无效。");
            string target = Path.Combine(folder, args[0]);
            engine = OcrEngine.TryCreateFromLanguage(new Language("zh-CN"));
            if (engine == null) throw new Exception("请先安装 Windows 简体中文 OCR 语言包，或手动导入排班表。");
            Launch();
            Console.WriteLine("READY");
            var existing = SearchOperation(Search);
            var preview = Preview();
            var identity = Identity(preview);
            Console.WriteLine("OPENED");
            WithDownloadPoint(preview, _ => Key(preview, 0x11, 0x52)); // 仅限排班表预览的 Ctrl+R。
            Console.WriteLine("REFRESH");
            Thread.Sleep(1800);
            if (Preview(identity) != preview || !identity.Equals(Identity(preview)))
                throw new Exception("文档窗口发生变化，已停止下载。");
            var before = DocumentTabs(identity);
            WithDownloadPoint(preview, point => Click(preview, point, () => {
                if (RootAt(point) != preview) throw new InvalidOperationException(Covered);
            }));
            Console.WriteLine("DOWNLOAD");
            for (int i = 0; i < 40; i++) {
                Thread.Sleep(250);
                IntPtr w = GetForegroundWindow();
                if (w == preview) continue;
                if (Pid(w) != Pid(preview)) throw new Exception("下载对话框失去焦点，请重新同步。");
                if (Caption(w) != "另存为") continue;
                SaveAs(w, target);
                CloseSavedRoster(identity, existing, w, target, before);
                return 0;
            }
            throw new Exception("未出现钉钉另存为对话框，请检查下载设置。");
        } catch (Exception e) {
            if (timedOut) Console.WriteLine("TIMEOUT");
            Console.WriteLine("ERROR " + e.Message.Replace('\n', ' ').Replace('\r',' '));
            return 1;
        } finally {
            if (deadline != null) deadline.Dispose();
            if (mainLayout != null) mainLayout.Dispose();
            if (signals != null) signals.Dispose();
        }
    }
}
