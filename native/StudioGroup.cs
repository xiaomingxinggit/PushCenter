using System;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;
using Windows.Globalization;
using Windows.Media.Ocr;

static partial class ReadRoster {
    // 人数只在搜索卡片上有可读文本。打开之后仅核对会话标题栏，不截取群消息。
    static void LocateStudioGroup(string name, int members, Func<bool> matches) {
        engine = OcrEngine.TryCreateFromLanguage(new Language("zh-CN"));
        if (engine == null) throw new Exception("请先安装 Windows 简体中文 OCR 语言包。");
        IntPtr panel = SearchPanel(name);
        double dpi = GetDpiForWindow(panel) / 96.0;
        Label pending = null;
        for (int i = 0; i < 8; i++) {
            if (pending == null) scale = 2 + i % 3;
            var labels = Labels(panel, (int)OcrEngine.MaxImageDimension / scale, (int)(55 * dpi));
            var cards = labels.Where(l => l.Top >= 103 * dpi).ToArray();
            if (ContactMatch.AmbiguousGroup(cards.Select(l => l.Text).ToArray(), name))
                throw new Exception("检测到多个同名群聊，已停止。");
            var current = cards.SingleOrDefault(l => ContactMatch.GroupCandidate(l.Text, name, members));
            if (current != null && pending != null && Math.Abs(current.Top - pending.Top) <= 3 &&
                Math.Abs(current.Center.X - pending.Center.X) <= 5) {
                Click(panel, current.Center);
                for (int j = 0; j < 12; j++) {
                    Thread.Sleep(300);
                    if (GetForegroundWindow() == main && StableChat(matches)) return;
                }
                throw new Exception("群名、所属企业、内部群或保密标记与目标不符，已停止。");
            }
            pending = current;
            Thread.Sleep(300);
        }
        throw new Exception("未找到群名和人数一致的唯一群聊，已停止。");
    }

    static int StudioGroup(string file) {
        Console.InputEncoding = new UTF8Encoding(false);
        var name = ContactValue();
        var organization = Console.ReadLine() ?? "";
        int members;
        if (!Regex.IsMatch(organization, @"\A[\p{L}\p{N}（）()_-]{2,80}\z") ||
            !Int32.TryParse(Console.ReadLine(), out members) || members < 2 || members > 100000)
            throw new Exception("请核对所属企业和群人数。");
        Func<bool> matches = () => {
            Check(main);
            try {
                var header = ChatControl("qt_chat_navigable_content_widget.convHead");
                return ContactMatch.GroupHeader(ChatLabel(header, "title_label"), ChatLabel(header, "subtitle_label"),
                    ChatLabel(header, "group_tags_container"), name, organization);
            } catch (ElementNotAvailableException) { return false; }
        };
        try {
            Launch();
            LocateStudioGroup(name, members, matches);
            AutomationElement button;
            if (!ComposerReady(false, out button)) throw new Exception("群聊输入框有草稿或状态异常，已保留原内容。");
            RequireChat(matches);
        } catch {
            // 只有在开始准备图片之前的明确失败，才能撤销本次防重占位。
            Console.WriteLine("STUDIO_GROUP_BLOCKED");
            throw;
        }
        Console.WriteLine("STUDIO_GROUP_VERIFIED");
        if (file == null) return 0;
        return PrepareFile(file, true, matches);
    }
}
