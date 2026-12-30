using System;
using System.Text;

class VerifyContacts {
    static void Must(bool valid, [System.Runtime.CompilerServices.CallerLineNumber] int line = 0) {
        if (!valid) {
            Console.Error.WriteLine("ContactMatchTests.cs line " + line);
            Environment.Exit(1);
        }
    }

    // 在临时目录充当原生助手的进程边界，不链接任何窗口操作或发送代码。
    static void VerifyProtocol(string[] args) {
        Console.InputEncoding = new UTF8Encoding(false);
        string input = Console.In.ReadToEnd();
        if (args.Length == 1) {
            Must(args[0] == "check-report-group");
            Must(input == "日报 A组（上海）\n测试公司\n18\ninternal\n");
            Console.WriteLine("STUDIO_GROUP_VERIFIED");
            return;
        }
        Must(args.Length == 3 && args[1] == new string('a', 32));
        if (args[0] == "send-studio-group") {
            Must(input == "直播测试群\n测试公司\n18\n" && args[2] == "直播间-日报.png");
        } else {
            Must(args[0] == "send-report-group");
            if (args[2] == "抖店-日报.png" || args[2] == "视频组-周报.png" || args[2] == "拼多多-月报.png") Must(input == "日报 A组（上海）\n测试公司\n18\ninternal\n");
            else Must(input == "直播测试群\n测试公司\n18\nconfidential\n" && args[2] == "直播间-日报.png");
        }
        Console.WriteLine("STUDIO_GROUP_VERIFIED");
        Console.WriteLine("SUBMITTING");
        Console.WriteLine("PICTURE_SUBMITTED");
    }

