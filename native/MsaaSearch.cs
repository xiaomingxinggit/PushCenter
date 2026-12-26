using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using Accessibility;

static partial class ReadRoster {
    sealed class IncompleteSearchTree : Exception {}

    static IntPtr OpenSearchPanel() {
        bool onlyMain = true;
        IntPtr panel = IntPtr.Zero;
        Func<bool> ready = () => {
            var w = GetForegroundWindow();
            if (w != main) onlyMain = false;
            if (w != IntPtr.Zero && Pid(w) != mainPid)
                throw new InvalidOperationException("未识别到钉钉搜索浮层，已停止。");
            // 主窗缩放时，钉钉会先激活同进程的不可见窗口。只接受连续两次可用的同一浮层。
            if (w == IntPtr.Zero || w == main || !IsWindowVisible(w) || !IsWindowEnabled(w)) {
                panel = IntPtr.Zero;
                return false;
            }
            if (w == panel) return true;
            panel = w;
            return false;
        };
        Key(main, 0x11, 0x10, 0x46); // Ctrl+Shift+F
        if (!WaitForState(ready, 900, 75)) {
            // 刚收起搜索时快捷键可能被忽略。仅在前台始终为主窗时补发一次，仍共用原有两秒预算。
            if (onlyMain && MainReady()) Key(main, 0x11, 0x10, 0x46);
            if (!WaitForState(ready, 1100, 75))
                throw new InvalidOperationException("未出现钉钉搜索浮层，已停止。");
        }
        Check(panel);
        return panel;
    }

    static void PrepareSearchBox(string initial, Func<string> read, Action clear) {
        if (initial == "") return;
        const string changed = "钉钉搜索关键词已变化，已停止。";
        string current = null;
        if (!WaitForSearchRead(null, () => {
            current = read();
            return true;
        }, 1000, 80)) throw new InvalidOperationException("未能核实钉钉搜索框，已停止。");
        if (current == "") return;
        if (current != initial) throw new InvalidOperationException(changed);
        // set_accValue 异步生效。只清除进来时已有的内容，轮询期间绝不重复写入。
        clear();
        if (!WaitForSearchRead(null, () => {
            var value = read();
            if (value == "") return true;
            if (value != initial) throw new InvalidOperationException(changed);
            return false;
        }, 1600, 80)) throw new InvalidOperationException("未能清空钉钉搜索框，已停止。");
    }

    // Chromium 切页或刷新结果时可能销毁正在读取的辅助功能树。只重读，写操作都在轮询外。
    static bool WaitForSearchRead(SearchMatch match, Func<bool> read, int timeout, int poll) {
        bool interrupted = false;
        bool ready = WaitForState(() => {
            try { return read(); }
            catch (COMException) {}
            catch (InvalidCastException) {}
            catch (IncompleteSearchTree) {}
            if (match != null) match.Invalidate();
            interrupted = true;
            return false;
        }, timeout, poll);
        if (!ready && interrupted) throw new InvalidOperationException("钉钉搜索界面未能稳定，已停止。");
        return ready;
    }

