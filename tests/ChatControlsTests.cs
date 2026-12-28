using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows.Automation;

// 代替系统边界。测试进程没有链接 UIAutomationClient、WinForms 或钉钉助手入口。
namespace Windows.Media.Ocr { class OcrEngine { public const int MaxImageDimension = 4096; } }
namespace System.Windows.Forms {
    static class Clipboard {
        public static Bitmap image;
        public static string file;
        public static void SetImage(Image value) {
            if (Thread.CurrentThread.GetApartmentState() != ApartmentState.STA) throw new Exception("剪贴板线程不符");
            image = new Bitmap(value);
        }
        public static Image GetImage() { return new Bitmap(image); }
        public static void SetFileDropList(System.Collections.Specialized.StringCollection files) {
            if (files.Count != 1) throw new Exception();
            file = files[0];
        }
    }
}
namespace System.Windows.Automation {
    enum TreeScope { Descendants }
    enum ControlType { Button, Edit }
    class ElementNotAvailableException : Exception {}
    abstract class Condition { public abstract bool Matches(string id); }
    class PropertyCondition : Condition {
        readonly string expected;
        public PropertyCondition(object property, string id) { expected = id; }
        public override bool Matches(string id) { return id == expected; }
    }
    class OrCondition : Condition {
        readonly Condition[] options;
        public OrCondition(params Condition[] conditions) { options = conditions; }
        public override bool Matches(string id) { return options.Any(c => c.Matches(id)); }
    }
    class ValuePattern {
        public static object Pattern = new object();
        public ValuePattern Current { get { return this; } }
        public string Value = "";
    }
    static class Automation {
        public static bool Compare(AutomationElement a, AutomationElement b) { return a == b; }
    }
    class AutomationElement {
        public static object AutomationIdProperty = new object();
        public static AutomationElement Root;
        public static int OverlayX;
        public static int Scans;
        public readonly List<AutomationElement> Children = new List<AutomationElement>();
        public string AutomationId, Name;
        public int ProcessId = 7, NativeWindowHandle;
        public bool IsEnabled = true, HasKeyboardFocus, IsOffscreen, Stale;
        public ControlType ControlType;
        public ValuePattern Text = new ValuePattern();
        public Rect BoundingRectangle;
        public AutomationElement(string id, string name = "") { AutomationId = id; Name = name; }
        public AutomationElement Current {
            get {
                if (Thread.CurrentThread.GetApartmentState() == ApartmentState.STA) throw new Exception("UIA 跨线程");
                if (Stale) throw new ElementNotAvailableException();
                return this;
            }
        }
        public static AutomationElement FromHandle(IntPtr h) { return Root; }
        public static AutomationElement FromPoint(Point p) {
            if (p.X == OverlayX) return new AutomationElement("overlay");
            return Root.Children.SingleOrDefault(c => c.BoundingRectangle.Contains(p));
        }
        public bool TryGetCurrentPattern(object pattern, out object value) { value = Text; return true; }
        IEnumerable<AutomationElement> Descendants() {
            return Children.Concat(Children.SelectMany(item => item.Descendants()));
        }
        public AutomationElement[] FindAll(TreeScope scope, Condition condition) {
            if (this == Root) Scans++;
            return Descendants().Where(item => condition.Matches(item.AutomationId)).ToArray();
        }
    }
}

