# 进程磁盘和网络采样

实例详情页通过 Rust 引擎的实时 Windows ETW 会话获取每个进程的速率，复用既有快照和推送通道，不轮询 PowerShell，不生成 ETL 文件或记录文件内容、网络报文内容。独立进程监控页及其 Command 导航入口已移除。

- 磁盘：DiskIo 的实际读写完成字节数相加，除以两次采样的实际间隔，单位 B/s。通过发起请求的 IRP 关联进程；若发起事件处于系统上下文，则用完成事件的 IssuingThreadId 解析归属，并校验线程创建时间。不使用完成事件头的系统 PID。只命中内存缓存的读写可能没有磁盘事件，因此可显示 0。
- 网络：TCP/UDP 的 IPv4/IPv6 发送及接收字节数相加，除以采样间隔，单位 B/s。使用事件载荷中的 PID；连接、断开、重传和复制事件不重复计数。回环流量也在统计范围内。
- 速率按当前表格中的具体进程展示，不自动合并后代。名称 30%、PID 10%，CPU、内存、磁盘、网络各 15%，保持全部左对齐。
- 活动时按 B/s、KB/s、MB/s、GB/s 显示；空闲显示 `0 B/s`。首次采样或事件丢失后建立基线，显示“采样中”。权限不足显示“需权限”，采集器故障显示“不可用”，并提供原因及重试入口。

Windows 对系统跟踪有权限限制。桌面应用启动时默认在后台请求以管理员身份启动同一可执行文件的 `--io-sampling-helper` 模式，适用于开发环境及正式版；不需要先点击“授权采样”。Windows UAC 仍由用户确认，取消后主程序继续运行，并保留进程区域的“授权采样”入口。主程序及实例的启动权限不改变。后台监控只触发一次启动请求，不会在每次采样时重复请求授权。

采样助手仅接收 PID 和进程创建时间，通过随机名称、本地专用、禁止远程连接的命名管道返回速率。主程序校验实际启动的助手 PID，助手校验管道服务器 PID 及可执行路径。协议限制进程数量及消息大小，断线和超时显示明确错误。助手不接收实例配置修改、文件写入、进程控制或命令执行请求。主程序关闭管道后，助手退出并停止自己的 ETW 会话；主程序正常退出时也会清理本地采样会话。

进程创建时间参与采样身份校验，PID 复用会重置基线。仅在内存中维护当前目标进程的累计值，过期目标和待完成 IRP 会清理。检测到 ETW 丢失事件时该间隔不输出速率，下一次重新建立有效基线。

启动或重试前会回收异常退出遗留的采样会话：只处理名称符合 `MultiAWE-IO-{PID}-{UUID}` 且可以确定所属进程已经退出的会话；活跃进程、无权确认的进程及其他软件的会话均跳过。Windows 返回 1450 时显示系统跟踪会话已满或资源不足的具体原因。重试通过管道让原授权助手先停止旧会话再重新启动，不会退回普通权限或并行占用新会话槽位。授权及重试的操作日志记录实际采样状态和错误原因。

## 验证

- `cargo test -p multi-awe-engine --lib`：事件解码、线程归属、累计速率、首次采样、空闲、PID 复用、事件丢失，以及管道身份和断线清理。
- `cargo test -p multi-awe-engine --test windows -- --test-threads=1`：现有 Windows 引擎回归。
- `bun run test`：速率格式及既有共享逻辑。
- `cargo test -p multi-awe-engine --test io_sampling -- ordinary_parent_with_elevated_helper --ignored --nocapture`：会请求 Windows UAC，用临时文件的直接读写及本机 TCP/UDP 回环流量验证普通权限父进程和授权助手，检查实际非零速率、空闲恢复及助手退出。不操作真实应用实例。
- 在有系统跟踪权限的终端执行 `cargo test -p multi-awe-engine --test io_sampling -- real_disk_and_tcp_udp_rates_and_session_cleanup --ignored --nocapture`：直接采集会话及重建验证。

本轮本机日志与浏览器验证位于 `.local-tests/io-sampling-20261114/`。浏览器界面使用模拟数据验证数值、授权取消、重试和窄窗口；原生测试使用实际临时文件及回环流量。

1450 故障回归位于 `.local-tests/io-recovery-20261114/`：本机确认并清理两个所属进程已退出的 MultiAWE 会话。原生测试模拟强制退出形成遗留会话，确认新采样器回收遗留项、保留活跃会话且正常退出后不留会话；普通权限父进程与授权助手验证真实非零速率、重试后助手 PID 不变及空闲归零。13 项单元测试、9 项 Windows 引擎回归、客户端构建和类型检查通过。

接口参考：[DiskIo 事件](https://learn.microsoft.com/en-us/windows/win32/etw/diskio-typegroup1)、[TCP 事件](https://learn.microsoft.com/en-us/windows/win32/etw/tcpip-typegroup1)、[系统跟踪权限](https://learn.microsoft.com/en-us/windows/win32/etw/configuring-and-starting-a-systemtraceprovider-session)。
