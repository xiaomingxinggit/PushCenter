// 活动提示独立于采集结果。页面关闭、任务取消或界面通知失败都不应改变采集流程。
function activityFor(session, signal) {
    if (!session.activity) return;
    return (page, message, progress) => {
        if (signal.aborted || page.isClosed?.()) return;
        try { session.activity(page, { message, ...progress }); } catch {}
    };
}

module.exports = { activityFor };
