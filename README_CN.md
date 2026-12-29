<p align="center">
  <img src="apps/desktop/src-tauri/icons/128x128.png" width="80" alt="">
</p>

<h1 align="center">MultiAWE</h1>

<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong></p>

<p align="center">在 Windows 上同时管理多个 ChatGPT、Antigravity 和 Claude Desktop 实例。</p>

<p align="center">
  <a href="https://github.com/AceGain/multi-awe/releases/latest"><strong>下载 Windows x64 安装包</strong></a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/user-guide.md">使用指南</a> ·
  <a href="https://github.com/AceGain/multi-awe/issues">反馈问题</a> ·
  <a href="LICENSE">MIT 许可证</a>
</p>

想同时使用工作和个人账号？你可以保留原来的 ChatGPT 登录状态，再用 MultiAWE 创建一个独立实例登录另一个账号。两个窗口可以同时运行，各自使用独立的资料目录和代理设置，在任务栏上也能通过图标区分。

![MultiAWE 实例列表，展示三个应用的运行状态、资源占用和代理设置（示例数据）](docs/instances.png)

## 主要功能

- **多实例管理**　自动识别已安装的客户端，按实例启动、停止、重启或定位窗口，查看 CPU 和内存占用。
- **独立配置**　为每个独立实例指定资料目录、图标颜色和桌面快捷方式。代理可选跟随系统、HTTP 代理或直连。
- **加密迁移**　导出登录凭证或完整实例资料，也可以用同一账号的迁移包更新原实例的凭证。
- **登录维护**　定时打开 ChatGPT、Antigravity 或 Claude 官方桌面客户端，由客户端自行维护登录。总开关默认关闭，开启后可选择参与实例和是否自动备份登录凭证。已运行的实例会跳过。无人接管时，静置 5 分钟后停止本次启动的实例及其后台进程。
- **外部 AI 与自动化**　通过 Rust CLI 和官方 Skill 查询、管理实例，敏感操作在桌面管理器中确认。

## 快速开始

