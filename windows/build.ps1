# Builds Closedhand.exe with the C# compiler that is part of Windows, so there
# is nothing to install: powershell -File windows\build.ps1 -Version 1.2.3
param([string]$Version = '0.0.0', [string]$Out = (Join-Path $PSScriptRoot 'dist\Closedhand-Setup.exe'), [string]$Main = 'App', [string[]]$With = @())
$ErrorActionPreference = 'Stop'
$net = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319'
if (-not (Test-Path $net)) { $net = $net -replace 'Framework64', 'Framework' }
$out = [IO.Path]::GetFullPath($Out)
[void](New-Item -ItemType Directory -Force (Split-Path $out))
$info = Join-Path ([IO.Path]::GetTempPath()) 'closedhand-version.cs'
Set-Content $info -Encoding UTF8 -Value @"
using System.Reflection;
[assembly: AssemblyTitle("Closedhand")] [assembly: AssemblyProduct("Closedhand")] [assembly: AssemblyCompany("Closedhand")]
[assembly: AssemblyVersion("$Version.0")] [assembly: AssemblyFileVersion("$Version.0")] [assembly: AssemblyInformationalVersion("$Version")]
"@
# The files Linux reads go in with Unix line ends, whatever git made of them.
$linux = Join-Path ([IO.Path]::GetTempPath()) 'closedhand-linux'
[void](New-Item -ItemType Directory -Force $linux)
$resources = foreach ($f in Get-ChildItem (Join-Path $PSScriptRoot 'linux') -File) {
  $to = Join-Path $linux $f.Name
  [IO.File]::WriteAllText($to, ([IO.File]::ReadAllText($f.FullName) -replace "`r`n", "`n"), (New-Object Text.UTF8Encoding $false))
  "/resource:$to,linux/$($f.Name)"
}
foreach ($f in Get-ChildItem (Join-Path $PSScriptRoot 'fonts') -File) { $resources += "/resource:$($f.FullName),$($f.Name)" }
foreach ($f in 'fist-painted.png', 'brush.png', 'Closedhand.ico') { $resources += "/resource:$(Join-Path $PSScriptRoot $f),$f" }
$sources = @(Get-ChildItem (Join-Path $PSScriptRoot 'src\*.cs') | ForEach-Object FullName) + $With + $info
& (Join-Path $net 'csc.exe') /nologo /utf8output /codepage:65001 /optimize+ /warnaserror+ /target:winexe /main:$Main "/out:$out" "/win32icon:$(Join-Path $PSScriptRoot 'Closedhand.ico')" "/win32manifest:$(Join-Path $PSScriptRoot 'app.manifest')" `
  /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Management.dll /r:Microsoft.CSharp.dll /r:System.Data.dll /r:System.Web.Extensions.dll "/r:$net\WPF\WindowsBase.dll" "/r:$net\WPF\UIAutomationClient.dll" "/r:$net\WPF\UIAutomationTypes.dll" $resources $sources
if ($LASTEXITCODE -ne 0) { throw 'Closedhand.exe did not build.' }
Get-Item $out | Select-Object Name, Length
