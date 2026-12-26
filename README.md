# dsh-pluginupdate-helper

**English** | [简体中文](./README.zh-CN.md)

DeepSeek Harness bundle version and update center.

`dsh-pluginupdate-helper` adds a **Versions & Updates** tab to the DSH **Plugins** page. It lists installed bundles and DSH-shipped official bundles, marks available updates, checks for updates at every DSH startup, and lets you update, install, remove, enable, and disable bundles through the native DSH plugin manager.

## Table of Contents

- [Security and scope](#security-and-scope)
- [Background](#background)
- [Installation](#installation)
- [Usage](#usage)
- [Configuration and data](#configuration-and-data)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [License](#license)

## Security and scope

- Version discovery, list inspection, and Git detection are read-only.
- Every install, update, removal, enable, and disable action is explicitly started from the UI and executed by the native DSH `pluginManager`. The updater does not bypass it or directly edit the DSH profile or bundle configuration files.
- The plugin never runs `git clone`, `fetch`, `pull`, or `checkout`, and never installs or updates a bundle from Git. Optional Git detection only runs `git ls-remote --exit-code <remote> HEAD`.
- When pnpm requests approval for build scripts, the job stops at the current item and shows only the exact package names reported by DSH. Confirming continues the item; rejecting fails it.
- After an operation that requires a restart, queued items that were not started are marked as not executed. They are not replayed automatically after the restart.
- Local settings, including an optional Git proxy that may contain credentials, are stored at `$DSH_HOME/plugins-updater/settings.json`. If `DSH_HOME` is unset, the default is `~/.dsh/plugins-updater/settings.json`. A saved proxy is write-only: it is never echoed in snapshots or the UI, and errors show only a redacted address. Restrict access to this file appropriately.

## Background

DSH's plugin manager installs and activates bundles but does not provide a unified version and update view for every installed bundle. This plugin fills that gap without replacing the native manager:

- two release channels (`stable` and `beta`) and on-demand version checks;
- an update check at each DSH startup with a bottom-right reminder when updates are available;
- serial update, install, removal, enable, and disable jobs with live per-item status;
- read-only Git commit detection for Git-sourced bundles that pin a full commit; and
- a built-in filter for bundles shipped with DSH, which are managed separately from registry packages.

The updater never updates itself automatically. When a newer version of `dsh-pluginupdate-helper` is found, the UI only offers a manual path through the native plugin details page.

## Installation

### Requirements

- DSH `>=0.3.0-rc.4 <0.4.0` with the Web UI.
- Node.js 22 or newer for development and tests. A normal DSH installation uses DSH's own runtime.
- No build step and no additional runtime npm dependencies.

### Install in DSH

1. Start DSH and open **Plugins**.
2. Select **Add plugin**.
3. Provide a source:
   - **Local checkout:** enter the absolute path of this repository, or run `npm pack` in the repository and select the generated `.tgz`.
   - **Registry:** if the package is published to a registry configured for DSH, enter `dsh-pluginupdate-helper`.
4. Select **Install**, then **Enable now** when prompted. If it is not enabled automatically, enable `dsh-pluginupdate-helper` from **Plugins → Installed**.
5. Open **Plugins → Versions & Updates**. The startup check runs on the next DSH start; in the current session, use **Check for updates** in the tab.

As a CLI alternative, pass the same package source to `dsh plugin add`:

```sh
# macOS / Linux
dsh plugin add /absolute/path/to/dsh-plugins-updater
```

```powershell
# Windows
dsh plugin add D:\path\to\dsh-plugins-updater
```

### Verify the installation

The new **Versions & Updates** tab should be visible after the plugin is enabled. Opening it should show the installed bundle list and the current update channel. For a development checkout, also run the test and check commands under [Development](#development).

## Usage

The controls inside the updater tab are currently labelled in Chinese. Captions below are quoted as they appear in the UI, followed by an English gloss where useful.

### Versions and Updates tab

- **Update channel** (`更新通道`): choose **Stable** (`稳定版`, default) or **Beta** (`测试版`). The selection is saved and applies to subsequent registry version checks.
- **Actions**: **Refresh list** (`刷新列表`) rereads DSH's bundle inventory; **Check for updates** (`检查更新`) queries the configured channel; **Check Git updates** (`检查 Git 更新`) runs the optional read-only Git check; **Batch install** (`批量安装…`) opens the multi-package dialog; **Update all** (`全部更新`) queues registry updates only.
- **Filters and search**: use **All** (`全部`), **Updates** (`可更新`), **Enabled** (`已启用`), or **Disabled** (`已关闭`), or search by bundle name and description. **Show DSH-shipped (N)** (`显示 DSH 自带 (N)`) controls whether bundles shipped with DSH are included (shown by default). Unchecking it also removes hidden bundles from the current selection.
- **List**: columns show the bundle, current version, latest/target version, check status, details, and available actions. A bundle name or **Details** (`详情`) opens the native plugin detail page.
- **Scope**: the list includes profile-installed bundles and DSH-shipped official bundles. Shipped bundles carry a `DSH` badge and, when enabled, a **Built-in** (`内置`) status; they are not checked against the registry and have no automatic update path. They can still be enabled or disabled through the native manager when allowed.
- **This plugin**: `dsh-pluginupdate-helper` carries the **This plugin** (`本插件`) badge. A new version is shown as **Manual update** (`手动更新`) and only opens the native detail page; it is never included in automatic updates.
- **Row actions**: registry-updatable bundles show **Update** (`更新`) with the exact target version. Git-detected updates show **Go to details** (`去详情`). Other actions are **Enable** (`启用`), **Disable** (`关闭`), and **Delete** (`删除`). Items that DSH does not allow the updater to change appear as **DSH managed** (`DSH 托管`).

### Startup reminder

At each DSH startup the updater checks profile-installed bundles for registry updates. When **Check for Git updates at startup** is enabled in Git settings, a read-only Git check runs after the registry check. If something is available, a reminder appears in the bottom-right corner:

- **Update all (N)** starts one serial job for the available registry updates;
- **Open Plugins** opens the updater tab;
- clicking a bundle opens its native detail page; and
- dismissing the reminder hides it without changing anything.

The startup check runs once per DSH process and shows the reminder when it finds something actionable. Dismissing the reminder hides it; running **Check for updates**, **Check Git updates**, or changing the channel can show it again when that check finds actionable items.

### Live task progress

The host runs update, install, removal, enable, and disable jobs one at a time. The corner reminder and the job card in the tab show the current item, stage, operation, progress, and final success or failure. Closing the reminder does not stop the job. **Cancel remaining items** (`取消剩余项目`) stops scheduling queued entries; a native operation that has already reached a non-interruptible phase may still finish.

### Plugin details

Select a bundle name or **Details** (`详情`) in the list to open the native plugin details page for that bundle. This works for updateable bundles as well, so you can inspect a package before choosing **Update** (`更新`). Self-updates, Git detections, and bundles that the updater cannot manage are handled on that native page.

### Batch operations

- Select bundles with checkboxes, then use the batch bar to enable, disable, or delete all selected eligible bundles. Deletion asks for confirmation.
- Bundle installation opens a dialog that accepts one npm package spec per line, or comma-separated specs. Each spec is limited to 512 characters and a batch to 30 entries. Specs beginning with `-` are rejected. Run **Preflight specs** (`预检规格`) to validate installability, then install the accepted entries.
- Batch actions only include bundles that DSH reports as toggleable or removable. Built-in and self items without those capabilities are excluded from bulk changes.

### Build-script approvals

If pnpm requires approval for dependency build scripts, the job stops at the current item and shows only the exact package names returned by DSH. Confirming allows that exact set and continues; rejecting fails the current item. A stalled approval does not silently time out or auto-approve.

### Git update detection (optional)

Git detection is disabled by default. Open **Git update settings** (`Git 更新设置`) in the tab, then enable **Check for Git updates at startup** (`启动时检查 Git 更新`), or run **Check Git updates** (`检查 Git 更新`) at any time.

- It recognizes HTTPS and SSH Git sources that explicitly pin a full commit; it does not guess repository URLs.
- It only calls `git ls-remote --exit-code <remote> HEAD` and compares the remote HEAD with the pinned commit. It does not fetch, pull, check out, or install anything.
- A detected commit is shown in the list and in the corner reminder. Git detections are not counted in **Update all**; use **Go to details** (`去详情`) to update manually on the native page.
- A saved Git proxy applies only to HTTP(S) Git remotes. It does not control SSH or `git://` and does not change the system Git configuration.

## Configuration and data

| Setting | UI location | Default | Notes |
| --- | --- | --- | --- |
| Update channel (`channel`) | **Update channel** (`更新通道`) | `stable` | `stable` or `beta`; used by registry version checks. |
| Startup Git check (`gitStartup`) | **Git update settings → Check for Git updates at startup** | Off | Runs read-only Git detection after the startup registry check when enabled. |
| Git HTTP(S) proxy (`gitProxy`) | **Git update settings → Git proxy (optional)** (`Git 代理（可选）`) | Unset | Write-only. Saved proxies are redacted in the UI and errors. Affects only Git HTTP(S) remotes. |

Settings live in `$DSH_HOME/plugins-updater/settings.json` (default: `~/.dsh/plugins-updater/settings.json`). The file is separate from the DSH profile. Changes to installed bundles are performed by DSH's native `pluginManager`, not by editing the profile configuration directly.

To replace an existing proxy, enter a new address in the proxy field and save it again. To clear it, use **Clear saved proxy** (`清除已保存代理`). The proxy may contain credentials, so protect the settings file accordingly.

## Development

Run the test suite and static checks from the repository root:

```sh
npm test
npm run check
```

The runtime is plain JavaScript: Node.js ESM for the host and shared modules, and a browser module loaded through `window.__ModuleLoader__` for the UI. There is no build step. The host service is named `pluginsUpdater`; the client mounts its typed boundary through Typert remote calls.

### Project layout

| Path | Responsibility |
| --- | --- |
| [`lib/shared/logic.js`](./lib/shared/logic.js) | Pure helpers for version comparison, channel selection, filtering, and text processing. |
| [`lib/shared/git.js`](./lib/shared/git.js) | Pure Git source parsing, proxy validation/redaction, and environment isolation helpers. |
| [`lib/host/checker.js`](./lib/host/checker.js) | Startup check orchestration, registry version-query scheduling, and notice deduplication. |
| [`lib/host/git-checker.js`](./lib/host/git-checker.js) | Read-only `git ls-remote` detection with timeout, concurrency, and output limits; result classification and credential redaction. |
| [`lib/host/settings.js`](./lib/host/settings.js) | Fault-tolerant reads and serialized writes for the settings file. |
| [`lib/index.js`](./lib/index.js) | Host plugin: native `pluginManager` integration, task queue, build-script approvals, and restart boundaries. |
| [`lib/client.js`](./lib/client.js) | Updater tab, batch dialogs, corner reminder, plugin navigation, and live job notifications. |
| [`locale/zh.json`](./locale/zh.json), [`locale/en.json`](./locale/en.json) | Plugin Manager metadata: tab title and description in Chinese and English. |
| [`scripts/check.mjs`](./scripts/check.mjs), [`test/`](./test/) | Static checks and automated tests for shared logic, host services, settings, Git detection, and reminders. |
| [`cordis.patch.yml`](./cordis.patch.yml), [`icon.svg`](./icon.svg), [`package.json`](./package.json) | Bundle composition patch, icon, exports, and package metadata. |

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The **Versions & Updates** tab is missing | Confirm that `dsh-pluginupdate-helper` is installed and enabled in **Plugins → Installed**, that the DSH version is supported, and then reload or restart DSH. |
| No startup update reminder appears | The startup check only shows a reminder when an update is available. Run **Check for updates** to check on demand. Git detection is off by default. |
| A shipped, Git, or self bundle has no **Update** button | Shipped bundles are built-in and not updated from the registry; this plugin never updates itself automatically; Git checks are read-only. Use the native details page for manual updates where offered. |
| Git updates are not detected | Enable the optional Git check or run **Check Git updates**. Only HTTPS/SSH sources pinned to a full commit are recognized; configure a Git proxy if the HTTP(S) remote requires one. |
| A job is waiting for approval | DSH/pnpm is requesting build-script approval. Review the exact package names in the task card, then confirm to continue or reject to fail the current item. |
| Remaining updates did not resume after a restart | Items that had not started when a restart became necessary are marked as not executed by design. Start the update again after DSH is back. |
| The saved proxy cannot be read back | This is intentional: the proxy is write-only. Enter a new address to replace it or use **Clear saved proxy**. |

## Contributing

Bug reports and pull requests are welcome in the [dsh-plugins-updater repository](https://github.com/Blackwindy2333/dsh-plugins-updater). Before submitting a change:

1. Run `npm test` and `npm run check`.
2. Keep shared logic, host behavior, and UI behavior in their respective modules, and add regression tests when behavior changes.
3. Use a descriptive commit prefix such as `feat.`, `fix.`, or `docs.`.
4. Update both [`README.md`](./README.md) and [`README.zh-CN.md`](./README.zh-CN.md) when behavior or setup steps change.

## License

This project is licensed under the GNU General Public License v3.0 only (SPDX: `GPL-3.0-only`). See [`LICENSE`](./LICENSE) for the full text.
