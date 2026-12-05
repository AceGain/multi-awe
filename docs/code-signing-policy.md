# Code signing policy

MultiAWE 的官方 Windows x64 安装包通过 [AceGain/multi-awe 的 GitHub Releases](https://github.com/AceGain/multi-awe/releases) 分发。

## 发布权限

- **提交和审查**由仓库维护者 [AceGain](https://github.com/AceGain) 负责。外部贡献的变更由维护者审查后合并，审查包括打包脚本和发布工作流。
- **发布审批**由 AceGain 负责。贡献者可以通过 Issue 或 PR 提出发布请求。AceGain 在正式版本标签上发起或审批 `release` 环境中的发布任务。仓库写权限同时允许管理 GitHub Releases，因此官方仓库将写权限保留给所有者。
- **构建和发布**由 GitHub 托管的 Windows 运行器执行，对应的源码标签、工作流日志和 Release 附件可在仓库中查看。

## 签名范围

正式发布的 NSIS 安装包带有 Tauri 更新签名。已安装的 MultiAWE 使用内置公钥验证安装包及版本，然后启动安装程序。发布工作流使用受保护的 GitHub Actions 环境保存更新签名凭据，并在发布前验证产物。

Windows Authenticode 签名暂未启用。用户手动安装时，Windows 可能提示“未知发布者”。安装包随附的上游组件由各自的许可证约束。官方 Tauri 私钥用于本仓库的正式更新，独立分发的分支可自行配置更新地址和密钥。

有关联网、凭证迁移与本机权限，请见[隐私政策](privacy-policy.md)。发布流程见 [Windows 发行](windows-release.md)。
