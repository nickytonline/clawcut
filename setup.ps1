[CmdletBinding(DefaultParameterSetName='Launch')]
param(
  [Parameter(ParameterSetName='Dev')][switch]$Dev,
  [Parameter(ParameterSetName='NoLaunch')][switch]$NoLaunch,
  [Parameter(ParameterSetName='InstallOnly')][switch]$InstallOnly
)
$ErrorActionPreference = 'Stop'
function Invoke-ClawcutTool {
  param([string]$Command, [string[]]$Arguments)
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Command $Arguments failed. Check the error above and rerun setup.ps1." }
}
Push-Location $PSScriptRoot
try {
  foreach ($tool in 'mise','ffmpeg','ffprobe') {
    if (!(Get-Command $tool -ErrorAction SilentlyContinue)) {
      throw "Missing $tool. Install jdx.mise and Gyan.FFmpeg with winget and reopen PowerShell."
    }
  }
  Invoke-ClawcutTool mise @('install')
  $python = '.\.venv\Scripts\python.exe'
  if (!(Test-Path .venv)) {
    Invoke-ClawcutTool mise @('exec','--','python','-m','venv','.venv')
  }
  if (!(Test-Path $python)) { throw 'Move the old .venv aside and rerun setup.ps1 with native Windows Python.' }
  Invoke-ClawcutTool $python @('-m','pip','install','-r','requirements.txt')
  Invoke-ClawcutTool mise @('exec','--','npm','ci','--include=dev')
  Invoke-ClawcutTool mise @('exec','--','node','desktop/prerequisites.mjs')
  if ($InstallOnly) { return }
  if ($Dev) {
    Invoke-ClawcutTool mise @('exec','--','npm','run','dev')
  } else {
    Invoke-ClawcutTool mise @('exec','--','npm','run','build')
    if (!$NoLaunch) { Invoke-ClawcutTool mise @('exec','--','npm','start') }
  }
} finally {
  Pop-Location
}
