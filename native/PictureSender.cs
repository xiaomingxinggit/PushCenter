using System;
using System.Drawing;
using System.Linq;
using System.Threading;
using System.Windows.Automation;

static partial class ReadRoster {
    const string ChatInput = "qt_chat_navigable_content_widget.stackedWidget.mesasgePage.widget.splitter.widgetRichEditWnd.drich_edit.verticalContentWidget.widget_input_wnd.";
    const string EditorId = ChatInput + "textEditWidget.textEdit";
    const string SendId = ChatInput + "bottomBarWidget.combo_send_button_widget.containerWidget.leftContainerWidget.sendButton";

    static AutomationElement ChatControl(string id) {
        Check(main);
        var root = AutomationElement.FromHandle(main);
        var items = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, id));
        var visible = items.Cast<AutomationElement>().Where(x => !x.Current.IsOffscreen && x.Current.ProcessId == mainPid).ToArray();
        if (visible.Length != 1) throw new Exception("无法唯一识别钉钉单聊输入区，已停止。");
        return visible[0];
    }

    static bool ComposerReady(bool picture, out AutomationElement button) {
        var editor = ChatControl(EditorId);
        button = ChatControl(SendId);
        object pattern;
        if (!editor.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
            throw new Exception("无法核实钉钉输入框内容，已停止。");
        if (!editor.Current.IsEnabled || button.Current.Name != "发送(S)" || button.Current.ControlType != ControlType.Button)
            throw new Exception("无法核实单聊发送按钮，已停止。");
        return ContactMatch.Composer(((ValuePattern)pattern).Current.Value, button.Current.IsEnabled, picture);
    }

    static void RequireChat(string nickname, string realName, string role) {
        if (!ChatMatches(nickname,realName,role)) throw new Exception("当前单聊身份与收件人不符，已停止。");
    }

    static Point ControlPoint(AutomationElement control) {
        var rect = control.Current.BoundingRectangle;
        if (rect.IsEmpty || rect.Width < 4 || rect.Height < 4) throw new Exception("钉钉输入区不可见，已停止。");
        var point = new System.Windows.Point((int)(rect.Left + rect.Width / 2), (int)(rect.Top + rect.Height / 2));
        var hit = AutomationElement.FromPoint(point);
        if (hit == null || !Automation.Compare(hit, control)) throw new Exception("钉钉输入区被遮挡，已停止。");
        return new Point((int)point.X, (int)point.Y);
    }

    static void FocusEmptyEditor(string nickname, string realName, string role) {
        AutomationElement button;
        if (!ComposerReady(false, out button)) throw new Exception("钉钉输入框有草稿或状态异常，已保留原内容。");
        RequireChat(nickname,realName,role);
        var editor = ChatControl(EditorId);
        if (!editor.Current.HasKeyboardFocus) Click(main, ControlPoint(editor));
        Thread.Sleep(180);
    }

    static void SubmitPicture(string nickname, string realName, string role, uint clipboard) {
        AutomationElement button;
        RequireChat(nickname,realName,role);
        if (!ComposerReady(false, out button) || !ChatControl(EditorId).Current.HasKeyboardFocus)
            throw new Exception("未能确认空白单聊输入框的焦点，未粘贴图片。");
        if (clipboard == 0 || GetClipboardSequenceNumber() != clipboard) throw new Exception("剪贴板已变化，未粘贴图片。");
        Key(main, 0x11, 0x56);
        for (int i = 0; i < 10; i++) {
            Thread.Sleep(180);
            if (ComposerReady(true, out button)) break;
        }
        if (!StableChat(nickname,realName,role)) throw new Exception("粘贴后单聊身份发生变化，未点击发送。");
        if (!ComposerReady(true, out button)) throw new Exception(button.Current.IsEnabled ?
            "粘贴后未检测到唯一图片，未点击发送。" : "钉钉未启用发送按钮，请检查输入框。");
        if (!ChatControl(EditorId).Current.HasKeyboardFocus) throw new Exception("粘贴后输入框焦点发生变化，未点击发送。");
        if (GetClipboardSequenceNumber() != clipboard) throw new Exception("粘贴后剪贴板版本发生变化，未点击发送。");

        // 钉钉的 Qt 发送按钮可能响应 InvokePattern 却没有发出消息。
        // 核对屏幕命中控件后只点击一次，提交后无论任何异常都不再重试。
        RequireChat(nickname,realName,role);
        var target = ControlPoint(button);
        Check(main);
        Console.WriteLine("SUBMITTING");
        Click(main, target);
        for (int i = 0; i < 14; i++) {
            Thread.Sleep(220);
            RequireChat(nickname,realName,role);
            if (!ComposerReady(false, out button)) continue;
            Console.WriteLine("PICTURE_SUBMITTED");
            return;
        }
        throw new Exception("发送结果待核实，请检查钉钉。");
    }
}
