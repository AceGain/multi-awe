# 结束进程时“拒绝访问”的修复

2026 年 11 月 13 日。对应此前结束旧 B 后，进程实际已退出、接口仍报告“拒绝访问”的问题。

## 原因及修改

Windows 的 TerminateProcess 是异步操作；对已退出但仍有句柄的进程再次调用该接口，也会返回 ERROR_ACCESS_DENIED。原实现请求结束后只立即检查一次状态，且忽略随后等待的结果，无法正确区分并发退出、真实权限不足和退出超时。参见 [Microsoft TerminateProcess 文档](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-terminateprocess) 和 [等待进程句柄文档](https://learn.microsoft.com/en-us/windows/win32/api/synchapi/nf-synchapi-waitforsingleobject)。

新的实现位于 `packages/engine/src/platform/windows/process.rs`：

1. 先获取仅需查询及等待权限的句柄，核验 PID 和创建时间，并持有原进程句柄直到结束检查完成。
2. 已确认退出时直接成功返回；仍在运行时获取结束权限，并再次核验目标身份。
3. 无论获取结束权限或 TerminateProcess 是否成功，都使用原句柄最多等待 2 秒。只有原句柄确认进程已退出才返回成功。
4. 等待后仍存活时，保留真实的权限错误；请求已接受但退出尚未完成时报告“仍在退出中”；等待 API 失败单独报错。立即保存 Windows 错误，避免后续 API 覆盖错误信息。

仍然只结束快照中已确认归属目标实例的进程，不提权、不按进程名批量结束、不修改资料或凭据。

## 验证

- 新增真实 Windows 权限回归测试：仅给一次性模拟进程设置拒绝结束权限的 DACL。确认进程仍存活时，API 保留“拒绝访问”错误。
- 同一模拟进程稍后自行退出，确认 API 等待到退出并成功返回；重复调用也成功。
- 16 轮、每轮两个调用者同时结束同一模拟进程，全部通过。
- 原有 PID 复用保护、实例归属、旁路进程不受影响测试通过。
- 14 项默认 Rust 测试通过，Clippy 零警告检查通过。
- 显式运行全新资料的真实 ChatGPT 综合测试通过，覆盖其结束与重开；检查原有 ChatGPT 主进程保持存活，正式管理配置保持原样。证据位于 `.local-tests/rust-live-dcfb9eac-e220-47ee-a1f6-4862d83e07a5/passed.json`。

权限测试只修改一次性模拟进程的访问控制，不修改 A/B 或系统权限。真实应用测试使用单独的新资料，未操作实际 A/B 的停止接口，未读取其令牌或调用登录、登出。

Windows 桌面程序重新构建后，只重开 MultiGPT 管理器与外观助手以加载更新；A/B 应用本身保持原进程。最终进程身份和配置比较证据保存在被 Git 忽略的 `.local-tests/termination-fix-*` 目录。
