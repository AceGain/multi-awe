# B 重启与 Codex 验证

2026 年 11 月 13 日，用户授权只重启 B，A 保持原样。

## 结果

- B 通过 MultiGPT 的 Rust 引擎重新启动，主进程从 12540 变为 39276。
- 沿用原实例 ID `f9f8779e-7ce0-4efa-8583-fe98603e2294` 和 `C:\Users\AceGa\AppData\Local\ChatGPT-Profiles\Account-B` 下的 desktop-data、codex-home。
- 重启前后使用官方 Codex app-server 的 `account/read`（refreshToken 为 false）读取登录状态。两次均为 ChatGPT 账号登录，使用本次随机盐生成的账号指纹一致。没有调用登录、登出接口，也没有保存邮箱或令牌。
- 使用与 B 实际 Codex 进程相同的资料路径及代理环境，另启官方随应用捆绑的 Codex 后端完成一次真实模型请求。模型为账号默认的 `gpt-6.1-sol`，turn 状态为 completed，回复为 `MULTIGPT_B_CODEX_OK`。
- 测试使用 ephemeral 会话、只读沙箱和单独的空工作目录，未让模型执行工具或修改项目文件。测试后关闭仅为验证启动的后端，B 本身继续运行。
- B 的 Rust 外观助手已接管，监控未报告外观错误。
- A 的主进程 47612 和 Codex 44548、49096 的 PID、创建时间保持一致，没有执行 A 的启动、定位、停止或重启命令。
- 管理器正式配置和 B 的 Codex config.toml 字节保持不变。

## 过程记录及边界

旧 B 在后台，没有可正常关闭的窗口，正常停止请求返回提示。随后只对已确认归属 B 的进程执行结束；结束过程中接口报告了一次“拒绝访问”，后续重新采样确认旧 B 的主进程及后台进程均已退出，才提交新的启动请求。这次历史调用保留为有错误记录；后续已修复并发退出时的状态确认，并补充真实权限和并发结束回归，见 [结束进程修复](process-termination-fix.md)。

本次验证通过官方 app-server 协议完成账号与推理检查，未通过桌面界面点击发送消息。结果证明 B 原资料里的账号登录得到复用、同一环境下 Codex 的真实模型请求可完成；页面逐项交互不属于本记录的通过范围。

协议参考：[OpenAI 官方 App Server 文档](https://learn.chatgpt.com/docs/app-server)。本次使用捆绑 CLI 生成的 JSON Schema 核对协议字段，版本为 `0.167.0-alpha.4.1`。

本机证据位于被 Git 忽略的 `.local-tests/b-validation-20261113201511/`，包含重启前后进程、允许检查的资料及代理环境、账号指纹、推理结果和最终 passed.json。不包含原始登录令牌。
