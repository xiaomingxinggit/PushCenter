using System;
using System.Drawing;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using Windows.Media.Ocr;

static partial class ReadRoster {
    // 人数只在搜索卡片上有可读文本。打开之后仅核对会话标题栏，不截取群消息。
    static Point OcrGroupCard(IntPtr panel, string name, int members) {
        double dpi = GetDpiForWindow(panel) / 96.0;
        Label pending = null;
        int threshold = 0;
        for (int i = 0; i < 11; i++) {
            // 常规倍率都未命中时，再用高对比度识别。连续两次在相同位置命中才打开。
            if (pending == null) {
                int pass = i % 5;
                scale = pass < 3 ? 2 + pass : 2;
                // 白底卡片和最近访问的浅色选中行使用不同阈值。
                threshold = pass == 3 ? 158 : pass == 4 ? 151 : 0;
            }
            var labels = Labels(panel, (int)OcrEngine.MaxImageDimension / scale, (int)(55 * dpi), name.Contains("-"), threshold);
            var cards = labels.Where(l => l.Top >= 103 * dpi).ToArray();
            if (ContactMatch.AmbiguousGroup(cards.Select(l => l.Text).ToArray(), name))
                throw new Exception("检测到多个同名群聊，已停止。");
            var current = cards.SingleOrDefault(l => ContactMatch.GroupCandidate(l.Text, name, members));
            if (current != null && pending != null && Math.Abs(current.Top - pending.Top) <= 3 &&
                Math.Abs(current.Center.X - pending.Center.X) <= 5) return current.Center;
            pending = current;
            Thread.Sleep(300);
        }
        throw new Exception("未找到群名和人数一致的唯一群聊，已停止。");
    }

    static int GroupDelivery(string file, bool studioOnly) {
        var name = studioOnly ? ContactValue() : (Console.ReadLine() ?? "");
        if (!studioOnly && !ContactMatch.ReportGroupName(name)) throw new Exception("请核对钉钉群名。");
        var organization = Console.ReadLine() ?? "";
        int members;
        if (!Regex.IsMatch(organization, @"\A[\p{L}\p{N}（）()_-]{2,80}\z") ||
            !Int32.TryParse(Console.ReadLine(), out members) || members < 2 || members > 100000)
            throw new Exception("请核对所属企业和群人数。");
        // 旧入口不可通过额外输入改为普通群。新入口必须明确传入一种内部群标识。
        var tag = studioOnly ? "confidential" : Console.ReadLine();
        if (tag != "confidential" && tag != "internal") throw new Exception("请核对群标识。");
        var chat = new ChatControls(true, (title, subtitle, tags) =>
            ContactMatch.GroupHeader(title, subtitle, tags, name, organization, tag == "confidential"));
        try {
            Launch();
            SearchChat(chat, name, "", "", organization, members, tag == "confidential",
                panel => OcrGroupCard(panel, name, members));
            if (!chat.ComposerReady(false)) throw new Exception("群聊输入框有草稿或状态异常，已保留原内容。");
            chat.Require();
        } catch {
            // 只有开始准备图片前的明确失败才能撤销占位。助手超时保留防重记录。
            if (!timedOut) Console.WriteLine("STUDIO_GROUP_BLOCKED");
            throw;
        }
        Console.WriteLine("STUDIO_GROUP_VERIFIED");
        if (file == null) return 0;
        return PrepareFile(file, true, chat);
    }
}
