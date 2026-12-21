using System;
using System.Threading;

static partial class ReadRoster {
    // 每次只读一名已通过本机服务核验的收件人，管道断开时不能自行继续。
    static int batchIndex;
    static void Stage(string stage) {
        if (batchIndex > 0) Console.WriteLine("STAGE " + stage);
    }

    static void BatchGate(string stage) {
        if (batchIndex == 0) return;
        string token = batchIndex + " " + stage;
        Console.WriteLine("GATE " + token);
        if (Console.ReadLine() != "CONTINUE " + token || timedOut)
            throw new Exception("本次推送已停止，请检查钉钉输入框。");
    }

    static int DeliveryBatch(string id, string filename, Timer deadline, int timeout) {
        if (!ContactMatch.ReportPicture(filename)) throw new Exception("推送批次只支持报告图片。");
        string file = ReportFile(id, filename);
        string command;
        while ((command = Console.ReadLine()) != null) {
            if (timedOut) throw new Exception("钉钉操作超时，已停止。");
            if (deadline != null) deadline.Change(timeout - 2000, Timeout.Infinite);
            batchIndex++;
            if (command == "CONTACT " + batchIndex) PrepareContact(id, filename, true);
            else if (command == "GROUP " + batchIndex) GroupDelivery(file, false);
            else throw new Exception("推送目标顺序异常，已停止。");
            Console.WriteLine("DONE " + batchIndex);
        }
        return 0;
    }
}
