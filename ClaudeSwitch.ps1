#Requires -Version 5.1
<#
.SYNOPSIS
  Claude Account Switcher for Windows (Switchly-style).

.DESCRIPTION
  Unofficial tool. Saves isolated Claude Desktop profiles and switches between
  them without signing out / re-entering email codes.

  Also pairs each profile with Claude Code CLI credentials (.credentials.json).

.NOTES
  Not affiliated with Anthropic. Never use Claude's "Sign out" to change accounts
  while using this tool — that can invalidate the saved session.
#>

[CmdletBinding()]
param(
    [ValidateSet('gui', 'menu', 'status', 'list', 'add', 'switch', 'rename', 'remove', 'adopt', 'open', 'json', 'import', 'setmeta', 'sessions', 'stop', 'transfer-sessions')]
    [string]$Action = 'gui',

    [string]$Name,
    [string]$NewName,
    [string]$Color,
    [string]$Label,
    [ValidateSet('fresh', 'import')]
    [string]$Source = 'fresh',
    [switch]$IncludeCode,
    [switch]$NoLaunch,
    [switch]$Force
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------------------
# Paths / state
# ---------------------------------------------------------------------------

$Script:StoreRoot = Join-Path $env:USERPROFILE '.claude-switch'
$Script:ProfilesRoot = Join-Path $Script:StoreRoot 'profiles'
$Script:ConfigPath = Join-Path $Script:StoreRoot 'config.json'
$Script:LogPath = Join-Path $Script:StoreRoot 'claude-switch.log'
$Script:ClaudeCodeCreds = Join-Path $env:USERPROFILE '.claude\.credentials.json'
$Script:AppUserModelId = 'Claude_pzs8sxrjxfjjc!Claude'

function Write-Log {
    param([string]$Message, [string]$Level = 'INFO')
    $line = '{0:yyyy-MM-dd HH:mm:ss} [{1}] {2}' -f (Get-Date), $Level, $Message
    try {
        if (-not (Test-Path $Script:StoreRoot)) {
            New-Item -ItemType Directory -Force -Path $Script:StoreRoot | Out-Null
        }
        Add-Content -Path $Script:LogPath -Value $line -Encoding UTF8
    } catch {}
    if ($Level -eq 'ERROR') {
        Write-Host $Message -ForegroundColor Red
    } elseif ($Level -eq 'WARN') {
        Write-Host $Message -ForegroundColor Yellow
    } else {
        Write-Host $Message
    }
}

function Ensure-Store {
    New-Item -ItemType Directory -Force -Path $Script:StoreRoot, $Script:ProfilesRoot | Out-Null
    if (-not (Test-Path $Script:ConfigPath)) {
        $cfg = [ordered]@{
            version       = 1
            activeProfile = $null
            profiles      = @()
            createdAt     = (Get-Date).ToString('o')
        }
        $cfg | ConvertTo-Json -Depth 6 | Set-Content -Path $Script:ConfigPath -Encoding UTF8
    }
}

function Get-Config {
    Ensure-Store
    $raw = Get-Content -Path $Script:ConfigPath -Raw -Encoding UTF8
    $cfg = $raw | ConvertFrom-Json

    # PS 5.1 ConvertTo-Json collapses 1-item arrays to scalars — normalize on read.
    if (-not ($cfg.PSObject.Properties.Name -contains 'profiles') -or $null -eq $cfg.profiles) {
        $cfg | Add-Member -NotePropertyName profiles -NotePropertyValue @() -Force
    } elseif ($cfg.profiles -is [string]) {
        $cfg.profiles = @($cfg.profiles)
    } else {
        $cfg.profiles = @($cfg.profiles)
    }

    foreach ($prop in @('activeProfile', 'dataDir', 'lastSwitchedAt', 'version', 'createdAt')) {
        if (-not ($cfg.PSObject.Properties.Name -contains $prop)) {
            $cfg | Add-Member -NotePropertyName $prop -NotePropertyValue $null -Force
        }
    }
    return $cfg
}

function Save-Config {
    param($Config)
    $profiles = @($Config.profiles | Where-Object { $_ -and "$_".Trim() })
    # Build JSON manually for profiles so a single entry stays a JSON array.
    $profileJsonItems = foreach ($p in $profiles) {
        '"{0}"' -f (($p -replace '\\', '\\') -replace '"', '\"')
    }
    $profilesJson = '[' + ($profileJsonItems -join ',') + ']'

    $active = if ($Config.activeProfile) {
        '"{0}"' -f (($Config.activeProfile -replace '\\', '\\') -replace '"', '\"')
    } else { 'null' }

    $dataDir = if ($Config.dataDir) {
        '"{0}"' -f ((([string]$Config.dataDir) -replace '\\', '\\') -replace '"', '\"')
    } else { 'null' }

    $last = if ($Config.lastSwitchedAt) {
        '"{0}"' -f (($Config.lastSwitchedAt -replace '\\', '\\') -replace '"', '\"')
    } else { 'null' }

    $version = if ($Config.version) { [int]$Config.version } else { 1 }
    $created = if ($Config.createdAt) {
        '"{0}"' -f (($Config.createdAt -replace '\\', '\\') -replace '"', '\"')
    } else {
        '"{0}"' -f (Get-Date).ToString('o')
    }

    $json = @"
{
  "version": $version,
  "activeProfile": $active,
  "profiles": $profilesJson,
  "dataDir": $dataDir,
  "lastSwitchedAt": $last,
  "createdAt": $created
}
"@
    Set-Content -Path $Script:ConfigPath -Value $json -Encoding UTF8
}

function Get-ItemLinkInfo {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $item = Get-Item -LiteralPath $Path -Force
    $target = $null
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        # Prefer .Target when available (PS 5.1+ on junctions)
        if ($item.Target -and $item.Target.Count -gt 0) {
            $target = [string]$item.Target[0]
        } else {
            $target = (cmd /c "dir /AL `"$(Split-Path $Path -Parent)`"" 2>$null |
                Select-String -Pattern ([regex]::Escape((Split-Path $Path -Leaf)) + '.*\[(.+)\]') |
                ForEach-Object { $_.Matches[0].Groups[1].Value } |
                Select-Object -First 1)
        }
    }
    [pscustomobject]@{
        Path       = $item.FullName
        IsJunction = [bool]$target
        Target     = $target
        Item       = $item
    }
}

function Resolve-ClaudeDataDir {
    $candidates = @()

    $dataRoot = Join-Path $env:LOCALAPPDATA 'Claude-Data'
    if (Test-Path $dataRoot) {
        Get-ChildItem -LiteralPath $dataRoot -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -like 'claude_*' } |
            ForEach-Object { $candidates += $_.FullName }
    }

    $pkg = Join-Path $env:LOCALAPPDATA 'Packages\Claude_pzs8sxrjxfjjc\LocalCache\Roaming\Claude'
    if (Test-Path $pkg) {
        $marker = Join-Path $pkg '.user-data-left.claude_pzs8sxrjxfjjc'
        $config = Join-Path $pkg 'config.json'
        if ((Test-Path $config) -and -not (Test-Path $marker)) {
            $candidates += $pkg
        }
    }

    $classic = Join-Path $env:APPDATA 'Claude'
    if (Test-Path (Join-Path $classic 'config.json')) {
        $candidates += $classic
    }

    foreach ($c in $candidates) {
        $link = Get-ItemLinkInfo $c
        if ($link -and ((Test-Path (Join-Path $c 'config.json')) -or $link.IsJunction)) {
            return $c
        }
        if (Test-Path (Join-Path $c 'Local State')) {
            return $c
        }
    }

    if ($candidates.Count -gt 0) { return $candidates[0] }
    return $null
}

function Get-ProfileDir {
    param([string]$ProfileName)
    Join-Path $Script:ProfilesRoot $ProfileName
}

function Get-ProfileDesktopDir {
    param([string]$ProfileName)
    Join-Path (Get-ProfileDir $ProfileName) 'desktop'
}

function Get-ProfileMetaPath {
    param([string]$ProfileName)
    Join-Path (Get-ProfileDir $ProfileName) 'meta.json'
}

function Get-ProfileCodeCredsPath {
    param([string]$ProfileName)
    Join-Path (Get-ProfileDir $ProfileName) 'code-credentials.json'
}

function Read-ProfileMeta {
    param([string]$ProfileName)
    $p = Get-ProfileMetaPath $ProfileName
    if (-not (Test-Path $p)) { return $null }
    return (Get-Content $p -Raw -Encoding UTF8 | ConvertFrom-Json)
}

function Write-ProfileMeta {
    param([string]$ProfileName, $Meta)
    $dir = Get-ProfileDir $ProfileName
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $Meta | ConvertTo-Json -Depth 6 | Set-Content -Path (Get-ProfileMetaPath $ProfileName) -Encoding UTF8
}

function Get-AccountUuidFromDesktop {
    param([string]$DesktopDir)
    $cfgPath = Join-Path $DesktopDir 'config.json'
    if (-not (Test-Path $cfgPath)) { return $null }
    try {
        $cfg = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
        return [string]$cfg.lastKnownAccountUuid
    } catch {
        return $null
    }
}

function Update-ProfileMetaFromDesktop {
    param([string]$ProfileName)
    $desktop = Get-ProfileDesktopDir $ProfileName
    $uuid = Get-AccountUuidFromDesktop $desktop
    $meta = Read-ProfileMeta $ProfileName
    if (-not $meta) {
        $meta = [pscustomobject]@{
            name      = $ProfileName
            createdAt = (Get-Date).ToString('o')
        }
    }
    if ($uuid) { $meta | Add-Member -NotePropertyName accountUuid -NotePropertyValue $uuid -Force }
    $meta | Add-Member -NotePropertyName updatedAt -NotePropertyValue ((Get-Date).ToString('o')) -Force
    Write-ProfileMeta $ProfileName $meta
    return $meta
}

# ---------------------------------------------------------------------------
# Claude process helpers
# ---------------------------------------------------------------------------

function Get-ClaudeDesktopProcesses {
    Get-CimInstance Win32_Process -Filter "Name = 'claude.exe'" -ErrorAction SilentlyContinue |
        Where-Object {
            $_.ExecutablePath -and (
                $_.ExecutablePath -match 'WindowsApps\\Claude_' -or
                $_.ExecutablePath -match '\\Claude\\app\\claude\.exe$' -or
                $_.ExecutablePath -match '\\AnthropicClaude\\'
            )
        }
}

function Test-ClaudeDesktopRunning {
    [bool](Get-ClaudeDesktopProcesses)
}

function Stop-ClaudeDesktop {
    param([int]$TimeoutSec = 15)

    $procs = @(Get-ClaudeDesktopProcesses)
    if ($procs.Count -eq 0) { return $true }

    Write-Log "Closing Claude Desktop ($($procs.Count) process(es))..."

    # Prefer graceful close via main windows first.
    Get-Process -Id ($procs.ProcessId) -ErrorAction SilentlyContinue | ForEach-Object {
        try { $_.CloseMainWindow() | Out-Null } catch {}
    }

    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if (-not (Test-ClaudeDesktopRunning)) { return $true }
        Start-Sleep -Milliseconds 400
    }

    Write-Log 'Claude did not exit cleanly; forcing stop...' 'WARN'
    Get-ClaudeDesktopProcesses | ForEach-Object {
        try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {}
    }

    Start-Sleep -Milliseconds 800
    if (Test-ClaudeDesktopRunning) {
        throw 'Could not close Claude Desktop. Close it manually from the tray and try again.'
    }
    return $true
}

function Start-ClaudeDesktop {
    Write-Log 'Launching Claude Desktop...'
    # explorer.exe starts the Store app outside the package container context.
    Start-Process -FilePath 'explorer.exe' -ArgumentList "shell:AppsFolder\$Script:AppUserModelId" | Out-Null
}

# ---------------------------------------------------------------------------
# Credential / profile file helpers
# ---------------------------------------------------------------------------

function Save-ClaudeCodeCreds {
    param([string]$ProfileName)
    if (-not (Test-Path $Script:ClaudeCodeCreds)) { return }
    $dest = Get-ProfileCodeCredsPath $ProfileName
    New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
    Copy-Item -LiteralPath $Script:ClaudeCodeCreds -Destination $dest -Force
}

function Restore-ClaudeCodeCreds {
    param([string]$ProfileName)
    $src = Get-ProfileCodeCredsPath $ProfileName
    if (-not (Test-Path $src)) { return }
    $dir = Split-Path $Script:ClaudeCodeCreds
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    Copy-Item -LiteralPath $src -Destination $Script:ClaudeCodeCreds -Force
}

function Clear-ClaudeCodeCreds {
    if (Test-Path $Script:ClaudeCodeCreds) {
        Remove-Item -LiteralPath $Script:ClaudeCodeCreds -Force
    }
}

function New-EmptyDesktopProfile {
    param([string]$DesktopDir)
    if (Test-Path $DesktopDir) {
        Remove-Item -LiteralPath $DesktopDir -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $DesktopDir | Out-Null
    # Minimal seed so Claude can boot into the sign-in screen.
    '{}' | Set-Content -Path (Join-Path $DesktopDir 'config.json') -Encoding UTF8
}

function Set-ClaudeDataJunction {
    param(
        [Parameter(Mandatory)][string]$DataDir,
        [Parameter(Mandatory)][string]$TargetDesktopDir
    )

    if (-not (Test-Path -LiteralPath $TargetDesktopDir)) {
        throw "Profile desktop folder missing: $TargetDesktopDir"
    }

    $parent = Split-Path $DataDir -Parent
    $name = Split-Path $DataDir -Leaf
    New-Item -ItemType Directory -Force -Path $parent | Out-Null

    $link = Get-ItemLinkInfo $DataDir
    if ($link -and $link.IsJunction) {
        # Remove junction only (does not delete target).
        cmd /c "rmdir `"$DataDir`"" | Out-Null
    } elseif (Test-Path -LiteralPath $DataDir) {
        throw "Claude data path is a real folder, not a junction: $DataDir. Run adopt first."
    }

    New-Item -ItemType Junction -Path $DataDir -Target $TargetDesktopDir | Out-Null

    $verify = Get-ItemLinkInfo $DataDir
    if (-not $verify.IsJunction) {
        throw 'Failed to create junction to profile desktop folder.'
    }
}

function Move-FolderContents {
    param([string]$Source, [string]$Destination)
    New-Item -ItemType Directory -Force -Path $Destination | Out-Null
    Get-ChildItem -LiteralPath $Source -Force | ForEach-Object {
        $dest = Join-Path $Destination $_.Name
        if (Test-Path -LiteralPath $dest) {
            Remove-Item -LiteralPath $dest -Recurse -Force
        }
        Move-Item -LiteralPath $_.FullName -Destination $dest -Force
    }
}

# ---------------------------------------------------------------------------
# Core actions
# ---------------------------------------------------------------------------

function Initialize-Adoption {
    param(
        [string]$ProfileName = 'account1',
        [switch]$ForceAdopt
    )

    Ensure-Store
    $dataDir = Resolve-ClaudeDataDir
    if (-not $dataDir) {
        throw 'Claude Desktop data folder not found. Open Claude once, sign in, then run again.'
    }

    $cfg = Get-Config
    $link = Get-ItemLinkInfo $dataDir

    if ($link.IsJunction) {
        $target = $link.Target
        Write-Log "Already using a junction: $dataDir -> $target"
        # Try to map junction target back to a managed profile.
        $managed = Get-ChildItem $Script:ProfilesRoot -Directory -ErrorAction SilentlyContinue |
            Where-Object { (Get-ProfileDesktopDir $_.Name) -eq $target -or ((Get-ProfileDesktopDir $_.Name) -eq (Resolve-Path $target -ErrorAction SilentlyContinue)) }
        if ($managed) {
            $cfg.activeProfile = $managed.Name
            Save-Config $cfg
        }
        return [pscustomobject]@{ DataDir = $dataDir; Profile = $cfg.activeProfile; Adopted = $false }
    }

    if (Test-ClaudeDesktopRunning) {
        if (-not $ForceAdopt) {
            throw 'Claude Desktop is running. Close it first, or re-run with -Force.'
        }
        Stop-ClaudeDesktop | Out-Null
    }

    $safeName = ($ProfileName -replace '[^a-zA-Z0-9_\-]', '_').Trim('_')
    if (-not $safeName) { $safeName = 'account1' }

    $profileDir = Get-ProfileDir $safeName
    $desktopDir = Get-ProfileDesktopDir $safeName
    if (Test-Path $desktopDir) {
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        $safeName = "$safeName-$stamp"
        $profileDir = Get-ProfileDir $safeName
        $desktopDir = Get-ProfileDesktopDir $safeName
    }

    Write-Log "Adopting current Claude data into profile '$safeName'..."
    New-Item -ItemType Directory -Force -Path $profileDir | Out-Null
    New-Item -ItemType Directory -Force -Path $desktopDir | Out-Null

    # Move real folder aside, then recreate path as junction.
    $tempName = "$dataDir.__switch_adopting"
    if (Test-Path $tempName) { Remove-Item $tempName -Recurse -Force }
    Rename-Item -LiteralPath $dataDir -NewName (Split-Path $tempName -Leaf)
    Move-FolderContents -Source $tempName -Destination $desktopDir
    Remove-Item -LiteralPath $tempName -Force -ErrorAction SilentlyContinue

    Set-ClaudeDataJunction -DataDir $dataDir -TargetDesktopDir $desktopDir
    Save-ClaudeCodeCreds -ProfileName $safeName
    $meta = Update-ProfileMetaFromDesktop -ProfileName $safeName

    $cfg = Get-Config
    $existing = @($cfg.profiles | Where-Object { $_ -ne $safeName })
    $cfg.profiles = @($existing + $safeName)
    $cfg.activeProfile = $safeName
    $cfg.dataDir = $dataDir
    Save-Config $cfg

    Write-Log "Adopted. Active profile: $safeName"
    return [pscustomobject]@{
        DataDir  = $dataDir
        Profile  = $safeName
        Adopted  = $true
        # Not signed in yet = no accountUuid property (StrictMode would throw).
        Account  = if ($meta.PSObject.Properties.Name -contains 'accountUuid') { $meta.accountUuid } else { $null }
    }
}

function Assert-Managed {
    $dataDir = Resolve-ClaudeDataDir
    if (-not $dataDir) { throw 'Claude data folder not found.' }
    $link = Get-ItemLinkInfo $dataDir
    if (-not $link.IsJunction) {
        throw "Claude data is not managed yet. Run: .\ClaudeSwitch.ps1 -Action adopt"
    }
    return $dataDir
}

function Sync-ActiveProfileState {
    $cfg = Get-Config
    $active = $cfg.activeProfile
    if (-not $active) { return }
    if (-not (Test-Path (Get-ProfileDir $active))) { return }
    Save-ClaudeCodeCreds -ProfileName $active
    Update-ProfileMetaFromDesktop -ProfileName $active | Out-Null
}

function Add-ClaudeAccount {
    param(
        [Parameter(Mandatory)][string]$ProfileName,
        [string]$Color,
        [switch]$NoLaunch
    )

    $safeName = ($ProfileName -replace '[^a-zA-Z0-9_\-]', '_').Trim('_')
    if (-not $safeName) { throw 'Invalid profile name.' }

    Ensure-Store
    $cfg = Get-Config
    if (-not $cfg.activeProfile) {
        Initialize-Adoption -ProfileName 'account1' -ForceAdopt:$Force | Out-Null
        $cfg = Get-Config
    }

    if ($cfg.profiles -contains $safeName -or (Test-Path (Get-ProfileDir $safeName))) {
        throw "Profile '$safeName' already exists. Choose another name."
    }

    $dataDir = Assert-Managed
    if (Test-ClaudeDesktopRunning) { Stop-ClaudeDesktop | Out-Null }

    # Persist current account first.
    Sync-ActiveProfileState

    $desktopDir = Get-ProfileDesktopDir $safeName
    New-EmptyDesktopProfile -DesktopDir $desktopDir
    $meta = [ordered]@{
        name      = $safeName
        createdAt = (Get-Date).ToString('o')
        note      = 'Sign in inside Claude Desktop after launch.'
    }
    if ($Color) { $meta['color'] = $Color }
    Write-ProfileMeta $safeName $meta

    # Fresh Claude Code login for the new account.
    Clear-ClaudeCodeCreds

    Set-ClaudeDataJunction -DataDir $dataDir -TargetDesktopDir $desktopDir

    $cfg = Get-Config
    $cfg.profiles = @($cfg.profiles + $safeName)
    $cfg.activeProfile = $safeName
    $cfg.dataDir = $dataDir
    Save-Config $cfg

    Write-Log "Created profile '$safeName'. Sign in to the new Claude account when the app opens."
    Write-Log 'Important: do NOT use Sign out later to switch — use this tool instead.' 'WARN'

    if (-not $NoLaunch) { Start-ClaudeDesktop }
    return $safeName
}

function Switch-ClaudeAccount {
    param(
        [Parameter(Mandatory)][string]$ProfileName,
        [switch]$NoLaunch
    )

    $safeName = $ProfileName
    $cfg = Get-Config
    if (-not ($cfg.profiles -contains $safeName) -and -not (Test-Path (Get-ProfileDir $safeName))) {
        throw "Unknown profile '$safeName'."
    }

    $desktopDir = Get-ProfileDesktopDir $safeName
    if (-not (Test-Path $desktopDir)) {
        throw "Profile folder missing: $desktopDir"
    }

    $dataDir = Assert-Managed

    if ($cfg.activeProfile -eq $safeName) {
        Write-Log "Already on profile '$safeName'."
        if (-not $NoLaunch -and -not (Test-ClaudeDesktopRunning)) { Start-ClaudeDesktop }
        return
    }

    if (Test-ClaudeDesktopRunning) { Stop-ClaudeDesktop | Out-Null }

    Sync-ActiveProfileState

    Set-ClaudeDataJunction -DataDir $dataDir -TargetDesktopDir $desktopDir
    Restore-ClaudeCodeCreds -ProfileName $safeName
    Update-ProfileMetaFromDesktop -ProfileName $safeName | Out-Null

    $cfg = Get-Config
    if ($cfg.profiles -notcontains $safeName) {
        $cfg.profiles = @($cfg.profiles + $safeName)
    }
    $cfg.activeProfile = $safeName
    $cfg.dataDir = $dataDir
    $cfg.lastSwitchedAt = (Get-Date).ToString('o')
    Save-Config $cfg

    Write-Log "Switched to '$safeName'."
    if (-not $NoLaunch) { Start-ClaudeDesktop }
}

function Rename-ClaudeAccount {
    param(
        [Parameter(Mandatory)][string]$ProfileName,
        [Parameter(Mandatory)][string]$NewName
    )

    $newSafe = ($NewName -replace '[^a-zA-Z0-9_\-]', '_').Trim('_')
    if (-not $newSafe) { throw 'Invalid new name.' }
    if (-not (Test-Path (Get-ProfileDir $ProfileName))) {
        throw "Profile '$ProfileName' not found."
    }
    if (Test-Path (Get-ProfileDir $newSafe)) {
        throw "Profile '$newSafe' already exists."
    }

    $cfg = Get-Config
    $wasActive = ($cfg.activeProfile -eq $ProfileName)
    $dataDir = $null
    if ($wasActive) {
        $dataDir = Assert-Managed
        if (Test-ClaudeDesktopRunning) { Stop-ClaudeDesktop | Out-Null }
        # Remove junction before renaming target folder.
        cmd /c "rmdir `"$dataDir`"" | Out-Null
    }

    Rename-Item -LiteralPath (Get-ProfileDir $ProfileName) -NewName $newSafe

    $cfg.profiles = @($cfg.profiles | ForEach-Object { if ($_ -eq $ProfileName) { $newSafe } else { $_ } })
    if ($wasActive) {
        $cfg.activeProfile = $newSafe
        Set-ClaudeDataJunction -DataDir $dataDir -TargetDesktopDir (Get-ProfileDesktopDir $newSafe)
    }
    Save-Config $cfg

    $meta = Read-ProfileMeta $newSafe
    if ($meta) {
        $meta | Add-Member -NotePropertyName name -NotePropertyValue $newSafe -Force
        Write-ProfileMeta $newSafe $meta
    }

    Write-Log "Renamed '$ProfileName' -> '$newSafe'."
}

function Remove-ClaudeAccount {
    param(
        [Parameter(Mandatory)][string]$ProfileName,
        [switch]$Force
    )

    $cfg = Get-Config
    if ($cfg.activeProfile -eq $ProfileName) {
        throw "Cannot remove the active profile '$ProfileName'. Switch to another account first."
    }
    if (-not (Test-Path (Get-ProfileDir $ProfileName))) {
        if ($cfg.profiles -contains $ProfileName) {
            # Folder already gone: just drop it from the list.
            $cfg.profiles = @($cfg.profiles | Where-Object { $_ -ne $ProfileName })
            Save-Config $cfg
            Write-Log "Removed '$ProfileName' from the list (its folder was already gone)."
            return
        }
        throw "Profile '$ProfileName' not found."
    }
    if (-not $Force) {
        $answer = Read-Host "Delete profile '$ProfileName' permanently? (y/N)"
        if ($answer -notmatch '^(y|yes)$') {
            Write-Log 'Cancelled.'
            return
        }
    }

    Remove-Item -LiteralPath (Get-ProfileDir $ProfileName) -Recurse -Force
    $cfg.profiles = @($cfg.profiles | Where-Object { $_ -ne $ProfileName })
    Save-Config $cfg
    Write-Log "Removed profile '$ProfileName'."
}

function Get-DefaultProfileColor {
    param([int]$Index)
    $palette = @('#8b5cf6', '#22c55e', '#eab308', '#38bdf8', '#f97316', '#ef4444', '#b91c1c', '#14b8a6', '#9ca3af')
    return $palette[$Index % $palette.Count]
}

function Get-StatusObject {
    Ensure-Store
    $cfg = Get-Config
    $dataDir = Resolve-ClaudeDataDir
    $link = if ($dataDir) { Get-ItemLinkInfo $dataDir } else { $null }
    $running = Test-ClaudeDesktopRunning
    $profiles = @()
    $idx = 0
    foreach ($p in @($cfg.profiles)) {
        $meta = Read-ProfileMeta $p
        $metaNames = @()
        if ($meta) { $metaNames = @($meta.PSObject.Properties.Name) }

        $color = if ($metaNames -contains 'color' -and $meta.color) {
            [string]$meta.color
        } else {
            Get-DefaultProfileColor $idx
        }
        $label = if ($metaNames -contains 'label') { [string]$meta.label } else { $null }
        $subtitle = $null
        if ($label) {
            $subtitle = $label
        } elseif ($metaNames -contains 'accountUuid' -and $meta.accountUuid) {
            $subtitle = [string]$meta.accountUuid
        } elseif ($metaNames -contains 'note' -and $meta.note) {
            $subtitle = [string]$meta.note
        } else {
            $subtitle = 'Sign in pending'
        }

        $isActive = ($p -eq $cfg.activeProfile)
        $status = if ($isActive -and $running) { 'Running' } elseif ($isActive) { 'Active' } else { 'Stopped' }
        $displayName = if ($metaNames -contains 'displayName' -and $meta.displayName) {
            [string]$meta.displayName
        } else {
            $p
        }

        $profiles += [pscustomobject]@{
            Name         = $p
            DisplayName  = $displayName
            Active       = $isActive
            Status       = $status
            Color        = $color
            Label        = $label
            Subtitle     = $subtitle
            AccountUuid  = if ($metaNames -contains 'accountUuid') { $meta.accountUuid } else { $null }
            HasCodeCreds = [bool](Test-Path (Get-ProfileCodeCredsPath $p))
            UpdatedAt    = if ($metaNames -contains 'updatedAt') { $meta.updatedAt } else { $null }
        }
        $idx++
    }

    [pscustomobject]@{
        DataDir          = $dataDir
        Managed          = [bool]($link -and $link.IsJunction)
        JunctionTarget   = if ($link) { $link.Target } else { $null }
        ActiveProfile    = $cfg.activeProfile
        ClaudeRunning    = $running
        Profiles         = @($profiles)
        StoreRoot        = $Script:StoreRoot
        Version          = $null
    }
}

function Set-ProfileMetaFields {
    param(
        [Parameter(Mandatory)][string]$ProfileName,
        [string]$Color,
        [string]$Label,
        [string]$DisplayName
    )
    if (-not (Test-Path (Get-ProfileDir $ProfileName))) {
        throw "Profile '$ProfileName' not found."
    }
    $meta = Read-ProfileMeta $ProfileName
    if (-not $meta) {
        $meta = [pscustomobject]@{ name = $ProfileName; createdAt = (Get-Date).ToString('o') }
    }
    if ($PSBoundParameters.ContainsKey('Color') -and $Color) {
        $meta | Add-Member -NotePropertyName color -NotePropertyValue $Color -Force
    }
    if ($PSBoundParameters.ContainsKey('Label')) {
        $meta | Add-Member -NotePropertyName label -NotePropertyValue $Label -Force
    }
    if ($PSBoundParameters.ContainsKey('DisplayName') -and $DisplayName) {
        $meta | Add-Member -NotePropertyName displayName -NotePropertyValue $DisplayName -Force
    }
    $meta | Add-Member -NotePropertyName updatedAt -NotePropertyValue ((Get-Date).ToString('o')) -Force
    Write-ProfileMeta $ProfileName $meta
    return $meta
}

function Import-CurrentClaudeLogin {
    param(
        [Parameter(Mandatory)][string]$ProfileName,
        [string]$Color,
        [switch]$IncludeCodeSessions,
        [switch]$NoLaunch
    )

    $safeName = ($ProfileName -replace '[^a-zA-Z0-9_\-]', '_').Trim('_')
    if (-not $safeName) { throw 'Invalid profile name.' }

    Ensure-Store
    $cfg = Get-Config
    $dataDir = Resolve-ClaudeDataDir
    if (-not $dataDir) {
        throw 'Claude Desktop data folder not found. Open Claude once, then try again.'
    }

    if ($cfg.profiles -contains $safeName -or (Test-Path (Get-ProfileDir $safeName))) {
        throw "Profile '$safeName' already exists."
    }

    $link = Get-ItemLinkInfo $dataDir
    if (-not $link.IsJunction) {
        # First managed profile = adopt current login.
        Initialize-Adoption -ProfileName $safeName -ForceAdopt:$true | Out-Null
        if ($Color) { Set-ProfileMetaFields -ProfileName $safeName -Color $Color | Out-Null }
        if ($IncludeCodeSessions) { Save-ClaudeCodeCreds -ProfileName $safeName }
        if (-not $NoLaunch) { Start-ClaudeDesktop }
        return $safeName
    }

    if (Test-ClaudeDesktopRunning) { Stop-ClaudeDesktop | Out-Null }
    Sync-ActiveProfileState

    $srcName = $cfg.activeProfile
    if (-not $srcName) { throw 'No active profile to import from.' }
    $srcDesktop = Get-ProfileDesktopDir $srcName
    $destDesktop = Get-ProfileDesktopDir $safeName
    New-Item -ItemType Directory -Force -Path (Get-ProfileDir $safeName) | Out-Null
    if (Test-Path $destDesktop) { Remove-Item $destDesktop -Recurse -Force }
    Copy-Item -LiteralPath $srcDesktop -Destination $destDesktop -Recurse -Force

    if ($IncludeCodeSessions -or (Test-Path (Get-ProfileCodeCredsPath $srcName))) {
        $codeSrc = Get-ProfileCodeCredsPath $srcName
        if (Test-Path $codeSrc) {
            Copy-Item -LiteralPath $codeSrc -Destination (Get-ProfileCodeCredsPath $safeName) -Force
        } elseif ($IncludeCodeSessions -and (Test-Path $Script:ClaudeCodeCreds)) {
            Save-ClaudeCodeCreds -ProfileName $safeName
        }
    }

    $meta = [ordered]@{
        name      = $safeName
        createdAt = (Get-Date).ToString('o')
        note      = "Imported from $srcName"
    }
    if ($Color) { $meta['color'] = $Color }
    Write-ProfileMeta $safeName $meta
    Update-ProfileMetaFromDesktop -ProfileName $safeName | Out-Null

    $cfg = Get-Config
    $cfg.profiles = @($cfg.profiles + $safeName)
    Save-Config $cfg
    Write-Log "Imported current login into '$safeName'."
    return $safeName
}

function Get-ClaudeSessions {
    $sessions = @()
    $projectsRoot = Join-Path $env:USERPROFILE '.claude\projects'
    if (-not (Test-Path $projectsRoot)) {
        return @($sessions)
    }

    Get-ChildItem -LiteralPath $projectsRoot -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        $projectDir = $_.FullName
        $projectKey = $_.Name
        Get-ChildItem -LiteralPath $projectDir -Filter '*.jsonl' -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            Select-Object -First 40 |
            ForEach-Object {
                $title = [IO.Path]::GetFileNameWithoutExtension($_.Name)
                $compacted = $false
                try {
                    $head = Get-Content -LiteralPath $_.FullName -TotalCount 3 -ErrorAction SilentlyContinue
                    $joined = ($head -join ' ')
                    if ($joined -match '"type"\s*:\s*"summary"' -or $title -match 'compact') { $compacted = $true }
                    if ($joined -match '"summary"\s*:\s*"([^"]+)"') {
                        $title = $Matches[1]
                    }
                } catch {}

                $pathGuess = ($projectKey -replace '-([A-Za-z]):', '$1:' -replace '-', '\')
                $cfg = Get-Config
                $sessions += [pscustomobject]@{
                    Id        = $_.Name
                    Title     = $title
                    Path      = $pathGuess
                    Source    = 'Desktop'
                    Account   = 'Unknown'
                    Instance  = $(if ($cfg.activeProfile) { $cfg.activeProfile } else { '—' })
                    Date      = $_.LastWriteTime.ToString('M/d/yyyy')
                    Compacted = $compacted
                    FullPath  = $_.FullName
                }
            }
    }

    return @($sessions | Select-Object -First 80)
}

function Stop-ClaudeDesktopAction {
    if (Test-ClaudeDesktopRunning) {
        Stop-ClaudeDesktop | Out-Null
    }
    return $true
}

function Write-JsonResult {
    param($Object)
    $Object | ConvertTo-Json -Depth 8 -Compress
}

function Transfer-ClaudeSessions {
    param(
        [Parameter(Mandatory)][string]$TargetProfile,
        [string]$SessionIdsPipe
    )

    $ids = @()
    if ($SessionIdsPipe) {
        $ids = @($SessionIdsPipe -split '\|' | Where-Object { $_ -and $_.Trim() })
    }

    $projectsRoot = Join-Path $env:USERPROFILE '.claude\projects'
    if (-not (Test-Path $projectsRoot)) {
        return @{ ok = $true; transferred = 0; note = 'No sessions folder found.' }
    }

    # Sessions are already shared under ~/.claude/projects.
    # For Desktop chat indexes, copy selected (or recent) session index files into the target profile.
    $targetDesktop = Get-ProfileDesktopDir $TargetProfile
    if (-not (Test-Path $targetDesktop)) {
        throw "Target profile desktop missing: $TargetProfile"
    }

    $copied = 0
    $sessionRoots = @(
        (Join-Path $targetDesktop 'claude-code-sessions'),
        (Join-Path $targetDesktop 'local-agent-mode-sessions')
    )

    # Ensure directories exist
    foreach ($root in $sessionRoots) {
        New-Item -ItemType Directory -Force -Path $root | Out-Null
    }

    # If specific ids provided, mark them in a transfer log for the UI.
    $logDir = Join-Path (Get-ProfileDir $TargetProfile) 'transfers'
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
    $log = [ordered]@{
        at         = (Get-Date).ToString('o')
        target     = $TargetProfile
        sessionIds = $ids
        note       = 'Claude Code transcripts under ~/.claude/projects are already shared across accounts. Desktop indexes stay in the active profile after switch.'
    }
    $log | ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $logDir ("transfer-" + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.json')) -Encoding UTF8

    # Best-effort: copy matching jsonl names into a inbox folder on the target profile for visibility
    $inbox = Join-Path $targetDesktop 'session-inbox'
    New-Item -ItemType Directory -Force -Path $inbox | Out-Null
    if ($ids.Count -gt 0) {
        Get-ChildItem -LiteralPath $projectsRoot -Recurse -File -Filter '*.jsonl' -ErrorAction SilentlyContinue |
            Where-Object { $ids -contains $_.Name } |
            ForEach-Object {
                Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $inbox $_.Name) -Force
                $copied++
            }
    }

    return @{
        ok          = $true
        transferred = $copied
        target      = $TargetProfile
        note        = $log.note
    }
}

function Show-Status {
    $s = Get-StatusObject
    Write-Host ''
    Write-Host 'Claude Account Switcher' -ForegroundColor Cyan
    Write-Host ('=' * 42)
    Write-Host ("Data dir     : {0}" -f $(if ($s.DataDir) { $s.DataDir } else { '(not found)' }))
    Write-Host ("Managed      : {0}" -f $s.Managed)
    if ($s.JunctionTarget) { Write-Host ("Junction ->  : {0}" -f $s.JunctionTarget) }
    Write-Host ("Active       : {0}" -f $(if ($s.ActiveProfile) { $s.ActiveProfile } else { '(none)' }))
    Write-Host ("Claude open  : {0}" -f $s.ClaudeRunning)
    Write-Host ("Store        : {0}" -f $s.StoreRoot)
    Write-Host ''
    if ($s.Profiles.Count -eq 0) {
        Write-Host 'No profiles yet. Run: .\ClaudeSwitch.ps1 -Action adopt'
    } else {
        $s.Profiles | Format-Table -AutoSize Name, Active, AccountUuid, HasCodeCreds, UpdatedAt
    }
}

function Show-Menu {
    while ($true) {
        Show-Status
        Write-Host 'Commands:'
        Write-Host '  [1] Adopt current Claude login (first-time setup)'
        Write-Host '  [2] Add account (opens Claude sign-in)'
        Write-Host '  [3] Switch account'
        Write-Host '  [4] Rename account'
        Write-Host '  [5] Remove account'
        Write-Host '  [6] Open Claude Desktop'
        Write-Host '  [7] Refresh status'
        Write-Host '  [0] Exit'
        Write-Host ''
        $choice = Read-Host 'Choose'

        try {
            switch ($choice) {
                '1' {
                    $n = Read-Host 'Name for current account (default account1)'
                    if (-not $n) { $n = 'account1' }
                    Initialize-Adoption -ProfileName $n -ForceAdopt:$Force | Out-Null
                }
                '2' {
                    $n = Read-Host 'Name for the new account (e.g. work)'
                    if (-not $n) { throw 'Name required.' }
                    Add-ClaudeAccount -ProfileName $n
                    Write-Host 'Sign in, then come back here and use Switch to return to other accounts.' -ForegroundColor Green
                    Read-Host 'Press Enter'
                }
                '3' {
                    $cfg = Get-Config
                    if (-not $cfg.profiles -or $cfg.profiles.Count -eq 0) { throw 'No profiles yet.' }
                    Write-Host 'Profiles: ' ($cfg.profiles -join ', ')
                    $n = Read-Host 'Switch to'
                    Switch-ClaudeAccount -ProfileName $n
                }
                '4' {
                    $old = Read-Host 'Current name'
                    $new = Read-Host 'New name'
                    Rename-ClaudeAccount -ProfileName $old -NewName $new
                }
                '5' {
                    $n = Read-Host 'Profile to remove'
                    Remove-ClaudeAccount -ProfileName $n
                }
                '6' { Start-ClaudeDesktop }
                '7' { }
                '0' { return }
                default { Write-Host 'Unknown choice.' -ForegroundColor Yellow }
            }
        } catch {
            Write-Log $_.Exception.Message 'ERROR'
            Read-Host 'Press Enter to continue'
        }
    }
}

# ---------------------------------------------------------------------------
# WinForms GUI
# ---------------------------------------------------------------------------

function Show-Gui {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()

    $form = New-Object System.Windows.Forms.Form
    $form.Text = 'Claude Account Switcher'
    $form.Size = New-Object System.Drawing.Size(520, 460)
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.Font = New-Object System.Drawing.Font('Segoe UI', 10)

    $lblTitle = New-Object System.Windows.Forms.Label
    $lblTitle.Text = 'Switch Claude accounts without signing out'
    $lblTitle.Location = New-Object System.Drawing.Point(16, 14)
    $lblTitle.Size = New-Object System.Drawing.Size(470, 24)
    $lblTitle.Font = New-Object System.Drawing.Font('Segoe UI Semibold', 11)

    $lblStatus = New-Object System.Windows.Forms.Label
    $lblStatus.Location = New-Object System.Drawing.Point(16, 44)
    $lblStatus.Size = New-Object System.Drawing.Size(470, 40)
    $lblStatus.ForeColor = [System.Drawing.Color]::DimGray

    $list = New-Object System.Windows.Forms.ListView
    $list.Location = New-Object System.Drawing.Point(16, 90)
    $list.Size = New-Object System.Drawing.Size(470, 220)
    $list.View = 'Details'
    $list.FullRowSelect = $true
    $list.GridLines = $true
    $list.MultiSelect = $false
    [void]$list.Columns.Add('Profile', 140)
    [void]$list.Columns.Add('Active', 70)
    [void]$list.Columns.Add('Account UUID', 240)

    $btnAdopt = New-Object System.Windows.Forms.Button
    $btnAdopt.Text = 'Adopt current'
    $btnAdopt.Location = New-Object System.Drawing.Point(16, 325)
    $btnAdopt.Size = New-Object System.Drawing.Size(110, 32)

    $btnAdd = New-Object System.Windows.Forms.Button
    $btnAdd.Text = 'Add account'
    $btnAdd.Location = New-Object System.Drawing.Point(136, 325)
    $btnAdd.Size = New-Object System.Drawing.Size(110, 32)

    $btnSwitch = New-Object System.Windows.Forms.Button
    $btnSwitch.Text = 'Switch'
    $btnSwitch.Location = New-Object System.Drawing.Point(256, 325)
    $btnSwitch.Size = New-Object System.Drawing.Size(110, 32)

    $btnOpen = New-Object System.Windows.Forms.Button
    $btnOpen.Text = 'Open Claude'
    $btnOpen.Location = New-Object System.Drawing.Point(376, 325)
    $btnOpen.Size = New-Object System.Drawing.Size(110, 32)

    $btnRename = New-Object System.Windows.Forms.Button
    $btnRename.Text = 'Rename'
    $btnRename.Location = New-Object System.Drawing.Point(16, 368)
    $btnRename.Size = New-Object System.Drawing.Size(110, 32)

    $btnRemove = New-Object System.Windows.Forms.Button
    $btnRemove.Text = 'Remove'
    $btnRemove.Location = New-Object System.Drawing.Point(136, 368)
    $btnRemove.Size = New-Object System.Drawing.Size(110, 32)

    $btnRefresh = New-Object System.Windows.Forms.Button
    $btnRefresh.Text = 'Refresh'
    $btnRefresh.Location = New-Object System.Drawing.Point(256, 368)
    $btnRefresh.Size = New-Object System.Drawing.Size(110, 32)

    $btnClose = New-Object System.Windows.Forms.Button
    $btnClose.Text = 'Close'
    $btnClose.Location = New-Object System.Drawing.Point(376, 368)
    $btnClose.Size = New-Object System.Drawing.Size(110, 32)

    $form.Controls.AddRange(@(
            $lblTitle, $lblStatus, $list,
            $btnAdopt, $btnAdd, $btnSwitch, $btnOpen,
            $btnRename, $btnRemove, $btnRefresh, $btnClose
        ))

    function Refresh-Ui {
        $list.Items.Clear()
        try {
            $s = Get-StatusObject
            $managedText = if ($s.Managed) { 'managed' } else { 'not managed — click Adopt current' }
            $activeText = if ($s.ActiveProfile) { $s.ActiveProfile } else { '(none)' }
            $runText = if ($s.ClaudeRunning) { 'running' } else { 'closed' }
            $lblStatus.Text = "Active: $activeText  |  Claude: $runText  |  Data: $managedText"

            foreach ($p in $s.Profiles) {
                $item = New-Object System.Windows.Forms.ListViewItem($p.Name)
                [void]$item.SubItems.Add($(if ($p.Active) { 'Yes' } else { '' }))
                [void]$item.SubItems.Add($(if ($p.AccountUuid) { $p.AccountUuid } else { '(sign in pending)' }))
                [void]$list.Items.Add($item)
            }
        } catch {
            $lblStatus.Text = $_.Exception.Message
        }
    }

    function Selected-ProfileName {
        if ($list.SelectedItems.Count -eq 0) { return $null }
        return $list.SelectedItems[0].Text
    }

    function Ui-Action([scriptblock]$Block) {
        try {
            & $Block
            Refresh-Ui
        } catch {
            [System.Windows.Forms.MessageBox]::Show(
                $_.Exception.Message,
                'Claude Account Switcher',
                'OK',
                'Error'
            ) | Out-Null
            Refresh-Ui
        }
    }

    $btnRefresh.Add_Click({ Refresh-Ui })
    $btnClose.Add_Click({ $form.Close() })
    $btnOpen.Add_Click({ Ui-Action { Start-ClaudeDesktop } })

    $btnAdopt.Add_Click({
            Ui-Action {
                $name = 'account1'
                $input = Show-InputBox 'Name for your current Claude account' 'account1'
                if ($null -eq $input) { return }
                if ($input) { $name = $input }
                if (Test-ClaudeDesktopRunning) {
                    $r = [System.Windows.Forms.MessageBox]::Show(
                        'Claude Desktop is open and must be closed to adopt. Close it now?',
                        'Claude Account Switcher',
                        'YesNo',
                        'Question'
                    )
                    if ($r -ne 'Yes') { return }
                }
                Initialize-Adoption -ProfileName $name -ForceAdopt | Out-Null
                [System.Windows.Forms.MessageBox]::Show(
                    "Adopted current login as '$name'.",
                    'Claude Account Switcher'
                ) | Out-Null
            }
        })

    $btnAdd.Add_Click({
            Ui-Action {
                $name = Show-InputBox 'Name for the new account (e.g. work, personal2)' ''
                if (-not $name) { return }
                $r = [System.Windows.Forms.MessageBox]::Show(
                    "This will close Claude and open a fresh sign-in for '$name'.`n`nYour current account stays saved.`nNever use Sign out inside Claude to switch.",
                    'Add account',
                    'OKCancel',
                    'Information'
                )
                if ($r -ne 'OK') { return }
                Add-ClaudeAccount -ProfileName $name
                [System.Windows.Forms.MessageBox]::Show(
                    "Profile '$name' is ready. Sign in inside Claude, then use Switch to move between accounts.",
                    'Add account'
                ) | Out-Null
            }
        })

    $btnSwitch.Add_Click({
            Ui-Action {
                $name = Selected-ProfileName
                if (-not $name) { throw 'Select a profile first.' }
                Switch-ClaudeAccount -ProfileName $name
            }
        })

    $btnRename.Add_Click({
            Ui-Action {
                $name = Selected-ProfileName
                if (-not $name) { throw 'Select a profile first.' }
                $newName = Show-InputBox "Rename '$name' to" $name
                if (-not $newName -or $newName -eq $name) { return }
                Rename-ClaudeAccount -ProfileName $name -NewName $newName
            }
        })

    $btnRemove.Add_Click({
            Ui-Action {
                $name = Selected-ProfileName
                if (-not $name) { throw 'Select a profile first.' }
                $r = [System.Windows.Forms.MessageBox]::Show(
                    "Delete profile '$name' permanently?",
                    'Remove account',
                    'YesNo',
                    'Warning'
                )
                if ($r -ne 'Yes') { return }
                Remove-ClaudeAccount -ProfileName $name -Force
            }
        })

    $list.Add_DoubleClick({
            Ui-Action {
                $name = Selected-ProfileName
                if (-not $name) { return }
                Switch-ClaudeAccount -ProfileName $name
            }
        })

    Refresh-Ui
    [void]$form.ShowDialog()
}

