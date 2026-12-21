using System;
using System.Drawing;
using System.Linq;
using System.Text.RegularExpressions;

// 只定位搜索结果。群所属企业和联系人的完整部门必须在会话标题栏重新核验。
sealed class SearchMatch {
    public struct Word {
        public readonly string Text;
        public readonly Rectangle Bounds;
        public readonly bool Visible;

        public Word(string text, Rectangle bounds, bool visible = true) {
            Text = text.Trim().Replace('（', '(').Replace('）', ')').Replace('：', ':');
            Bounds = bounds;
            Visible = visible && bounds.Width > 0 && bounds.Height > 0;
        }
    }

    public readonly string Name, Section;
    readonly string nickname, role, department;
    readonly int members;
    readonly bool confidential;
    Word[] previous;
    bool querySeen;
    long since;

    // 只丢弃上一张卡片。已回读过的关键词不能恢复到允许空值的阶段。
    public void Invalidate() { previous = null; }

    public SearchMatch(string name, string nickname, string role, string department, int members, bool confidential) {
        Name = name;
        Section = members > 0 ? "群组" : "联系人";
        this.nickname = nickname;
        this.role = role;
        this.department = department;
        this.members = members;
        this.confidential = confidential;
    }

    Word[] GroupCard(Word[] words, Word[] names, double dpi) {
        Word[] card = null;
        foreach (var name in names) {
            var row = words.Where(w => w.Bounds.Left > name.Bounds.Left &&
                Math.Abs(w.Bounds.Top - name.Bounds.Top) < 10 * dpi &&
                Regex.IsMatch(w.Text, @"^(?:\(?[0-9]|内部|外部|保)|群$")).ToArray();
            // 下方可能重复展示不带人数和标记的群名。人数会变，不能据此区分两个同名群。
            if (row.Length == 0) continue;
            if (card != null) throw new InvalidOperationException("检测到多个同名群聊，已停止。");
            card = new[] { name }.Concat(row.OrderBy(w => w.Bounds.Left)).ToArray();
        }
        if (card == null || card.Length != (confidential ? 4 : 3)) return null;
        var tags = card.Skip(1).Select(w => w.Text).ToArray();
        if (!tags.Contains("(" + members + ")") || !tags.Contains("内部群") ||
            tags.Contains("保密") != confidential) return null;
        // 群名到最后一个标记必须连续。保留段外状态文字，不跨过其他名称拼接人数和标记。
        for (int i = 1; i < card.Length; i++) {
            int gap = card[i].Bounds.Left - card[i - 1].Bounds.Right;
            if (gap < 0 || gap > 64 * dpi) return null;
        }
        var first = card[0].Bounds;
        int right = card.Last().Bounds.Right;
        if (words.Any(w => Math.Abs(w.Bounds.Top - first.Top) < 10 * dpi &&
            w.Bounds.Left < right && (w.Bounds.Left >= first.Left || w.Bounds.Right > first.Left) &&
            !card.Contains(w))) return null;
        return card;
    }

    bool SameDepartment(string text) {
        if (String.IsNullOrEmpty(department)) return true;
        var expected = department.Replace('（', '(').Replace('）', ')');
        var actual = Regex.Replace(text, @"\s", "");
        if (actual == expected) return true;
        // 部分搜索卡片省掉一个中间层，公司与末级部门必须一致。
        var parts = expected.Split('-');
        for (int i = 1; i < parts.Length - 1; i++) {
            if (actual == String.Join("-", parts.Where((p, j) => j != i))) return true;
        }
        return false;
    }

    Word[] ContactCard(Word[] words, Word[] names, double dpi) {
        if (names.Length > 1) throw new InvalidOperationException("检测到多位同名联系人，已停止。");
        if (names.Length == 0) return null;
        var name = names[0];
        var aliases = words.Where(w => Math.Abs(w.Bounds.Top - name.Bounds.Top) < 10 * dpi &&
            w.Text != name.Text && (w.Text == nickname || Regex.IsMatch(w.Text, @"^(?:\(|姓名|昵称|花名|别名)"))).ToArray();
        if (aliases.Length != 0 || nickname != Name) {
            if (aliases.Length != 1) return null;
            var alias = Regex.Replace(aliases[0].Text, @"\s", "");
            if (alias.StartsWith("(") && alias.EndsWith(")")) alias = alias.Substring(1, alias.Length - 2);
            if (alias != nickname && Regex.Replace(alias, @"^(?:姓名|昵称|花名|别名):?", "") != nickname) return null;
        }
        var lines = words.Where(w => Math.Abs(w.Bounds.Left - name.Bounds.Left) < 5 * dpi &&
            w.Bounds.Top - name.Bounds.Top >= 10 * dpi && w.Bounds.Top - name.Bounds.Top < 61 * dpi)
            .OrderBy(w => w.Bounds.Top).ToArray();
        if (lines.Length != 2 || lines[0].Bounds.Top - name.Bounds.Top >= 38 * dpi ||
            lines[1].Bounds.Top - name.Bounds.Top < 38 * dpi ||
            lines[0].Text != role || !SameDepartment(lines[1].Text)) return null;
        return new[] { name }.Concat(aliases).Concat(lines).ToArray();
    }

    public Point? Observe(string section, string query, Func<Word[]> read, Rectangle panel, double dpi, long elapsedMs) {
        // set_accValue 可能异步返回。只在首次回读前短暂容许原先的空值，不查看旧结果。
        if (section == Section && query == "" && !querySeen && elapsedMs < 650) return null;
        if (section != Section || query != Name)
            throw new InvalidOperationException("钉钉搜索分类或关键词已变化，已停止。");
        querySeen = true;
        var words = read();
        var key = Name.Replace('（', '(').Replace('）', ')');
        var names = words.Where(w => w.Text == key).ToArray();
        var card = members > 0 ? GroupCard(words, names, dpi) : ContactCard(words, names, dpi);
        if (card == null || card.Any(w => !w.Visible || !panel.Contains(w.Bounds))) {
            previous = null;
            return null;
        }
        // 事件可能密集唤醒。等待异步搜索更新，并要求两次读到相同字段和屏幕位置。
        if (previous == null || !previous.SequenceEqual(card)) {
            previous = card;
            since = elapsedMs;
            return null;
        }
        if (elapsedMs < 650 || elapsedMs - since < 160) return null;
        var rect = card[0].Bounds;
        return new Point(rect.Left + rect.Width / 2, rect.Top + rect.Height / 2);
    }
}
