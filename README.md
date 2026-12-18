# dsh-update-check

[简体中文](README.zh.md) · English

> Modified from [darianzes/dsh-plugin-update-hub](https://github.com/darianzes/dsh-plugin-update-hub) (MIT) — thanks to the original author.

A DeepSeek Harness (DSH) plugin that checks **versions and DSH compatibility** of your installed plugins: it shows the running DSH version and each plugin's supported DSH range, and pre-selects the newest plugin version compatible with your current DSH.

## Install (CLI)

```sh
# once per machine, if you don't have the DSH CLI yet (Node >= 22.13)
npm i -g @deepseek-ai/dsh

# install into the profile you launch (replace `web` with yours)
dsh plugin --profile web add github:qingpingwan/dsh-update-check
```

Restart DSH and open the web UI: the sidebar now shows **插件和更新** (Plugins & Updates); open it and switch to the **插件更新** (Plugin updates) tab.

Update this plugin itself:

```sh
dsh plugin --profile web add github:qingpingwan/dsh-update-check
```

> The Desktop app's `desktop` profile is owned by the application; install from Plugins → Discover inside the app instead.

## What it does (the short version)

Only **third-party plugins** are listed (built-in plugins ship with DSH and cannot be upgraded independently, so they are excluded). The last check result is shown immediately on opening — no need to wait for a fresh check:

1. **Installed version's DSH upper bound** — each row shows one short "最高支持 DSH x.y.z" label; long `||` ranges are collapsed, with the full expression behind a 详情 toggle.
2. **Every candidate version's DSH range** — the version dropdown marks each entry "compatible / incompatible with current DSH" plus its concrete supported range.
3. **Current DSH version** — the banner shows the running DSH version for comparison against each candidate's supported range.
4. **Compatible-first default** — the dropdown pre-selects the newest version compatible with your current DSH (marked "推荐"), not blindly the newest; when no candidate is compatible nothing is pre-selected.
5. **Cached results** — the last sweep is saved locally and restored on reopen; a fresh auto-check only runs when results are missing or older than 6 hours. The **检查更新** button always forces a fresh sweep of every updatable plugin, even when cached results are already complete.
6. **Batch update** — queues every upgradable plugin at its default target, installs one at a time with live progress; the queue is memory-only.
7. Search, paging (10/20/50); git/link installs are labelled and left alone.

Updates use DSH's official plugin manager, which stops and removes the old version before installing the new one. With hot module replacement enabled, direct overwrite installation is refused because the old plugin must be unregistered before its replacement can load. If installation fails, the manager attempts to restore the previous version.

This plugin itself puts **no upper bound** on DSH (`engines.dsh: "*"`).

## Development

```sh
npm test   # host route / semver range engine / client render smoke tests, no external deps
```

## License

MIT (includes the upstream dsh-plugin-update-hub MIT license, see [LICENSE](LICENSE))