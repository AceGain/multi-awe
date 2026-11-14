# MultiAWE 更名说明

产品名称由 MultiGPT 改为 MultiAWE。本次更名更新界面、窗口标题、托盘、提示、当前文档、npm 包与 Rust crate，不增加其他应用的适配功能。

| 项目 | 新名称 |
| --- | --- |
| 产品及窗口 | MultiAWE |
| npm 根项目 | multi-awe |
| npm 工作区 | @multi-awe/client、@multi-awe/desktop、@multi-awe/shared |
| Rust 主应用及库 | multi-awe、multi_awe_lib |
| Rust 引擎 | multi-awe-engine |
| 主程序 | multi-awe.exe |
| 全新配置的默认资料根目录 | %LOCALAPPDATA%\MultiAWE\Profiles |

## 兼容规则

- 继续使用应用标识 `com.acegain.multigpt`，读取原管理器配置和 WebView 数据，不创建一套空配置。已有默认资料位置不自动重写。
- A/B 的实例 ID、desktop-data、codex-home 路径保持不变，不移动、复制或重建登录资料。
- 保留原外观助手互斥锁前缀和任务栏 AppUserModelID 前缀，防止重名助手同时运行或现有任务栏分组失效；这些兼容常量集中在 engine 的 identity 模块。
- `multi-gpt.exe` 改为小型 GUI 转发入口，把完整参数传给同目录的 `multi-awe.exe`，保留旧开发版快捷入口的兼容。它自身不加载实例资料、不调用 shell，也不运行第二套管理器。
- 新外观助手将窗口的重新启动命令更新为当前主程序路径，同时保留实例原来的任务栏身份。
- 主题保留原存储键；历史验证中的旧名称、测试回复标记和证据路径保留，避免改写已发生的事实。
- 源码目录已于 2026 年 11 月 14 日改为 `C:\Users\AceGa\GitHub\AceGain\multi-awe`。迁移时临时保留的旧目录 junction，已在用户将当前项目切换到新目录后移除。相关依赖启动脚本重新生成，当前桌面入口直接指向新目录。

## 验证范围

检查更名后的包引用、前端类型及构建、Rust 测试与桌面构建，并验证旧入口的参数转发。更新程序时只重开管理器和外观助手，比较正式配置以及现有 A/B 主进程和 A 的 Codex 进程身份；不操作 A/B 的登录或停止接口。

本次 TypeScript 检查、3 项共享模型测试、14 项默认 Rust 测试、Clippy、前端生产构建及 Windows 桌面构建通过。浏览器布局检查显示 MultiAWE，页面无脚本错误。旧入口使用含空格、中文、字面引号和末尾反斜杠的参数进行转发验证，通过后再确认实际旧入口可启动新主程序且维持单实例。

最终正式配置逐字节保持不变，A 的主进程与 Codex 后端、B 主进程的 PID 和创建时间未变化，新助手无外观错误，未产生控制台子进程。本机证据位于被 Git 忽略的 `.local-tests/rename-20261113221216/`。
