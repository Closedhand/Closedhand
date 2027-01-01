# Closedhand installer for Windows, run in PowerShell.
#
#   irm https://closedhand.com/install.ps1 | iex
#
# Needs only Docker Desktop. Fetches the few files Docker reads, makes the
# secrets, starts Closedhand and opens setup in the browser. Running it again
# updates Closedhand and keeps its settings and data.
#
# What install.sh does on a Mac or Linux, without git or a Unix shell. Not
# done here: the daily update (Settings says when a new version is out) and a
# graphics card for image generation.
#
# Plain ASCII, and nothing newer than Windows PowerShell 5.1, which every
# Windows 10 and 11 has. It never calls exit: run through iex, that would
# close the person's window with the reason still in it.
#
# Overrides (mostly for testing):
#   CLOSEDHAND_DIR      folder to install into (default: closedhand in your user folder)
#   CLOSEDHAND_FILES    where the files come from, instead of the newest release
#   CLOSEDHAND_NO_OPEN  set to 1 to open no browser at the end
#   CLOSEDHAND_MEMORY   set to 1 to raise Docker's memory without asking, 0 to leave it

function Install-Closedhand {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # its bar makes downloads many times slower
  # Older Windows PowerShell offers GitHub only TLS versions it refuses.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  # Docker writes its progress to stderr, which stops a script set to stop on
  # errors, so each call is judged by its exit code alone.
  function Docker-Quiet { $ErrorActionPreference = 'Continue'; $out = & docker @args 2>$null; if ($LASTEXITCODE -eq 0) { $out } }
  function Docker-Shown { $ErrorActionPreference = 'Continue'; & docker @args | Out-Host; $LASTEXITCODE -eq 0 }
  # No byte order mark and Unix line ends: Linux containers read these files.
  function Save-Text($path, $text) { [IO.File]::WriteAllText($path, ($text -replace "`r`n", "`n"), (New-Object Text.UTF8Encoding $false)) }
  function New-Bytes($n) {
    $b = New-Object byte[] $n
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($b) } finally { $rng.Dispose() }
    , $b
  }

  # --- Docker Desktop ---------------------------------------------------------
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw 'Docker Desktop is needed first. Install it from https://www.docker.com/products/docker-desktop/ and open it, then run this command again.'
  }
  $os = Docker-Quiet info --format '{{.OSType}}'
  if (-not $os) { throw 'Docker Desktop is not running. Open it, wait until it says it is running, then run this command again.' }
  if ("$os".Trim() -ne 'linux') { throw 'Docker Desktop is set to Windows containers. Right-click its icon by the clock, choose "Switch to Linux containers", then run this command again.' }
  if (-not (Docker-Quiet compose version)) { throw 'This Docker is too old for Closedhand. Update Docker Desktop, then run this command again.' }

  # --- Docker's memory ----------------------------------------------------------
  # Docker on Hyper-V starts with 2 GB, whatever the PC has, and Closedhand
  # crawls in that. Its limit is Docker Desktop's own setting, so it is raised
  # there, once the person says yes: Docker has to restart, with everything in
  # it. On WSL Windows shares out half of the PC's memory, unless a .wslconfig
  # says less, and then that is what is raised. Whatever goes wrong, the
  # install carries on with the memory there is, and setup says it is short.
  function Set-DockerMemory {
    $had, $kernel = "$(Docker-Quiet info --format '{{.MemTotal}} {{.KernelVersion}}')".Trim() -split ' ', 2
    if (-not ($had -match '^\d+$') -or [long]$had -ge 3600000000) { return }
    $pc = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
    if ($pc -lt 7) { return }
    $give = if ($pc -ge 15) { 6 } else { 4 }
    $wsl = $kernel -match 'microsoft'
    $file = if ($wsl) { Join-Path $HOME '.wslconfig' } else { Join-Path $env:APPDATA 'Docker\settings-store.json' }
    if (-not (Test-Path $file) -or -not (Docker-Quiet desktop version)) { return }
    Write-Host "Docker has $([math]::Round([long]$had / 1GB, 1)) GB of memory, and Closedhand needs about 4 GB to run well. This PC has $pc GB."
    $answer = $env:CLOSEDHAND_MEMORY
    if (-not $answer) {
      $what = if ($wsl) { 'Docker and anything else in WSL restart' } else { 'Docker restarts, with anything else running in it' }
      try { $said = Read-Host "Give Docker $give GB? $what. (Y/n)" } catch { return }
      $answer = if ($said -match '^\s*(y|yes)?\s*$') { '1' } else { '0' }
    }
    if ($answer -ne '1') { return }
    Write-Host 'Restarting Docker with more memory. This takes a minute or two.'
    $was = [IO.File]::ReadAllText($file)
    $mb = $give * 1024
    $now = if ($wsl) {
      if ($was -match '(?im)^[ \t]*memory[ \t]*=') { $was -replace '(?im)^[ \t]*memory[ \t]*=.*?(?=\r?$)', "memory=$($give)GB" } else { return }
    } elseif ($was -match '"MemoryMiB"\s*:') { $was -replace '("MemoryMiB"\s*:\s*)\d+', "`${1}$mb" } else { ([regex]'\{').Replace($was, "{`n  `"MemoryMiB`": $mb,", 1) }
    # Written while Docker is stopped: it saves its settings as it closes.
    [void](Docker-Quiet desktop stop --timeout 120)
    Save-Text $file $now
    if ($wsl) { & wsl.exe --shutdown }
    [void](Docker-Quiet desktop start --timeout 240)
    $until = (Get-Date).AddMinutes(4)
    while (-not ($has = Docker-Quiet info --format '{{.MemTotal}}')) {
      if ((Get-Date) -gt $until) {
        # Back to how it was, so Docker is no worse for having been asked.
        Save-Text $file $was
        throw 'Docker did not start again. Open Docker Desktop, wait until it says it is running, then run this command again.'
      }
      Start-Sleep -Seconds 3
    }
    if ([long]"$has".Trim() -gt [long]$had) { Write-Host "Docker now has $([math]::Round([long]"$has".Trim() / 1GB, 1)) GB." }
    else { Write-Host 'Docker kept its old limit. You can raise it in Docker Desktop''s settings, under Resources.' }
  }

  # --- The files Docker reads -------------------------------------------------
  # The user folder, which other accounts on this PC can't open: a new
  # PowerShell window can start in a system folder.
  $dir = if ($env:CLOSEDHAND_DIR) { $env:CLOSEDHAND_DIR } else { Join-Path $HOME 'closedhand' }
  $first = -not (Test-Path (Join-Path $dir '.env'))
  if ($first) { Set-DockerMemory }
  if ($first) { Write-Host "Installing Closedhand into $dir" } else { Write-Host "Updating the Closedhand in $dir, keeping its settings and data." }

  $from = $env:CLOSEDHAND_FILES
  if (-not $from) {
    $tag = (Invoke-RestMethod -UseBasicParsing 'https://api.github.com/repos/Closedhand/Closedhand/releases/latest').tag_name
    if ($tag -notmatch '^v\d+\.\d+\.\d+$') { throw 'The newest version could not be found. Try again in a few minutes.' }
    $from = "https://raw.githubusercontent.com/Closedhand/Closedhand/$tag"
  }
  # All fetched before any is put in place, so a lost connection changes nothing.
  $files = @{}
  foreach ($f in 'docker-compose.yml', '.env.example', 'migrations/000_baseline_schema.sql') {
    $r = Invoke-WebRequest -UseBasicParsing "$from/$f"
    $files[$f] = [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())
  }
  foreach ($d in $dir, (Join-Path $dir 'migrations'), (Join-Path $dir 'secrets')) { [void](New-Item -ItemType Directory -Force $d) }
  foreach ($f in $files.Keys) { Save-Text (Join-Path $dir $f) $files[$f] }

  # --- Settings and secrets ---------------------------------------------------
  # CLOSEDHAND_ON_WINDOWS tells Closedhand which command updates it.
  $envFile = Join-Path $dir '.env'
  $settings = if ($first) { $files['.env.example'] } else { [IO.File]::ReadAllText($envFile) }
  if ($settings -notmatch '(?m)^CLOSEDHAND_ON_WINDOWS=') { $settings = $settings.TrimEnd() + "`nCLOSEDHAND_ON_WINDOWS=1`n" }
  Save-Text $envFile $settings
  # One that exists is never made again: the database password must keep
  # matching the data, and the encryption key opens every sign-in stored.
  foreach ($name in 'postgres_password', 'token_encryption_key', 'ws_auth_secret', 'sandbox_token', 'cookie_secret') {
    $path = Join-Path (Join-Path $dir 'secrets') $name
    if ((Test-Path $path) -and (Get-Item $path).Length -gt 0) { continue }
    $value = if ($name -eq 'token_encryption_key') { [Convert]::ToBase64String((New-Bytes 32)) } else { -join ((New-Bytes 24) | ForEach-Object { $_.ToString('x2') }) }
    Save-Text $path $value
  }

  # --- Start ------------------------------------------------------------------
  Push-Location $dir
  try {
    # The images it runs on now: an update replaces them, 3 to 5 GB each time.
    $images = { @(foreach ($c in @(Docker-Quiet compose ps -aq)) { if ($c) { Docker-Quiet inspect --format '{{.Image}}' $c } }) | Select-Object -Unique }
    $before = @(& $images)
    Write-Host 'Downloading Closedhand. This is a few gigabytes, so it can take a while.'
    if (-not (Docker-Shown compose pull)) {
      Write-Host 'The download stopped. Trying once more.'
      Start-Sleep -Seconds 5
      if (-not (Docker-Shown compose pull)) { throw 'Closedhand could not be downloaded. Check your connection and run this command again: it carries on from where it stopped.' }
    }
    if (-not (Docker-Shown compose up -d)) { throw 'Docker could not start Closedhand. Its reason is above.' }

    $port = if ($settings -match '(?m)^WEBAPP_PORT=(\d+)') { $Matches[1] } else { '3000' }
    $url = "http://localhost:$port"
    Write-Host 'Waiting for Closedhand to start.'
    $up = $false
    # Asked by number: Windows tries localhost over IPv6 first, where nothing
    # listens, and can spend the whole wait on that.
    foreach ($i in 1..90) {
      try { [void](Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "http://127.0.0.1:$port/health"); $up = $true; break } catch { Start-Sleep -Seconds 2 }
    }
    if (-not $up) { throw "Closedhand is taking longer than usual to start. Open $url in a few minutes." }
    $after = @(& $images)
    foreach ($id in $before) { if ($id -and $after -notcontains $id) { [void](Docker-Quiet image rm $id) } }
  } finally { Pop-Location }

  Write-Host ''
  if ($env:CLOSEDHAND_NO_OPEN -ne '1') { Start-Process $url }
  if ($first) { Write-Host "Setup is opening in your browser: $url" } else { Write-Host "Closedhand is up to date: $url" }
  if ($first) {
    Write-Host ''
    Write-Host 'To have Closedhand start by itself when this PC restarts, turn on "Start Docker Desktop when you sign in" in Docker Desktop''s settings.'
    Write-Host 'Settings in Closedhand says when a new version is out, and running this same command again installs the new version.'
  }
}

try { Install-Closedhand } catch { Write-Host ''; Write-Host $_.Exception.Message -ForegroundColor Yellow }