1. 在 **Windows x64** 上安装你需要管理的官方桌面客户端。
2. 从 [GitHub Releases](https://github.com/AceGain/multi-awe/releases/latest) 下载 `MultiAWE_<版本>_x64-setup.exe`，运行后选择「安装」或「更新」。
3. 打开 MultiAWE。首次使用时，已检测到的应用会出现在「实例」页，每款应用对应一个**源实例**，沿用原客户端的资料和登录状态。
4. 要使用另一个账号，点击侧栏「新增实例」，选择应用和「新建实例」。填写名称，勾选「保存后启动」，点击「保存实例」，然后在新窗口中登录。

未找到应用时，请在「设置 → 实例」点击「重新检测」。已有资料或迁移包的用户可直接[接入历史实例](docs/user-guide.md#接入历史实例)或[导入迁移包](docs/login-migration.md#导入实例)。

> [!NOTE]
> 当前安装包未使用 Windows Authenticode 签名，手动安装时可能显示“未知发布者”。请从本仓库的发布页下载。应用内更新会验证安装包和版本签名，入口在「设置 → 关于」。详见[签名政策](docs/code-signing-policy.md)。

## 使用文档

| 主题 | 内容 |
| --- | --- |
| [使用指南](docs/user-guide.md) | 应用检测、资料目录、代理、任务栏图标和登录排障 |
| [实例迁移](docs/login-migration.md) | 导出、导入、更新凭证及兼容范围 |
| [登录维护](docs/login-maintenance.md) | 开关、执行流程、接管、凭证备份与异常处理 |
| [CLI 与外部 AI](docs/cli.md) | 命令行、Skill 安装、审批与旧助手数据 |
| [隐私政策](docs/privacy-policy.md) | 本机存储、联网行为与数据接收方 |

迁移包可能包含可恢复登录的凭证，请将文件和密码分开保管。外部工具可读取命令输出，仅向信任的工具授予本机命令执行权限。

## 本地开发

在 Windows x64 上准备 Git、[mise](https://mise.jdx.dev/)、Rust 1.90 或更高版本（MSVC 工具链）、Visual Studio C++ 构建工具和 WebView2。

```powershell
git clone https://github.com/AceGain/multi-awe.git
Set-Location multi-awe
mise install
pnpm install --frozen-lockfile
pnpm run dev
```

请在终端启用 mise，或在命令前加 `mise exec --`。`mise.toml` 为本项目指定 Node.js 26.15.1、pnpm 12.30.1 和 Rust Tauri CLI 2.12.4。

`pnpm run dev` 启动 Vite 并打开 Tauri 桌面窗口。按 `F12` 打开 WebView2 开发者工具。

| 根目录命令 | 用途 |
| --- | --- |
| `pnpm run typecheck` | 检查 TypeScript 类型 |
| `pnpm run test` | 运行共享包和客户端测试 |
| `pnpm run test:engine` | 运行 Rust 引擎测试，默认跳过真实应用用例 |
| `pnpm run test:ui` | 通过浏览器和模拟桌面接口测试界面 |
| `pnpm run build` | 检查共享包并构建客户端 |
| `pnpm run test:cli` | 运行 CLI 与协议测试 |
| `pnpm run desktop:build` | 构建 Windows 安装包 |

安装包包含管理器、`cli/mawe.exe` 和 `skills/multiawe`。在「设置 → AI集成」分别复制 CLI 和 Skill 的路径。用户无需安装 JavaScript 运行时。完整流程见 [Windows 构建与发布](docs/windows-release.md)。

### 项目结构

```text
apps/client/       React 19、TypeScript、Astryx 和 Vite 客户端
apps/desktop/      Tauri 桌面窗口、系统集成和安装器
apps/cli/          Rust 命令行工具 mawe.exe
packages/cli-protocol/  公共命令与命名管道协议
skills/multiawe/   外部 AI 使用的官方 Skill
packages/engine/   Rust 实例管理引擎和 Windows 平台适配
packages/shared/   通信类型、表单校验和显示工具
tests/             共享模型测试和 Windows 验证脚本
```

<details>
<summary>更多开发命令与设计文档</summary>

- 修改 Rust 通信模型后，运行 `pnpm run types:generate` 生成 TypeScript 类型。
- 升级图标库后，运行 `pnpm run icons:generate` 生成 ICO 文件，或用 `pnpm run icons:generate --check` 检查现有文件。
- 仓库已包含生成的 Astryx 主题配置。需要切换主题时，可运行 `pnpm --dir apps/client dlx --allow-build='!@astryxdesign/cli,!esbuild' @astryxdesign/cli@0.7.17 theme --help` 查看可用命令。
- `pnpm run test:windows` 使用隔离目录和模拟进程。以下三条命令分别启动并停止真实的 ChatGPT、Antigravity 和 Claude Desktop，请先安装相应应用。

```powershell
pnpm run test:windows:live
cargo test -p multi-awe-engine --test antigravity_live -- --ignored
cargo test -p multi-awe-engine --test claude_live -- --ignored
```

[业务设计](docs/business-design-v1.md) · [桌面布局](docs/sidebar-layout.md) · [Rust 架构](docs/rust-refactor.md) · [重构检查记录](docs/refactor-audit.md) · [资料目录检查](docs/profile-directory-guard.md)

</details>

## 参与贡献

欢迎通过 [Issues](https://github.com/AceGain/multi-awe/issues) 报告问题或提出建议，也欢迎提交 [Pull Request](https://github.com/AceGain/multi-awe/pulls)。

- 报告问题时，请附上 Windows、MultiAWE 和相关客户端的版本、复现步骤、预期结果与实际表现。
- 提交改动时，请说明解决的问题和验证方式，运行与改动相关的测试。
- 请勿公开登录凭证、API 密钥、迁移包、私人对话或未经脱敏的日志。

## 许可证与致谢

MultiAWE 采用 [MIT 许可证](LICENSE)。项目使用了 [Astryx 设置模板](apps/client/public/licenses/astryx.txt)、[Figtree 字体](apps/client/public/licenses/figtree.txt)、[Lobe Icons](apps/client/public/licenses/lobe-icons.txt) 和 [Tauri 安装模板](apps/desktop/src-tauri/nsis/TAURI-LICENSE-MIT)。

MultiAWE 是独立开源项目，与所管理应用的厂商没有隶属关系。第三方代码、字体、图形和商标的权利归各自权利人所有。
