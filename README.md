# Claude Switcher

Multi-account manager for Claude Desktop. Switch profiles, track usage, lean backups, and check for updates from GitHub Releases.

[![Watch the Claude Switcher demo](https://img.youtube.com/vi/xgNLRF_CWqw/maxresdefault.jpg)](https://youtu.be/xgNLRF_CWqw)

▶ **[Watch the 96-second demo](https://youtu.be/xgNLRF_CWqw)** — every Claude account, one click away. No sign-out.

## Download

All installers are on **[Releases](https://github.com/sumanengbd/claude-switcher/releases/latest)**.

| Platform | File |
| --- | --- |
| Windows 10/11 | `Claude-Switcher-Setup-<version>.exe` (or the Portable `.exe`) |
| macOS — Apple Silicon (M1–M4) | `Claude-Switcher-<version>-mac-arm64.dmg` |
| macOS — Intel | `Claude-Switcher-<version>-mac-x64.dmg` |

### First launch on macOS

The Mac build is ad-hoc signed but not notarized by Apple, so Gatekeeper blocks the first open:

1. Open the DMG and drag **Claude Switcher** into **Applications**.
2. Open it once (you'll see a warning), then go to **System Settings → Privacy & Security** and click **Open Anyway**.

Or, in Terminal:

```bash
xattr -dr com.apple.quarantine "/Applications/Claude Switcher.app"
```

On first usage refresh macOS may ask to let `security` read **Claude Safe Storage** from your Keychain — click **Always Allow** to see live 5h / 7d usage (otherwise the app falls back to Claude's local usage history).

## How it works

| | Windows | macOS |
| --- | --- | --- |
| Claude Desktop data | `%APPDATA%\Claude` (junction) | `~/Library/Application Support/Claude` (symlink) |
| Engine | `ClaudeSwitch.ps1` (PowerShell) | `lib/claude-engine.js` (Node) |
| Claude Code login | `~/.claude/.credentials.json` | Keychain item `Claude Code-credentials` |
| Hotkeys | Ctrl+Alt+1…9 | ⌘⌥1…9 |

Profiles live in `~/.claude-switch` on both platforms.

## Develop

```bash
npm install
npm start
```

## Build & publish

Push a version tag — GitHub Actions builds Windows and macOS (arm64 + x64), publishes the Release, and updates `release/version.json` (the in-app update feed):

```bash
# bump "version" in package.json first
git commit -am "Release vX.Y.Z"
git tag vX.Y.Z
git push origin main vX.Y.Z
```

Local builds: `npm run dist` (Windows) · `npm run dist:mac` (on a Mac).

See [SHARE.md](SHARE.md) for the full release checklist.
