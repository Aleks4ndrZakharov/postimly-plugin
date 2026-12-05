$ErrorActionPreference = 'Stop'

if ($env:OS -ne 'Windows_NT') {
  throw 'This smoke test requires Windows.'
}

function Assert-True($condition, [string]$message) {
  if (-not $condition) {
    throw $message
  }
}

function Set-FixtureAcl([string]$path, [bool]$publicRead = $false) {
  $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
  $everyone = New-Object System.Security.Principal.SecurityIdentifier('S-1-1-0')
  $acl = Get-Acl -LiteralPath $path
  $acl.SetOwner($user)
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($rule in @($acl.Access)) {
    $acl.RemoveAccessRuleSpecific($rule)
  }
  $ownerRule = New-Object System.Security.AccessControl.FileSystemAccessRule($user, 'FullControl', 'Allow')
  $acl.AddAccessRule($ownerRule)
  if ($publicRead) {
    $readerRule = New-Object System.Security.AccessControl.FileSystemAccessRule($everyone, 'Read', 'Allow')
    $acl.AddAccessRule($readerRule)
  }
  Set-Acl -LiteralPath $path -AclObject $acl
}

function Get-Doctor([string]$runner, [string]$expectedVersion) {
  $lines = & node $runner doctor --provider elevenlabs --profile codex
  $output = $lines -join [Environment]::NewLine
  Assert-True ($LASTEXITCODE -eq 0 -or $LASTEXITCODE -eq 1) 'Runner doctor did not execute.'
  Assert-True ($output -notmatch 'runner-fixture|pmcp_k_') 'Runner output included a fixture credential.'
  $report = $output | ConvertFrom-Json
  Assert-True ($report.status -eq 'doctor' -and $report.version -ceq $expectedVersion) 'Runner doctor returned unexpected status or version.'
  return $report
}

$envKeys = @('USERPROFILE', 'HOME', 'ELEVENLABS_API_KEY', 'POSTIMLY_AGENT_KEY')
$original = @{}
foreach ($name in $envKeys) {
  $original[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
$homeFixture = Join-Path ([System.IO.Path]::GetTempPath()) ('postimly Windows smoke ' + [guid]::NewGuid())
try {
  New-Item -ItemType Directory -Path $homeFixture | Out-Null
  $env:USERPROFILE = $homeFixture
  $env:HOME = $homeFixture
  Remove-Item Env:ELEVENLABS_API_KEY, Env:POSTIMLY_AGENT_KEY -ErrorAction SilentlyContinue
  Assert-True ((& node -p "require('node:os').homedir()") -eq $homeFixture) 'The runner home was not isolated.'

  $installer = (Resolve-Path (Join-Path $PSScriptRoot '../runner-install.mjs')).Path
  $expectedVersion = & node --input-type=module -e "import { pathToFileURL } from 'node:url'; const { runnerVersion } = await import(pathToFileURL(process.argv[2])); process.stdout.write(runnerVersion);" runner-version $installer
  Assert-True ($LASTEXITCODE -eq 0 -and $expectedVersion -match '^\d+\.\d+\.\d+$') 'Could not read the expected runner version from the installer.'
  $output = & node $installer install
  Assert-True ($LASTEXITCODE -eq 0) 'Signed public runner installation failed.'
  $install = $output | ConvertFrom-Json
  Assert-True ($install.status -eq 'ready' -and $install.version -ceq $expectedVersion) 'Unexpected signed runner install result.'
  $runner = $install.entrypoint
  Assert-True ($runner.StartsWith($homeFixture + [System.IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) 'Runner was installed outside the fixture home.'

  $env:ELEVENLABS_API_KEY = 'runner-fixture-env'
  $env:POSTIMLY_AGENT_KEY = 'pmcp_k_' + ('b' * 43)
  $report = Get-Doctor $runner $expectedVersion
  Assert-True ($report.dependencies.elevenlabs.ready -and $report.dependencies.elevenlabs.source -eq 'environment') 'ElevenLabs environment value was not accepted.'
  Assert-True ($report.postimly.status -eq 'configured' -and $report.postimly.source -eq 'environment') 'Postimly environment value was not accepted.'

  if ($report.dependencies.ffmpeg.ready -and $report.dependencies.ffprobe.ready) {
    Assert-True ($report.ready -and $report.cached -eq $false) 'The first Windows doctor did not complete a cold check.'
    $warmReport = Get-Doctor $runner $expectedVersion
    Assert-True ($warmReport.ready -and $warmReport.cached -eq $true) 'The second Windows doctor did not reuse preflight.'
    Write-Output 'WINDOWS_DOCTOR_CACHE=passed'
  } else {
    Write-Output 'WINDOWS_DOCTOR_CACHE=skipped_missing_media_tools'
  }

  Write-Output 'ENV_KEY_PATH=passed'
  Remove-Item Env:ELEVENLABS_API_KEY, Env:POSTIMLY_AGENT_KEY

  $credentials = Join-Path $homeFixture '.postimly'
  $speechFile = Join-Path $credentials 'elevenlabs-key'
  $agentFile = Join-Path $credentials 'agent-key'
  Set-FixtureAcl $credentials
  Set-Content -LiteralPath $speechFile -Value 'runner-fixture-local' -Encoding Ascii
  Set-Content -LiteralPath $agentFile -Value ('pmcp_k_' + ('a' * 43)) -Encoding Ascii
  Set-FixtureAcl $speechFile
  Set-FixtureAcl $agentFile

  $report = Get-Doctor $runner $expectedVersion
  if (-not ($report.dependencies.elevenlabs.ready -and $report.dependencies.elevenlabs.source -eq 'local_file' -and
      $report.postimly.status -eq 'configured' -and $report.postimly.source -eq 'local_file')) {
    $speechStatus = if ($report.dependencies.elevenlabs.ready) { 'available' } else { 'missing' }
    $agentStatus = if ($report.postimly.status -eq 'configured') { 'configured' } else { 'unconfigured' }
    Write-Output "Unexpected runner credential status. ElevenLabs=$speechStatus Postimly=$agentStatus"
    & node (Join-Path $PSScriptRoot 'windows-runner-diagnostics.mjs') $credentials $speechFile $agentFile
  }
  Assert-True ($report.dependencies.elevenlabs.ready -and $report.dependencies.elevenlabs.source -eq 'local_file') 'Owner-only Windows ElevenLabs file was not accepted.'
  Assert-True ($report.postimly.status -eq 'configured' -and $report.postimly.source -eq 'local_file') 'Owner-only Postimly key file was not accepted.'

  Set-FixtureAcl $speechFile $true
  Set-FixtureAcl $agentFile $true
  $report = Get-Doctor $runner $expectedVersion
  Assert-True (-not $report.dependencies.elevenlabs.ready) 'ElevenLabs file with Everyone read access was accepted.'
  Assert-True ($report.postimly.status -eq 'missing') 'Postimly key file with Everyone read access was accepted.'

  "PASS Windows: installed signed public runner $expectedVersion, verified real ACL acceptance and rejection, checked environment keys."
} finally {
  foreach ($name in $envKeys) {
    [Environment]::SetEnvironmentVariable($name, $original[$name], 'Process')
  }
  Remove-Item -LiteralPath $homeFixture -Recurse -Force -ErrorAction SilentlyContinue
}

exit 0
