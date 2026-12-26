use crate::models::{Locale, MaintenanceStatus};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Outcome {
    Skipped,
    ScheduleChanged,
    Closed,
    Stopped,
    TrayClosed,
    Exited(Option<u32>),
    Changed,
    Unverified,
    TakenOver,
    LostMonitor,
}

impl Outcome {
    pub(super) fn describe(self, locale: Locale) -> (MaintenanceStatus, String) {
        use MaintenanceStatus::{Completed, Interrupted, TakenOver};
        let (status, reason) = match self {
            Self::ScheduleChanged => (
                Completed,
                locale.text(
                    "启动前自动维护已关闭或重新安排，本轮未启动实例。",
                    "啟動前自動維護已關閉或重新安排，本輪未啟動實例。",
                    "The schedule was disabled or replaced before launch. The instance was not started.",
                ),
            ),
            Self::Skipped => (
                Completed,
                locale.text(
                    "实例已在运行，本轮已跳过。",
                    "實例已在執行，已略過本輪。",
                    "Skipped because the instance was already running.",
                ),
            ),
            Self::Closed => (
                Completed,
                locale.text(
                    "静置 5 分钟，实例进程已退出。",
                    "靜置 5 分鐘，實例處理程序已結束。",
                    "The instance stopped after 5 minutes without interaction.",
                ),
            ),
            Self::TrayClosed => (
                Completed,
                locale.text(
                    "窗口提前关闭，已停止托盘中的实例进程。",
                    "視窗提前關閉，已停止系統匣中的實例處理程序。",
                    "The window closed early. Its tray process was stopped.",
                ),
            ),
            Self::Stopped => (
                Completed,
                locale.text(
                    "用户提前停止了实例。",
                    "使用者提前停止了實例。",
                    "You stopped the instance early.",
                ),
            ),
            Self::Exited(Some(0)) => (
                Completed,
                locale.text(
                    "客户端提前正常退出。",
                    "用戶端提前正常結束。",
                    "The client exited normally before the timer elapsed.",
                ),
            ),
            Self::Exited(Some(code)) => {
                let reason = locale.text(
                    "客户端异常退出，退出码",
                    "用戶端異常結束，結束代碼",
                    "The client exited unexpectedly with code",
                );
                return (Interrupted, format!("{reason} 0x{code:08X}"));
            }
            Self::Exited(None) => (
                Interrupted,
                locale.text(
                    "客户端提前退出，无法确认退出原因。",
                    "用戶端提前結束，無法確認原因。",
                    "The client exited early. The exit code was unavailable.",
                ),
            ),
            Self::Unverified => (
                Interrupted,
                locale.text(
                    "无法确认主进程由本轮维护启动，已取消自动关闭。",
                    "無法確認主處理程序由本輪維護啟動，已取消自動關閉。",
                    "Could not verify that this run started the main process. Automatic shutdown was canceled.",
                ),
            ),
            Self::Changed => (
                Interrupted,
                locale.text(
                    "实例或主进程已变化，已取消自动关闭。",
                    "實例或主處理程序已變更，已取消自動關閉。",
                    "The instance or process changed. Automatic shutdown was canceled.",
                ),
            ),
            Self::TakenOver => (
                TakenOver,
                locale.text(
                    "检测到用户操作，本轮不再自动关闭。",
                    "偵測到使用者操作，本輪不再自動關閉。",
                    "Interaction detected. The instance will stay open.",
                ),
            ),
            Self::LostMonitor => (
                Interrupted,
                locale.text(
                    "无法判断实例是否正在使用，已取消自动关闭。",
                    "無法判斷實例是否正在使用，已取消自動關閉。",
                    "Could not check for interaction. Automatic shutdown was canceled.",
                ),
            ),
        };
        (status, reason.into())
    }
}
