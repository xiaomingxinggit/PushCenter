using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using Windows.Foundation;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

static partial class ReadRoster {
    static T WaitFor<T>(IAsyncOperation<T> operation) {
        while (operation.Status == AsyncStatus.Started) Thread.Sleep(20);
        return operation.GetResults();
    }

    // 中文 OCR 的 Text 会在每个字之间插入空格，且有时先输出右列的值再输出左列标签。
    // 按实际字框还原阅读顺序和间距，区分窄短横与全宽汉字“一”。
    static IEnumerable<string> ScreenshotLines(OcrResult result) {
        var lines = result.Lines.Where(l => l.Words.Count > 0).Select(l => new {
            Words = l.Words, Left = l.Words.Min(w => w.BoundingRect.Left),
            Top = l.Words.Min(w => w.BoundingRect.Top), Height = l.Words.Max(w => w.BoundingRect.Height)
        }).OrderBy(l => l.Top).ToArray();
        for (int start = 0; start < lines.Length;) {
            int end = start + 1;
            while (end < lines.Length && lines[end].Top - lines[start].Top < lines[start].Height / 2) end++;
            foreach (var line in lines.Skip(start).Take(end - start).OrderBy(l => l.Left)) {
                var text = new StringBuilder();
                double right = 0;
                foreach (var word in line.Words) {
                    var box = word.BoundingRect;
                    if (text.Length > 0 && box.Left - right > line.Height * 0.28 &&
                        Char.IsLetterOrDigit(text[text.Length-1]) && Char.IsLetterOrDigit(word.Text, 0))
                        text.Append(' ');
                    text.Append(ContactMatch.OcrGlyph(word.Text, box.Width, box.Height, line.Height));
                    right = box.Right;
                }
                yield return text.ToString();
            }
            start = end;
        }
    }

    // 只读调用方提供的 PNG。单独走内存流，不经过窗口、剪贴板、文件路径或下载目录。
    static int RecognizeScreenshot() {
        const int limit = 8 * 1024 * 1024;
        byte[] bytes;
        using (var reader = new BinaryReader(Console.OpenStandardInput())) bytes = reader.ReadBytes(limit + 1);
        if (bytes.Length == 0 || bytes.Length > limit) throw new Exception("请提供不超过 8 MB 的 PNG 截图。");
        var readerEngine = OcrEngine.TryCreateFromLanguage(new Language("zh-CN"));
        if (readerEngine == null) throw new Exception("请先安装 Windows 简体中文 OCR 语言包。");
        try {
            using (var stream = new InMemoryRandomAccessStream()) {
                using (var writer = new DataWriter(stream)) {
                    writer.WriteBytes(bytes);
                    WaitFor(writer.StoreAsync());
                    writer.DetachStream();
                }
                stream.Seek(0);
                var decoder = WaitFor(BitmapDecoder.CreateAsync(BitmapDecoder.PngDecoderId, stream));
                uint width = decoder.PixelWidth, height = decoder.PixelHeight;
                uint longest = Math.Max(width, height);
                if (width == 0 || height == 0 || longest > OcrEngine.MaxImageDimension ||
                    (long)width * height > 16000000) throw new InvalidDataException();
                // 小字号名片适当放大，大图保持原尺寸，避免超出系统 OCR 上限。
                uint factor = longest <= Math.Min(1600U, OcrEngine.MaxImageDimension / 2) ? 2U : 1U;
                var transform = new BitmapTransform {ScaledWidth = width * factor, ScaledHeight = height * factor};
                using (var bitmap = WaitFor(decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Ignore,
                    transform, ExifOrientationMode.IgnoreExifOrientation, ColorManagementMode.DoNotColorManage))) {
                    var result = WaitFor(readerEngine.RecognizeAsync(bitmap));
                    foreach (var line in ScreenshotLines(result))
                        Console.WriteLine("OCR " + line.Replace('\r', ' ').Replace('\n', ' '));
                }
            }
        } catch {
            throw new Exception("无法读取 PNG 截图，请裁剪清晰的资料区域后重试。");
        }
        Console.WriteLine("OCR_DONE");
        return 0;
    }
}