    // 全局搜索是独立的 Qt 浮层。只从其 Chromium 客户区取 MSAA 树，不遍历主窗口。
    sealed class SearchView {
        [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr data);
        [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr child);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr w, StringBuilder text, int size);
        [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr w, uint id,
            ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out object value);
        [DllImport("oleacc.dll")] static extern int AccessibleChildren(IAccessible parent, int start, int count,
            [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 2)] object[] children, out int read);

        const int Tab = 37, StaticText = 41, Edit = 42;
        const int Unavailable = 1, Selected = 2, ReadOnly = 64, Invisible = 0x8000, Offscreen = 0x10000, Focusable = 0x100000;
        const string Changed = "钉钉搜索控件已变化，已停止。";
        static readonly string[] Required = { "综合", "联系人", "群组", "聊天记录", "文档" };
        readonly Dictionary<string, IAccessible> tabs = new Dictionary<string, IAccessible>();
        readonly List<Tuple<IAccessible, int>> labels = new List<Tuple<IAccessible, int>>();
        readonly IntPtr panel, renderer;
        readonly Rectangle bounds;
        readonly double dpi;
        int visited;
        IAccessible edit;
        string section;

        static IntPtr Renderer(IntPtr panel) {
            Check(panel);
            if (panel == main || Pid(panel) != mainPid || !IsWindowVisible(panel) || !IsWindowEnabled(panel))
                throw new InvalidOperationException("未能确认钉钉搜索浮层，已停止。");
            var windows = new List<IntPtr>();
            EnumChildWindows(panel, (child, _) => {
                if (IsWindowVisible(child)) {
                    var text = new StringBuilder(128);
                    GetClassName(child, text, text.Capacity);
                    if (text.ToString() == "Chrome_RenderWidgetHostHWND") windows.Add(child);
                }
                return true;
            }, IntPtr.Zero);
            if (windows.Count > 1 || (windows.Count == 1 && Pid(windows[0]) != mainPid))
                throw new InvalidOperationException("无法唯一确认钉钉搜索窗口，已停止。");
            return windows.SingleOrDefault();
        }

        static Rectangle Location(IAccessible node, int id) {
            int x, y, width, height;
            node.accLocation(out x, out y, out width, out height, id);
            return new Rectangle(x, y, width, height);
        }

        static int Number(object value) {
            if (!(value is int)) throw new IncompleteSearchTree();
            return (int)value;
        }

        public static void RequireState(int expected, int role, int state, bool active) {
            if (role != expected) throw new InvalidOperationException(Changed);
            // Chromium 建树、切换分类时可能先暴露控件，再更新启用和选中状态。只让读取轮询重试。
            if ((state & (Unavailable | Invisible | Offscreen)) != 0 ||
                (role == Edit && (state & (Focusable | ReadOnly)) != Focusable) ||
                (active && (state & Selected) == 0)) throw new IncompleteSearchTree();
        }

        static void RequireControl(IAccessible node, int role, bool active = false) {
            RequireState(role, Number(node.get_accRole(0)), Number(node.get_accState(0)), active);
        }

        SearchView(IntPtr panel, IntPtr renderer) {
            this.panel = panel;
            this.renderer = renderer;
            Rect rect;
            dpi = GetDpiForWindow(panel) / 96.0;
            if (dpi <= 0 || !GetWindowRect(panel, out rect)) throw new InvalidOperationException(Changed);
            bounds = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
        }

        void Walk(IAccessible node, int id, int depth, bool results) {
            // 不截断列表后再判断唯一性。子项缺失时重新读取整棵树。
            if (++visited > 1100 || depth > 46) throw new InvalidOperationException(Changed);
            int role = Number(node.get_accRole(id));
            if (role == Edit) {
                // 群组页还会出现筛选框，主搜索框在客户端第 4 层，且横跨浮层上方。
                if (id == 0 && depth == 4 && Location(node, 0).Width > 200 * dpi) {
                    if (edit != null) throw new InvalidOperationException("无法唯一确认钉钉搜索框，已停止。");
                    RequireControl(node, Edit);
                    edit = node;
                }
                return;
            }
            if (role == Tab) {
                if (id != 0) return;
                string name = node.get_accName(0);
                if (Required.Contains(name)) {
                    if (tabs.ContainsKey(name)) throw new InvalidOperationException(Changed);
                    tabs.Add(name, node);
                }
                if ((Number(node.get_accState(0)) & Selected) != 0) {
                    if (section != null || !Required.Contains(name)) throw new InvalidOperationException(Changed);
                    section = name;
                }
                return;
            }
            if (role == StaticText) {
                // 先记录引用。只在核对到目标分类和搜索词后读取结果文字。
                if (results) labels.Add(Tuple.Create(node, id));
                return;
            }
            if (id != 0) return;
            int count = node.accChildCount;
            if (count == 0) return;
            if (count < 0 || count > 160) throw new InvalidOperationException(Changed);
            int read;
            var children = new object[count];
            if (AccessibleChildren(node, 0, count, children, out read) < 0 || read != count)
                throw new IncompleteSearchTree();
            foreach (var child in children) {
                if (child is IAccessible) Walk((IAccessible)child, 0, depth + 1, results);
                else if (child is int && (int)child > 0) Walk(node, (int)child, depth + 1, results);
                else throw new IncompleteSearchTree();
            }
        }

        static SearchView Read(IntPtr panel, IntPtr expected, bool results) {
            var host = Renderer(panel);
            if (expected != IntPtr.Zero && host != expected) throw new InvalidOperationException(Changed);
            if (host == IntPtr.Zero) return null;
            var iid = typeof(IAccessible).GUID;
            object root;
            if (AccessibleObjectFromWindow(host, 0xfffffffc, ref iid, out root) != 0 || !(root is IAccessible)) {
                if (expected == IntPtr.Zero) return null;
                throw new IncompleteSearchTree();
            }
            var view = new SearchView(panel, host);
            view.Walk((IAccessible)root, 0, 0, results);
            // 一旦取得根节点，空树也属于不完整快照，不得再退回 OCR。
            if (view.tabs.Count != Required.Length || view.edit == null || view.section == null)
                throw new IncompleteSearchTree();
            return view;
        }

        string Verify(string query, Rectangle target) {
            var active = tabs[section];
            if (active.get_accName(0) != section) throw new InvalidOperationException(Changed);
            RequireControl(active, Tab, true);
            RequireControl(edit, Edit);
            if (Location(edit, 0).Top >= Location(active, 0).Top) throw new IncompleteSearchTree();
            var hit = WindowFromPoint(new Point(target.Left + target.Width / 2, target.Top + target.Height / 2));
            if (target.Width < 1 || target.Height < 1 || !bounds.Contains(target) || Pid(hit) != mainPid ||
                !(hit == renderer || IsChild(hit, renderer) || IsChild(renderer, hit)) || Renderer(panel) != renderer)
                throw new InvalidOperationException("钉钉搜索区域被遮挡或已变化，已停止。");
            string value = edit.get_accValue(0) ?? "";
            if (query != null && value != query)
                throw new InvalidOperationException("钉钉搜索关键词已变化，已停止。");
            Check(panel);
            return value;
        }

        SearchMatch.Word[] Words() {
            int top = Location(tabs[section], 0).Bottom;
            var words = new List<SearchMatch.Word>();
            foreach (var label in labels) {
                var node = label.Item1;
                int id = label.Item2;
                var rect = Location(node, id);
                if (rect.Top < top) continue;
                var text = node.get_accName(id);
                if (String.IsNullOrWhiteSpace(text)) continue;
                // 隐藏的标记不能证明群身份，也不能把不可见的保密标记当成普通内部群。
                bool visible = (Number(node.get_accState(id)) & (Unavailable | Invisible | Offscreen)) == 0;
                words.Add(new SearchMatch.Word(text, rect, visible));
            }
            return words.ToArray();
        }

        static SearchView Begin(IntPtr panel, string target, string term) {
            SearchView page = null;
            IntPtr host = IntPtr.Zero;
            string initial = null, existing = null;
            // Chromium 首次启用辅助功能时会异步建树。仅尚未操作且接口不可用时允许 OCR。
            if (!WaitForSearchRead(null, () => {
                page = Read(panel, host, false);
                if (page == null) return false;
                if (initial != null && page.section != initial) throw new InvalidOperationException(Changed);
                initial = page.section;
                host = page.renderer;
                if (initial != target) RequireControl(page.tabs[target], Tab);
                existing = page.Verify(null, Location(page.edit, 0));
                return true;
            }, 1500, 90)) {
                Check(panel);
                return null;
            }
            PrepareSearchBox(existing, () => {
                page = Read(panel, host, false);
                if (page.section != initial) throw new InvalidOperationException(Changed);
                return page.Verify(null, Location(page.edit, 0));
            }, () => page.edit.set_accValue(0, ""));
            if (initial != target) {
                var tab = page.tabs[target];
                if (tab.get_accName(0) != target) throw new InvalidOperationException(Changed);
                RequireControl(tab, Tab);
                page.Verify("", Location(tab, 0));
                tab.accDoDefaultAction(0);
                if (!WaitForSearchRead(null, () => {
                    page = Read(panel, host, false);
                    if (page.section != initial && page.section != target) throw new InvalidOperationException(Changed);
                    page.Verify("", Location(page.edit, 0));
                    return page.section == target;
                }, 1800, 80)) throw new InvalidOperationException("钉钉搜索分类未能切换，已停止。");
            }
            page.Verify("", Location(page.edit, 0));
            page.edit.set_accValue(0, term);
            return page;
        }

        // 排班仍按完整文件名做 OCR，搜索框和分类与收件人共用同一套核验。
        public static Action Roster(IntPtr panel, string term) {
            var page = Begin(panel, "综合", term);
            if (page == null) return null;
            var host = page.renderer;
            if (!WaitForSearchRead(null, () => {
                page = Read(panel, host, false);
                if (page.section != "综合") throw new InvalidOperationException(Changed);
                string value = page.Verify(null, Location(page.edit, 0));
                if (value == "") return false;
                if (value != term) throw new InvalidOperationException(Changed);
                return true;
            }, 1600, 80)) throw new InvalidOperationException("未能确认钉钉排班搜索词，已停止。");
            return () => {
                page = Read(panel, host, false);
                if (page.section != "综合") throw new InvalidOperationException(Changed);
                page.Verify(term, Location(page.edit, 0));
            };
        }

        public static Point? Find(IntPtr panel, SearchMatch match) {
            var page = Begin(panel, match.Section, match.Name);
            if (page == null) return null;
            var host = page.renderer;
            var timer = Stopwatch.StartNew();
            Point? result = null;
            if (!WaitForSearchRead(match, () => {
                page = Read(panel, host, true);
                if (page.section != match.Section) throw new InvalidOperationException(Changed);
                var query = page.Verify(null, Location(page.edit, 0));
                result = match.Observe(page.section, query, page.Words, page.bounds, page.dpi, timer.ElapsedMilliseconds);
                if (!result.HasValue) return false;
                page.Verify(match.Name, new Rectangle(result.Value, new Size(1, 1)));
                return true;
            }, 4200, 160)) throw new InvalidOperationException("未找到唯一且信息一致的钉钉搜索结果，已停止。");
            return result;
        }
    }

    static T SearchOperation<T>(Func<T> action) {
        try {
            return action();
        } catch (COMException) {
            throw new InvalidOperationException("钉钉搜索界面已失效，已停止。");
        } catch (InvalidCastException) {
            throw new InvalidOperationException("未能识别钉钉搜索控件，已停止。");
        } catch (IncompleteSearchTree) {
            throw new InvalidOperationException("钉钉搜索界面未能稳定，已停止。");
        }
    }

    static Point? FindSearchCard(IntPtr panel, string name, string nickname, string role, string department,
        int members, bool confidential) {
        return SearchOperation(() => SearchView.Find(panel, new SearchMatch(name, nickname, role, department, members, confidential)));
    }
}
