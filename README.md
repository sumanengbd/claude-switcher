# Claude Switcher

Multi-account manager for Claude Desktop. Switch profiles, track usage, lean backups, and check for updates from GitHub Releases.

🌐 **Website:** [sumanengbd.github.io/claude-switcher](https://sumanengbd.github.io/claude-switcher/): features, FAQ, the latest download and a form to report issues.

[![Watch the Claude Switcher demo](https://img.youtube.com/vi/xgNLRF_CWqw/maxresdefault.jpg)](https://youtu.be/xgNLRF_CWqw)

▶ **[Watch the 96-second demo](https://youtu.be/xgNLRF_CWqw)** — every Claude account, one click away. No sign-out.

## Download

Get the latest version from the **[website](https://sumanengbd.github.io/claude-switcher/#download)** or **[Releases](https://github.com/sumanengbd/claude-switcher/releases/latest)**.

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

## Command-line tool

Settings → **Terminal command → Install** puts `cswitch` on your PATH (the app must be running):

```bash
cswitch status              # accounts, usage and reset times
cswitch use work            # switch Claude Desktop (names can be shortened)
cswitch best                # switch to the account with the most room left
cswitch code . -a client    # open Claude Code in a folder (project rules pick the account)
cswitch capacity            # room left across all accounts
cswitch backup              # back up every account now
```

## Highlights in 1.3.1

- **Schedules**: `Mon-Fri 09:00-18:00 => Work` switches accounts on a timetable; auto-switch can also spend the capacity that resets soonest first.
- **Account locks**: Windows Hello or Touch ID before switching to, opening or exporting a locked account.
- **Sessions**: search inside Claude Code conversations and resume one in any account.
- **Project rules by git remote**: `git:github.com/acme/* => Client`.
- **Shared Claude Code setup**: copy CLAUDE.md, settings, MCP servers and agents/commands/skills into every account.
- **Move to another computer**: one encrypted file with every account, setting and rule.
- Health check **Fix** buttons, verified backups with encrypted cloud copies, weekly report CSV/PDF with week-over-week comparison, plan renewal reminders, tray usage gauges, background updates, in-app feedback.

## How it works

| | Windows | macOS |
| --- | --- | --- |
| Claude Desktop data | `%APPDATA%\Claude` (junction) | `~/Library/Application Support/Claude` (symlink) |
| Engine | `ClaudeSwitch.ps1` (PowerShell) | `lib/claude-engine.js` (Node) |
| Claude Code login | `~/.claude/.credentials.json` | Keychain item `Claude Code-credentials` |
| Hotkeys | Ctrl+Alt+1…9 | ⌘⌥1…9 |

Profiles live in `~/.claude-switch` on both platforms.

## Privacy: anonymous usage stats

So we know how many people install and use Claude Switcher, the app sends at most one small ping a day with:
a random install ID (made on your PC), app version, OS, CPU type and **how many** accounts you have.
From version 1.3.2 it also includes your system version, language, country, installer or portable, and which features are switched on (names only, never their contents).
It never sends emails, account names, usage or sign-in data. Turn it off in **Settings → Share anonymous usage stats**.
Your city is never recorded and IP addresses are not stored: to block spam, the server keeps only a salted one-way fingerprint of the sender for up to 2 days.

Maintainers: the database setup is in `supabase/telemetry.sql`. Put the project's public anon key in with
`node scripts/set-telemetry-key.js <anon key>`. The phone dashboard is `docs/stats/` (it asks for the private key in the `cs_admin` table).

The website is `docs/index.html`, served by GitHub Pages from the `docs` folder on `main`. Its download buttons and version
number read the latest GitHub release when the page loads, so publishing a release updates the site with no edits.
The contact form saves messages with `cs_contact` (setup in `supabase/contact.sql`, run after `telemetry.sql`), limited to
5 per sender per hour and 100 a day in total. Read them under **Messages** on the stats page, which needs the stats key.
The database drops malformed pings, limits new installs per sender (20/day) and in total (500/hour), and
locks out a sender for 30 seconds after 5 wrong stats keys within 2 minutes. Stats keys must be at least 10 characters.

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
