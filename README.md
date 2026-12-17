# MultiAWE

Windows ChatGPT、Antigravity 和 Claude Desktop 多实例管理器。客户端使用 React 19、TypeScript 与 Meta Astryx。Tauri 提供桌面能力，Rust 引擎负责本机业务。

MultiAWE 采用 [MIT 许可证](LICENSE) 开源。欢迎在 [GitHub](https://github.com/AceGain/multi-awe) 提交问题或拉取请求。请勿上传登录凭证、迁移包、私人会话或未经脱敏的日志。

项目使用了 [Astryx 设置模板](apps/client/public/licenses/astryx.txt)、[Lobe Icons](apps/client/public/licenses/lobe-icons.txt) 和 [Tauri 安装模板](apps/desktop/src-tauri/nsis/TAURI-LICENSE-MIT)。第三方代码、字体、图形和商标的权利归各自权利人所有。MultiAWE 是独立项目，与所管理应用的厂商没有隶属关系。

## Windows 安装

从 [GitHub Releases](https://github.com/AceGain/multi-awe/releases/latest) 下载 Windows x64 的 `MultiAWE_<版本>_x64-setup.exe`，运行后点击「安装」或「升级」。只需另行安装你要管理的官方桌面应用。若旧版提示未配置更新地址，请先手动覆盖安装一次 1.10.0 或更高版本。

MultiAWE 在启动后和持续运行期间每 24 小时检查一次 GitHub 正式版。也可以在「设置 → 常规 → 版本与更新」手动检查。选择「更新并重启」后，应用会下载对应版本的安装包，验证文件和版本签名，再启动安装器。已安装 1.10.0 的用户可在应用内更新到 2.0.0，也可以运行 2.0.0 安装包并选择「升级」。当前 Windows 安装包未使用 Authenticode 代码签名，首次手动运行时系统可能显示“未知发布者”。[打包、签名和发布](docs/windows-release.md)

[Code signing policy](docs/code-signing-policy.md) · [隐私政策](docs/privacy-policy.md)

已接入实例配置、启动停止、独立代理、窗口标识、桌面快捷方式、进程监控和托盘。功能范围见 [业务设计](docs/business-design-v1.md)，当前架构与迁移说明见 [Rust 重构说明](docs/rust-refactor.md)。

重构的功能核对、修复项、A/B 保留证据及验证边界见 [重构检查记录](docs/refactor-audit.md)。

实例资料目录的重复、嵌套、链接及系统默认资料冲突防护见 [资料目录检查记录](docs/profile-directory-guard.md)。

源实例在管理界面使用 [Lobe Icons](https://icons.lobehub.com/) 的品牌图形，在 Windows 的桌面快捷方式、任务栏、托盘和开始菜单中使用原应用自带的图标。托盘入口由原应用控制。MultiAWE 启动时会更新能识别的源实例桌面快捷方式和旧的任务栏固定项。升级时若源应用正在运行，完全退出后重新打开一次可恢复它自己的任务栏分组和托盘入口。若任务栏仍显示旧按钮，重新启动 Windows 资源管理器可刷新显示。

独立实例在管理界面、实例桌面快捷方式、任务栏和托盘中使用按实例配置着色的 Lobe Icons 图形。升级图标库后，运行 `pnpm icons:generate` 可用同一套 SVG 重新生成多尺寸 ICO，运行 `pnpm icons:generate --check` 可核对已提交的图标。

固定独立实例到任务栏时，请使用 MultiAWE 创建的实例快捷方式或该实例的运行窗口。若在 1.7.4 或更早版本固定过，升级后先打开一次 MultiAWE。Windows 11 可能缓存固定时的图像。若升级或改色后仍看到旧色，请取消该实例的固定，关闭并重新打开实例，再将显示新颜色的运行按钮固定到任务栏。

桌面界面采用可折叠侧栏、紧凑工具栏与底部状态栏。实例页以响应式卡片展示，可拖动卡片把手调整顺序，也可聚焦把手后按方向键移动。顺序保存到本机配置并同步到侧栏。见 [桌面布局说明](docs/sidebar-layout.md)。

左侧「助手」使用本机 Mastra Server。选择实例、输入参数和确认操作都在对话中完成。首次使用前，在 Windows 桌面应用打开「设置 → 助手」配置供应商和模型。助手页工具栏也提供该设置入口。见 [助手实施方案与运行方式](docs/assistant-v1.md)。

## 目录

```text
apps/client/          React 19、Astryx 与 Vite 客户端
apps/desktop/         Tauri 薄壳与桌面装配
apps/agent/           TypeScript Mastra Server 与助手工具声明
packages/shared/      Rust 生成的通信类型、Valibot 表单校验、显示工具
packages/engine/      独立 Rust 本机引擎与 Windows 平台适配
tests/                客户端共享模型测试
```

工作区、实例、设置与助手共用 React Router 和 Valtio 状态。桌面事件更新实例配置与运行快照，表单使用 TanStack React Form 与 Valibot。确认弹窗使用 Astryx AlertDialog，非阻塞通知使用 Astryx Toast。

## 开发环境

- Node.js 22.13 或更高版本
- pnpm 12.16.1
- 构建桌面应用需要 Rust、Windows MSVC C++ 构建工具和 WebView2。打包时请使用与目标架构一致、在 `node.exe` 同目录包含 `LICENSE` 的 Node.js 发行包，例如官方 Windows x64 ZIP。

## 常用命令

在仓库根目录运行。

```sh
pnpm install
pnpm dev
pnpm typecheck
pnpm build
pnpm desktop:build
pnpm test
pnpm --filter @multi-awe/client test:ui
pnpm test:windows
pnpm test:windows:live
```

`pnpm dev` 启动 Tauri 桌面开发窗口，Tauri 会自动启动 Vite。在开发窗口中按 `F12` 打开 WebView2 开发者工具。`pnpm build` 构建助手服务和前端并检查共享包，`pnpm desktop:build` 构建桌面安装包。

安装器会识别原安装位置。点击「升级」后，安装器先退出 MultiAWE 管理器和占用程序文件的后台助手，再解包升级。已打开的应用实例可以继续使用。卸载入口位于 Windows「已安装的应用」。

## 自动接入源实例

MultiAWE 在启动、从托盘恢复、刷新实例列表和「设置 → 常规 → 本机环境 → 重新检测」时查找 ChatGPT、Antigravity 和 Claude Desktop。全新配置会为每款已检测到的应用接入一个源实例，沿用原应用资料，代理默认跟随系统。自动接入不会启动应用、复制登录信息、创建快捷方式或开启登录维护。

升级时保留已有实例。如果首次检测发现尚未接入的应用，可以勾选要显示的应用。未勾选的应用保持隐藏。「稍后」会推迟到下次启动再询问。之后新安装的应用在下次检测时自动接入。

- **隐藏与恢复**　从实例详情或本机环境隐藏源实例。隐藏不会退出应用，原有配置和 ID 会保留，旧的 MultiAWE 快捷方式在恢复显示后可继续使用。登录维护会关闭，恢复后如有需要请重新开启。在本机环境或「实例 → 新增 → 源实例」恢复显示。
- **未检测到应用**　保留已有实例，暂停启动和重启。应用更新完成后可重新检测。未首次启动过的应用可能还没有资料目录，先启动一次再访问资料。
- **手动定位**　ChatGPT 依赖 Windows 应用包注册。Claude 优先使用 Windows 包版，独立版可指定包含 `app-版本号` 子目录的安装根目录。Antigravity 可指定包含 `Antigravity.exe` 和 `resources` 的目录。请先退出对应应用，只选择可信的官方安装目录。此选择对该应用的全部实例生效。手动目录失效时可重新定位或选择「恢复自动检测」。检测到的其他目录只作为候选，需确认后才会切换。

ChatGPT、Claude 和 Antigravity 的源实例可在「实例详情 → 编辑」中选择跟随系统、手动指定 HTTP 代理或直连。源实例沿用原应用的资料目录。代理改动在下次通过 MultiAWE 或其创建的快捷方式启动时生效，已运行的实例可在 MultiAWE 中重启。源实例选择跟随系统时，MultiAWE 会应用支持的固定系统代理，其他系统代理配置由应用按自身方式处理。

ChatGPT 需要传入代理设置或独立资料目录时，优先使用安装包注册的 Windows 执行别名。执行别名不可用时使用兼容启动路径，直接启动的进程可能无法使用 ChatGPT 内置更新。定位已有窗口无需重新启动实例。普通权限的管理器操作高权限 ChatGPT 时，Windows 可能需要再次授权。

本机管理功能需要在 Windows 桌面应用内使用。`pnpm test:windows` 使用隔离目录与模拟进程验证结束范围；`pnpm test:windows:live` 额外启动全新资料的真实 ChatGPT，完成验证后结束该测试实例。测试保留 `.local-tests` 内的证据，不操作现有账号窗口。

## Antigravity 实例

安装 Windows 版 Antigravity 桌面应用后，在「设置 → 常规 → 本机环境」可查看安装版本和路径。在「实例 → 新增」选择 Antigravity，可创建独立实例、接入已有独立资料，或接入使用原应用资料的源实例。每种应用可接入一个源实例。

独立实例使用资料根目录下的 `desktop-data` 保存桌面资料，使用 `home/.gemini` 保存本地后端资料。接入历史实例时，选择包含 `desktop-data` 和 `home` 的根目录。独立实例启动本地后端，支持手动代理、直连、固定系统代理、窗口外观和桌面快捷方式。

运行 `cargo test -p multi-awe-engine --test antigravity_live -- --ignored` 可用两套临时资料验证真实 Antigravity 的启动、隔离、定位、重启和停止。验证使用 Antigravity 2.35.2。

## Claude Desktop 实例

安装 Windows 版 Claude Desktop 后，在「实例 → 新增」选择 **Claude**。选择「新建实例」可创建独立资料，选择「源实例」可管理平时从开始菜单打开的 Claude。接入「历史实例」时，选择同时包含 `desktop-data` 和 `claude-config` 的根目录。前者保存桌面会话，后者通过 `CLAUDE_CONFIG_DIR` 指定给 Claude Code。可在「设置 → 常规 → 本机环境」查看识别到的版本和路径。

首次登录时，如果浏览器提供登录码，请在目标 Claude 实例内输入。若通过企业 SSO 登录且浏览器回到了其他窗口，请从系统托盘退出其他 Claude 实例，再在目标实例发起登录。[Windows 多实例登录说明](https://github.com/thomasog/multi-claude/blob/main/docs/how-it-works.md#sign-in)

运行 `cargo test -p multi-awe-engine --test claude_live -- --ignored` 可用两套临时资料验证启动、写入、窗口定位、重启和停止。已在 Windows MSIX 6.28899.6.0 上通过双实例验证。MSIX 2.42304.x 会忽略独立资料目录，使用此版本创建独立实例时需要先更新 Claude。

## 长时间未使用后需要重新登录

打开 **设置 → 登录维护**，勾选要维护的 ChatGPT 或 Antigravity 实例并保存。自动维护默认关闭。执行间隔默认为 3 天，可设为 1 至 30 天。保存后可以查看首次执行时间，也可以点击“立即执行”单独维护一个实例。MultiAWE 打开或驻留托盘时会执行计划。电脑休眠或管理器退出期间错过的维护，会在恢复运行后依次补做。

- **ChatGPT** 使用实例自己的 Codex 资料和代理。对于已停止且使用 ChatGPT 账号登录的实例，MultiAWE 在后台调用桌面安装包的账号服务请求刷新，再检查当前会话能否访问服务。面板区分“官方已确认会话可用”和“已请求刷新，续期未确认”。整个过程不发起模型对话。[OpenAI 账号接口](https://learn.chatgpt.com/docs/app-server)
- **Antigravity** 使用实例自己的资料和代理启动官方桌面客户端，由客户端处理授权。窗口可能出现，客户端会保持运行。面板可确认实例已唤起，授权结果仍需在客户端查看。[Antigravity 身份验证](https://antigravity.google/docs/install)

已经运行的实例会跳过本轮维护。网络或代理等执行错误会在一小时后重试。若面板提示需要重新登录或当前登录方式不受支持，该实例的自动计划会暂停。请在原实例使用受支持的账号登录，退出该客户端，再点击“立即执行”验证会话并恢复计划。

先在实例详情核对资料位置。若 MultiAWE 提示目录缺失，请恢复原盘符和目录，再打开原实例。ChatGPT 需要原来的 `desktop-data` 和 `codex-home`，Antigravity 需要原来的 `desktop-data` 和 `home`。已登记的独立实例缺少这些目录时，管理器会提示缺失位置。

如果已有同一 ChatGPT 账号新导出的迁移包，可以停止目标实例，在详情选择「更新凭证」，恢复登录并保留原实例的资料和配置。见 [更新登录状态](docs/login-migration.md#更新原实例的登录状态)。

资料完整时，用原实例的代理设置正常联网打开应用。ChatGPT 的 Codex 登录会在使用期间自动续期。如果桌面应用明确要求重新验证，请在原实例内完成登录。多台设备或多个实例需要长期同时使用同一账号时，分别登录可让每个实例获得自己的会话。[OpenAI 登录说明](https://learn.chatgpt.com/docs/auth#login-caching)

Antigravity 使用 Google 授权。长期未使用、用户撤销授权或组织的会话策略都可能要求重新登录。若出现 Google 登录提示，请在原实例选择「Sign in」并完成浏览器授权。[Antigravity 登录说明](https://antigravity.google/docs/install) · [Google 授权有效期说明](https://developers.google.com/identity/protocols/oauth2#expiration)

## 界面预设

在「设置 → 外观 → 界面语言」可以切换简体中文、繁体中文和美国英语。选择即时生效并自动保存，首次使用和旧配置默认显示简体中文。

界面使用 Astryx neutral 主题，支持浅色、深色和跟随系统。在 `apps/client` 下运行以下命令可生成主题入口 `src/astryx-themes.ts`。Windows 上的 `test:ui` 会在 Edge 内运行生产构建，并用内存中的桌面接口验证操作流程。

```sh
npx @astryxdesign/cli theme add neutral
```

产品名称为 MultiAWE，主程序为 `multi-awe.exe`。为保持配置、WebView 和单实例机制的兼容，Tauri 应用标识继续使用 `com.acegain.multigpt`，配置保存在 `%APPDATA%\com.acegain.multigpt`。全新管理配置的默认资料根目录为 `%LOCALAPPDATA%\MultiAWE\Profiles`；已有配置中的路径和 A/B 资料位置保持原样。

旧 `multi-gpt.exe` 入口继续转发到 MultiAWE。更名边界与验证见 [MultiAWE 更名说明](docs/multiawe-rename.md)。

本机功能位于 `packages/engine`，不依赖 PowerShell 或 C#。Windows MSIX 启动、进程采样、图标处理和快捷方式均直接通过 Rust 调用系统能力。外观助手使用同一可执行程序的辅助模式，退出管理器后仍可维护对应实例的窗口标识。

`pnpm types:generate` 从 Rust 模型生成 TypeScript 通信类型。`pnpm test:engine` 执行 Rust 单元与集成测试，默认跳过真实应用用例。

升级后，旧配置和备份中的 OpenCode 实例条目会被跳过，原有资料目录继续保留。

## 实例迁移

ChatGPT、Antigravity 和 Claude Desktop 均可从实例详情导出加密的 `.mawemig` 包。导出时默认生成迁移密码，请单独保存，也可选择「自定义密码」。要恢复资料，在实例列表选择「添加实例」，选中与迁移包相同的应用，将实例来源设为「导入实例」，选择包并输入迁移密码。

三款应用均可选择「仅凭证」或「凭证和资料」，两种导出都需要先停止实例。也可用同一账号的包在原实例「更新凭证」。Antigravity 和 Claude Desktop 的资料导入兼容两种早期 `MAWEB03` 包，凭证导入及原地更新使用 `MAWEB04` 包。ChatGPT 兼容文件存储、keyring 加密 secrets 存储和旧版登录状态包。见 [实例迁移说明](docs/login-migration.md)。
