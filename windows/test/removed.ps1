# What the app tells closedhand.com as it is removed (src/Pc.cs SayRemoved), run
# for real against a stand-in on this PC: powershell -File windows\test\removed.ps1
# after windows\build.ps1. It installs and removes nothing.
$ErrorActionPreference = 'Stop'
$pc = [Reflection.Assembly]::LoadFrom((Resolve-Path (Join-Path $PSScriptRoot '..\dist\Closedhand-Setup.exe'))).GetType('Pc')
$any = [Reflection.BindingFlags]'Static, Public, NonPublic'
function Need($ok, $what) { if (-not $ok) { throw "FAILED: $what" }; Write-Host "ok: $what" }
$id = $pc.GetProperty('SetupId', $any); $say = $pc.GetMethod('SayRemoved', $any)
Need ($id.GetValue($null) -match '^[0-9a-f]{24}$') 'an id of its own where Closedhand never gave one'
$env:CLOSEDHAND_COM_URL = 'http://localhost:48123'
$clock = [Diagnostics.Stopwatch]::StartNew()
Need (-not $say.Invoke($null, @('ab12ab12ab12ab12ab12ab12'))) 'offline, it gives up'
Need ($clock.Elapsed.TotalSeconds -lt 7) 'and soon'
$site = Start-Job {
  $l = New-Object Net.HttpListener; $l.Prefixes.Add('http://localhost:48123/'); $l.Start(); 'ready'
  $c = $l.GetContext(); $r = $c.Request; $said = (New-Object IO.StreamReader $r.InputStream).ReadToEnd()
  $said = "$($r.HttpMethod) $($r.Url.AbsolutePath) $($r.ContentType) $said" # read before the answer closes the request
  $c.Response.StatusCode = 204; $c.Response.Close(); $said; $l.Stop()
}
foreach ($i in 1..60) { if ((Receive-Job $site -Keep) -contains 'ready') { break }; Start-Sleep -Milliseconds 500 }
Need $say.Invoke($null, @('ab12ab12ab12ab12ab12ab12')) 'it is told'
[void](Wait-Job $site -Timeout 10); $said = @(Receive-Job $site)[-1]; Remove-Job $site -Force
Need ($said -eq 'POST /api/setup-progress application/json {"install":"ab12ab12ab12ab12ab12ab12","event":"removed"}') "the id and nothing else ($said)"
