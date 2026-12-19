using System;
using System.Text.RegularExpressions;
using System.Linq;

static class ContactMatch {
    static string Normal(string value) {
        return Regex.Replace(value ?? "", @"\s+", "").Replace('（','(').Replace('）',')').Replace('：',':').Replace('｜','|');
    }

    // 仅用于搜索卡片的初筛。浅色职务可能无法识别，部门中的短横线也容易丢失。
    // 打开单聊后仍须从 UI 自动化控件精确核对全部身份字段。
    public static bool DepartmentLabel(string label, string department) {
        if (String.IsNullOrEmpty(department)) return false;
        string actual = Regex.Replace(Normal(label), @"[^\p{L}\p{N}]", "");
        string expected = Regex.Replace(Normal(department), @"[^\p{L}\p{N}]", "");
        if (actual == expected && actual.Length >= 2) return true;
        var parts = department.Split('-');
        if (parts.Length < 2 || parts[0].Length < 2 || parts.Last().Length < 2) return false;
        string company = Regex.Replace(parts[0], @"[^\p{L}\p{N}]", "");
        // Windows OCR 会把分隔短横认成汉字“一”。只在系统记录的分隔位置消去它。
        foreach (string part in parts.Skip(1).Reverse()) {
            string unit = Regex.Replace(part, @"[^\p{L}\p{N}]", "");
            if (unit.Length == 0 || !actual.EndsWith(unit, StringComparison.OrdinalIgnoreCase)) return false;
            actual = actual.Substring(0, actual.Length - unit.Length);
            if (actual.EndsWith("一",StringComparison.Ordinal)) actual = actual.Substring(0,actual.Length - 1);
        }
        // 组织层级必须完整匹配。小字 OCR 仅允许公司名漏识或误识一个字符。
        if (actual == company) return true;
        if (company.Length < 4) return false;
        if (actual.Length == company.Length)
            return company.Where((c,i) => actual[i] != c).Count() == 1;
        return actual.Length == company.Length - 1 &&
            Enumerable.Range(0,company.Length).Any(i => actual == company.Remove(i,1));
    }

    public static bool Candidate(string label, string nickname, string realName, bool nearbyIdentity) {
        string text = Regex.Replace(Normal(label), @"[^\p{L}\p{N}]", "");
        // 小字号的“（姓”可能被 OCR 吞掉。只允许中间的说明字符缺损，两端姓名都要完整。
        if (nickname == realName && (text == realName || text == realName + realName)) return nearbyIdentity;
        return text == nickname + "姓名" + realName || text == nickname + "名" + realName ||
            text == nickname + "姓" + realName || text == nickname + realName;
    }

    public static bool Attachment(string name) {
        return Regex.IsMatch(name, @"\A(?:(?:主播业绩|抖店运营)[日周月]报_[0-9]{4}-[0-9]{2}-[0-9]{2}\.html|[日周月]报\.html|(?:直播间|抖店)-[日周月]报\.png)\z");
    }

    public static bool StudioPicture(string name) {
        return name == "直播间-日报.png";
    }

    public static bool AmbiguousGroup(string[] labels, string name) {
        // 同名群人数可能变化，不能靠旧人数区分两个同名群。
        return labels.Select(Normal).Count(text => text == name ||
            text.StartsWith(name + "(", StringComparison.Ordinal)) > 1;
    }

    public static bool GroupCandidate(string label, string name, int members) {
        // 搜索结果里的圆角徽标会被 OCR 合并到人数之后。只用卡片定位，
        // 群名、企业和两个徽标在打开会话后还必须由原生标题栏逐项证实。
        var prefix = name + "(" + members + ")";
        var text = Normal(label);
        if (!text.StartsWith(prefix, StringComparison.Ordinal)) return false;
        return Regex.IsMatch(text.Substring(prefix.Length), @"\A(?:(?:内部群)?(?:保密)?|\((?!\d+\)).{1,16})\z");
    }

    public static bool GroupHeader(string title, string owner, string tags, string name, string organization) {
        return title == name && Normal(owner) == "归属于" + Normal(organization)
            && Normal(tags).TrimEnd(',') == "内部群,保密";
    }

    public static bool ClipboardMatches(uint before, uint after, byte[] expected, byte[] actual) {
        return before != 0 && before == after && expected.SequenceEqual(actual);
    }

    public static bool Composer(string value, bool enabled, bool picture) {
        if (!picture) return !enabled && value == "";
        // 钉钉在单张图片后可附加一个段落结束符，不允许正文、第二张图片或任意空白。
        return enabled && (value == "\uFFFC" || value == "\uFFFC\n" || value == "\uFFFC\r" || value == "\uFFFC\u2029");
    }

    public static bool Conversation(string title, string info, string nickname, string realName, string role, string department = "") {
        string subtitle = Normal(info);
        if (department.Length > 0)
            return Normal(title) == nickname && subtitle == realName + "(" + Normal(department) + "|" + role + ")";
        return Normal(title) == nickname && subtitle.StartsWith(realName + "(", StringComparison.Ordinal) &&
            subtitle.EndsWith("|" + role + ")", StringComparison.Ordinal);
    }
}
