<p align="center">
  <img src="apps/desktop/src-tauri/icons/128x128.png" width="80" alt="">
</p>

<h1 align="center">MultiAWE</h1>

<p align="center"><strong>English</strong> · <a href="README_CN.md">简体中文</a></p>

<p align="center">Run and manage multiple instances of ChatGPT, Antigravity, and Claude Desktop on Windows.</p>

<p align="center">
  <a href="https://github.com/AceGain/multi-awe/releases/latest"><strong>Download for Windows x64</strong></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="https://github.com/AceGain/multi-awe/issues">Report an issue</a> ·
  <a href="LICENSE">MIT license</a>
</p>

Keep your personal ChatGPT account signed in while you open a second instance for work. Each instance has its own data directory and proxy settings. Color-coded taskbar icons help you tell the windows apart.

![MultiAWE showing instance status, CPU and memory usage, and proxy settings for all three apps using sample data](docs/instances-en.png)

## Features

- **Instance management** — Detect installed apps, start or stop individual instances, restart them, bring their windows into focus, and monitor CPU and memory usage.
- **Separate profiles** — Choose a data directory, icon color, and desktop shortcut for each independent instance. Use the system proxy, specify an HTTP proxy, or connect directly.
- **Encrypted migration** — Export credentials alone or include instance data. You can also refresh an existing instance’s credentials from a package for the same account.
- **Sign-in maintenance** — Schedule periodic session checks for ChatGPT or launches for Antigravity. This feature is off by default.
- **Built-in assistant** — Connect a model provider to check instance status and approve actions in chat.

## Quick start

1. Install the official desktop apps you want to manage on **Windows x64**.
2. Download `MultiAWE_<version>_x64-setup.exe` from [GitHub Releases](https://github.com/AceGain/multi-awe/releases/latest) and run the installer to install or upgrade MultiAWE.
3. Open MultiAWE. The default language is Simplified Chinese. To switch to English, go to **设置 → 外观 → 界面语言** and select **English (US)**.
4. Open **Instances**. On first launch, MultiAWE adds one **source instance** for each app it detects. This instance uses the app’s existing data and sign-in session.
5. To use another account, select **Add instance** in the sidebar, choose the app, and select **New instance**. Enter a name, check **Start after saving**, and click **Save instance**. Sign in to the other account in the new window.

If an app is missing, go to **Settings → General → Local environment** and select **Detect again**. If you already have an independent profile or an encrypted migration package, you can [link existing data](docs/user-guide.md#接入历史实例) or [import a package](docs/login-migration.md#导入实例).

> [!NOTE]
> Windows may show “Unknown publisher” because the installer currently lacks an Authenticode signature. Download it from this repository’s release page. In-app updates verify signatures for both the installer and the version. To check for updates, open **Settings → General → Version and updates**. See the [code signing policy](docs/code-signing-policy.md) for details.

## Documentation

The detailed guides are available in Chinese.

| Guide | Topics |
| --- | --- |
| [User guide](docs/user-guide.md) | App detection, data directories, proxies, taskbar icons, and sign-in troubleshooting |
| [Instance migration](docs/login-migration.md) | Exporting and importing profiles, updating credentials, and compatibility |
| [Assistant setup](docs/assistant-v1.md#本地运行) | Model providers, tools, and approvals |
| [Privacy policy](docs/privacy-policy.md) | Local storage, network requests, and data sharing |

Migration packages can contain credentials that restore access to an account. Store the password separately from the package. When you use the assistant, your configured model provider may receive conversations, attachments, and tool results.

## Local development

On Windows x64, install Git, Node.js 22.13 or later, pnpm 12.16.1, Rust 1.90 or later with the MSVC toolchain, Visual Studio C++ Build Tools, and WebView2.

```powershell
git clone https://github.com/AceGain/multi-awe.git
Set-Location multi-awe
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` builds the assistant service, starts Vite, and opens the Tauri desktop window. Press `F12` to open WebView2 DevTools.

| Command from the repository root | Purpose |
| --- | --- |
| `pnpm typecheck` | Check TypeScript types |
| `pnpm test` | Run shared package, client, and assistant tests |
| `pnpm test:engine` | Run Rust engine tests, skipping live app tests by default |
| `pnpm --filter @multi-awe/client test:ui` | Run browser tests with a simulated desktop API |
| `pnpm build` | Check the shared package and build the assistant and client |
| `pnpm desktop:build` | Build the Windows installer |

Packaging requires an x64 Node.js distribution with its `LICENSE` file next to `node.exe`. See the [Windows build and release guide](docs/windows-release.md) for the full process.

### Project structure

```text
apps/client/       React 19, TypeScript, Astryx, and Vite client
apps/desktop/      Tauri desktop window, system integration, and installer
apps/agent/        Local assistant service built with Mastra
packages/engine/   Rust instance manager and Windows integration
packages/shared/   Communication types, form validation, and display utilities
tests/             Shared model tests and Windows verification scripts
```

<details>
<summary>Additional commands and design documents</summary>

- After changing the Rust communication models, run `pnpm types:generate` to regenerate the TypeScript types.
- After updating the icon library, run `pnpm icons:generate` to regenerate the ICO files or `pnpm icons:generate --check` to verify the existing files.
- `pnpm test:windows` uses isolated directories and simulated processes. The three commands below start and stop real instances of ChatGPT, Antigravity, and Claude Desktop, respectively. Install the corresponding app before running each test.

```powershell
pnpm test:windows:live
cargo test -p multi-awe-engine --test antigravity_live -- --ignored
cargo test -p multi-awe-engine --test claude_live -- --ignored
```

[Product design](docs/business-design-v1.md) · [Desktop layout](docs/sidebar-layout.md) · [Rust architecture](docs/rust-refactor.md) · [Refactoring audit](docs/refactor-audit.md) · [Profile directory checks](docs/profile-directory-guard.md)

</details>

## Contributing

We welcome [bug reports and suggestions](https://github.com/AceGain/multi-awe/issues) and [pull requests](https://github.com/AceGain/multi-awe/pulls).

- For bug reports, include the versions of Windows, MultiAWE, and the affected app, along with steps to reproduce the issue and the expected and actual results.
- For pull requests, describe the problem, explain your changes, and list the tests you ran.
- Keep credentials, API keys, migration packages, private conversations, and unredacted logs out of public reports and contributions.

## License and acknowledgments

MultiAWE is released under the [MIT License](LICENSE). It uses the [Astryx settings template](apps/client/public/licenses/astryx.txt), [Lobe Icons](apps/client/public/licenses/lobe-icons.txt), and the [Tauri installer template](apps/desktop/src-tauri/nsis/TAURI-LICENSE-MIT).

MultiAWE is an independent open-source project with no affiliation to the vendors of the apps it manages. Third-party code, fonts, artwork, and trademarks belong to their respective owners.