    static void Main(string[] args) {
        if (args.Length > 0) { VerifyProtocol(args); return; }
        const string nick = "小林", name = "林测试", role = "运营主管";
        Must(ContactMatch.Candidate("小林（姓名：林测试）",nick,name,true));
        Must(ContactMatch.Candidate("小林 ( 姓名 林测试",nick,name,true));
        Must(ContactMatch.Candidate("小林名：林测试）",nick,name,false));
        Must(!ContactMatch.Candidate("小林名：林其他）",nick,name,false));
        Must(ContactMatch.Candidate("小林 姓名 林测试",nick,name,false));
        Must(!ContactMatch.Candidate("聊天中的小林",nick,name,true));
        Must(!ContactMatch.Candidate("小林（姓名：林其他）",nick,name,true));
        Must(!ContactMatch.Candidate("林测试",nick,name,false));
        Must(!ContactMatch.Candidate("小马（姓名：林测试）",nick,name,true));
        Must(!ContactMatch.Candidate("小林同事林测试",nick,name,true));
        Must(!ContactMatch.Candidate("小林",nick,name,true));
        Must(ContactMatch.DepartmentLabel("测公司一运营部一一组c","测试公司-运营部-一组C"));
        Must(!ContactMatch.DepartmentLabel("测公司一运一部一一组C","测试公司-运营部-一组C"));
        Must(!ContactMatch.DepartmentLabel("测公司一运营部一组X","测试公司-运营部-一组C"));
        Must(ContactMatch.DepartmentLabel("测公司_运营部_一组C","测试公司-运营部-一组C"));
        Must(!ContactMatch.DepartmentLabel("测试公司运营部一组","测试公司-运营部-一组C"));
        Must(!ContactMatch.DepartmentLabel("测公司运营部一组A","测试公司-运营部-一组C"));
        Must(!ContactMatch.DepartmentLabel("测公司运作部一组C","测试公司-运营部-一组C"));
        Must(!ContactMatch.DepartmentLabel("测试公司研发部一组C","测试公司-运营部-一组C"));
        Must(ContactMatch.DepartmentLabel("测试公司运营部一组C","测试公司-运营部-一组C"));
        Must(ContactMatch.DepartmentLabel("测试公可-运营部一组C","测试公司-运营部-一组C"));
        Must(!ContactMatch.DepartmentLabel("测试公司-运营部-一组E","测试公司-运营部-一组C"));
        Must(!ContactMatch.DepartmentLabel("仅群聊中出现一组C","测试公司-运营部-一组C"));
        Must(!ContactMatch.DepartmentLabel("一组C","测试公司-运营部-一组C"));
        Must(!ContactMatch.DepartmentLabel("测试公司-运营部",""));
        Must(ContactMatch.Candidate("林测试 林测试",name,name,true));
        Must(!ContactMatch.Candidate("林测试 林测试",name,name,false));
        Must(ContactMatch.Candidate("林测试",name,name,true));
        Must(!ContactMatch.Candidate("林测试",name,name,false));
        Must(ContactMatch.Conversation(name,"林测试(公司-事业部C | 运营主管)",name,name,role,"公司-事业部C"));
        Must(!ContactMatch.Conversation(name,"林测试(公司-事业部A | 运营主管)",name,name,role,"公司-事业部C"));
        Must(!ContactMatch.Conversation(name,"林测试(其他公司-事业部C | 运营主管)",name,name,role,"公司-事业部C"));
        Must(ContactMatch.ClipboardMatches(3,3,new byte[]{1,2},new byte[]{1,2}));
        Must(!ContactMatch.ClipboardMatches(3,3,new byte[]{1,2},new byte[]{1,3}));
        Must(!ContactMatch.ClipboardMatches(3,4,new byte[]{1,2},new byte[]{1,2}));
        Must(!ContactMatch.ClipboardMatches(0,0,new byte[]{1,2},new byte[]{1,2}));
        Must(ContactMatch.Composer("",false,false));
        Must(!ContactMatch.Composer("草稿",true,false));
        Must(!ContactMatch.Composer("",true,false));
        Must(ContactMatch.Composer("\uFFFC",true,true));
        Must(ContactMatch.Composer("\uFFFC\n",true,true));
        Must(ContactMatch.Composer("\uFFFC\r",true,true));
        Must(ContactMatch.Composer("\uFFFC\u2029",true,true));
        Must(!ContactMatch.Composer("\uFFFC\n\n",true,true));
        Must(!ContactMatch.Composer("\uFFFC\n文字",true,true));
        Must(!ContactMatch.Composer("\uFFFC\n\uFFFC",true,true));
        Must(!ContactMatch.Composer("\uFFFC\n",false,true));
        Must(!ContactMatch.Composer("\uFFFC\uFFFC",true,true));
        Must(!ContactMatch.Composer("\uFFFC内容",true,true));
        Must(!ContactMatch.Composer(null,false,false));
        Must(ContactMatch.Attachment("直播间-日报.png"));
        Must(ContactMatch.Attachment("抖店-周报.png"));
        Must(ContactMatch.Attachment("月报.html"));
        Must(ContactMatch.Attachment("主播业绩日报_2026-12-16.html"));
        Must(ContactMatch.Attachment("抖店运营周报_2026-12-14.html"));
        Must(ContactMatch.Attachment("抖音数据月报_2026-12-01.html"));
        Must(ContactMatch.Attachment("抖音数据-日报.png"));
        Must(ContactMatch.Attachment("视频组月报_2026-12-01.html"));
        Must(ContactMatch.Attachment("视频组-日报.png"));
        Must(ContactMatch.Attachment("拼多多周报_2026-12-14.html"));
        Must(ContactMatch.ReportPictureWidth("拼多多-月报.png",1320));
        Must(!ContactMatch.ReportPictureWidth("拼多多-月报.png",2960));
        Must(!ContactMatch.StudioPicture("拼多多-日报.png"));
        Must(!ContactMatch.StudioPicture("视频组-日报.png"));
        Must(!ContactMatch.Attachment("../月报.html"));
        Must(!ContactMatch.Attachment("日报.png"));
        Must(!ContactMatch.Attachment("抖店-日报.png.exe"));
        Must(!ContactMatch.Attachment("直播间-日报.png\n"));
        Must(ContactMatch.Conversation("小林","林测试（公司-直播组 | 运营主管）",nick,name,role));
        Must(!ContactMatch.Conversation("小林","林测试（公司-直播组 | 运营专员）",nick,name,role));
        Must(!ContactMatch.Conversation("小林","林测试甲（公司-直播组 | 运营主管）",nick,name,role));
        Must(!ContactMatch.Conversation("小林的群","林测试（公司-直播组 | 运营主管）",nick,name,role));
        const string group = "直播测试群", company = "测试公司";
        Must(!ContactMatch.AmbiguousGroup(new[]{"直播测试群（12）内部群保密", "其他直播测试群(11)"}, group));
        Must(ContactMatch.AmbiguousGroup(new[]{"直播测试群（12）内部群保密", "直播测试群(11)"}, group));
        Must(ContactMatch.AmbiguousGroup(new[]{"直播测试群（12）", "直播测试群（12）"}, group));
        Must(ContactMatch.GroupCandidate("直播测试群（12）内部群保密",group,12));
        Must(ContactMatch.GroupCandidate("直播测试群 (12)",group,12));
        Must(ContactMatch.GroupCandidate("直播测试群（12）内部",group,12));
        Must(ContactMatch.GroupCandidate("直播测试群（12）内",group,12));
        Must(ContactMatch.GroupCandidate("直播测试群〔12）",group,12));
        Must(ContactMatch.GroupCandidate("直播测试群（12〕内部群",group,12));
        Must(ContactMatch.AmbiguousGroup(new[]{"直播测试群〔12〕", "直播测试群(16)内"},group));
        Must(!ContactMatch.GroupCandidate("直播测试群〔112〕",group,12));
        Must(!ContactMatch.GroupCandidate("直播测拭群〔12）",group,12));
        Must(!ContactMatch.GroupCandidate("直播测试群〔12〕二群",group,12));
        Must(!ContactMatch.GroupCandidate("直播测试群（112）内部",group,12));
        Must(!ContactMatch.GroupCandidate("直播测试群02）内部",group,12));
        Must(!ContactMatch.GroupCandidate("直播测试群（12）内部二群",group,12));
        Must(ContactMatch.AmbiguousGroup(new[]{"直播测试群（12）内部", "直播测试群(14)内"},group));
        Must(ContactMatch.GroupCandidate("直播测试群（12）（种@00",group,12));
        Must(!ContactMatch.GroupCandidate("直播测试群（12）（123）",group,12));
        Must(!ContactMatch.GroupCandidate("直播测试群(112)",group,12));
        Must(!ContactMatch.GroupCandidate("直播测试群(12)二群",group,12));
        Must(!ContactMatch.GroupCandidate("其他直播测试群(12)",group,12));
        Must(!ContactMatch.GroupCandidate("直播测试群",group,12));
        const string daily = "运营 A组（上海）-01_B";
        Must(ContactMatch.GroupCandidate("运营A组(上海)-01_B (12) 内部群",daily,12));
        Must(ContactMatch.AmbiguousGroup(new[]{"运营A组(上海)-01_B (12)", "运营 A组（上海）-01_B(13)"},daily));
        Must(!ContactMatch.GroupCandidate("运营A组(上海)-01_B (13)",daily,12));
        Must(ContactMatch.OcrGlyph("一",20,4,64) == "-");
        Must(ContactMatch.OcrGlyph("一",64,6,64) == "一");
        Must(ContactMatch.OcrGlyph("一",18,20,64) == "一");
        Must(ContactMatch.OcrGlyph("二",20,4,64) == "二");
        Must(!ContactMatch.GroupHeader("运营A组（上海）-01_B","归属于 测试公司","内部群,保密",daily,company));
        Must(ContactMatch.GroupHeader(group,"归属于 测试公司","内部群, 保密,",group,company));
        Must(!ContactMatch.GroupHeader("直播测试群2","归属于 测试公司","内部群, 保密,",group,company));
        Must(!ContactMatch.GroupHeader(group,"归属于 测试公司分部","内部群, 保密,",group,company));
        Must(!ContactMatch.GroupHeader(group,"归属于 测试公司","内部群,",group,company));
        Must(!ContactMatch.GroupHeader(group,"归属于 测试公司","外部群, 保密,",group,company));
        Must(!ContactMatch.GroupHeader(group,"小林（测试公司 | 运营主管）","",group,company));
        Must(ContactMatch.GroupHeader(daily,"归属于 测试公司","内部群,",daily,company,false));
        Must(!ContactMatch.GroupHeader(daily,"归属于 测试公司","内部",daily,company,false));
        Must(!ContactMatch.GroupHeader(daily,"归属于 测试公司","内部群,保密,",daily,company,false));
        Must(!ContactMatch.GroupHeader(daily,"归属于 测试公司","内部群,其他",daily,company,false));
        Must(!ContactMatch.GroupHeader(daily,"归属于 测试公司","外部群,",daily,company,false));
        Must(!ContactMatch.GroupHeader(daily,"归属于 其他公司","内部群,",daily,company,false));
        Must(!ContactMatch.GroupHeader(daily,"归属于 测试公司","",daily,company,false));
        Must(ContactMatch.ReportGroupName(daily));
        Must(ContactMatch.ReportGroupName(new string('中',48)));
        foreach (var invalid in new[]{"群",new string('中',49)," 群名","群名 ","群名\n","群/名","群名\t其他","群名:测试"})
            Must(!ContactMatch.ReportGroupName(invalid));
        Must(ContactMatch.ReportPicture("直播间-日报.png"));
        Must(ContactMatch.ReportPicture("抖店-日报.png"));
        Must(ContactMatch.ReportPicture("抖店-周报.png"));
        Must(ContactMatch.ReportPicture("直播间-月报.png"));
        Must(ContactMatch.ReportPicture("抖音数据-周报.png"));
        Must(ContactMatch.ReportPicture("视频组-周报.png"));
        foreach (string period in new[]{"日报","周报","月报"}) {
            foreach (string title in new[]{"直播间","抖店","抖音数据","视频组"}) {
                string picture = title + "-" + period + ".png";
                Must(ContactMatch.ReportPictureWidth(picture,1320) == (title != "抖音数据"));
                Must(!ContactMatch.ReportPictureWidth(picture,2960));
                for (int scale = 2; scale <= 4; scale++) {
                    Must(ContactMatch.ReportPictureWidth(picture,1870 * scale) == (title == "抖音数据" && period == "日报"));
                    Must(ContactMatch.ReportPictureWidth(picture,1970 * scale) == (title == "抖音数据" && period != "日报"));
                    Must(ContactMatch.ReportPictureWidth(picture,3934 * scale) == (title == "抖音数据" && period == "月报"));
                    Must(ContactMatch.ReportPictureWidth(picture,4462 * scale) == (title == "抖音数据" && period == "月报"));
                }
                Must(!ContactMatch.ReportPictureWidth(picture,8923));
                Must(!ContactMatch.ReportPictureWidth(picture,9188));
                Must(!ContactMatch.ReportPictureWidth(picture,1480));
            }
        }
        Must(!ContactMatch.ReportPictureWidth("抖音数据-年报.png",2960));
        Must(!ContactMatch.ReportPictureWidth("抖音数据-日报.png.exe",2960));
        Must(!ContactMatch.ReportPicture("视频组-年报.png"));
        foreach (var invalid in new[]{"抖音数据-年报.png","抖店-日报.png.exe","直播间-月报.png\n","日报.html","../抖店-日报.png"})
            Must(!ContactMatch.ReportPicture(invalid));
        Must(ContactMatch.StudioPicture("直播间-日报.png"));
        Must(!ContactMatch.StudioPicture("抖店-日报.png"));
        Must(!ContactMatch.StudioPicture("直播间-周报.png"));
        Must(!ContactMatch.StudioPicture("日报.html"));
    }
}
