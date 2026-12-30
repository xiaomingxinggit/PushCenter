// 只检查钉钉身份栏、输入框和发送控件，不读取聊天记录。复制模式不会发送。
// 单聊和主播日报群聊共用空草稿、图片、剪贴板和发送按钮核验。
using System;
using System.Runtime.InteropServices;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Collections.Specialized;
using Windows.Media.Ocr;

static partial class ReadRoster {
    static string ContactValue() {
        string value = Console.ReadLine() ?? "";
        if (!Regex.IsMatch(value, @"^[\p{L}\p{N}]{2,24}$")) throw new Exception("联系人信息无效。");
        return value;
    }

    static Point OcrContactCard(IntPtr panel, string nickname, string realName, string role, string department) {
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
                Math.Abs(matches[0].Center.X - pending.Center.X) <= 5) return matches[0].Center;
            pending = matches.SingleOrDefault();
            Thread.Sleep(350);
        }
        throw new Exception("搜索结果中未找到唯一的匹配联系人，未复制附件。");
    }

    static void PicturePixels(Bitmap image, Rectangle rect, byte[] pixels) {
        var data = image.LockBits(rect, System.Drawing.Imaging.ImageLockMode.ReadOnly, System.Drawing.Imaging.PixelFormat.Format24bppRgb);
        try {
            int rowBytes = rect.Width * 3;
            for (int row = 0; row < rect.Height; row++)
                Marshal.Copy(IntPtr.Add(data.Scan0, row * data.Stride), pixels, row * rowBytes, rowBytes);
        } finally { image.UnlockBits(data); }
    }

    // 分块核对全部 RGB 像素，避免高倍月报同时分配两份整图像素数组。
    static bool VerifyPicture(Bitmap copy, Bitmap pasted, uint clipboard) {
        const int rows = 64;
        int width = copy.Width, height = copy.Height;
        var expected = new byte[checked(width * rows * 3)];
        var actual = new byte[expected.Length];
        for (int top = 0; top < height; top += rows) {
            var rect = new Rectangle(0, top, width, Math.Min(rows, height - top));
            PicturePixels(copy, rect, expected);
            PicturePixels(pasted, rect, actual);
            if (!ContactMatch.ClipboardMatches(clipboard, GetClipboardSequenceNumber(), expected, actual)) return false;
        }
        return true;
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
        var nickname = ContactValue();
        var realName = ContactValue();
        var role = ContactValue();
        var department = Console.ReadLine() ?? "";
        if (department.Length > 140 || (department.Length > 0 && !Regex.IsMatch(department, @"^[\p{L}\p{N}（）()]+(-[\p{L}\p{N}（）()]+)*$")))
            throw new Exception("部门信息无效。");
        if (submit && department.Length == 0) throw new Exception("直接发送图片前请补充完整部门。");
        Launch();
        var chat = new ChatControls(false, (title, subtitle, tags) =>
            ContactMatch.Conversation(title, subtitle, nickname, realName, role, department), submit);
        Stage("verify");
        if (!chat.Matches() || !chat.Stable(1200))
            SearchChat(chat, realName, nickname, role, department, 0, false,
                panel => OcrContactCard(panel, nickname, realName, role, department));
        return PrepareFile(file, submit, chat);
    }

    static int PrepareFile(string file, bool submit, ChatControls chat) {
        BatchGate("prepare");
        chat.Invalidate();
        uint clipboard;
        using (var copy = file.EndsWith(".png", StringComparison.Ordinal) ? new Bitmap(file) : null) {
            if (copy != null && !ContactMatch.ReportPictureWidth(Path.GetFileName(file), copy.Width))
                throw new Exception("报告图片尺寸无效。");
            if (submit) FocusEmptyEditor(chat);
            else chat.Require();
            clipboard = CopyReport(file, copy, submit);
        }
        if (submit) SubmitPicture(chat, clipboard);
        else Console.WriteLine("ATTACHMENT_READY");
        return 0;
    }

    // 不将 UIA 引用或身份回调传给剪贴板的 STA 线程。
    static uint CopyReport(string file, Bitmap copy, bool submit) {
        bool copied = false;
        uint clipboard = 0;
        var worker = new Thread(() => {
            try {
                Check(main);
                if (copy != null) {
                    System.Windows.Forms.Clipboard.SetImage(copy);
                    if (submit) {
                        clipboard = GetClipboardSequenceNumber();
                        using (var pasted = System.Windows.Forms.Clipboard.GetImage()) {
                            if (pasted == null || pasted.Size != copy.Size) return;
                            using (var converted = pasted is Bitmap ? null : new Bitmap(pasted))
                                if (!VerifyPicture(copy, converted ?? (Bitmap)pasted, clipboard)) return;
                        }
                    }
                } else {
                    var files = new StringCollection();
                    files.Add(file);
                    System.Windows.Forms.Clipboard.SetFileDropList(files);
                }
                copied = true;
            } catch { copied = false; }
        });
        worker.SetApartmentState(ApartmentState.STA);
        worker.Start();
        worker.Join();
        if (!copied) throw new Exception("附件未复制，请检查前台窗口和剪贴板。");
        return clipboard;
    }
}
