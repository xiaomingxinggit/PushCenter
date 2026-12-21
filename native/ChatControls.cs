using System;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Automation;

static partial class ReadRoster {
    // 生命周期只覆盖一个目标。控件始终留在 UIA 主线程，所有判定都重新读 Current。
    sealed class ChatControls {
        const string HeaderId = "qt_chat_navigable_content_widget.convHead";
        const string TitleId = "title_label", SubtitleId = "subtitle_label", TagsId = "group_tags_container";
        readonly bool group, needsEditor;
        readonly Func<string, string, string, bool> expected;
        AutomationElement root, header, title, subtitle, tags;
        public AutomationElement Editor { get; private set; }
        public AutomationElement Button { get; private set; }

        public ChatControls(bool group, Func<string, string, string, bool> expected, bool needsEditor = true) {
            this.group = group;
            this.expected = expected;
            this.needsEditor = needsEditor;
        }

        static AutomationElement[] Query(AutomationElement root, params string[] ids) {
            var conditions = ids.Select(id => new PropertyCondition(AutomationElement.AutomationIdProperty, id)).ToArray();
            return root.FindAll(TreeScope.Descendants, new OrCondition(conditions))
                .Cast<AutomationElement>().Where(item => Visible(item)).ToArray();
        }

        static bool Visible(AutomationElement item) {
            return item != null && item.Current.ProcessId == mainPid && !item.Current.IsOffscreen;
        }

        static AutomationElement Unique(AutomationElement[] items, string id) {
            var found = items.Where(item => item.Current.AutomationId == id).ToArray();
            return found.Length == 1 ? found[0] : null;
        }

        static bool MainRoot(AutomationElement item) {
            return Visible(item) && new IntPtr(item.Current.NativeWindowHandle) == main;
        }

        public void Invalidate() { root = null; }

        void Locate() {
            var window = AutomationElement.FromHandle(main);
            if (!MainRoot(window)) return;
            var items = Query(window, HeaderId, EditorId, SendId);
            header = Unique(items, HeaderId);
            if (header == null) return;
            Editor = Unique(items, EditorId);
            Button = Unique(items, SendId);
            // 单聊与群聊的完整身份都必须来自同一个标题栏，不能从其他区域拼凑。
            items = Query(header, TitleId, SubtitleId, TagsId);
            title = Unique(items, TitleId);
            subtitle = Unique(items, SubtitleId);
            if (group) tags = Unique(items, TagsId);
            root = window;
        }

        public bool Matches() {
            Check(main);
            for (int attempt = 0; attempt < 2; attempt++) {
                bool cached = root != null;
                try {
                    if (!cached) Locate();
                    if (MainRoot(root) && Visible(header) && Visible(title) && Visible(subtitle) &&
                        (!group || Visible(tags)) &&
                        (Editor == null || Visible(Editor)) && (Button == null || Visible(Button)) &&
                        expected(title.Current.Name, subtitle.Current.Name, group ? tags.Current.Name : "")) {
                        Check(main);
                        return true;
                    }
                    Invalidate();
                    if (!cached) return false;
                } catch (ElementNotAvailableException) { Invalidate(); }
                  catch (COMException) { Invalidate(); }
            }
            return false;
        }

        public void Require() {
            if (!Matches()) throw new Exception("当前会话与推送对象不符，已停止。");
        }

        public bool Stable(int timeout, bool afterPaste = false) {
            Stopwatch unchanged = null;
            return WaitForState(() => {
                if (afterPaste) {
                    // 图片已经进入草稿，观察期内即使短暂切换会话也必须停止。
                    if (!ComposerReady(true) || !Editor.Current.HasKeyboardFocus)
                        throw new Exception("粘贴后图片草稿或焦点发生变化，未点击发送。");
                } else if (GetForegroundWindow() != main || !Matches() || (needsEditor && (Editor == null || Button == null))) {
                    Invalidate();
                    unchanged = null;
                    return false;
                }
                if (unchanged == null) unchanged = Stopwatch.StartNew();
                return unchanged.ElapsedMilliseconds >= 280;
            }, timeout, 80);
        }

        public bool ComposerReady(bool picture) {
            Require();
            if (Editor == null || Button == null) throw new Exception("无法唯一识别钉钉会话控件，已停止。");
            object pattern;
            if (!Editor.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
                throw new Exception("无法核实钉钉输入框内容，已停止。");
            if (!Editor.Current.IsEnabled || Button.Current.Name != "发送(S)" || Button.Current.ControlType != ControlType.Button)
                throw new Exception("无法核实钉钉发送按钮，已停止。");
            return ContactMatch.Composer(((ValuePattern)pattern).Current.Value, Button.Current.IsEnabled, picture);
        }
    }

    static void SearchChat(ChatControls chat, string name, string nickname, string role, string department,
        int members, bool confidential, Func<IntPtr, Point> ocrCard) {
        Stage("search");
        IntPtr panel = OpenSearchPanel();
        Point? target = FindSearchCard(panel, name, nickname, role, department, members, confidential);
        if (!target.HasValue) {
            // 仅当原生接口尚未输入查询且不可用时回退。冲突和陈旧结果会直接抛错。
            Stage("ocr");
            OcrSearch(panel, name);
            target = ocrCard(panel);
        }
        Click(panel, target.Value);
        chat.Invalidate();
        Stage("verify");
        if (!chat.Stable(4500)) throw new Exception(members == 0 ?
            "未能核对单聊昵称、姓名、职务和部门，未复制附件。" : "群名、所属企业、内部群或保密标记与目标不符，已停止。");
    }
}
