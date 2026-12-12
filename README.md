# Claude Switcher

Multi-account manager for Claude Desktop (Windows). Switch profiles, track usage, lean backups, and check for updates from GitHub Releases.

## Download

Latest installer: **[Releases](https://github.com/sumanengbd/claude-switcher/releases)**

Direct (v1.2.5): [Claude-Switcher-Setup-1.2.5.exe](https://github.com/sumanengbd/claude-switcher/releases/download/v1.2.5/Claude-Switcher-Setup-1.2.5.exe)

## Develop

```powershell
npm install
npm start
```

## Build & publish

```powershell
npm run dist
gh release create v1.2.5 dist\1.2.5\upload\Claude-Switcher-Setup-1.2.5.exe --title "v1.2.5" --notes "Release notes"
```

See [SHARE.md](SHARE.md) for the full release checklist.
