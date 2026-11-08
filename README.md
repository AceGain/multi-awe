# MultiAWE

Windows AI 应用多实例管理器，当前已接入 ChatGPT 桌面实例和实验性的 OpenCode Electron 桌面实例。Vue 与 TypeScript 开发客户端，Tauri 装配桌面能力，Rust 引擎负责本机业务。

已接入实例配置、启动停止、独立代理、窗口标识、桌面快捷方式、进程监控和托盘。功能范围见 [业务设计](docs/business-design-v1.md)，当前架构与迁移说明见 [Rust 重构说明](docs/rust-refactor.md)。

重构的功能核对、修复项、A/B 保留证据及验证边界见 [重构检查记录](docs/refactor-audit.md)。

实例资料目录的重复、嵌套、链接及系统默认资料冲突防护见 [资料目录检查记录](docs/profile-directory-guard.md)。

桌面界面采用可折叠侧栏、紧凑工具栏与底部状态栏。实例页以响应式卡片展示，可拖动卡片把手调整顺序，也可聚焦把手后按方向键移动。顺序保存到本机配置并同步到侧栏。见 [桌面布局说明](docs/sidebar-layout.md)。

## 目录

```text
apps/client/          Vue 3 + Vite + TypeScript 客户端
apps/desktop/         Tauri 薄壳与桌面装配
packages/shared/      Rust 生成的通信类型、Valibot 表单校验、显示工具
packages/engine/      独立 Rust 本机引擎与 Windows 平台适配
tests/                客户端共享模型测试
```

界面接入 Vue Router、Pinia、VueUse、shadcn-vue 和 Tailwind CSS，表单使用 TanStack Form 与 Valibot。设置支持浅色、深色和跟随系统，主题与管理配置保存到本机 JSON。

## 开发环境

- Node.js 22.12 或更高版本
- pnpm 12.16.1
- 构建桌面应用需要 Rust、Windows MSVC C++ 构建工具和 WebView2

## 常用命令

在仓库根目录运行。

```sh
pnpm install
pnpm dev
pnpm desktop:dev
pnpm typecheck
pnpm build
pnpm desktop:build
pnpm test
pnpm test:windows
pnpm test:windows:live
```

`pnpm dev` 启动浏览器预览，`pnpm desktop:dev` 启动 Tauri 桌面开发窗口。`pnpm build` 构建前端并检查共享包，`pnpm desktop:build` 构建桌面安装包。

ChatGPT 源实例通过 Windows 应用入口启动。独立实例优先使用安装包注册的 Windows 执行别名，并传入独立资料目录和代理设置。执行别名不可用时使用兼容启动路径，直接启动的进程可能无法使用 ChatGPT 内置更新。定位已有窗口无需重新启动实例。普通权限的管理器操作高权限 ChatGPT 时，Windows 可能需要再次授权。

本机管理功能需要在 Windows 桌面应用内使用。`pnpm test:windows` 使用隔离目录与模拟进程验证结束范围；`pnpm test:windows:live` 额外启动全新资料的真实 ChatGPT，完成验证后结束该测试实例。测试保留 `.local-tests` 内的证据，不操作现有账号窗口。

## 界面预设

桌面前端通过以下命令初始化。

```sh
pnpm dlx shadcn-vue@latest init --preset a2in5FjM --template vite --pointer
```

预设生成的样式为 `reka-vega`，保留配色、字体、圆角和按钮指针设置。Geist 与 Inter 字体随前端打包。

新增组件时在 `apps/client` 下运行。

```sh
pnpm dlx shadcn-vue@latest add <component>
```

产品名称为 MultiAWE，主程序为 `multi-awe.exe`。为保持配置、WebView 和单实例机制的兼容，Tauri 应用标识继续使用 `com.acegain.multigpt`，配置保存在 `%APPDATA%\com.acegain.multigpt`。全新管理配置的默认资料根目录为 `%LOCALAPPDATA%\MultiAWE\Profiles`；已有配置中的路径和 A/B 资料位置保持原样。

项目目录为 `C:\Users\AceGa\GitHub\AceGain\multi-awe`，旧 `multi-gpt` 目录兼容链接已移除。新目录内的旧 `multi-gpt.exe` 入口继续转发到 MultiAWE。开发、构建和桌面快捷方式使用新路径。更名边界与验证见 [MultiAWE 更名说明](docs/multiawe-rename.md)。

本机功能位于 `packages/engine`，不依赖 PowerShell 或 C#。Windows MSIX 启动、进程采样、图标处理和快捷方式均直接通过 Rust 调用系统能力。外观助手使用同一可执行程序的辅助模式，退出管理器后仍可维护对应实例的窗口标识。

`pnpm types:generate` 从 Rust 模型生成 TypeScript 通信类型。`pnpm test:engine` 执行 Rust 单元与集成测试，真实应用用例默认跳过；`pnpm test:windows:live` 显式运行独立资料的真实 ChatGPT 与 OpenCode 验证；`pnpm test:opencode:live` 只运行 OpenCode 双实例验证。证据保存在 `.local-tests`，现有账号窗口不参与停止测试。

## ChatGPT 实例迁移

在 ChatGPT 源实例或独立实例详情选择“导出实例”，可加密导出登录状态，或同时打包实例资料。在目标电脑的实例列表选择“添加实例”，将实例来源设为“导入实例”，选择 `.mawemig` 包并输入迁移密码，即可新建实例。导入范围可选“按迁移包内容”或“仅登录状态”。登录状态支持文件存储和 keyring 加密 secrets 存储，也可导入旧版登录状态包。见 [实例迁移说明](docs/login-migration.md)。

## OpenCode 桌面多开（实验性）

在“添加实例”中将桌面应用选为“OpenCode（实验性）”，选择“新建实例”并保存启动。每个实例独立保存桌面资料、模型配置、认证数据、缓存和后台服务状态，需分别配置模型或登录。设置页可查看检测到的版本和路径。

当前实测支持 Windows 官方 Electron 桌面版 2.2.6 的默认用户安装路径。接入依赖内部资料隔离入口，旧 Tauri 版本及其他安装位置暂未接入，升级后需重新验证。关闭桌面窗口后后台可能继续运行；“重启”会替换该实例后台，“强制结束”仅结束归属该实例的进程。

实现、验证证据和边界见 [OpenCode 接入说明](docs/opencode-desktop.md)。