static partial class ReadRoster {
    static IntPtr main = (IntPtr)1, panel = (IntPtr)2, foreground = main;
    static int mainPid = 7, scale = 2, searches, selected, pasted, submitted;
    static string scenario;
    static bool switched;
    static volatile bool timedOut;
    static uint sequence = 5;
    static AutomationElement editor, button, title, subtitle, tags;
    static readonly List<string> steps = new List<string>();
    static void Check(IntPtr w) {
        if (timedOut) throw new TimeoutException();
        if (w != foreground) throw new Exception("前台切换");
    }
    static void Key(IntPtr w, params ushort[] keys) {
        Check(w);
        Must(keys.SequenceEqual(new ushort[]{0x11,0x56}));
        pasted++;
        editor.Text.Value = "\uFFFC";
        button.IsEnabled = true;
        if (scenario == "stale-control") {
            var old = editor;
            Setup();
            old.Stale = true;
            editor.HasKeyboardFocus = button.IsEnabled = true;
            editor.Text.Value = "\uFFFC";
        }
    }
    static IntPtr GetForegroundWindow() { return foreground; }
    static void Launch() {}
    static void Stage(string stage) { steps.Add(stage); }
    static void BatchGate(string stage) {
        steps.Add(stage);
        if (!scenario.StartsWith(stage + "-")) return;
        switch (scenario.Substring(stage.Length + 1)) {
            case "cancel": throw new OperationCanceledException();
            case "identity": Setup(); title.Name = "其他群"; break;
            case "focus": editor.HasKeyboardFocus = false; break;
            case "draft": editor.Text.Value = "需保留的草稿"; break;
            case "clipboard": sequence++; break;
            case "covered": AutomationElement.OverlayX = stage == "paste" ? 30 : 70; break;
            case "offscreen": (stage == "paste" ? editor : button).IsOffscreen = true; break;
            case "background": foreground = IntPtr.Zero; break;
        }
    }
    static bool WaitForState(Func<bool> ready, int timeout, int poll) {
        for (int i = 0; i < 16; i++) {
            bool changed = scenario == "post-paste-change" && pasted == 1 && !steps.Contains("submit");
            if (ready()) {
                if (changed && !switched) { title.Name = "其他群"; switched = true; }
                return true;
            }
            if (changed) title.Name = "测试群";
            if (scenario == "late-editor" && !AutomationElement.Root.Children.Contains(editor))
                AutomationElement.Root.Children.Add(editor);
            Thread.Sleep(Math.Min(poll, 30));
        }
        return false;
    }
    static IntPtr OpenSearchPanel() { searches++; return foreground = panel; }
    static uint GetClipboardSequenceNumber() { return sequence; }
    static uint GetDpiForWindow(IntPtr w) { return 96; }
    static void OcrSearch(IntPtr w, string term) {
        Must(scenario.StartsWith("ocr") && w == panel && term == (scenario == "ocr" ? "测试群" : "林测试"));
    }
    static Point? FindSearchCard(IntPtr w, string name, string nickname, string role, string department, int members, bool confidential) {
        Must(w == panel);
        if (scenario == "conflict") throw new Exception("冲突");
        if (scenario.StartsWith("ocr")) return null;
        if (scenario == "search-contact")
            Must(name == "林测试" && nickname == "小林" && role == "运营主管" && department == "测试公司-测试部" && members == 0);
        else Must(name == "测试群" && nickname == "" && role == "" && department == "测试公司" && members == 15 && confidential);
        return new Point(80, 200);
    }
    class Label { public string Text; public int Top; public Point Center; }
    static List<Label> Labels(IntPtr w, int height, int skip, bool dash = false, int threshold = 0) {
        string text = scenario == "ocr" ? "测试群(15)内部群" : "小林(姓名林测试)";
        return new List<Label>{ new Label{Text = text, Top = 180, Center = new Point(80,200)} };
    }
    static void Click(IntPtr w, Point p, Action beforeClick = null) {
        Check(w);
        if (w == panel) {
            Must(p == new Point(80,200));
            selected++;
            if (scenario.EndsWith("contact")) Setup();
            foreground = main;
            if (scenario == "soft-timeout") timedOut = true;
        } else if (p == new Point(30,30)) editor.HasKeyboardFocus = true;
        else {
            Must(p == new Point(70,30));
            if (scenario == "submit-hover-overlay") AutomationElement.OverlayX = 70;
            if (scenario == "submit-hover-identity") title.Name = "其他群";
            if (beforeClick != null) beforeClick();
            submitted++;
            if (scenario == "post-click-change") title.Name = "其他群";
            if (scenario == "post-click-timeout") return;
            editor.Text.Value = "";
            button.IsEnabled = false;
            // 旧会话的 UIA 引用依旧可读，但当前会话已换成另一组控件。
            if (scenario == "post-click-replace") { Setup(); title.Name = "其他群"; }
        }
    }
    static void Setup() {
        var head = new AutomationElement("qt_chat_navigable_content_widget.convHead");
        bool contact = scenario == "direct-contact" || scenario == "copy-contact" || (scenario.EndsWith("contact") && selected != 0);
        title = new AutomationElement("title_label",contact ? "小林" : "测试群");
        subtitle = new AutomationElement("subtitle_label",contact ? "林测试(测试公司-测试部|运营主管)" : "归属于 测试公司");
        tags = new AutomationElement("group_tags_container","内部群,保密");
        head.Children.AddRange(new[] {title,subtitle});
        if (!contact) head.Children.Add(tags);
        if (scenario == "wrong-tag") tags.Name = "内部群";
        if (scenario == "wrong-company") subtitle.Name += "分部";
        if (scenario == "duplicate") head.Children.Add(new AutomationElement("title_label","测试群"));
        editor = new AutomationElement(EditorId) { ControlType = ControlType.Edit, BoundingRectangle = new System.Windows.Rect(20,20,20,20) };
        button = new AutomationElement(SendId,"发送(S)") { IsEnabled = false, ControlType = ControlType.Button, BoundingRectangle = new System.Windows.Rect(60,20,20,20) };
        AutomationElement.Root = new AutomationElement("window") { NativeWindowHandle = main.ToInt32() };
        AutomationElement.Root.Children.AddRange(new[] {head,editor,button});
        if (scenario == "late-editor" || scenario == "copy-contact") AutomationElement.Root.Children.Remove(editor);
        if (scenario == "draft") editor.Text.Value = "需保留的草稿";
    }
    static void Must(bool result, [System.Runtime.CompilerServices.CallerLineNumber] int line = 0) {
        if (!result) throw new Exception("ChatControlsTests.cs line " + line);
    }
    static void ContactHeader() {
        scenario = "direct-contact";
        Setup();
        var root = AutomationElement.Root;
        var header = root.Children[0];
        var chat = new ChatControls(false, (nickname, details, unused) =>
            ContactMatch.Conversation(nickname, details, "小林", "林测试", "运营主管", "测试公司-测试部"));
        Must(chat.Matches() && chat.Matches() && AutomationElement.Scans == 1);
        header.IsOffscreen = true;
        Must(!chat.Matches());
        header.IsOffscreen = false;
        header.Children.Remove(subtitle);
        root.Children.Add(subtitle);
        Must(!chat.Matches());
        root.Children.Remove(subtitle);
        header.Children.Add(subtitle);
        var duplicate = new AutomationElement(header.AutomationId);
        root.Children.Add(duplicate);
        Must(!chat.Matches());
        root.Children.Remove(duplicate);
        header.ProcessId = 8;
        Must(!chat.Matches());
        header.ProcessId = mainPid;
        subtitle.ProcessId = 8;
        Must(!chat.Matches());
        subtitle.ProcessId = mainPid;
        root.NativeWindowHandle = panel.ToInt32();
        Must(!chat.Matches());
        root.NativeWindowHandle = main.ToInt32();
        root.ProcessId = 8;
        Must(!chat.Matches());
        root.ProcessId = mainPid;
        Must(chat.Matches());
    }
    static int Main(string[] args) {
        try {
            scenario = args[0];
            if (scenario == "contact-head") { ContactHeader(); return 0; }
            Setup();
            Console.InputEncoding = new System.Text.UTF8Encoding(false);
            Console.OutputEncoding = new System.Text.UTF8Encoding(false);
            var output = new StringWriter();
            Console.SetOut(output);
            bool contact = scenario.EndsWith("contact");
            bool blocked = new[]{"conflict","wrong-tag","wrong-company","duplicate","draft"}.Contains(scenario);
            bool verify = blocked || scenario == "group" || scenario == "ocr";
            bool copyOnly = scenario == "copy-contact";
            bool send = scenario == "send" || scenario == "stale-control" || scenario == "late-editor" || (contact && !copyOnly);
            bool wide = args.Length == 2, html = copyOnly && !wide;
            string id = Guid.NewGuid().ToString("N"), name = wide ? args[1] : html ? "日报.html" : "直播间-日报.png";
            int width = !wide ? 1320 : name.Contains("日报") ? 3740 : name.Contains("周报") ? 3940 : 8924;
            var path = Path.Combine(Path.GetTempPath(),"PushCenter","reports",id,name);
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            if (html) File.WriteAllText(path,"<p>合成测试</p>");
            else using (var image = new Bitmap(width,2)) image.Save(path,System.Drawing.Imaging.ImageFormat.Png);
            Exception failed = null;
            try {
                if (contact) PrepareContact(id,name,!copyOnly);
                else GroupDelivery(verify ? null : path,false);
            } catch (Exception e) { failed = e; }
            bool success = send || copyOnly || (verify && !blocked);
            if (success && failed != null) throw failed;
            var lines = output.ToString().Split(new[]{'\r','\n'},StringSplitOptions.RemoveEmptyEntries);
            if (scenario == "soft-timeout") {
                Must(failed is TimeoutException && selected == 1);
                Must(!lines.Contains("STUDIO_GROUP_BLOCKED") && !lines.Contains("STUDIO_GROUP_VERIFIED"));
                Must(System.Windows.Forms.Clipboard.image == null && pasted == 0 && submitted == 0);
                return 0;
            }
            Must((failed == null) == success);
            Must(lines.Contains("STUDIO_GROUP_VERIFIED") == (!contact && !blocked));
            Must(lines.Contains("STUDIO_GROUP_BLOCKED") == blocked);
            Must(lines.Contains("PICTURE_SUBMITTED") == send);
            Must(lines.Count(line => line == "SUBMITTING") == submitted);
            Must(lines.Contains("ATTACHMENT_READY") == copyOnly);
            Must((System.Windows.Forms.Clipboard.file == path) == html);
            if (wide) Must(System.Windows.Forms.Clipboard.image.Width == width);
            Must(searches == (scenario == "direct-contact" || copyOnly ? 0 : 1));
            Must(selected == (scenario == "conflict" ? 0 : searches));
            Must(steps.Contains("ocr") == scenario.StartsWith("ocr"));
            Must(steps.Contains("verify") == (scenario != "conflict"));
            if (scenario == "group") Must(AutomationElement.Scans == 1);
            if (send) {
                Must(steps.Skip(steps.IndexOf("prepare")).SequenceEqual(new[]{"prepare","paste","submit"}));
                Must(AutomationElement.Scans <= 6);
            }
            Must((System.Windows.Forms.Clipboard.image != null) == (!html && !verify && !scenario.StartsWith("prepare-")));
            Must(pasted == (send || scenario.StartsWith("submit-") || scenario.StartsWith("post-") ? 1 : 0));
            Must(submitted == (send || scenario.StartsWith("post-click-") ? 1 : 0));
            if (scenario.EndsWith("-cancel")) Must(failed is OperationCanceledException);
            return 0;
        } catch (Exception error) {
            Console.Error.WriteLine(error);
            return 1;
        }
    }
}
