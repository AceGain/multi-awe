# MultiAWE Rust 重构说明

2026 年 11 月 13 日

客户端、本机引擎和桌面装配已经拆分。产品保持原应用标识 `com.acegain.multigpt`，继续读取原管理器配置与实例资料路径。

## 模块

```text
apps/client/                         Vue、TypeScript、Vite、shadcn-vue
  src/stores/profiles.ts              配置展示缓存
  src/stores/runtime.ts               运行状态展示缓存
  src/stores/preferences.ts           界面偏好
  src/stores/manager.ts               界面请求与结果协调
  src/services/native.ts              类型化 IPC 入口

apps/desktop/src-tauri/               Tauri 桌面薄壳
  src/main.rs                         正常模式与辅助模式入口
  src/lib.rs                          引擎与插件装配
  src/commands.rs                     请求桥接
  src/tray.rs                         托盘
  src/lifecycle.rs                    窗口、关闭与退出

packages/shared/src/
  generated/                          Rust 生成的类型与请求协议
  schemas/                            Valibot 表单校验
  format.ts                           显示格式

packages/engine/src/
  models.rs                           Rust 配置与运行模型
  profiles.rs                         创建、启动、停止与重启编排
  storage.rs                          校验、原子保存、备份与恢复
  runtime.rs                          进程归属、采样与状态维护
  proxy.rs                            系统固定代理、手动代理与检查
  logging.rs                          操作日志
  helpers.rs                          包上下文启动、独立外观助手
  platform/windows/                   安装、MSIX、进程、窗口、图标、快捷方式
```

Rust 引擎不依赖 Tauri。Tauri 命令接收 Rust 枚举定义的请求，将操作交给引擎。引擎后台采样并推送状态，客户端不再通过定时启动 PowerShell 获取快照；重启等待和 CPU 计算也已移入引擎。

## 原生实现

MSIX 安装检测使用 Windows 包管理 API，包上下文启动通过 Windows Desktop AppX 激活接口完成。该激活接口具有版本相关性，单独封装在 `platform/windows/launcher.rs`，需要随 Windows 与官方客户端版本继续验证。

进程枚举、创建时间、CPU、工作集和命令行读取通过 Win32 接口实现。命令行仅用于内部归属分析，不返回界面或写入日志。强制结束前重新核验 PID 和创建时间，管理器及其 WebView 子进程从实例占用中排除。

图标逐帧保留原始尺寸与透明度，仅修改线条颜色。窗口属性、DPI、任务栏分组、快捷方式和目录选择均使用 Windows 接口。外观助手在同一可执行程序的独立辅助模式中运行，随目标实例退出。

后台采样会自动恢复缺失的窗口标识助手，仅用于已经由 MultiAWE 接管外观且主进程仍在运行的非默认实例。恢复以 PID 和创建时间区分实例进程，每次间隔至少 10 秒、连续最多尝试 3 次，助手启动期间不显示“助手未运行”的误报；持续失败保留具体错误及手动重试入口。助手正常运行、实例停止或进程身份变化时会重置恢复状态。管理器重新启动后可恢复原有实例的助手，不重启应用，也不接管外部启动实例的窗口。

相关回归位于 `.local-tests/appearance-recovery-20261114/`。隔离进程验证覆盖未接管实例不启动助手、缺失助手恢复、助手异常退出后的重建、管理器重新创建后的恢复，以及恢复过程中应用主进程 PID 保持不变。

仓库内的 PowerShell 与 C# 实现和对应测试脚本已移除。现有 B 在仓库外的启动脚本、资料与正在运行的旧助手保持原样；下一次通过 MultiAWE 启动 B 时使用 Rust 路径。

## 资料兼容

- 继续使用配置版本 1，读取不会自动重写正式配置。
- 保留现有实例 ID、资料根目录、`desktop-data` 与 `codex-home` 路径。
- 保留原有 Codex 配置，不覆盖已经存在的 `config.toml`；已有资料缺少该文件时也不会补写或改变凭据存储选择，仅为全新托管资料初始化 keyring 配置。
- 常规启动、接入和编辑不迁移登录令牌或改写 Windows 凭据。用户显式使用“导出/导入登录状态”时，按 [登录迁移流程](login-migration.md) 加密导出或为新实例建立凭据。
- 管理器的配置、WebView 标识和默认数据目录保持不变。

迁移前的管理配置快照保存在本机 `.local-tests/migration-baseline-*`。它只用于本次恢复与比较，不提交 Git。

## 验证范围

共享表单校验、Rust CPU 计算与 PID 复用、路径别名和嵌套冲突、JSON 备份恢复、进程归属和结束范围、快捷方式读回及同名保护均有自动测试。图标测试逐帧比较尺寸与像素透明度。

真实应用测试使用全新资料，通过 Rust 直接启动 ChatGPT，确认 Codex 使用独立资料和代理环境，验证重复启动、稳定任务栏身份、运行中改名改色、停止后重开与资料标记保留。结束测试实例后检查原有 ChatGPT 进程仍存活，并比较正式管理配置未被修改。

本次结果为 3 项 TypeScript 测试、10 项默认 Rust 测试，以及显式执行的 1 项真实应用综合测试通过。综合测试额外覆盖带空格和中文的资料路径，以及发起启动的进程退出后应用继续运行。TypeScript 检查、`cargo clippy --workspace --all-targets -- -D warnings` 与 Windows 桌面构建通过。

桌面检查工具本次因内核资源路径缺失而无法初始化，因此没有完成最后一轮界面交互验收。程序已启动，原生引擎与真实应用验证结果如上。

本次不重启正在使用的 A/B，也不替用户登录或发送推理任务。保留原路径及运行进程保证本次迁移不触碰现有会话；B 经 Rust 启动后的已登录会话复用、两个账号的实际 Codex 推理，仍需在后续使用中验收。

后续全面检查发现并修复了冷识别路径比较、已有资料的凭据存储初始化、刷新缓存、失败日志及辅助进程边界问题。最新验证数量为 12 项默认 Rust 测试、3 项 TypeScript 测试，以及显式执行的真实应用测试，详见 [重构检查记录](refactor-audit.md)。

## 开发

```sh
pnpm dev
pnpm desktop:dev
pnpm typecheck
pnpm build
pnpm types:generate
pnpm test
pnpm test:engine
pnpm test:windows:live
pnpm desktop:build --debug --no-bundle
```

Rust workspace 位于仓库根目录。构建缓存与可执行文件继续放在 `apps/desktop/src-tauri/target`，保留原开发版程序路径。
