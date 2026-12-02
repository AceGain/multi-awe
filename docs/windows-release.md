# MultiAWE Windows 发行

Windows x64 使用一个 NSIS EXE 安装和更新。全新安装默认使用当前用户的 %LOCALAPPDATA%\Programs\MultiAWE，已登记的 EXE 版沿用原目录。旧 MSI 迁移由用户在安装器内确认，并通过 Windows Installer 完成。

点击「升级」后，安装器等待旧管理器和占用程序文件的后台助手退出，再进入安装进度并解包。替换前再次检查文件占用，并保存将要修改的程序文件和安装注册表记录。若写入中断，下一次运行安装包会先恢复原记录。1.7.x 的升级以新包中的文件路径为边界，之后的升级也使用已登记的程序文件清单清理过期文件。

## 构建和签名

普通构建使用 `pnpm desktop:build`，无需私钥。默认配置中的[更新清单](https://github.com/AceGain/multi-awe/releases/latest/download/latest.json)和验签公钥位于 [tauri.conf.json](../apps/desktop/src-tauri/tauri.conf.json)。自行分发分支版本时，请先改用自己的仓库和公钥，以免收到官方版本的更新。打包需要 x64 Node.js，且 `node.exe` 同目录要有配套的 `LICENSE`。

正式发布使用 `pnpm desktop:release`。Tauri 更新签名是必需的，后续版本要沿用已安装客户端信任的私钥。发布脚本只在签名步骤向 Tauri CLI 提供私钥。可选用以下任一来源。

- 本机签名目录内存放加密的 `updater.key` 和 `password.dpapi`。后者由签名账户在 Windows 上将密码作为 SecureString 经 `ConvertFrom-SecureString` 保存，不带换行。DPAPI 文件绑定 Windows 用户和机器，换机前请将私钥和可恢复的密码分别安全备份。不要将签名目录放入仓库。
- 环境变量 `TAURI_SIGNING_PRIVATE_KEY` 和可选的 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。隔离测试源可用 `-UpdaterPublicKey` 指定测试公钥文件。

Windows Authenticode 另行验证发布者身份。默认需要 `MULTIAWE_WINDOWS_SIGN_COMMAND`，命令使用 `%1` 接收文件路径，并为签名加时间戳。没有证书时可显式传入 `-SkipAuthenticode`，并在发布页说明 Windows 可能显示“未知发布者”。以下示例在本机签名，保留 Tauri 文件与版本校验。

~~~powershell
pnpm install --frozen-lockfile
pnpm desktop:release -GitHubRepository AceGain/multi-awe -LocalSigningDirectory "$HOME\.tauri\MultiAWE" -SkipAuthenticode -NotesFile C:\release\notes.txt
~~~

脚本检查版本号、生成安装包并签名，输出到 `dist/publish/<版本>/windows/x64`。其中的 `latest.json` 指向 `v<版本>` Release 的安装包。桌面更新插件会验证清单、安装包和签名，测试也会确认篡改版本或文件后验签失败。请只在脚本成功结束后发布。隔离验证可用 `-BaseUrl` 指定独立的 HTTPS 测试目录。

## GitHub Releases 发布

1. 在隔离机通过 `-BaseUrl` 指定的 HTTPS 测试源，用两个递增版本验收在线升级。先上传对应版本的 EXE 和 `.sig`，再切换测试源的 `latest.json`。
2. 在发布提交上创建并推送 `v<版本>` 标签，版本号与 `package.json` 一致。手动构建时，在对应标签创建 Release 草稿，上传 `latest.json` 和版本子目录中的 EXE、`.sig`。也可以通过 Windows 发布工作流构建签名产物并创建草稿。
3. 核对清单中的 EXE 地址与草稿附件一致，再发布为 **Latest**。发布后用未登录 GitHub 的客户端确认清单和 EXE 都能下载。
4. 第一次发布时，已有用户需要覆盖安装一次带更新配置的 EXE。此后应用会自动检查更新，用户确认后开始下载安装。某版本出现问题时可以将上一个正常的正式版标记为 Latest，再用更高版本交付修复。

发布后运行以下测试。它以旧版身份从公开更新源下载并验签，随后确认当前版本不会重复收到更新。测试不会启动安装器。

~~~powershell
cargo test --locked --release --target x86_64-pc-windows-msvc -p multi-awe --test updater verify_published_release -- --ignored --exact
~~~

### 可选的 GitHub Actions 签名配置

本机签名和手动上传无需配置任何 Actions 机密。仅在另行启用云端签名时配置以下内容。

- Actions 变量 `MULTIAWE_UPDATER_PUBLIC_KEY` 保存 Tauri `.pub` 文件的内容。
- Actions 密钥 `TAURI_SIGNING_PRIVATE_KEY` 保存对应的 Tauri 私钥内容。私钥有密码时，同时设置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。
- Actions 密钥 `MULTIAWE_WINDOWS_PFX_BASE64` 保存可信 Windows 代码签名 PFX 的 Base64 内容。证书有密码时，同时设置 `MULTIAWE_WINDOWS_PFX_PASSWORD`。使用云签名或硬件密钥时，可以从已配置签名工具的本机运行发布脚本。

工作流文件进入默认分支和目标标签后，可手动指定标签触发工作流。构建成功后到 Releases 核对草稿并发布。

~~~powershell
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
gh workflow run release-windows.yml --ref "v$version"
~~~

## Windows 验证

在普通用户环境覆盖首次安装、含空格的自定义目录、WebView2 补装、旧 EXE 与旧 MSI 迁移、同版本修复和卸载。更新测试检查应用能打开、原实例进程持续运行、登录状态及快捷方式可用。

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/windows/installer-fast-probe.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/windows/installer-shutdown.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/windows/installer-files.ps1
~~~
