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

1. Bump `"version"` in `package.json` (and `server.js` `APP_VERSION`).
2. `npm run dist`
3. `gh release create vX.Y.Z ...` with the new Setup exe
4. Commit + push updated `release/version.json`
5. Friends click **Check update** → Download & install

Profiles stay under `~/.claude-switch` (Windows: `%USERPROFILE%\.claude-switch`).

## macOS

Pushing a `v*` tag runs `.github/workflows/release.yml`, which builds the Mac `.dmg` on GitHub’s macOS runners and attaches it to the Release (unsigned — first open via right-click → Open).

Locally on a Mac: `npm run dist:mac`

Claude data path on Mac: `~/Library/Application Support/Claude`.
