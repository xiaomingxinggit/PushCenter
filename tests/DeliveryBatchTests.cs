// 与正式批次协议一起编译。此程序没有窗口、键盘、剪贴板或发送实现。
using System;
using System.Text;
using System.Threading;

static partial class ReadRoster {
    static bool timedOut = false;
    static string ReportFile(string id, string name) { return name; }
    static int calls;
    static void Expect(bool value) {
        if (!value) throw new Exception("协议字段或顺序有误。");
    }
    static int PrepareContact(string id, string name, bool submit) {
        string key = Console.ReadLine();
        Expect(ContactMatch.ReportPicture(name) && submit && Console.ReadLine() == (key == "慢速" ? "慢速样本" : "样本") &&
            Console.ReadLine() == "主管" && Console.ReadLine() == "示例公司-运营");
        return Fake(key);
    }
    static int GroupDelivery(string file, bool studio) {
        string key = Console.ReadLine();
        Expect(ContactMatch.ReportPicture(file) && !studio && Console.ReadLine() == "示例公司" &&
            Console.ReadLine() == "12" && Console.ReadLine() == "internal");
        if (key == "异名群") {
            Console.WriteLine("STUDIO_GROUP_BLOCKED");
            throw new Exception("检测到同名群。");
        }
        if (key == "软超时") {
            Console.WriteLine("STUDIO_GROUP_BLOCKED");
            Console.WriteLine("TIMEOUT");
            throw new Exception("钉钉操作超时。");
        }
        if (key == "矛盾回执") Console.WriteLine("STUDIO_GROUP_BLOCKED");
        Console.WriteLine("STUDIO_GROUP_VERIFIED");
        return Fake(key);
    }
    static int Fake(string key) {
        calls++;
        if (key == "第二位") Expect(calls == 2);
        Stage("search");
        if (key == "超时") Thread.Sleep(10000);
        if (key == "慢速") Thread.Sleep(550);
        Stage("verify");
        if (key == "提前确认") {
            Console.WriteLine("SUBMITTING");
            Console.WriteLine("PICTURE_SUBMITTED");
        }
        BatchGate("prepare");
        BatchGate("paste");
        BatchGate("submit");
        if (key == "提前确认") return 0;
        if (key == "超时后回执") Console.WriteLine("TIMEOUT");
        Console.WriteLine("SUBMITTING");
        if (key == "重复回执") Console.WriteLine("SUBMITTING");
        if (key == "中断") Environment.Exit(1);
        Console.WriteLine("PICTURE_SUBMITTED");
        if (key == "缺失确认") Environment.Exit(0);
        return 0;
    }
    static int Main(string[] args) {
        Console.OutputEncoding = Console.InputEncoding = new UTF8Encoding(false);
        try {
            Expect(args.Length == 3 && args[0] == "send-batch");
            return DeliveryBatch(args[1], args[2], null, 45000);
        } catch (Exception error) {
            Console.WriteLine("ERROR " + error.Message);
            return 1;
        }
    }
}
