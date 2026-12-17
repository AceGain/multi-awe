# MultiAWE 隐私政策

MultiAWE 在 Windows 上管理用户选择的 ChatGPT、Antigravity 和 Claude Desktop 实例。三个客户端由各自供应商提供，分别按其隐私条款处理账号和服务数据。

## 本机保存的数据

- MultiAWE 在设备上保存实例配置、资料目录、操作日志、助手对话和草稿。独立实例也会在用户选定的本机目录保存原客户端的资料。用户可以通过应用打开相应资料和日志目录。
- 保存的模型供应商及 Tavily API 密钥使用当前 Windows 用户的凭据管理器。助手附件会保存在本机；发出消息后，选中的附件可能随请求传给已配置的供应商。
- 凭证和实例资料的导出由用户在界面发起。导出的迁移包可能包含可用于恢复登录的会话凭证和实例资料，以本机随机生成或用户自定义的迁移密码加密，写入用户选择的位置。MultiAWE 的迁移操作不上传该文件。点击「复制密码」会将自动生成的密码写入系统剪贴板，历史记录和跨设备同步遵循系统设置。其他本机程序仍可能读取剪贴板。请分别保管迁移包和密码，且仅迁移自己有权管理的账号和资料。导入后会话有效期及重新验证由原服务决定。见[实例迁移说明](login-migration.md)。

## 联网与数据接收方

| 功能 | 何时联网、发送什么 |
|---|---|
| 版本检查 | 应用在启动后及持续运行期间定期请求 GitHub Releases 上的更新清单，也可手动检查。用户选择更新后，应用从发布页下载安装包。GitHub 会收到连接所需的网络信息，例如 IP 地址。 |
| 助手与模型 | 用户发送消息、获取模型列表或测试连接时，会请求所选供应商的配置地址。模型请求可包含对话、所选附件，以及为完成任务读取的文件内容、工具结果或命令输出。不要把不愿交给所选供应商的资料提交给助手。 |
| 助手网页功能 | 配置 Tavily 后，执行网页搜索会将搜索词交给 Tavily。读取网页时会请求工具访问的站点。 |
| 实例登录维护 | 默认关闭。用户为实例开启后，应用会使用该实例的资料与代理配置，通过原客户端或其账号接口尝试维护会话。可以在「设置 → 登录维护」关闭。 |
| Windows 运行组件 | Windows 缺少 WebView2 时，安装器可能访问 Microsoft 下载组件。使用各官方客户端、配置的代理或模型服务时，相应提供方会处理各自收到的请求。 |

相关服务按各自的政策处理数据，包括 [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)、[OpenAI](https://openai.com/policies/privacy-policy/)、[Google](https://policies.google.com/privacy)、[Anthropic](https://www.anthropic.com/legal/privacy)、[Tavily](https://www.tavily.com/privacy) 和 [Microsoft](https://privacy.microsoft.com/privacystatement)。配置其他模型供应商或代理时，请查阅该提供方的政策。

## 本机权限与数据管理

助手可读写文件、执行命令和管理实例。新对话默认请求审批，用户还可以选择自动审批或完全访问。请按任务选择权限，并在批准前核对目标及参数。管理实例、安装或升级时，MultiAWE 可能更新本机快捷方式和任务栏固定项。

可以在助手页面开启新对话、在应用设置管理供应商和密钥、在 Windows「已安装的应用」中卸载 MultiAWE。对独立实例目录、另存的附件与迁移包以及原客户端资料，请按需要单独保留或删除。

隐私问题可通过 [GitHub Issues](https://github.com/AceGain/multi-awe/issues) 提交。公开问题中请勿附上账号凭证、私人对话、迁移包或未脱敏日志。