function Show-InputBox {
    param([string]$Prompt, [string]$Default = '')

    $form = New-Object System.Windows.Forms.Form
    $form.Text = 'Claude Account Switcher'
    $form.Size = New-Object System.Drawing.Size(420, 160)
    $form.StartPosition = 'CenterParent'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true

    $label = New-Object System.Windows.Forms.Label
    $label.Text = $Prompt
    $label.Location = New-Object System.Drawing.Point(14, 14)
    $label.Size = New-Object System.Drawing.Size(380, 24)

    $box = New-Object System.Windows.Forms.TextBox
    $box.Text = $Default
    $box.Location = New-Object System.Drawing.Point(14, 48)
    $box.Size = New-Object System.Drawing.Size(375, 28)

    $ok = New-Object System.Windows.Forms.Button
    $ok.Text = 'OK'
    $ok.Location = New-Object System.Drawing.Point(214, 88)
    $ok.Size = New-Object System.Drawing.Size(85, 28)
    $ok.DialogResult = [System.Windows.Forms.DialogResult]::OK

    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = 'Cancel'
    $cancel.Location = New-Object System.Drawing.Point(304, 88)
    $cancel.Size = New-Object System.Drawing.Size(85, 28)
    $cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel

    $form.Controls.AddRange(@($label, $box, $ok, $cancel))
    $form.AcceptButton = $ok
    $form.CancelButton = $cancel

    $result = $form.ShowDialog()
    if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
        return $box.Text.Trim()
    }
    return $null
}

