[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [string] $PackagePath
)

$ErrorActionPreference = "Stop"
$scriptDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path

function Get-CommandPath([string] $Name) {
  $command = Get-Command $Name -ErrorAction SilentlyContinue
  if ($null -eq $command) {
    throw "Required command '$Name' was not found. Install Node.js 22 or newer first."
  }
  return $command.Source
}

$node = Get-CommandPath "node"
$npm = Get-CommandPath "npm"
$nodeMajor = [int] (& $node -p "Number(process.versions.node.split('.')[0])")
if ($LASTEXITCODE -ne 0 -or $nodeMajor -lt 22) {
  throw "Node.js 22 or newer is required."
}

if ([string]::IsNullOrWhiteSpace($PackagePath)) {
  $packages = @(Get-ChildItem -LiteralPath $scriptDirectory -Filter "opencode-phase-harness-*.tgz" -File)
  if ($packages.Count -ne 1) {
    throw "Expected exactly one opencode-phase-harness-*.tgz next to this installer."
  }
  $PackagePath = $packages[0].FullName
} else {
  $PackagePath = [IO.Path]::GetFullPath($PackagePath, (Get-Location).Path)
}

if (-not (Test-Path -LiteralPath $PackagePath -PathType Leaf)) {
  throw "Package archive not found: $PackagePath"
}

& $npm install --global --no-audit --no-fund --ignore-scripts $PackagePath
if ($LASTEXITCODE -ne 0) {
  throw "npm failed to install the local package archive."
}

$oph = Get-Command oph -ErrorAction SilentlyContinue
if ($null -eq $oph) {
  $oph = Get-Command oph.cmd -ErrorAction SilentlyContinue
}
if ($null -eq $oph) {
  throw "The oph command was not found after installation. Check npm's global bin directory."
}

& $oph.Source --version
if ($LASTEXITCODE -ne 0) {
  throw "The installed oph command did not report its version successfully."
}

Write-Host "OpenCode Phase Harness installed for the current npm global prefix."
