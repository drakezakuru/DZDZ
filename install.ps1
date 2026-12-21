#Requires -Version 5.1
<#
.SYNOPSIS
    Install the agent on a new Windows machine: check prerequisites, then install everything.

.DESCRIPTION
    Same flow as install.sh: center prereqs, then center fresh -Yes. Messages are ASCII
    because Windows PowerShell 5.1 reads .ps1 as ANSI.
#>
[CmdletBinding()]
param([switch] $SkipFresh)

$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$center = Join-Path $here 'command-center/bin/center.ps1'
if (-not (Test-Path -LiteralPath $center)) { throw "no command center at $center" }

Write-Host '== prerequisites'
& $center prereqs
if ($LASTEXITCODE -ne 0) {
    Write-Warning 'Install what is missing first (node above all), then run this again.'
    exit 1
}

if ($SkipFresh) { Write-Host '[i] fresh install skipped'; exit 0 }

Write-Host '== install'
& $center fresh --yes
exit $LASTEXITCODE
