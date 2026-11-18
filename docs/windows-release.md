# MultiAWE Windows 发行

Windows x64 使用一个 NSIS EXE 安装和更新。全新安装默认使用当前用户的 %LOCALAPPDATA%\Programs\MultiAWE，已登记的 EXE 版沿用原目录。旧 MSI 迁移由用户在安装器内确认，并通过 Windows Installer 完成。

点击「升级」后，安装器等待旧管理器和占用程序文件的后台助手退出，再进入安装进度并解包。替换前再次检查文件占用，并保存将要修改的程序文件和安装注册表记录。若写入中断，下一次运行安装包会先恢复原记录。1.7.x 的升级以新包中的文件路径为边界，之后的升级也使用已登记的程序文件清单清理过期文件。

## 构建和签名

本机可运行 **pnpm desktop:build**，在 Tauri 构建目录取得 EXE。正式发布使用 **pnpm desktop:release** 生成带发布地址和更新公钥的安装包。GitHub Releases 是 MultiAWE 的正式更新源。

- 将 Windows 签名命令配置在 MULTIAWE_WINDOWS_SIGN_COMMAND 中。按 Tauri signCommand 约定使用 %1 接收要签名的文件路径。签名服务的凭据由构建环境提供，签名命令为 Windows 文件加时间戳。
- 将更新签名私钥和可选密码分别注入 TAURI_SIGNING_PRIVATE_KEY、TAURI_SIGNING_PRIVATE_KEY_PASSWORD，并备份私钥。发布脚本读取对应的公钥文件。使用已经发给用户的更新公钥对应的私钥签后续版本。

~~~powershell
pnpm install --frozen-lockfile
pnpm desktop:release -GitHubRepository AceGain/multi-awe -UpdaterPublicKey C:\signing\multiawe.pub -NotesFile C:\release\notes.txt
~~~

脚本检查版本号和 Windows 签名，输出 `dist/publish/<版本>/windows/x64`。其中的 `latest.json` 指向 `v<版本>` Release 的安装包，安装包内嵌 `releases/latest/download/latest.json` 作为更新检查地址。隔离验证也可以使用 `-BaseUrl` 指定独立的 HTTPS 测试目录。

## GitHub Releases 发布

1. 在隔离机通过 `-BaseUrl` 指定的 HTTPS 测试源，用两个递增版本验收在线升级。先上传对应版本的 EXE 和 `.sig`，再切换测试源的 `latest.json`。
2. 在发布提交上创建并推送 `v<版本>` 标签，版本号与 `package.json` 一致。手动构建时，在对应标签创建 Release 草稿，上传 `latest.json` 和版本子目录中的 EXE、`.sig`。也可以通过 Windows 发布工作流构建签名产物并创建草稿。
3. 核对清单中的 EXE 地址与草稿附件一致，再发布为 **Latest**。发布后用未登录 GitHub 的客户端确认清单和 EXE 都能下载。
4. 第一次发布时，已有用户需要覆盖安装一次带更新配置的 EXE。此后应用会自动检查更新，用户确认后开始下载安装。某版本出现问题时可以将上一个正常的正式版标记为 Latest，再用更高版本交付修复。

### GitHub Actions 签名配置

- Actions 变量 `MULTIAWE_UPDATER_PUBLIC_KEY` 保存 Tauri `.pub` 文件的内容。
- Actions 密钥 `TAURI_SIGNING_PRIVATE_KEY` 保存对应的 Tauri 私钥内容。私钥有密码时，同时设置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。
- Actions 密钥 `MULTIAWE_WINDOWS_PFX_BASE64` 保存可信 Windows 代码签名 PFX 的 Base64 内容。证书有密码时，同时设置 `MULTIAWE_WINDOWS_PFX_PASSWORD`。使用云签名或硬件密钥时，可以从已配置签名工具的本机运行发布脚本。

工作流文件进入默认分支和目标标签后，使用标签触发工作流。下面以 `v1.8.10` 为例，构建成功后到 Releases 核对草稿并发布。

~~~powershell
gh workflow run release-windows.yml --ref v1.8.10
~~~

## Windows 验证

在普通用户环境覆盖首次安装、含空格的自定义目录、WebView2 补装、旧 EXE 与旧 MSI 迁移、同版本修复和卸载。更新测试检查应用能打开、原实例进程持续运行、登录状态及快捷方式可用。

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/windows/installer-fast-probe.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/windows/installer-shutdown.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/windows/installer-files.ps1
~~~