function Start-WebGui {
    $root = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
    $launcher = Join-Path $root 'Start-ClaudeSwitch.bat'
    if (Test-Path $launcher) {
        Start-Process -FilePath $launcher
    } else {
        Write-Log 'Start-ClaudeSwitch.bat not found; falling back to classic WinForms UI.' 'WARN'
        Show-Gui
    }
}

# ---------------------------------------------------------------------------
# Entry
# ---------------------------------------------------------------------------

try {
    Ensure-Store
    switch ($Action) {
        'gui' { Start-WebGui }
        'menu' { Show-Menu }
        'status' { Show-Status }
        'list' { Show-Status }
        'json' { Write-JsonResult (Get-StatusObject) }
        'sessions' { Write-JsonResult (@{ sessions = @(Get-ClaudeSessions) }) }
        'transfer-sessions' {
            if (-not $Name) { throw 'Provide -Name target profile.' }
            Write-JsonResult (Transfer-ClaudeSessions -TargetProfile $Name -SessionIdsPipe $Label)
        }
        'adopt' {
            $n = if ($Name) { $Name } else { 'account1' }
            $result = Initialize-Adoption -ProfileName $n -ForceAdopt:$Force
            if ($Color -and $result.Profile) { Set-ProfileMetaFields -ProfileName $result.Profile -Color $Color | Out-Null }
            Write-JsonResult $result
        }
        'add' {
            if (-not $Name) { throw 'Provide -Name for the new account.' }
            if ($Source -eq 'import') {
                $created = Import-CurrentClaudeLogin -ProfileName $Name -Color $Color -IncludeCodeSessions:$IncludeCode -NoLaunch:$NoLaunch
            } else {
                $created = Add-ClaudeAccount -ProfileName $Name -Color $Color -NoLaunch:$NoLaunch
            }
            Write-JsonResult (@{ ok = $true; profile = $created })
        }
        'import' {
            if (-not $Name) { throw 'Provide -Name for the imported profile.' }
            $created = Import-CurrentClaudeLogin -ProfileName $Name -Color $Color -IncludeCodeSessions:$IncludeCode -NoLaunch:$NoLaunch
            Write-JsonResult (@{ ok = $true; profile = $created })
        }
        'switch' {
            if (-not $Name) { throw 'Provide -Name of the profile to switch to.' }
            Switch-ClaudeAccount -ProfileName $Name -NoLaunch:$NoLaunch
            Write-JsonResult (@{ ok = $true; active = $Name })
        }
        'stop' {
            Stop-ClaudeDesktopAction | Out-Null
            Write-JsonResult (@{ ok = $true; stopped = $true })
        }
        'rename' {
            if (-not $Name -or -not $NewName) { throw 'Provide -Name and -NewName.' }
            Rename-ClaudeAccount -ProfileName $Name -NewName $NewName
            Write-JsonResult (@{ ok = $true; profile = $NewName })
        }
        'remove' {
            if (-not $Name) { throw 'Provide -Name of the profile to remove.' }
            Remove-ClaudeAccount -ProfileName $Name -Force
            Write-JsonResult (@{ ok = $true; removed = $Name })
        }
        'setmeta' {
            if (-not $Name) { throw 'Provide -Name.' }
            $meta = Set-ProfileMetaFields -ProfileName $Name -Color $Color -Label $Label -DisplayName $NewName
            Write-JsonResult $meta
        }
        'open' {
            Start-ClaudeDesktop
            Write-JsonResult (@{ ok = $true; launched = $true })
        }
    }
} catch {
    Write-Log $_.Exception.Message 'ERROR'
    if ($Action -in @('json', 'sessions', 'add', 'import', 'switch', 'stop', 'rename', 'remove', 'setmeta', 'adopt', 'open')) {
        Write-JsonResult (@{ ok = $false; error = $_.Exception.Message })
    }
    exit 1
}
