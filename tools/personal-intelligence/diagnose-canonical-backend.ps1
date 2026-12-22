param(
  [string]$CanonicalProjectRef = 'ggmanzcgtlrvqfoccgsh'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Invoke-SafeCommand {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [Parameter(Mandatory = $true)][string[]]$Arguments
  )

  try {
    $output = & $FilePath @Arguments 2>&1 | Out-String
    return [pscustomobject]@{
      ok = ($LASTEXITCODE -eq 0)
      exit_code = $LASTEXITCODE
      output = $output.Trim()
    }
  }
  catch {
    return [pscustomobject]@{
      ok = $false
      exit_code = -1
      output = $_.Exception.Message
    }
  }
}

$timestamp = (Get-Date).ToUniversalTime().ToString('o')
$result = [ordered]@{
  run = 'ATLAS_PERSONAL_INTELLIGENCE_BACKEND_RECOVERY'
  mode = 'READ_ONLY'
  timestamp_utc = $timestamp
  canonical_project_ref = $CanonicalProjectRef
  status = 'UNKNOWN'
  blockers = @()
  evidence = [ordered]@{}
}

$supabaseVersion = Invoke-SafeCommand -FilePath 'supabase' -Arguments @('--version')
$result.evidence.supabase_cli = $supabaseVersion

if (-not $supabaseVersion.ok) {
  $result.status = 'P0_BLOCKED'
  $result.blockers += 'SUPABASE_CLI_UNAVAILABLE'
  $result | ConvertTo-Json -Depth 8
  exit 3
}

$projects = Invoke-SafeCommand -FilePath 'supabase' -Arguments @('projects', 'list')
$result.evidence.supabase_projects = [ordered]@{
  ok = $projects.ok
  exit_code = $projects.exit_code
  canonical_visible = $false
}

if (-not $projects.ok) {
  $result.status = 'P0_BLOCKED'
  $result.blockers += 'SUPABASE_PROJECT_LIST_FAILED'
  $result.evidence.supabase_projects.error = $projects.output
  $result | ConvertTo-Json -Depth 8
  exit 4
}

$canonicalVisible = $projects.output -match [regex]::Escape($CanonicalProjectRef)
$result.evidence.supabase_projects.canonical_visible = $canonicalVisible
$result.evidence.supabase_projects.project_refs_detected = @(
  [regex]::Matches($projects.output, '[a-z]{20}') |
    ForEach-Object { $_.Value } |
    Select-Object -Unique
)

$gitRoot = Invoke-SafeCommand -FilePath 'git' -Arguments @('rev-parse', '--show-toplevel')
$gitBranch = Invoke-SafeCommand -FilePath 'git' -Arguments @('branch', '--show-current')
$gitSha = Invoke-SafeCommand -FilePath 'git' -Arguments @('rev-parse', 'HEAD')
$result.evidence.git = [ordered]@{
  root_ok = $gitRoot.ok
  branch = if ($gitBranch.ok) { $gitBranch.output } else { $null }
  sha = if ($gitSha.ok) { $gitSha.output } else { $null }
}

$healthUrl = "https://$CanonicalProjectRef.supabase.co/functions/v1/atlas-public-health"
try {
  $response = Invoke-WebRequest -Uri $healthUrl -Method Get -UseBasicParsing -TimeoutSec 15
  $result.evidence.public_health = [ordered]@{
    reachable = $true
    status_code = [int]$response.StatusCode
    url = $healthUrl
  }
}
catch {
  $statusCode = $null
  if ($_.Exception.Response -and $_.Exception.Response.StatusCode) {
    try { $statusCode = [int]$_.Exception.Response.StatusCode } catch {}
  }
  $result.evidence.public_health = [ordered]@{
    reachable = $false
    status_code = $statusCode
    url = $healthUrl
    error = $_.Exception.Message
  }
}

if (-not $canonicalVisible) {
  $result.status = 'P0_BLOCKED'
  $result.blockers += 'CANONICAL_SUPABASE_PROJECT_NOT_VISIBLE'
  $result.blockers += 'DO_NOT_REPOINT_ATLAS_TO_ALTERNATE_PROJECT'
  $result | ConvertTo-Json -Depth 8
  exit 20
}

$result.status = 'READY_FOR_READ_ONLY_CANONICAL_AUDIT'
$result | ConvertTo-Json -Depth 8
exit 0
