// 只检查钉钉身份栏、输入框和发送控件，不读取聊天记录。复制模式不会发送。
// 单聊和主播日报群聊共用空草稿、图片、剪贴板和发送按钮核验。
using System;
using System.Runtime.InteropServices;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;
using System.Collections.Specialized;
using Windows.Globalization;
using Windows.Media.Ocr;

static partial class ReadRoster {
    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    static string department;

    static string ContactValue() {
        string value = Console.ReadLine() ?? "";
        if (!Regex.IsMatch(value, @"^[\p{L}\p{N}]{2,24}$")) throw new Exception("联系人信息无效。");
        return value;
    }

    static string ChatLabel(AutomationElement root, string id) {
        var items = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, id));
        var visible = items.Cast<AutomationElement>().Where(x => !x.Current.IsOffscreen).ToArray();
        return visible.Length == 1 ? visible[0].Current.Name : "";
    }

    static bool ChatMatches(string nickname, string realName, string role) {
        Check(main);
        try {
            var root = AutomationElement.FromHandle(main);
            string title = ChatLabel(root, "title_label");
            return ContactMatch.Conversation(title, ChatLabel(root, "subtitle_label"), nickname, realName, role, department);
        } catch (ElementNotAvailableException) { return false; }
    }

    static bool StableChat(Func<bool> matches) {
        if (!matches()) return false;
        Thread.Sleep(280);
        return matches();
    }

    static void LocateContact(string nickname, string realName, string role) {
        Func<bool> verified = () => ChatMatches(nickname, realName, role);
        if (StableChat(verified)) return;
        engine = OcrEngine.TryCreateFromLanguage(new Language("zh-CN"));
        if (engine == null) throw new Exception("请先安装 Windows 简体中文 OCR 语言包。");
        IntPtr panel = SearchPanel(realName);
        double dpi = GetDpiForWindow(panel) / 96.0;
        int skip = nickname == realName ? (int)(55 * dpi) : 0;
        Label pending = null;
        for (int i = 0; i < 7; i++) {
            if (pending == null) scale = 2 + (i + (nickname == realName ? 0 : 1)) % 3;
            // 搜索结果头像也可能包含姓名，略过头像列以免将两行合并为同一人。
            var labels = Labels(panel, (int)OcrEngine.MaxImageDimension / scale, skip);
            var matches = labels.Where(l => {
                if (l.Top < 103 * dpi) return false;
                var nearby = nickname == realName && labels.Any(r => {
                    double gap = (r.Top - l.Top) / dpi;
                    return (gap > 10 && gap < 34 && r.Text == role) ||
                        (gap >= 34 && gap < 61 && ContactMatch.DepartmentLabel(r.Text, department));
                });
                return ContactMatch.Candidate(l.Text, nickname, realName, nearby);
            }).ToArray();
            if (matches.Length > 1) throw new Exception("匹配到多位联系人，未复制附件，请手动核对。");
            if (matches.Length == 1 && pending != null && Math.Abs(matches[0].Top - pending.Top) <= 3 &&
                Math.Abs(matches[0].Center.X - pending.Center.X) <= 5) {
                Click(panel, matches[0].Center);
                for (int j = 0; j < 12; j++) {
                    Thread.Sleep(320);
                    if (GetForegroundWindow() == main && StableChat(verified)) return;
                }
                throw new Exception("未能核对单聊昵称、姓名、职务和部门，未复制附件。");
            }
            pending = matches.SingleOrDefault();
            Thread.Sleep(350);
        }
        throw new Exception("搜索结果中未找到唯一的匹配联系人，未复制附件。");
    }

    static byte[] PicturePixels(System.Drawing.Bitmap image) {
        var rect = new System.Drawing.Rectangle(0,0,image.Width,image.Height);
        var data = image.LockBits(rect, System.Drawing.Imaging.ImageLockMode.ReadOnly, System.Drawing.Imaging.PixelFormat.Format24bppRgb);
        try {
            var pixels = new byte[image.Width * image.Height * 3];
            for (int row = 0; row < image.Height; row++)
                Marshal.Copy(IntPtr.Add(data.Scan0,row * data.Stride), pixels, row * image.Width * 3, image.Width * 3);
            return pixels;
        } finally { image.UnlockBits(data); }
    }

    static string ReportFile(string id, string filename) {
        if (!Regex.IsMatch(id, @"\A[0-9a-f]{32}\z") || !ContactMatch.Attachment(filename))
            throw new Exception("附件名称无效。");
        var file = Path.Combine(Path.GetTempPath(), "PushCenter", "reports", id, filename);
        if (!File.Exists(file)) throw new Exception("未找到准备推送的报告。");
        return file;
    }

    static int PrepareContact(string id, string filename, bool submit) {
        var file = ReportFile(id, filename);
        if (submit && !filename.EndsWith(".png", StringComparison.Ordinal)) throw new Exception("仅支持直接发送图片。");
        Console.InputEncoding = new UTF8Encoding(false);
        var nickname = ContactValue();
        var realName = ContactValue();
        var role = ContactValue();
        department = Console.ReadLine() ?? "";
        if (department.Length > 140 || (department.Length > 0 && !Regex.IsMatch(department, @"^[\p{L}\p{N}（）()]+(-[\p{L}\p{N}（）()]+)*$")))
            throw new Exception("部门信息无效。");
        if (submit && department.Length == 0) throw new Exception("直接发送图片前请补充完整部门。");
        Launch();
        LocateContact(nickname, realName, role);
        return PrepareFile(file, submit, () => ChatMatches(nickname, realName, role));
    }

    static int PrepareFile(string file, bool submit, Func<bool> matches) {
        Check(main);
        if (submit) FocusEmptyEditor(matches);
        bool copied = false;
        uint clipboard = 0;
        var worker = new Thread(() => {
            try {
                if (file.EndsWith(".png", StringComparison.Ordinal)) {
                    using (var image = System.Drawing.Image.FromFile(file))
                    using (var copy = new System.Drawing.Bitmap(image)) {
                        if (image.Width != 1320 || !matches()) return;
                        System.Windows.Forms.Clipboard.SetImage(copy);
                        if (submit) {
                            clipboard = GetClipboardSequenceNumber();
                            using (var pasted = System.Windows.Forms.Clipboard.GetImage()) {
                                if (pasted == null || pasted.Size != copy.Size) return;
                                using (var bitmap = new System.Drawing.Bitmap(pasted)) {
                                    var expected = PicturePixels(copy);
                                    var actual = PicturePixels(bitmap);
                                    if (!ContactMatch.ClipboardMatches(clipboard, GetClipboardSequenceNumber(), expected, actual)) return;
                                }
                            }
                        }
                    }
                } else {
                    var files = new StringCollection();
                    files.Add(file);
                    if (!matches()) return;
                    System.Windows.Forms.Clipboard.SetFileDropList(files);
                }
                copied = true;
            } catch { copied = false; }
        });
        worker.SetApartmentState(ApartmentState.STA);
        worker.Start();
        worker.Join();
        if (!copied) throw new Exception("附件未复制，请检查前台窗口和剪贴板。");
        if (submit) SubmitPicture(matches, clipboard);
        else Console.WriteLine("ATTACHMENT_READY");
        return 0;
    }
}
