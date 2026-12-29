# MultiAWE Windows 正式发布流程

官方 Windows x64 安装包通过 [AceGain/multi-awe 的 GitHub Releases](https://github.com/AceGain/multi-awe/releases) 分发。每次发版在 `main` 提交版本改动，推送指向该提交的版本标签，再由 AceGain 审批 **Publish Windows release**。GitHub Actions 负责构建、签名、验签及发布。开发机可以无签名凭据地完成日常构建和发版触发。

Windows 使用一个 NSIS EXE 安装和更新。当前工作流跳过 Windows Authenticode，安装时 Windows 可能显示“未知发布者”。应用内更新仍要求 Tauri 对安装包和版本进行签名，并使用已安装客户端信任的公钥验签。发布说明会标明 Windows 签名状态，并链接到[签名政策](code-signing-policy.md)和[隐私政策](privacy-policy.md)。 [发布工作流](../.github/workflows/release-windows.yml)

## 一次性配置

在仓库 **Settings → Environments → release** 核对以下配置。仓库写权限由 AceGain 保管。贡献者可以通过 Issue 或 PR 提出发布请求。 [GitHub 发布环境](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)

| 配置项 | 值 |
|---|---|
| Required reviewers | 只添加仓库所有者 `AceGain`。取消勾选 **Prevent self-review**，让 AceGain 能审批自己发起的任务。 |
| Deployment branches and tags | 选择 **Selected branches and tags**，添加类型为 **Tag** 的 `v*` 规则。工作流另外检查标签是否严格匹配 `v<主版本>.<次版本>.<修订版本>`。 |
| Environment Secret `TAURI_SIGNING_PRIVATE_KEY` | 与已安装客户端信任的公钥对应的现有 Tauri 私钥文件内容。 |
| Environment Secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 这把私钥的原始密码。 |

发布任务必须引用 `release` 环境。任务开始后会核对唯一审批人的身份及本次运行的审批记录，再访问签名凭据。更新地址和验签公钥来自版本标签中的 [tauri.conf.json](../apps/desktop/src-tauri/tauri.conf.json)。当前无需配置 PFX、额外的公钥变量或本机签名文件。

### 密钥备份与换机恢复

在独立、可换机访问的加密保险库里保存现有 Tauri 私钥和**原始密码**，并验证能解密取回两项内容。使用加密归档时，另行保管解锁归档的口令。GitHub Secrets 的原值无法从设置页或 API 取回。本机 `password.dpapi` 也绑定原 Windows 用户和机器，换机恢复要靠可移植备份。 [GitHub Secrets API](https://docs.github.com/en/rest/actions/secrets#get-a-repository-secret)

更换开发设备后，登录 AceGain 即可触发发版。若需要重建 GitHub 发布环境，从备份恢复同一把私钥和原始密码，将两项 Secret 重新录入 `release`，并确认恢复的私钥对应 `tauri.conf.json` 中的公钥。签名密钥和密码保存在 Secret 或保险库中，避免写入源码、命令参数和日志。若私钥已遗失，旧客户端无法验证新密钥签发的更新，需要通知用户手动覆盖安装一次信任新公钥的版本。 [Tauri 更新签名](https://v2.tauri.app/plugin/updater/#signing-updates)

## 1. 准备发布提交

确定正式版本号，例如 `2.0.0`，并同步修改以下版本字段。

| 位置 | 修改内容 |
|---|---|
| `package.json` | 根包的 `version`，版本标签以此为准。 |
| `apps/client/package.json`、`apps/desktop/package.json`、`packages/shared/package.json` | 各工作区包的 `version`。 |
| `apps/desktop/src-tauri/tauri.conf.json` | 桌面产品的 `version`。 |
| `apps/desktop/src-tauri/Cargo.toml`、`Cargo.lock` | 同步更新 apps/cli 和 packages/cli-protocol 两个 Cargo 包以及桌面包 `multi-awe` 的版本。检查锁文件差异仅包含本次预期的变更。 |

旧版应用内更新依赖现有的公钥、[更新清单地址](https://github.com/AceGain/multi-awe/releases/latest/download/latest.json)和安装包命名规则。覆盖升级依赖产品名、应用标识及 NSIS 安装记录。如果发版涉及改名、搬迁仓库或改动安装器，在打标签前用已有版本验证这些兼容条件。

本地和 CI 均使用 mise 按 `mise.toml` 安装 Node.js、pnpm 和 Rust Tauri CLI。准备 Windows x64 和 Rust MSVC 构建工具。升级 pnpm 时同步更新 `package.json` 的 `packageManager`。

~~~powershell
mise install
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run test
pnpm run test:ui
pnpm run desktop:build --target x86_64-pc-windows-msvc --bundles nsis
cargo test --workspace --locked
powershell.exe -NoProfile -File tests/windows/cli.ps1 -Root apps/desktop/src-tauri/cli-resources
cargo test --locked --release --target x86_64-pc-windows-msvc -p multi-awe --test updater
~~~

构建生成 CLI、Skill 和许可文件。发布脚本验证 CLI 版本和命令结构，并在启用 Windows 签名时校验 CLI 签名。隔离安装后可运行 tests/windows/cli.ps1 -Root <安装目录> -WithManager 检查实际通信与审批。

在 Windows Sandbox 或测试机完成本地验收。先从官方 Release 安装上一版。运行候选安装包并选择「更新」，确认版本已变化、沿用原安装目录、测试资料仍可使用。再次运行同版本安装包，确认按钮仍显示「更新」。涉及安装器变更时也测试首次安装、含空格的自定义目录、WebView2 补装、旧 MSI 迁移及从 Windows「已安装的应用」卸载。应用内更新另按[隔离源验证](#用隔离源验证应用内升级)执行，正式下载地址在发布后再验。

全新安装默认使用当前用户的 `%LOCALAPPDATA%\Programs\MultiAWE`，已登记的 EXE 版本沿用原目录。旧 MSI 迁移由用户确认。安装器检查程序路径、文件身份、进程启动时间、用户、会话和命令行。管理器和实例托盘支持正常退出请求。旧管理器关闭窗口后仍在运行时，请从托盘退出。CLI、账号操作、实例启动或无法确认的进程仍在占用时，安装器保留这些进程并提示重试。

新版回滚记录保存替换前后的文件摘要。恢复前先核对路径、备份和当前文件。出现备份损坏、文件被外部改写或恢复位置冲突时，应保留安装目录及 `.multiawe-install`，排除冲突后重新运行安装包。旧版回滚记录没有摘要，仅能校验原记录包含的信息。恢复注册表时只处理安装器写入的字段。卸载器会核对登记目录，遇到未提交的事务时需要先运行安装包完成恢复。

安装器会核对主程序的产品信息。只有旧版 `assistant-runtime\server\node_modules` 中的文件全部列入旧清单，或整棵依赖树的相对路径和内容摘要匹配已知版本时，才在写好回滚日志后将目录整体移入同盘备份。遇到未知文件或链接时，保留未确认归属的内容。回滚时如果原位置出现新目录，安装器会保留双方内容和恢复记录，避免覆盖新文件。提交后只清理安装备份和 `assistant-runtime` 下的空目录。

每次安装会在 `%TEMP%\MultiAWE-setup-*.log` 记录本机耗时。普通行依次记录阶段名、本阶段毫秒数、从安装器初始化开始的累计毫秒数。`selection` 包含用户在安装页上的停留时间。`detail` 行给出脚本内部各步骤的毫秒数，已包含在外层耗时中。`cleanup-deferred` 表示提交成功但备份仍被占用，下次安装时重试清理。`recovery-failed` 表示恢复未完成，应保留 `.multiawe-install`，解决占用或目录冲突后重试。日志不包含用户路径、命令行或实例内容。

常规检查使用渲染后的 NSIS 模板、独立的临时目录和注册表身份执行静默安装。测试包括全新安装、升级、同版本重装、模拟注册表写入错误、提交前中断、备份损坏、文件锁、延迟清理、同名程序、托盘残留及目录链接。时间检查使用宽松的 30 秒上限，另检查正常安装只调用两次文件脚本，以及旧版依赖目录能否整体回滚。该测试跳过 WebView2 下载、应用启动和真实桌面快捷方式。

### MSI 迁移与真实进程测试

`Check Windows installer` 另在一次性 GitHub 托管 Windows 环境运行系统测试。WiX 生成随机产品编号的机器级测试 MSI，内含本次构建的管理器。测试先验证静默安装拒绝未确认的迁移，再由测试专用安装包模拟确认。测试启动真实后台管理器和实例托盘，等待两个退出事件就绪，要求安装器关闭它们且退出码均为零。全程使用独立测试资料，不启动 GPT 实例。

1. 在 MSI 已执行文件删除后注入失败。测试监听旧程序的删除事件，核对回滚后的文件摘要、旧版登记、新版文件及注册表撤销结果，并检查两个目录内的测试资料。
2. 允许卸载后重试，确认 MSI 已移除，新版可用。
3. 再次构造迁移，在 MSI 成功卸载与 NSIS 提交之间中断。恢复时若旧 MSI 已无登记，必须核对新安装位置和文件摘要。全部匹配时保留新版并记录 `migration-retained`，否则保留现场。随后启动新版管理器并执行覆盖安装。

WebView2 测试使用本机回环地址模拟下载失败、引导程序报错和成功三种结果。手动运行该检查工作流时还会用 NSIS 下载官方引导程序并核对 Microsoft 签名。只有托管环境缺少运行时时才尝试实际补装。若沙盒登记版本与磁盘文件不一致，测试可指定经签名验证的运行时目录，仅影响测试进程及其子进程。

本机复测时，在完成 NSIS 构建后用 PowerShell 7 运行 `./tests/windows/build-installer-system.ps1 -OutputDir "$env:TEMP/mawe-system-$([guid]::NewGuid())"`。把输出目录只读映射到全新 Windows 沙盒，在沙盒内使用 64 位 Windows PowerShell 运行其中的 `installer-system.ps1`。测试结束后销毁沙盒。系统测试会更改来宾机的 Windows Installer 状态，禁止在日常使用环境或自托管运行器执行。

拉取请求、推送到 main 和发布前都会检查 Windows 安装包。日常检查工作流不签名、不发布。在本地先运行 `pnpm run desktop:build --target x86_64-pc-windows-msvc --bundles nsis`，再执行以下命令。检查脚本通过 7-Zip 读取最终安装包，核对文件清单、字体许可和已移除的助手资源，并测试文件占用、进程退出、升级回滚及资料隔离。如果 `7z.exe` 不在 PATH，可通过 `-SevenZip` 提供完整路径。

~~~powershell
pwsh -NoProfile -File tests/windows/check-installer.ps1
~~~

## 2. 推送提交和版本标签

将已验收的改动提交到本地 `main`，并在 `main` 的仓库根目录执行以下操作。确认工作区干净、`main` 包含预期的发布提交，且 `origin` 指向 `AceGain/multi-awe`。需要发布的工作流文件必须同时出现在 GitHub 默认分支和目标标签的提交中。

在 PowerShell 里运行以下命令。如 GitHub CLI 尚未保存 AceGain，可先用 `gh auth login --hostname github.com --web` 添加该账号。这段命令只在当前进程的 `try` 段使用 AceGain 的凭据，不切换日常开发用的默认账号。

~~~powershell
$version = (Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json).version
if ($version -notmatch '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$') {
    throw "Expected a stable version, found $version."
}
$tag = "v$version"
$previousToken = $env:GH_TOKEN
try {
    $env:GH_TOKEN = gh auth token --hostname github.com --user AceGain
    if ($LASTEXITCODE -ne 0 -or (gh api user --jq '.login') -cne 'AceGain') {
        throw 'Sign in to GitHub CLI as AceGain before publishing.'
    }

    git tag -a $tag -m "MultiAWE $version" main
    if ($LASTEXITCODE -ne 0) { throw "Check the existing tag before retrying: $tag" }

    git -c credential.helper= -c 'credential.helper=!gh auth git-credential' push --atomic origin refs/heads/main:refs/heads/main "refs/tags/${tag}:refs/tags/${tag}"
    if ($LASTEXITCODE -ne 0) { throw 'The atomic push failed. Check the branch and tag.' }

    gh workflow run release-windows.yml --ref $tag --repo AceGain/multi-awe
    if ($LASTEXITCODE -ne 0) { throw 'Check Actions for an existing run before retrying.' }
} finally {
    $env:GH_TOKEN = $previousToken
    Remove-Variable previousToken
}
~~~

若标签已存在，先核对它指向的提交。如果原子推送失败，处理分支冲突或权限问题后，可在保留正确标签的情况下单独重试推送。推送成功而触发失败时，核对远端的 `main`、版本标签和现有 Actions 运行。若标签已正确推送且没有对应运行，在 AceGain 会话里只重试 `gh workflow run`。

## 3. 审批并观察发布

1. 用 AceGain 打开 CLI 返回的运行链接，确认任务为 **Publish Windows release**，标签和提交与刚推送的版本相符。
2. 任务显示 **Waiting** 时，选择 **Review deployments → release → Approve and deploy**。AceGain 自己触发的发版也要执行这一步。
3. 审批后，Windows 运行器签出版本标签，安装锁定的依赖并生成发布说明。工作流直接调用 `apps/desktop/scripts/release-windows.ps1`，传入目标仓库、版本标签、发布说明和 `-SkipAuthenticode`，然后发布为 **Latest**。构建脚本只在签名步骤向 Tauri CLI 提供私钥。验签测试以 1.10.0 为基线，并确认修改过的安装包或版本无法通过校验。
4. 确认运行成功，再打开对应的 GitHub Release。发版工作流会上传下列三个附件。EXE 和 `.sig` 在构建输出的版本子目录内，`latest.json` 在其上一层，Release 页面把三者列为同级附件。

| 发行附件 | 用途 |
|---|---|
| `MultiAWE_<版本>_x64-setup.exe` | 供手动安装及应用内更新使用的最终安装包。 |
| `MultiAWE_<版本>_x64-setup.exe.sig` | 最终安装包的 Tauri 签名。 |
| `latest.json` | 记录正式版本和 `windows-x86_64` 的安装包 URL、签名。URL 指向同一版本标签的 EXE。 |

在 [Publish Windows release 的运行记录](https://github.com/AceGain/multi-awe/actions/workflows/release-windows.yml) 中，可按版本标签查找审批及发布结果。

## 4. 发布后验收

1. 打开 [Latest Release](https://github.com/AceGain/multi-awe/releases/latest)，检查正式版本和三个附件。用未登录 GitHub 的会话确认[更新清单](https://github.com/AceGain/multi-awe/releases/latest/download/latest.json)和其中指向的 EXE 均可访问。
2. 在发布标签对应的源码上运行下列测试。新检出目录先按「准备发布提交」一节生成桌面构建产物。测试以 1.10.0 的版本身份请求公开源、下载并验签，并确认目标版本不会重复收到更新。测试不会启动安装器。

   ~~~powershell
   cargo test --locked --release --target x86_64-pc-windows-msvc -p multi-awe --test updater verify_published_release -- --ignored --exact
   ~~~

3. 在隔离机器用已安装的 1.10.0 打开「设置 → 常规 → 版本与更新」，选择「检查更新」和「更新并重启」。确认新版可以打开，安装位置、实例资料、登录状态和快捷方式符合预期。手动安装验证使用同一 Release 的 EXE。

## 用隔离源验证应用内升级

选两个递增且高于 1.10.0 的测试版本，两者使用同一个测试 HTTPS 地址和测试密钥。先将测试私钥和密码提供给当前进程的 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，并指定测试公钥文件。

~~~powershell
pnpm run desktop:release -BaseUrl https://test.example.com/multiawe -UpdaterPublicKey C:\release\test.pub -SkipAuthenticode
~~~

脚本输出到 `dist/publish/<版本>/windows/x64`，其中安装包及签名位于 `<版本>/` 子目录内。先上传当前版本的 EXE 和 `.sig`，再替换测试源上 `windows/x64/latest.json`。安装旧测试版后，重复这个顺序发布新测试版，再从应用内下载、安装并检查重启结果。

本机验证也可使用 `-LocalSigningDirectory` 读取同一 Windows 用户下的 `updater.key` 和 `password.dpapi`。官方工作流在 GitHub 托管环境运行，不依赖该目录。以后接入 Windows 签名时，`MULTIAWE_WINDOWS_SIGN_COMMAND` 支持用 `%1` 接收待签文件路径，应先完成 Authenticode 签名，再对最终文件生成 Tauri 更新签名。

## 失败处理与停止分发

| 现象 | 处理 |
|---|---|
| 任务一直显示 Waiting 或无法审批 | 用 AceGain 打开该次运行，核对 `release` 环境、唯一审批人、允许自审设置和标签规则。 |
| 构建或验签失败 | 打开失败步骤的日志。检查版本、标签、两个环境密钥及内置公钥是否匹配。修复 GitHub 配置后可重跑原标签。若需修改源码，先验证修复提交，再按正常流程发布新版本。 |
| 发布中断，重试提示已有 Release 或草稿 | 先检查该标签的既有记录。若已经正式发布且附件通过验收，结束本次发布。若只有失败的草稿，确认尚未发布后清理该草稿，保留版本标签，再重跑工作流。 |
| 已发布版本需要停止继续分发 | 将上一正常的正式版标记为 Latest，使公开更新源重新指向它。旧版用户不会再被引导安装问题版本。已升级用户不会自动降级，需要发布一个更高版本交付修复。 |

安装包签名覆盖最终文件和版本。修复安装包时重新构建、签名、验签并生成清单，作为新的正式版本发布。
