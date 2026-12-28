# 使用 CLI 与外部 AI 管理 MultiAWE

桌面管理器可以单独使用。要自动化实例管理，请使用安装包内的 `cli/mawe.exe`。首次运行时会按需启动 MultiAWE，管理器在托盘后台继续运行。登录维护和更新检查沿用原有设置。

## 找到命令

打开「设置 → AI集成」，在「CLI」区域复制 CLI 路径。PowerShell 可直接按绝对路径调用。以下示例适用于全新安装的默认位置，升级用户应使用实际位置。

```powershell
$mawe = "$env:LOCALAPPDATA\Programs\MultiAWE\cli\mawe.exe"
& $mawe version --json
& $mawe capabilities --json
& $mawe instance list --json
& $mawe skill path
```

如需在当前 PowerShell 会话使用短命令，执行 `$env:Path += ";" + (Split-Path $mawe)`。安装器默认保持用户 PATH 不变。明确希望注册短命令时，可以给安装包传入 `/ADDPATH`，重开终端后用 `Get-Command mawe -All` 检查。只追加当前用户的专用 CLI 目录，遇到同名命令时保留原设置。卸载仅撤销安装器登记的条目。

## 接入外部 AI

1. 在本机安装 MultiAWE。选择一个允许执行本地命令的 AI 客户端。远程聊天页面无法直接调用本机程序。
2. 打开「设置 → AI集成」，在「Skill」区域复制目录路径，或执行 `mawe skill path`。将该文件夹作为 Skill 添加到所选客户端。如果客户端只支持目录安装，可复制整个 `multiawe` 文件夹及其 `references`。安装器不会向每个账号注入指令。
3. 如使用独立 Codex 实例，仅将副本放入目标实例自己的 `codex-home/skills/multiawe`。若同名目录已存在，先核对内容。复制的版本需要手动同步，更新后应重新载入技能。未注册 PATH 时，请在客户端提供经过核验的 CLI 绝对路径。
4. 先尝试「用 MultiAWE 列出 ChatGPT 实例和运行状态」，再尝试「定位我的工作实例」。对于存在多个候选的情况，先选定目标 ID。
5. 不支持 Skill 的工具仍可执行 `mawe --help` 和 `mawe schema --json`。命令清单见 [Skill 参考](../skills/multiawe/references/commands.md)。

## 预览和执行

以下示例只在列表中存在一个匹配实例时继续。无交互模式不会自行批准需要确认的操作。

```powershell
$items = @((& $mawe instance list --app chatgpt --json | ConvertFrom-Json).data.instances)
$work = @($items | Where-Object name -eq 'Work')
if ($work.Count -ne 1) { throw '请核对实例 ID' }
$id = $work[0].id
& $mawe instance get $id --json
& $mawe instance restart $id --dry-run --json
& $mawe instance restart $id --interactive --wait --timeout 90 --json
```

- `--no-start` 仅连接已运行的管理器。预览也要求管理器已启动。预览验证参数和目标，实际执行时仍会检查当前运行状态、文件与系统权限。
- `--json` 输出一个 UTF-8 JSON 文档。检查 `ok`、`requestId` 和 `error.code`。超时后查询实例和 `mawe logs --request-id <UUID> --json`。日志有保留上限，未找到记录不能证明操作没有执行。
- `--wait` 适用于启动、停止、重启和强制停止。运行中并不表示已成功登录。停止或重启 AI 所在实例可能中断当前对话。
- `maintenance run ID` 手动执行一次，提交后即返回。关闭自动维护时仍可执行，也不会由此开启自动维护。用 `maintenance status` 查询进度，`lastAttemptAt` 表示最近一次尝试的时间，`lastTrigger` 为 `automatic`（自动计划）、`manual`（界面或 CLI 手动执行）或 `null`（尚未执行或旧记录缺少来源）。
- `maintenance status` 返回登录维护总开关 `enabled` 和自动备份偏好 `autoBackup`。总开关关闭时，`enabledIds` 保留已选择的实例，不触发自动任务。执行 `maintenance configure` 前须先在「设置 → 登录维护」开启总开关。
- ChatGPT、Antigravity 和 Claude 均由官方桌面客户端自行维护登录。已运行的实例会跳过。自动备份开启时，自动计划启动实例前会在本机加密备份登录凭证并校验，失败时不启动。手动执行不备份。无人使用时静置 5 分钟后停止实例及其后台进程。`completed` 包括正常结束、提前正常退出和跳过。`takenOver` 表示用户接管，本轮不会再自动关闭。`interrupted` 表示维护中断。可在「设置 → 登录维护」查看具体原因和备份。
- 移除源实例会隐藏该实例并关闭登录维护。移除停止的独立实例会解除登记，资料目录保留。强制结束需单独确认。
- 迁移操作只负责打开本机表单。返回 `formOpened` 时仍需在 MultiAWE 中选择范围、文件并输入密码。不要将密码写入命令、脚本或对话。
- 客户端可以接触命令输出。不要将敏感信息写入实例名称。命名管道限制在当前 Windows 用户和登录会话，无法限制其他已获得本机 Shell 权限的程序在 CLI 之外执行的操作。

## 从内置助手版本升级

升级保留原实例、资料路径、凭证、代理、快捷方式和 Codex 会话。内置聊天、模型配置及旧聊天 API 已下线。将所需的旧聊天记录在升级前另行留存，外部 AI 不会自动继承记录、API Key 或审批。

升级完成后，安装程序会清理安装目录下 `assistant-runtime` 中遗留的空目录，跳过目录链接，保留未列入安装清单的文件。

旧助手数据位于 `%APPDATA%\com.acegain.multigpt\assistant`。升级不会主动删除或导出其中的历史会话和配置。希望清理时先关闭应用，仅核对和处理该助手目录及 Windows 凭据管理器中以 `MultiAWE/assistant/provider/` 开头的旧模型条目。请勿删除整个应用数据目录、WebView 数据、实例资料或 `codex-home`。
