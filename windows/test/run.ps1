# Uses Closedhand for Windows as a person would, on a PC that has never had it:
# powershell -File windows\test\run.ps1 -Out <folder for pictures>. It installs
# and removes Closedhand, so never on a PC where Closedhand is in use.
param([string]$Out = (Join-Path $env:TEMP 'closedhand-test'), [switch]$Interrupt)
$ErrorActionPreference = 'Stop'; $env:WSL_UTF8 = '1'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms, UIAutomationClient, UIAutomationTypes
[void](New-Item -ItemType Directory -Force $Out)
$clock = [Diagnostics.Stopwatch]::StartNew(); $app = "$env:LOCALAPPDATA\Programs\Closedhand\Closedhand.exe"; $script:shots = 0; $script:strays = @{}
function Say($t) { Write-Host ("{0,5:0} s  {1}" -f $clock.Elapsed.TotalSeconds, $t) }
function Shot($name) {
  $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $p = New-Object Drawing.Bitmap $b.Width, $b.Height
  $g = [Drawing.Graphics]::FromImage($p); $g.CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size); $g.Dispose()
  $script:shots++; $p.Save((Join-Path $Out ('{0:00}-{1}.png' -f $script:shots, $name))); $p.Dispose()
}
function Need($ok, $what) { if ($ok) { Say "ok: $what" } else { Shot 'failed'; if (Test-Path "$env:LOCALAPPDATA\Closedhand\closedhand.log") { Get-Content "$env:LOCALAPPDATA\Closedhand\closedhand.log" | Write-Host }; throw "FAILED: $what" } }
# The window's words, and any window that has no business being there.
function Window {
  Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -match '^(wsl|cmd|conhost|dism|powershell|wslsettings|msiexec|WindowsTerminal|OpenConsole)' -and -not $before[$_.Id] } | ForEach-Object { $script:strays["$($_.ProcessName): $($_.MainWindowTitle)"] = 1 }
  $root = [Windows.Automation.AutomationElement]::RootElement
  $byName = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::NameProperty), 'Closedhand'
  foreach ($w in $root.FindAll('Children', $byName)) { if ((Get-Process -Id $w.Current.ProcessId).ProcessName -like 'Closedhand*') { return $w } }
}
function Words { $w = Window; if ($w) { ($w.FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.ControlType.ProgrammaticName -match 'Text|Button' -and -not $_.Current.IsOffscreen } | ForEach-Object { $_.Current.Name }) -join ' | ' } }
function Press($name) {
  foreach ($i in 1..40) {
    $w = Window; if ($w) {
      $b = $w.FindFirst('Descendants', (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::NameProperty), $name))
      if ($b) { $b.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke(); return }
    }; Start-Sleep -Milliseconds 500
  }
  Need $false "a button saying $name"
}
function Port { (Get-ItemProperty HKCU:\Software\Closedhand -ErrorAction SilentlyContinue).Port }
function Answers { try { [void](Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 "http://127.0.0.1:$(Port)/health"); $true } catch { $false } }
function Until($what, $seconds, [scriptblock]$is) {
  $end = $clock.Elapsed.TotalSeconds + $seconds; $was = ''; $shotAt = 0
  while (-not (& $is)) {
    $now = Words; if ($now -ne $was) { if (($now -replace '\d') -ne ($was -replace '\d')) { Say "   $now" }; $was = $now }
    if ($clock.Elapsed.TotalSeconds -gt $shotAt) { Shot ($what -replace '\W+', '-'); $shotAt = $clock.Elapsed.TotalSeconds + 25 }
    if ($now -match 'Try again') { Need $false "$what (it says: $now)" }
    if ($clock.Elapsed.TotalSeconds -gt $end) { Need $false "$what within $seconds s" }
    Start-Sleep -Milliseconds 700
  }
  Say "ok: $what"
}
function In-Linux($sh) { $b = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($sh)); (& cmd /c "wsl.exe -d Closedhand -u root --cd / -- sh -c ""echo $b | base64 -d | sh"" 2>&1") -join "`n" }
# Asks this PC for something the way a chat does: the bot, through the web server and the app's own line.
function Ask-Pc($action, $with = @{}) {
  $sent = @{ userId = $script:who; action = $action; params = $with } | ConvertTo-Json -Compress -Depth 6
  $js = "const s=require('fs').readFileSync('/run/secrets/cookie_secret','utf8').trim();fetch('http://webapp:3000/api/bridge/request',{method:'POST',headers:{'content-type':'application/json','x-bridge-relay':s},body:Buffer.from('$([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($sent)))','base64').toString()}).then(r=>r.text()).then(console.log,e=>console.log(e.message))"
  $b = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($js))
  In-Linux "docker exec closedhand-bot-1 node -e 'eval(Buffer.from(`"$b`",`"base64`").toString())'"
}
function Allow($which, $on) { Set-ItemProperty HKCU:\Software\Closedhand "Allow.$which" $on -Type DWord }
function Linux-Mb { [int]((Get-Process -Name 'vmmem*' -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum / 1MB) }

$before = @{}; Get-Process | ForEach-Object { $before[$_.Id] = 1 }
$dl = Join-Path $env:TEMP 'Downloads'; $build = Join-Path $PSScriptRoot '..\build.ps1'
[void](& $build -Version 0.0.1 -Out "$dl\Closedhand-Setup.exe"); [void](& $build -Version 0.0.2 -Out "$dl\newer\Closedhand-Setup.exe")
# As a browser leaves it: marked as from the internet. Windows then warns
# before opening an app that is not signed; Launch goes past that, as Run does.
function Launch($exe, $with = '') { $i = New-Object Diagnostics.ProcessStartInfo $exe, $with; $i.UseShellExecute = $false; [void][Diagnostics.Process]::Start($i) }
Set-Content "$dl\Closedhand-Setup.exe" -Stream Zone.Identifier -Value "[ZoneTransfer]`r`nZoneId=3"

Say 'opened from Downloads'; Launch "$dl\Closedhand-Setup.exe"
Until 'the welcome' 30 { (Words) -match 'Install' }; Shot 'welcome'; Press 'Install'
if ($Interrupt) {
  Until 'the download has begun' 600 { (Words) -match '\d MB of' }
  Say 'the PC goes off in the middle of it'; Get-Process Closedhand | Stop-Process -Force; & wsl.exe --shutdown; Start-Sleep 4; Launch $app '--login'
}
Until 'Closedhand answers' 1800 { Answers }
Until 'the window goes' 30 { -not (Window) }; Start-Sleep 8; Shot 'opened'
Need (-not (Get-Item $app -Stream Zone.Identifier -ErrorAction SilentlyContinue)) 'the app in place is not marked as a download'
Need ((Get-ItemProperty HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Closedhand).DisplayVersion -eq '0.0.1') 'in the list of apps'
Need (Test-Path "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Closedhand.lnk") 'in the Start menu'
Need ((Get-ItemProperty HKCU:\Software\Microsoft\Windows\CurrentVersion\Run).Closedhand -match '--login') 'opens at login'
Say (In-Linux "docker exec closedhand-bot-1 node -e 'fetch(`"http://sandbox:8080/health`").then(r=>r.text()).then(t=>console.log(`"sandbox says`",t.slice(0,150)),e=>console.log(e.message))'")
Until 'the sandbox computer is there' 1200 { (Get-ItemProperty HKCU:\Software\Closedhand).Sandbox -eq 1 }
Start-Sleep 40
Say (In-Linux "docker exec closedhand-bot-1 node -e 'fetch(`"http://sandbox:8080/health`").then(r=>r.text()).then(t=>console.log(`"sandbox says`",t.slice(0,150)),e=>console.log(e.message))'; docker ps --format '{{.Names}} {{.Status}}'; free -m | sed -n 2p; df -h / | tail -1")
Need ((In-Linux "ls -A /mnt/c 2>/dev/null | wc -l").Trim() -eq '0') 'its Linux sees none of the PC''s files'

Say 'what the menu allows, asked for as a chat does'
$script:who = (In-Linux "docker exec closedhand-bot-1 node -e 'console.log(require(`"/app/lib/admin`").getAdminUserId())'").Trim().Split("`n")[-1]
# As setup does: until there is a password Closedhand answers nobody but this PC's browser.
[void](Invoke-WebRequest -UseBasicParsing -Method Post "http://localhost:$(Port)/api/setup/password" -ContentType 'application/json' -Body "{`"password`":`"$([guid]::NewGuid())`"}" -SessionVariable web)
$mine = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'closedhand-test.txt'; Set-Content $mine 'the kettle is blue'
Until 'the app and Closedhand are connected' 90 { (Ask-Pc 'system.info') -match $env:COMPUTERNAME }
$off = Ask-Pc 'files.read' @{ path = $mine }; Need ($off -match 'Files is switched off in the Closedhand menu by the clock' -and $off -notmatch 'kettle') 'Files off: refused, and it says where to turn it on'
Allow files 1; Need ((Ask-Pc 'files.read' @{ path = $mine }) -match 'the kettle is blue') 'Files on: read'
Need ((Ask-Pc 'shell.run' @{ command = 'Get-Date' }) -match 'Terminal is switched off') 'Terminal still off'
Allow terminal 1; Need ((Ask-Pc 'shell.run' @{ command = '"six times seven is $(6*7)"' }) -match 'six times seven is 42') 'Terminal on: a command ran'
Need ((Ask-Pc 'system.screenshot') -match 'See the screen is switched off') 'See the screen still off'
Allow screen 1; Need ((Ask-Pc 'system.screenshot').Length -gt 20000) 'See the screen on: a picture of it'
$menu = Invoke-WebRequest -UseBasicParsing -Method Post "http://localhost:$(Port)/api/setup/mac-menu" -WebSession $web; Need ($menu.Content -match 'true') 'setup opens the menu'; Start-Sleep 2; Shot 'menu'
foreach ($s in 'files', 'terminal', 'screen') { Allow $s 0 }; Remove-Item $mine
Say "memory: Linux $(Linux-Mb) MB, the app $([int]((Get-Process Closedhand).WorkingSet64 / 1MB)) MB"

Say 'the PC restarts (as near as this gets: everything off, then the login start)'
Get-Process Closedhand | Stop-Process -Force; & wsl.exe --shutdown; Start-Sleep 5; Need (-not (Answers)) 'off'
$t = $clock.Elapsed.TotalSeconds; Launch $app '--login'
Until 'back by itself' 240 { Answers }; Say ("back in {0:0} s, window shown: {1}" -f ($clock.Elapsed.TotalSeconds - $t), [bool](Window))
Need (-not (Window)) 'started quietly'

Say 'Linux ends under it'; Start-Sleep 25; & wsl.exe --terminate Closedhand; $t = $clock.Elapsed.TotalSeconds; Start-Sleep 3
Until 'back after its Linux ended' 240 { Answers }; Say ("back in {0:0} s" -f ($clock.Elapsed.TotalSeconds - $t))

Say 'opened again while it runs'; Launch $app; Start-Sleep 6; Need (@(Get-Process Closedhand).Count -eq 1) 'still one app'

Say 'a newer app arrives, as the daily update brings it, and Closedhand itself has an update'
[void](In-Linux 'echo v0.0.0 > /closedhand/version'); Launch "$dl\newer\Closedhand-Setup.exe" '--updated'
Until 'the newer one is in place' 60 { (Get-ItemProperty HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Closedhand).DisplayVersion -eq '0.0.2' }
Need (-not (Window)) 'quietly'
Until 'Closedhand is updated' 300 { (Get-Content "$env:LOCALAPPDATA\Closedhand\closedhand.log") -match ' updated$' }
Until 'it answers' 120 { Answers }; Need (@(Get-Process Closedhand).Count -eq 1) 'one app runs'
Need ((In-Linux 'cat /closedhand/version') -match '^v[1-9]') 'with the newest files'

Say 'removed from the list of apps'; Launch $app '--uninstall'
Until 'it asks' 30 { (Words) -match 'Remove' }; Shot 'remove'; Press 'Remove'
Until 'it says it is gone' 120 { (Words) -match 'is removed' }; Shot 'removed'; Press 'Close'; Start-Sleep 6
Need (-not ((& wsl.exe --list --quiet) -contains 'Closedhand')) 'its Linux is gone'
foreach ($p in $app, "$env:LOCALAPPDATA\Closedhand", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Closedhand.lnk", 'HKCU:\Software\Closedhand', 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Closedhand') { Need (-not (Test-Path $p)) "gone: $p" }
Need (-not (Get-ItemProperty HKCU:\Software\Microsoft\Windows\CurrentVersion\Run).Closedhand) 'gone from login'
Need ($script:strays.Count -eq 0) "no other windows appeared $($script:strays.Keys -join ', ')"
Say 'ALL GOOD'
