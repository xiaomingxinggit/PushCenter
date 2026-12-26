using System;
using System.Drawing;
using System.Linq;
using Word = SearchMatch.Word;

// 无实际窗口。错误目标必须在枚举子窗口之前中止，不能返回 null 允许 OCR。
static partial class ReadRoster {
    delegate bool EnumProc(IntPtr w, IntPtr arg);
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }
    static readonly IntPtr main = new IntPtr(-101);
    const int mainPid = 42;
    public const int MainHandle = -101, Foreign = -102, Hidden = -103, Disabled = -104, Panel = -105;
    public static int Shortcuts, Samples;
    static Func<int, int, int> frames;
    static IntPtr foreground;
    public static int Open(Func<int, int, int> sample) {
        frames = sample;
        Shortcuts = Samples = 0;
        foreground = main;
        try { return OpenSearchPanel().ToInt32(); }
        finally { frames = null; }
    }
    static IntPtr GetForegroundWindow() { return foreground; }
    static bool MainReady() { return foreground == main; }
    static void Key(IntPtr w, params ushort[] codes) {
        if (w != main || !MainReady() || !codes.SequenceEqual(new ushort[] { 0x11, 0x10, 0x46 }))
            throw new Exception("错误的按键或目标窗口");
        Shortcuts++;
    }
    static void Check(IntPtr w) { if (w == IntPtr.Zero) throw new InvalidOperationException(); }
    static int Pid(IntPtr w) { return w.ToInt32() == Foreign ? 12 : mainPid; }
    static bool WaitForState(Func<bool> ready, int timeout, int poll) {
        for (int step = 0; step < timeout; step += poll) {
            if (frames != null) foreground = new IntPtr(frames(Shortcuts, Samples++));
            if (ready()) return true;
        }
        return false;
    }
    public static bool ReadFrames(SearchMatch target, Func<bool> read) {
        return WaitForSearchRead(target, read, 4, 1);
    }
    public static void RequireState(int expected, int role, int state, bool active) {
        SearchView.RequireState(expected, role, state, active);
    }
    public static Exception PartialFrame() { return new IncompleteSearchTree(); }
    public static void Prepare(string initial, Func<string> read, Action clear) {
        PrepareSearchBox(initial, read, clear);
    }
    static uint GetDpiForWindow(IntPtr w) { throw new Exception("意外读取窗口"); }
    static bool IsWindowEnabled(IntPtr w) { return w.ToInt32() != Disabled; }
    static bool IsWindowVisible(IntPtr w) { return w.ToInt32() != Hidden; }
    static bool GetWindowRect(IntPtr w, out Rect rect) { throw new Exception("意外读取窗口"); }
    static IntPtr WindowFromPoint(Point point) { throw new Exception("意外读取窗口"); }
    public static void TryPanel(long handle) {
        FindSearchCard(new IntPtr(handle), "模拟群", "", "", "示例公司", 12, false);
    }
}

class MsaaSearchTests {
    const string Group = "测试 A组（春）", Name = "林测试", Dept = "示例公司-事业部-运营部-一组-小队";
    static readonly Rectangle Panel = new Rectangle(-900, 10, 800, 600);

    static void Must(bool valid, [System.Runtime.CompilerServices.CallerLineNumber] int line = 0) {
        if (!valid) {
            Console.Error.WriteLine("MsaaSearchTests.cs line " + line);
            Environment.Exit(1);
        }
    }

    static void Blocked(Action action, [System.Runtime.CompilerServices.CallerLineNumber] int line = 0) {
        try { action(); }
        catch (InvalidOperationException e) {
            Must(!e.Message.Contains(Group) && !e.Message.Contains(Name), line);
            return;
        }
        Must(false, line);
    }

    static Word At(string text, int x, int y) {
        return new Word(text, new Rectangle(x, y, 48, 16));
    }

    static SearchMatch Team(bool confidential = true) {
        return new SearchMatch(Group, "", "", "示例公司", 12, confidential);
    }

    static Word[] Card(int y = 210, string count = "(12)", string badge = "内部群") {
        return new[] { At(Group, -750, y), At(count, -646, y + 2), At(badge, -590, y), At("保密", -530, y) };
    }

    static SearchMatch Person(string nick = "小林") {
        return new SearchMatch(Name, nick, "运营主管", Dept, 0, false);
    }

    static Word[] Contact(string dept = Dept, string alias = "（昵称：小林）", string role = "运营主管", int scale = 1) {
        return new[] { At(Name, -750, 210), At(alias, -680, 210),
            At(role, -750, 210 + 24 * scale), At(dept, -748, 210 + 45 * scale) };
    }

