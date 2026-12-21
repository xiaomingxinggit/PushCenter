using System;
using System.Drawing;
using System.Windows.Automation;

static partial class ReadRoster {
    const string ChatInput = "qt_chat_navigable_content_widget.stackedWidget.mesasgePage.widget.splitter.widgetRichEditWnd.drich_edit.verticalContentWidget.widget_input_wnd.";
    const string EditorId = ChatInput + "textEditWidget.textEdit";
    const string SendId = ChatInput + "bottomBarWidget.combo_send_button_widget.containerWidget.leftContainerWidget.sendButton";

    static Point ControlPoint(AutomationElement control) {
        var rect = control.Current.BoundingRectangle;
        if (rect.IsEmpty || rect.Width < 4 || rect.Height < 4) throw new Exception("钉钉输入区不可见，已停止。");
        var point = new System.Windows.Point((int)(rect.Left + rect.Width / 2), (int)(rect.Top + rect.Height / 2));
        var hit = AutomationElement.FromPoint(point);
        if (hit == null || !Automation.Compare(hit, control)) throw new Exception("钉钉输入区被遮挡，已停止。");
        return new Point((int)point.X, (int)point.Y);
    }

    static void FocusEmptyEditor(ChatControls chat) {
        if (!chat.ComposerReady(false)) throw new Exception("钉钉输入框有草稿或状态异常，已保留原内容。");
        if (!chat.Editor.Current.HasKeyboardFocus) Click(main, ControlPoint(chat.Editor));
        if (!WaitForState(() => chat.ComposerReady(false) && chat.Editor.Current.HasKeyboardFocus, 1200, 80))
            throw new Exception("未能确认空白输入框的焦点，未复制图片。");
    }

    static Point CheckPictureAction(ChatControls chat, uint clipboard, bool picture) {
        // 等待宿主许可期间可能发生会话切换。重新定位，并在命中测试后再读一次当前状态。
        chat.Invalidate();
        if (!chat.ComposerReady(picture) || !chat.Editor.Current.HasKeyboardFocus)
            throw new Exception(picture ? "图片草稿或焦点发生变化，未点击发送。" : "未能确认空白输入框的焦点，未粘贴图片。");
        var editor = chat.Editor;
        var button = chat.Button;
        var target = ControlPoint(editor);
        if (picture) target = ControlPoint(button);
        if (!chat.ComposerReady(picture) || chat.Editor != editor || chat.Button != button || !editor.Current.HasKeyboardFocus)
            throw new Exception("钉钉输入区发生变化，已停止。");
        Check(main);
        if (clipboard == 0 || GetClipboardSequenceNumber() != clipboard)
            throw new Exception(picture ? "粘贴后剪贴板版本发生变化，未点击发送。" : "剪贴板已变化，未粘贴图片。");
        return target;
    }

    static void SubmitPicture(ChatControls chat, uint clipboard) {
        BatchGate("paste");
        CheckPictureAction(chat, clipboard, false);
        Key(main, 0x11, 0x56);
        if (!WaitForState(() => chat.ComposerReady(true), 2200, 90))
            throw new Exception("粘贴后未检测到唯一图片或发送按钮未启用，未点击发送。");
        if (!chat.Stable(1200, afterPaste: true)) throw new Exception("粘贴后会话身份发生变化，未点击发送。");

        // 钉钉的 Qt 发送按钮可能响应 InvokePattern 却没有发出消息。
        // 核对屏幕命中控件后只点击一次，提交后无论任何异常都不再重试。
        BatchGate("submit");
        var target = CheckPictureAction(chat, clipboard, true);
        var button = chat.Button;
        Click(main, target, () => {
            // 悬停可能打开同一进程的浮层。移动指针后再确认命中、草稿和会话。
            if (ControlPoint(button) != target || !chat.ComposerReady(true) || chat.Button != button ||
                !chat.Editor.Current.HasKeyboardFocus || GetClipboardSequenceNumber() != clipboard)
                throw new Exception("发送按钮或会话已变化，未点击发送。");
            Console.WriteLine("SUBMITTING");
        });
        if (!WaitForState(() => chat.ComposerReady(false), 3200, 100))
            throw new Exception("发送结果待核实，请检查钉钉。");
        // 切换会话后旧输入框有时仍可读取，不能仅凭旧引用的清空确认本次提交。
        chat.Invalidate();
        if (!chat.ComposerReady(false)) throw new Exception("发送结果待核实，请检查钉钉。");
        Console.WriteLine("PICTURE_SUBMITTED");
    }
}
