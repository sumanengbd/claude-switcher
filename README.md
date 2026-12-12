# Claude Switcher

Multi-account manager for Claude Desktop. Switch profiles, track usage, lean backups, and check for updates from GitHub Releases.

**Platforms**
- **Windows** — fully supported (Setup.exe on GitHub Releases)
- **macOS** — Node engine + symlinks; `.dmg` is built by GitHub Actions on `macos-latest` (unsigned — right-click → Open the first time)

## Download

Latest installer: **[Releases](https://github.com/sumanengbd/claude-switcher/releases)**

Direct (v1.2.9): [Claude-Switcher-Setup-1.2.9.exe](https://github.com/sumanengbd/claude-switcher/releases/download/v1.2.9/Claude-Switcher-Setup-1.2.9.exe)

macOS DMG (from CI): [Claude-Switcher-1.2.9-mac.dmg](https://github.com/sumanengbd/claude-switcher/releases/download/v1.2.9/Claude-Switcher-1.2.9-mac.dmg)

## Develop

```powershell
npm install
npm start
```

## Build & publish

```powershell
npm run dist
git tag v1.2.9
git push origin v1.2.9
# GitHub Actions builds Windows + macOS and publishes the Release
```

See [SHARE.md](SHARE.md) for the full release checklist.
