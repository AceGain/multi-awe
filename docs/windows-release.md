# MultiAWE Windows 发行

Windows x64 使用一个 NSIS EXE 安装和更新。全新安装默认使用当前用户的 %LOCALAPPDATA%\Programs\MultiAWE，已登记的 EXE 版沿用原目录。旧 MSI 迁移由用户在安装器内确认，并通过 Windows Installer 完成。

点击「升级」后，安装器等待旧管理器和占用程序文件的后台助手退出，再进入安装进度并解包。替换前再次检查文件占用，并保存将要修改的程序文件和安装注册表记录。若写入中断，下一次运行安装包会先恢复原记录。1.7.x 的升级以新包中的文件路径为边界，之后的升级也使用已登记的程序文件清单清理过期文件。

## 构建和签名

本机可运行 **pnpm desktop:build**，在 Tauri 构建目录取得 EXE。正式发布使用 **pnpm desktop:release** 生成带发布地址和更新公钥的安装包。

- 准备目标用户可读取的静态 HTTPS 发布目录。源码仓库的权限独立于发布端点。
- 将 Windows 签名命令配置在 MULTIAWE_WINDOWS_SIGN_COMMAND 中。按 Tauri signCommand 约定使用 %1 接收要签名的文件路径。签名服务的凭据由构建环境提供，签名命令为 Windows 文件加时间戳。
- 将更新签名私钥和可选密码分别注入 TAURI_SIGNING_PRIVATE_KEY、TAURI_SIGNING_PRIVATE_KEY_PASSWORD，并备份私钥。发布脚本读取对应的公钥文件。使用已经发给用户的更新公钥对应的私钥签后续版本。

~~~powershell
pnpm install --frozen-lockfile
pnpm desktop:release -BaseUrl https://downloads.example.org/multiawe -UpdaterPublicKey C:\signing\multiawe.pub -NotesFile C:\release\notes.txt
~~~

脚本检查版本号和 Windows 签名，输出 dist/publish/版本/windows/x64。第一次发布时向用户提供带更新配置的 EXE。安装过此版本后，应用会在启动后和后台定期检查更新，用户确认后开始下载安装。

## 上传顺序

1. 上传版本子目录中的 EXE 和签名文件。确认目标用户能从发布地址下载 EXE。
2. 在隔离机验证从已发布版本通过此安装包升级。通过后上传 windows/x64/latest.json，并让清单及时过期或重新验证缓存。
3. 新用户的下载入口指向同一份带版本号的 EXE。某版本出现问题时更新清单以暂停该版本的推送，并用更高版本向已升级的用户交付修复。

## Windows 验证

在普通用户环境覆盖首次安装、含空格的自定义目录、WebView2 补装、旧 EXE 与旧 MSI 迁移、同版本修复和卸载。更新测试检查应用能打开、原实例进程持续运行、登录状态及快捷方式可用。

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/windows/installer-fast-probe.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/windows/installer-shutdown.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/windows/installer-files.ps1
~~~
