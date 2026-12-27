# agy-muse installer for Windows (PowerShell 5.1 & 7+)
$ErrorActionPreference = 'Stop'

$RepoDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PluginDest = Join-Path $env:USERPROFILE '.gemini\config\plugins\muse'
$RuleDir = Join-Path $env:USERPROFILE '.gemini\config\rules'
$RuleDest = Join-Path $RuleDir 'muse.md'

Write-Host "Installing agy-muse plugin to $PluginDest ..."
New-Item -ItemType Directory -Path $PluginDest -Force | Out-Null
New-Item -ItemType Directory -Path $RuleDir -Force | Out-Null

$Items = @('plugin.json', 'README.md', 'LICENSE', 'assets', 'rules', 'agents', 'skills', 'lib', 'scripts')
foreach ($Item in $Items) {
  $Src = Join-Path $RepoDir $Item
  if (Test-Path $Src) {
    $Dst = Join-Path $PluginDest $Item
    if (Test-Path $Dst) {
      Remove-Item -Path $Dst -Recurse -Force
    }
    Copy-Item -Path $Src -Destination $Dst -Recurse -Force
  }
}

$CompanionRule = Join-Path $RepoDir 'companion-rules\muse.md'
if (Test-Path $CompanionRule) {
  Copy-Item -Path $CompanionRule -Destination $RuleDest -Force
  Write-Host "Installed manual @muse rule to $RuleDest"
}

Write-Host ''
Write-Host 'Checking runtime prerequisites...'
$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($NodeCmd) {
  $NodeVer = (& $NodeCmd.Source --version)
  $NodeMajor = [int]((& $NodeCmd.Source -p "process.versions.node.split('.')[0]").Trim())
  if ($NodeMajor -ge 20) {
    Write-Host "  node: $NodeVer ($($NodeCmd.Source))"
  } else {
    Write-Host "  [WARN] node $NodeVer found, but Node.js >= 20 is required."
  }
} else {
  Write-Host '  [WARN] node not found. Please install Node.js >= 20.'
}

$EgoCmd = Get-Command ego-browser -ErrorAction SilentlyContinue
$EgoFallback = Join-Path $env:USERPROFILE '.local\share\ego\active_version_dir\ego-browser.exe'
if ($EgoCmd) {
  Write-Host "  ego-browser: $($EgoCmd.Source)"
} elseif (Test-Path $EgoFallback) {
  Write-Host "  ego-browser: $EgoFallback"
} else {
  Write-Host '  [WARN] ego-browser not found. Install Ego Lite from https://lite.ego.app/ first.'
}

Write-Host ''
Write-Host 'Done! Next step: run doctor to verify https://muse.ai/ login and DOM selectors:'
Write-Host "  node `"$PluginDest\scripts\muse.mjs`" doctor"
