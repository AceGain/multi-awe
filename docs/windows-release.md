# MultiAWE Windows 发行

Windows x64 使用一个 NSIS EXE 安装和更新。全新安装默认使用当前用户的 %LOCALAPPDATA%\Programs\MultiAWE，已登记的 EXE 版沿用原目录。旧 MSI 迁移由用户在安装器内确认，并通过 Windows Installer 完成。

点击「升级」后，安装器等待旧管理器和占用程序文件的后台助手退出，再进入安装进度并解包。替换前再次检查文件占用，并保存将要修改的程序文件和安装注册表记录。若写入中断，下一次运行安装包会先恢复原记录。1.7.x 的升级以新包中的文件路径为边界，之后的升级也使用已登记的程序文件清单清理过期文件。

## 构建和签名

普通构建使用 `pnpm desktop:build`，无需私钥。默认配置中的[更新清单](https://github.com/AceGain/multi-awe/releases/latest/download/latest.json)和验签公钥位于 [tauri.conf.json](../apps/desktop/src-tauri/tauri.conf.json)。自行分发分支版本时，请先改用自己的仓库和公钥，以免收到官方版本的更新。打包需要 x64 Node.js，且 `node.exe` 同目录要有配套的 `LICENSE`。

正式发布由 GitHub Actions 调用 `pnpm desktop:release`。Tauri 更新签名沿用 1.10.0 客户端信任的私钥。发布脚本只在签名步骤向 Tauri CLI 提供私钥。隔离验证也可以使用该脚本。

- GitHub Actions 使用环境变量 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。隔离测试源可用 `-UpdaterPublicKey` 指定测试公钥文件。
- 本机测试也支持存有 `updater.key` 和 `password.dpapi` 的 `-LocalSigningDirectory`。DPAPI 文件绑定原 Windows 用户和机器，迁移备份须包含私钥和原始密码，并使用可跨机器解密的加密文件或保险库保存。GitHub Secrets 无法作为恢复备份。

Windows Authenticode 另行验证发布者身份。当前官方工作流传入 `-SkipAuthenticode`，并在发布页注明 Windows 可能显示“未知发布者”。启用 Windows 签名时可以配置 `MULTIAWE_WINDOWS_SIGN_COMMAND`，命令使用 `%1` 接收文件路径并为签名加时间戳。以下示例用于隔离的本机更新源。

~~~powershell
pnpm install --frozen-lockfile
pnpm desktop:release -BaseUrl https://test.example.com/multiawe -UpdaterPublicKey C:\release\test.pub -SkipAuthenticode
~~~

脚本检查版本号、生成安装包并签名，输出到 `dist/publish/<版本>/windows/x64`。其中的 `latest.json` 指向 `v<版本>` Release 的安装包。桌面更新插件会验证清单、安装包和签名，测试也会确认篡改版本或文件后验签失败。请只在脚本成功结束后发布。隔离验证可用 `-BaseUrl` 指定独立的 HTTPS 测试目录。

## GitHub Releases 发布

1. 在隔离环境验证旧版覆盖安装和应用内升级。更新测试源先上传更新包及签名，再切换 `latest.json`。1.10.0 已启用正式更新，2.0.0 沿用安装标识、安装包命名规则、更新地址和验签公钥。
2. 在发布提交上创建并推送 `v<版本>` 标签，版本号与 `package.json` 一致。在仓库 Actions 页手动触发 **Publish Windows release**，选择该标签。
3. 仓库所有者在 Actions 中核对标签、提交内容和工作流，然后审批 `release` 环境。通过审批后工作流构建、签名、验签，并上传安装包、`.sig` 和 `latest.json`，发布为 **Latest**。
4. 发布后用旧版客户端核对更新清单、下载与安装。若发布中断，先检查对应标签是否已有草稿或 Release，再从工作流重试。某版本出现问题时可以将上一个正常正式版标记为 Latest，再用更高版本交付修复。

发布后运行以下测试。它以 1.10.0 的版本身份从公开更新源下载并验签，随后确认当前版本不会重复收到更新。测试不会启动安装器。

~~~powershell
cargo test --locked --release --target x86_64-pc-windows-msvc -p multi-awe --test updater verify_published_release -- --ignored --exact
~~~

### GitHub Actions 发布环境

在仓库的 `release` Environment 中将分支和标签限制为正式版本标签（`v*`，类型为 Tag），将仓库所有者设为唯一 Required reviewer，并允许所有者审批自己发起的运行。发布工作流校验标签与项目版本、环境唯一审批人以及本次运行的所有者审批记录。发布权限由仓库所有者保管。开源贡献者可以无凭据构建测试安装包。

- `release` 环境密钥 `TAURI_SIGNING_PRIVATE_KEY` 保存与已安装客户端公钥匹配的现有私钥内容。
- `release` 环境密钥 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 保存私钥的原始密码。
- 公钥来自版本标签内的 `tauri.conf.json`。当前正式发布无需 Windows PFX 或本机签名文件。

工作流文件进入默认分支和目标标签后，可用 GitHub 网页或已授权的 CLI 触发。CLI 登录了多个账号时，可以在单独的终端或进程中选择 AceGain 凭据，日常开发的默认账号可以继续使用。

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