    static Point? Stable(SearchMatch target, Word[] words, double dpi = 1) {
        Must(!target.Observe(target.Section, target.Name, () => words, Panel, dpi, 1100).HasValue);
        return target.Observe(target.Section, target.Name, () => words, Panel, dpi, 1500);
    }

    static void PreviousQuery() {
        int clears = 0, reads = 0;
        Action clear = () => clears++;
        ReadRoster.Prepare("", () => { throw new Exception("空搜索框不应再次操作"); }, clear);
        Must(clears == 0);
        // 提交一次清空，允许旧值短暂残留。清空前和清空后都要核实控件内容。
        ReadRoster.Prepare(Name, () => {
            reads++;
            if (reads == 1) Must(clears == 0);
            else Must(clears == 1);
            if (reads == 2) throw ReadRoster.PartialFrame();
            return reads < 5 ? Name : "";
        }, clear);
        Must(clears == 1 && reads == 5);
        ReadRoster.Prepare(Group, () => "", clear);
        Must(clears == 1);
        Blocked(() => ReadRoster.Prepare(Group, () => Name, clear));
        Must(clears == 1);
        Blocked(() => ReadRoster.Prepare(Group, () => clears == 1 ? Group : Name, clear));
        Must(clears == 2);
        Blocked(() => ReadRoster.Prepare(Group, () => Group, clear));
        Must(clears == 3);
        Blocked(() => ReadRoster.Prepare(Group, () => { throw new InvalidOperationException("失焦"); }, clear));
        Must(clears == 3);
        ReadRoster.Prepare(" ", () => clears == 3 ? " " : "", clear);
        Must(clears == 4);
        int refresh = 0;
        ReadRoster.Prepare(Name, () => {
            if (++refresh == 1) throw ReadRoster.PartialFrame();
            return clears == 4 ? Name : "";
        }, clear);
        Must(clears == 5 && refresh == 3);
        Blocked(() => ReadRoster.Prepare(Name, () => { throw ReadRoster.PartialFrame(); }, clear));
        Must(clears == 5);
    }
    static void OpeningPanel() {
        // 实测最大化和还原后，先有一个同进程不可见窗口，再回主窗，最后才显示搜索。
        var opening = new[] { ReadRoster.Hidden, ReadRoster.MainHandle, 0, ReadRoster.Disabled };
        Must(ReadRoster.Open((n, i) => i < opening.Length ? opening[i] : ReadRoster.Panel) == ReadRoster.Panel);
        Must(ReadRoster.Shortcuts == 1 && ReadRoster.Samples >= opening.Length + 2);
        // 快速重开被钉钉忽略时，只在主窗口始终保持前台的情况下补发一次。
        Must(ReadRoster.Open((n, i) => n == 1 ? ReadRoster.MainHandle : ReadRoster.Panel) == ReadRoster.Panel);
        Must(ReadRoster.Shortcuts == 2);
        Blocked(() => ReadRoster.Open((n, i) => ReadRoster.MainHandle));
        Must(ReadRoster.Shortcuts == 2);
        Blocked(() => ReadRoster.Open((n, i) => i == 0 ? ReadRoster.Hidden : ReadRoster.MainHandle));
        Must(ReadRoster.Shortcuts == 1);
        Blocked(() => ReadRoster.Open((n, i) => i == 0 ? ReadRoster.Panel : ReadRoster.Foreign));
        Must(ReadRoster.Shortcuts == 1 && ReadRoster.Samples == 2);
        Blocked(() => ReadRoster.Open((n, i) => i == 0 ? ReadRoster.Foreign : ReadRoster.Panel));
        Must(ReadRoster.Shortcuts == 1 && ReadRoster.Samples == 1);
    }
    static void LoadingControls() {
        const int Tab = 37, Edit = 42, Selected = 2, Focusable = 0x100000;
        int reads = 0;
        Must(ReadRoster.ReadFrames(null, () => {
            reads++;
            ReadRoster.RequireState(Tab, Tab, reads == 1 ? 0 : Selected, true);
            ReadRoster.RequireState(Edit, Edit, reads == 2 ? 0 : Focusable, false);
            return true;
        }));
        Must(reads == 3);
        // 控件身份变化必须当场停止，持续未就绪不能回退到 OCR。
        reads = 0;
        Blocked(() => ReadRoster.ReadFrames(null, () => {
            reads++;
            ReadRoster.RequireState(Tab, Edit, Focusable, false);
            return true;
        }));
        Must(reads == 1);
        Blocked(() => ReadRoster.ReadFrames(null, () => {
            ReadRoster.RequireState(Edit, Edit, Focusable | 0x8000, false);
            return true;
        }));
    }
    static void Main() {
        try {
            OpeningPanel();
            LoadingControls();
            PreviousQuery();
        } catch (Exception error) { Console.Error.WriteLine(error.Message); Environment.Exit(1); }
        Blocked(() => ReadRoster.TryPanel(0));
        Blocked(() => ReadRoster.TryPanel(-101));
        Blocked(() => ReadRoster.TryPanel(-102));
        // 纯文字的重复行不代表另一个群，第二张同名卡片即使人数不同也必须拦截。
        var center = new Point(-726, 218);
        Must(Stable(Team(), Card().Concat(new[] { At(Group, -750, 313) }).ToArray()) == center);
        Must(Stable(Team(), Card().Concat(new[] { At("已加入", -420, 210) }).ToArray()) == center);
        Must(Stable(Team(false), Card(210, "（12）").Take(3).ToArray()) == center);
        // 同排出现其他群名时，不能跳过它，把后面的人数和标记拼到目标群名上。
        var other = At("测试 B组", -698, 210);
        Must(!Stable(Team(false), Card().Take(3).Concat(new[] { other }).ToArray()).HasValue);
        Must(!Stable(Team(), Card().Reverse().Concat(new[] { other }).ToArray()).HasValue);
        Must(!Stable(Team(), Card().Concat(new[] { At("测试 B组", -750, 210) }).ToArray()).HasValue);
        Must(!Stable(Team(), Card().Concat(new[] { At("测试 B组", -771, 210) }).ToArray()).HasValue);
        Must(!Stable(Team(), Card().Concat(new[] { At("测试 B组", -590, 212) }).ToArray()).HasValue);
        Must(!Stable(Team(), Card().Concat(new[] {
            new Word("测试 B组", new Rectangle(-698, 210, 0, 16), false)
        }).ToArray()).HasValue);
        Must(!Stable(Team(), Card().Take(3).Concat(new[] { At("保密", -590, 210) }).ToArray()).HasValue);
        Must(!Stable(Team(), Card().Take(3).Concat(new[] { At("保密", -230, 210) }).ToArray()).HasValue);
        Must(Stable(Team(), Card().Reverse().Concat(new[] { At("已加入", -420, 210) }).ToArray()) == center);
        Blocked(() => Stable(Team(), Card().Concat(Card(313, "(13)")).ToArray()));
        Blocked(() => Stable(Team(), Card().Concat(Card(313)).ToArray()));
        Must(!Stable(Team(), Card(210, "(112)")).HasValue);
        Must(!Stable(Team(), Card().Concat(new[] { At("(42)", -420, 210) }).ToArray()).HasValue);
        Must(!Stable(Team(), Card().Concat(new[] { At("外部群", -420, 210) }).ToArray()).HasValue);
        Must(!Stable(Team(), Card(210, "(12)", "外部群")).HasValue);
        Must(!Stable(Team(), Card(210, "(12)", "内部")).HasValue);
        Must(!Stable(Team(), Card().Take(3).ToArray()).HasValue);
        Must(!Stable(Team(false), Card()).HasValue);
        Must(!Stable(Team(false), Card().Take(3).Concat(new[] { At("保…", -530, 210) }).ToArray()).HasValue);
        Must(!Stable(Team(), Card().Take(3).Concat(new[] { At("保密", -530, 310) }).ToArray()).HasValue);
        Must(!Stable(Team(), Card(607)).HasValue);
        Must(!Stable(Team(), Card().Take(3).Concat(new[] {
            new Word("保密", new Rectangle(-530, 210, 0, 16))
        }).ToArray()).HasValue);
        var covered = Card().Take(3).Concat(new[] {
            new Word("保密", new Rectangle(-530, 210, 48, 16), false)
        }).ToArray();
        Must(!Stable(Team(), covered).HasValue);
        Must(!Stable(Team(false), covered).HasValue);
        Must(!Stable(Team(), Card().Skip(1).Concat(new[] { At("测试 A组…", -750, 210) }).ToArray()).HasValue);

        Must(Stable(Person(), Contact()) == center);
        Must(Stable(Person(), Contact().Concat(new[] { At("在线", -410, 210) }).ToArray()) == center);
        Must(!Stable(Person(), Contact().Concat(new[] { At("（昵称：小陈）", -410, 210) }).ToArray()).HasValue);
        Must(!Stable(Person(), Contact().Take(3).Concat(new[] { At(Dept, -750, 240) }).ToArray()).HasValue);
        Must(Stable(Person(), Contact("示例公司-运营部-一组-小队", "（小林）", "运营主管", 2), 2) == center);
        Must(!Stable(Person(), Contact("事业部-运营部-一组-小队")).HasValue);
        Must(!Stable(Person(), Contact("示例公司-事业部-运营部-一组")).HasValue);
        Must(!Stable(Person(), Contact("示例公司-一组-小队")).HasValue);
        var updated = Person();
        Must(!updated.Observe("联系人", Name, () => Contact(), Panel, 1, 1100).HasValue);
        Must(!updated.Observe("联系人", Name, () => Contact("示例公司-运营部-一组-小队"), Panel, 1, 1400).HasValue);
        Must(updated.Observe("联系人", Name, () => Contact("示例公司-运营部-一组-小队"), Panel, 1, 1700) == center);
        Must(Stable(Person(Name), Contact().Where((w, i) => i != 1).ToArray()) == center);
        Must(!Stable(Person(), Contact("其他公司-事业部-运营部-一组-小队")).HasValue);
        Must(!Stable(Person(), Contact("…小队")).HasValue);
        Must(!Stable(Person(), Contact(Dept, "小林…")).HasValue);
        Must(!Stable(Person(), Contact(Dept, "小林", "运营主…")).HasValue);
        Must(!Stable(Person(), Contact().Take(3).Concat(new[] { At(Dept, -600, 255) }).ToArray()).HasValue);
        Blocked(() => Stable(Person(), Contact().Concat(new[] { At(Name, -750, 314) }).ToArray()));

        // 读到旧值、被切页、结果消失或改变位置，都不能沿用上一帧。
        Func<Word[]> forbidden = () => { throw new Exception("读取了其他分类或陈旧搜索词的结果"); };
        Blocked(() => Team().Observe("聊天记录", Group, forbidden, Panel, 1, 1000));
        Blocked(() => Team().Observe("群组", "旧搜索词", forbidden, Panel, 1, 1000));
        var pending = Team();
        Must(!pending.Observe("群组", "", forbidden, Panel, 1, 20).HasValue);
        Must(!pending.Observe("群组", Group, () => Card(), Panel, 1, 1000).HasValue);
        Blocked(() => Team().Observe("群组", "", forbidden, Panel, 1, 1000));
        var match = Team();
        Must(!match.Observe("群组", Group, () => Card(), Panel, 1, 5).HasValue);
        Must(!match.Observe("群组", Group, () => Card(), Panel, 1, 20).HasValue);
        Must(!match.Observe("群组", Group, () => new Word[0], Panel, 1, 900).HasValue);
        Must(!match.Observe("群组", Group, () => Card(), Panel, 1, 1100).HasValue);
        Must(!match.Observe("群组", Group, () => Card(310), Panel, 1, 1400).HasValue);
        Must(!match.Observe("群组", Group, () => Card(310), Panel, 1, 1401).HasValue);
        Must(match.Observe("群组", Group, () => Card(310), Panel, 1, 1700) == new Point(-726, 318));
        Blocked(() => match.Observe("群组", "", forbidden, Panel, 1, 2000));

        // 旧控件在读到首帧后失效时，重新取得的结果也须连续稳定。任何冲突必须立即上抛。
        foreach (var error in new Exception[] {
            new System.Runtime.InteropServices.COMException(), new InvalidCastException(), ReadRoster.PartialFrame()
        }) {
            int frame = 0;
            var target = Team();
            Must(ReadRoster.ReadFrames(target, () => {
                frame++;
                if (frame == 2) throw error;
                return target.Observe("群组", Group, () => Card(), Panel, 1, frame * 1000).HasValue;
            }));
            Must(frame == 4);
            Blocked(() => ReadRoster.ReadFrames(Team(), () => { throw error; }));
            // 已遇到过残缺快照，即使后续接口消失，也不能按“从未可用”回退到 OCR。
            frame = 0;
            Blocked(() => ReadRoster.ReadFrames(Team(), () => {
                if (++frame == 1) throw error;
                return false;
            }));
            frame = 0;
            Blocked(() => ReadRoster.ReadFrames(target, () => {
                if (++frame == 1) throw error;
                return target.Observe("群组", "", forbidden, Panel, 1, 0).HasValue;
            }));
            Must(frame == 2);
        }
        Must(!ReadRoster.ReadFrames(Team(), () => false));
        int reads = 0;
        Blocked(() => ReadRoster.ReadFrames(Team(), () => {
            if (++reads == 1) return Stable(Team(), Card().Concat(Card(313)).ToArray()).HasValue;
            return true;
        }));
        Must(reads == 1);
    }
}
