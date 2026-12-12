# Share & update Claude Switcher (GitHub Releases)

## 1) Build the installer

```powershell
cd C:\Users\Suman\Desktop\claude-account-switch
npm install
npm run dist
```

Artifacts land in `dist\<version>\upload\`:

- `Claude-Switcher-Setup-<version>.exe`
- `version.json`

## 2) Publish a GitHub Release

```powershell
# first time only
gh auth login
gh repo create claude-switcher --public --source=. --remote=origin --push

# every version
$ver = (Get-Content package.json | ConvertFrom-Json).version
gh release create "v$ver" "dist\$ver\upload\Claude-Switcher-Setup-$ver.exe" `
  --title "Claude Switcher v$ver" `
  --notes "See release/version.json"
git add release/version.json update-config.json
git commit -m "release: v$ver"
git push
```

Users download from:

https://github.com/sumanengbd/claude-switcher/releases

## 3) In-app Check update

Updates use **GitHub only** (bundled `update-config.json`). Do not use Supabase — the Setup exe is ~80MB and exceeds the free 50MB Storage limit. Legacy Supabase URLs in Settings are ignored automatically.

Feed:

`https://raw.githubusercontent.com/sumanengbd/claude-switcher/main/release/version.json`

`downloadUrl` must be the Release asset, e.g.:

`https://github.com/sumanengbd/claude-switcher/releases/download/v1.2.5/Claude-Switcher-Setup-1.2.5.exe`

## 4) New version checklist

1. Bump `"version"` in `package.json` (`server.js` reads it automatically).
2. Commit and push to `main`.
3. `git tag vX.Y.Z && git push origin vX.Y.Z`
4. GitHub Actions (`.github/workflows/release.yml`) builds:
   - Windows Setup + Portable `.exe`
   - macOS `.dmg` + `.zip` for Apple Silicon (`arm64`) and Intel (`x64`), ad-hoc signed
5. The workflow publishes the Release, then commits `release/version.json` with per-platform links
   (`downloads["win32-x64" | "darwin-arm64" | "darwin-x64"]`). `downloadUrl` stays the Windows `.exe`
   so older Windows builds keep updating.
6. Friends click **Check update** → Windows opens the installer; macOS downloads the `.dmg` to Downloads and opens it.

Profiles stay under `~/.claude-switch` (Windows: `%USERPROFILE%\.claude-switch`).

## macOS

- Build locally on a Mac: `npm run dist:mac` (outputs `dist/<version>/Claude-Switcher-<version>-mac-{arm64,x64}.{dmg,zip}`).
- `scripts/after-pack.js` ad-hoc signs the app so it runs on Apple Silicon. It is not notarized:
  first open needs **System Settings → Privacy & Security → Open Anyway** (or `xattr -dr com.apple.quarantine "/Applications/Claude Switcher.app"`).
- Claude data path on Mac: `~/Library/Application Support/Claude` (managed as a symlink into the active profile).
- Claude Code credentials on Mac live in the Keychain (`Claude Code-credentials`); Claude Switcher saves/restores them per profile.
