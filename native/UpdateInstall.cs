// 此助手从独立下载目录运行，只等待当前应用，不终止进程。
using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;

static class UpdateInstall {
    static bool Same(string a, string b) {
        return String.Equals(Path.GetFullPath(a), Path.GetFullPath(b), StringComparison.OrdinalIgnoreCase);
    }

    static Process Running(string id, string path) {
        var process = Process.GetProcessById(Int32.Parse(id));
        // 持有原进程句柄，等待时不再根据可被复用的 PID 查找进程。
        if (process.Handle == IntPtr.Zero || !Same(process.MainModule.FileName, path))
            throw new InvalidOperationException("启动进程不匹配，已停止更新。");
        return process;
    }

    static FileStream Verified(string path, string digest) {
        var file = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        try {
            using (var sha = SHA256.Create()) {
                string actual = BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
                if (actual != digest) throw new InvalidOperationException("更新包校验失败，请重新下载。");
            }
            return file;
        } catch { file.Dispose(); throw; }
    }

    static Process Start(string path, string args) {
        var start = new ProcessStartInfo(path, args) {
            UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(path)
        };
        return Process.Start(start);
    }

    static void Restart(string path) {
        using (var app = Start(path, "--updated")) {
            if (app.WaitForExit(3000) && app.ExitCode != 0)
                throw new InvalidOperationException("新版启动失败。");
        }
    }

    static void Install(string file, string target, string digest) {
        // NSIS 静默更新保留用户数据，不传 --force-run，安装成功后统一重启。
        using (Verified(file, digest))
        using (var installer = Start(file, "/S --updated")) {
            installer.WaitForExit();
            if (installer.ExitCode != 0)
                throw new InvalidOperationException("安装更新失败，请重新运行安装包。错误码 " + installer.ExitCode);
        }
        Restart(target);
    }

    static int Main(string[] args) {
        // 脱离主进程后没有控制台，直接按 UTF-8 写入管道，不能设置控制台代码页。
        var outputPipe = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        bool accepted = false;
        try {
            if (args.Length != 5 || args[0] != "installer")
                throw new InvalidOperationException("安装参数无效，请重新检查更新。");
            string file = args[1], digest = args[2], target = args[4];
            if (Same(file, target) ||
                (File.GetAttributes(target) & (FileAttributes.ReadOnly | FileAttributes.ReparsePoint)) != 0)
                throw new InvalidOperationException("更新目标无效或只读，请检查程序位置。");
            using (var app = Running(args[3], target)) {
                using (Verified(file, digest)) { }
                outputPipe.WriteLine("READY");
                if (new StreamReader(Console.OpenStandardInput(), Encoding.ASCII).ReadLine() != "INSTALL") return 1;
                outputPipe.WriteLine("ACCEPTED");
                accepted = true;
                if (!app.WaitForExit(120000))
                    throw new InvalidOperationException("等待旧版退出超时，尚未替换文件，请稍后重试。");
            }
            Install(file, target, digest);
            return 0;
        } catch (Exception e) {
            string text = e is InvalidOperationException ? e.Message : "更新失败，请检查文件占用、磁盘空间及目录权限。";
            if (accepted) MessageBox.Show(text, "PushCenter 更新", MessageBoxButtons.OK, MessageBoxIcon.Error);
            else try { outputPipe.WriteLine("ERROR " + text); } catch (IOException) { }
            return 1;
        }
    }
}
