# MultiAWE 隐私政策

MultiAWE 在 Windows 上管理用户选择的 ChatGPT、Antigravity 和 Claude Desktop 实例。三个客户端由各自供应商提供，分别按其隐私条款处理账号和服务数据。

## 本机保存的数据

- MultiAWE 在设备上保存实例配置、资料目录和操作日志。使用 CLI 时，操作日志可包含请求 ID、实例 ID、操作类型和结果。独立实例在选定的本机目录保存原客户端资料。
- 升级不会主动删除旧助手的历史对话、附件及凭据管理器中的密钥，也不会将这些数据交给外部 AI。见[旧版数据说明](cli.md#从内置助手版本升级)。
- 凭证和实例资料的导出由用户在界面发起。导出的迁移包可能包含可用于恢复登录的会话凭证和实例资料，以本机随机生成或用户自定义的迁移密码加密，写入用户选择的位置。MultiAWE 的迁移操作不上传该文件。点击「复制密码」会将自动生成的密码写入系统剪贴板，历史记录和跨设备同步遵循系统设置。其他本机程序仍可能读取剪贴板。请分别保管迁移包和密码，且仅迁移自己有权管理的账号和资料。导入后会话有效期及重新验证由原服务决定。见[实例迁移说明](login-migration.md)。

## 联网与数据接收方

| 功能 | 何时联网、发送什么 |
|---|---|
| 版本检查 | 应用在启动后及持续运行期间定期请求 GitHub Releases 上的更新清单，也可手动检查。用户选择更新后，应用从发布页下载安装包。GitHub 会收到连接所需的网络信息，例如 IP 地址。 |
| 外部 AI 与 CLI | CLI 通过本机命名管道访问管理器。本程序不向模型服务发送聊天请求。用户另行选择的 AI 工具可能将命令、实例名称、资源统计或获准读取的会话标题交给其供应商。 |
| 实例登录维护 | 默认关闭。用户为实例开启后，应用会使用该实例的资料与代理配置，通过原客户端或其账号接口尝试维护会话。可以在「设置 → 登录维护」关闭。 |
| Windows 运行组件 | Windows 缺少 WebView2 时，安装器可能访问 Microsoft 下载组件。使用各官方客户端、配置的代理或外部 AI 服务时，相应提供方会处理各自收到的请求。 |

相关服务按各自的政策处理数据，包括 [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)、[OpenAI](https://openai.com/policies/privacy-policy/)、[Google](https://policies.google.com/privacy)、[Anthropic](https://www.anthropic.com/legal/privacy) 和 [Microsoft](https://privacy.microsoft.com/privacystatement)。配置其他模型供应商或代理时，请查阅该提供方的政策。

## 本机权限与数据管理

CLI 仅接受公开操作。停止、重启、移除实例及修改配置等操作需要本机确认。请核对目标和影响。授予其他工具本机 Shell 权限也可能允许它们直接读写文件。管理实例、安装或升级时，MultiAWE 可能更新本机快捷方式和任务栏固定项。

可在 Windows「已安装的应用」中卸载 MultiAWE。请按需另行保管或清理实例资料、迁移包、旧助手数据及复制给外部客户端的 Skill。

隐私问题可通过 [GitHub Issues](https://github.com/AceGain/multi-awe/issues) 提交。公开问题中请勿附上账号凭证、私人对话、迁移包或未脱敏日志。
