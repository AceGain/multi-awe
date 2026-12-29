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
- **Sign-in maintenance** — Let the official ChatGPT, Antigravity or Claude desktop client manage sign-in. Turn on scheduling to select instances and choose whether to back up login credentials locally before launch. MultiAWE skips active instances and stops the ones it starts after five minutes unless you take over. Scheduling is off by default.
- **Automation** — Use the bundled Rust CLI and [MultiAWE Skill](skills/multiawe/SKILL.md) with a local AI client or PowerShell. Approve sensitive actions in the desktop app.

## Quick start

1. Install the official desktop apps you want to manage on **Windows x64**.
2. Download `MultiAWE_<version>_x64-setup.exe` from [GitHub Releases](https://github.com/AceGain/multi-awe/releases/latest), run it, and select **Install** or **Update**.
3. Open MultiAWE. The default language is Simplified Chinese. To switch to English, go to **设置 → 常规 → 界面语言** and select **English (US)**.
4. Open **Instances**. On first launch, MultiAWE adds one **source instance** for each app it detects. This instance uses the app’s existing data and sign-in session.
5. To use another account, select **Add instance** in the sidebar, choose the app, and select **New instance**. Enter a name, check **Start after saving**, and click **Save instance**. Sign in to the other account in the new window.

If an app is missing, go to **Settings → Instances** and select **Detect again**. If you already have an independent profile or an encrypted migration package, you can [link existing data](docs/user-guide.md#接入历史实例) or [import a package](docs/login-migration.md#导入实例).

> [!NOTE]
> Windows may show “Unknown publisher” because the installer currently lacks an Authenticode signature. Download it from this repository’s release page. In-app updates verify signatures for both the installer and the version. To check for updates, open **Settings → About**. See the [code signing policy](docs/code-signing-policy.md) for details.

## Documentation

The detailed guides are available in Chinese.

| Guide | Topics |
| --- | --- |
| [User guide](docs/user-guide.md) | App detection, data directories, proxies, taskbar icons, and sign-in troubleshooting |
| [Instance migration](docs/login-migration.md) | Exporting and importing profiles, updating credentials, and compatibility |
| [Sign-in maintenance (Chinese)](docs/login-maintenance.md) | Scheduling, takeovers, credential backups and troubleshooting |
| [CLI and external AI](docs/cli.md) | [Commands](skills/multiawe/references/commands.md), workflows and local approvals |
| [Privacy policy](docs/privacy-policy.md) | Local storage, network requests, and data sharing |

Store migration passwords separately from their packages. External tools can see command output. Only give local shell access to tools you trust.

## Local development

On Windows x64, install Git, [mise](https://mise.jdx.dev/), Rust 1.90 or later with the MSVC toolchain, Visual Studio C++ Build Tools, and WebView2.

```powershell
git clone https://github.com/AceGain/multi-awe.git
Set-Location multi-awe
mise install
pnpm install --frozen-lockfile
pnpm run dev
```

Activate mise in your shell or prefix commands with `mise exec --`. The project pins Node.js 26.15.1, pnpm 12.30.1 and the Rust Tauri CLI 2.12.4 in `mise.toml`.

`pnpm run dev` starts Vite and opens the Tauri desktop window. Press `F12` to open WebView2 DevTools.

| Command from the repository root | Purpose |
| --- | --- |
| `pnpm run typecheck` | Check TypeScript types |
| `pnpm run test` | Run shared and client tests |
| `pnpm run test:engine` | Run Rust engine tests, skipping live app tests by default |
| `pnpm run test:ui` | Run browser tests with a simulated desktop API |
| `pnpm run build` | Check the shared package and build the client |
| `pnpm run test:cli` | Test the Rust command parser and protocol |
| `pnpm run desktop:build` | Build the Windows installer |

The installer bundles the manager, `cli/mawe.exe` and `skills/multiawe`. Copy the CLI and Skill paths from **Settings → AI integrations**. Run `mawe instance list --json` using the installed CLI, or opt into user PATH registration with `/ADDPATH` during installation. End users need no JavaScript runtime. See the [Windows build and release guide](docs/windows-release.md).

### Project structure

```text
apps/client/       React 19, TypeScript, Astryx, and Vite client
apps/desktop/      Tauri desktop window, system integration, and installer
apps/cli/          Rust console client (mawe.exe)
packages/cli-protocol/  Versioned commands and Windows named pipes
skills/multiawe/   Official Skill for external AI clients
packages/engine/   Rust instance manager and Windows integration
packages/shared/   Communication types, form validation, and display utilities
tests/             Shared model tests and Windows verification scripts
```

<details>
<summary>Additional commands and design documents</summary>

- After changing the Rust communication models, run `pnpm run types:generate` to regenerate the TypeScript types.
- After updating the icon library, run `pnpm run icons:generate` to regenerate the ICO files or `pnpm run icons:generate --check` to verify the existing files.
- The generated Astryx theme configuration is checked in. To change themes, run `pnpm --dir apps/client dlx --allow-build='!@astryxdesign/cli,!esbuild' @astryxdesign/cli@0.7.17 theme --help` to see the available commands.
- `pnpm run test:windows` uses isolated directories and simulated processes. The three commands below start and stop real instances of ChatGPT, Antigravity, and Claude Desktop, respectively. Install the corresponding app before running each test.

```powershell
pnpm run test:windows:live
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

MultiAWE is released under the [MIT License](LICENSE). It uses the [Astryx settings template](apps/client/public/licenses/astryx.txt), [Figtree font](apps/client/public/licenses/figtree.txt), [Lobe Icons](apps/client/public/licenses/lobe-icons.txt), and the [Tauri installer template](apps/desktop/src-tauri/nsis/TAURI-LICENSE-MIT).

MultiAWE is an independent open-source project with no affiliation to the vendors of the apps it manages. Third-party code, fonts, artwork, and trademarks belong to their respective owners.
