# E2E: boot an isolated DSH headless profile with dsh-ralph + a scripted stub LLM
# adapter, run a two-round Ralph loop end to end, and assert the deterministic
# invariants that do not depend on a real model.
#
# Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File tests\e2e\run.ps1
# Requires: the running DSH installation (DSH_INSTALL_DIR + DSH_NODE_EXECUTABLE).

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$e2e = Join-Path $root '.e2e'
$homeDir = Join-Path $e2e 'home'
$profileName = 'e2e-ralph'
$node = $env:DSH_NODE_EXECUTABLE
$bin = Join-Path $env:DSH_INSTALL_DIR 'lib\bin.js'
if (-not $node) { throw 'DSH_NODE_EXECUTABLE is not set' }
if (-not $env:DSH_INSTALL_DIR) { throw 'DSH_INSTALL_DIR is not set' }
# (Test-Path cannot see inside app.asar; the CLI is verified by running it.)

function Invoke-Dsh {
  param([string]$ArgLine, [hashtable]$Env = @{}, [int]$TimeoutMs = 120000)
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $node
  $psi.Arguments = '"' + $bin + '" ' + $ArgLine
  $psi.Environment['ELECTRON_RUN_AS_NODE'] = '1'
  $psi.Environment['DSH_HOME'] = $homeDir
  foreach ($k in $Env.Keys) { $psi.Environment[$k] = $Env[$k] }
  $psi.WorkingDirectory = $e2e
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  $p = [System.Diagnostics.Process]::Start($psi)
  $errTask = $p.StandardError.ReadToEndAsync()
  $outTask = $p.StandardOutput.ReadToEndAsync()
  if (-not $p.WaitForExit($TimeoutMs)) { try { $p.Kill() } catch {}; throw "dsh timed out: $ArgLine" }
  return @{ code = $p.ExitCode; out = $outTask.Result; err = $errTask.Result }
}

New-Item -ItemType Directory -Force -Path $homeDir | Out-Null

# 1. Isolated profile from the shipped headless template (created once).
$profileDir = Join-Path $homeDir "profiles\$profileName"
if (-not (Test-Path -LiteralPath $profileDir)) {
  $r = Invoke-Dsh "--profile $profileName --from-default-profile headless --dump-config"
  if ($r.code -ne 0) { throw "profile init failed: $($r.err)" }
}

# 2. Overlay: ralph plugin (absolute module path) + stub LLM + stub model route.
$libUrl = ((Join-Path $root 'lib\index.js') -replace '\\', '/')
$stubUrl = ((Join-Path $root 'tests\e2e\stub-llm.mjs') -replace '\\', '/')
$patch = Join-Path $e2e 'ralph.patch.yml'
$yaml = @(
  '- insert:',
  '    - id: dsh-ralph',
  "      name: '$libUrl'",
  '    - id: e2e-stub-llm',
  "      name: '$stubUrl'",
  '- id: agent-default-model',
  '  config:',
  '    provider: stub',
  '    model: stub-model'
)
[System.IO.File]::WriteAllText($patch, ($yaml -join "`n") + "`n", [System.Text.UTF8Encoding]::new($false))

# 3. Composed config must include the plugin row.
$dump = Invoke-Dsh "e2e-ralph --patch `"$patch`" --dump-config"
$dumpHasPlugin = ($dump.code -eq 0) -and ($dump.out -match 'dsh-ralph')
Write-Output "[$(if ($dumpHasPlugin) { 'PASS' } else { 'FAIL' })] composed config contains the dsh-ralph row"
if (-not $dumpHasPlugin) { Write-Output $dump.err; exit 1 }

# 4. Run the scripted two-round loop.
$scriptPath = Join-Path $root 'tests\e2e\stub-script.json'
$logPath = Join-Path $e2e 'stub-calls.jsonl'
if (Test-Path -LiteralPath $logPath) { Remove-Item -LiteralPath $logPath -Force }
$run = Invoke-Dsh "e2e-ralph --patch `"$patch`" --json `"Run the Ralph e2e fixture.`"" @{
  RALPH_STUB_SCRIPT = $scriptPath
  RALPH_STUB_LOG = $logPath
}
$events = @($run.out -split "`n" | Where-Object { $_.Trim() -ne '' } | ForEach-Object { try { $_ | ConvertFrom-Json } catch { $null } } | Where-Object { $_ -ne $null })
$types = @($events | ForEach-Object { $_.type })
$final = $events | Where-Object { $_.type -eq 'final' } | Select-Object -Last 1
$toolCalls = @($events | Where-Object { $_.type -eq 'tool_call' })
$toolResults = @($events | Where-Object { $_.type -eq 'tool_result' })

$checks = [ordered]@{}
$checks['headless exit 0'] = ($run.code -eq 0)
$checks['no loader warnings on stderr'] = -not ($run.err -match 'did not activate|failed to import')
$ralphCall = $toolCalls | Where-Object { $_.tool -eq 'ralph' } | Select-Object -Last 1
$checks['ralph tool_call emitted'] = ($null -ne $ralphCall)
$ralphResult = $toolResults | Where-Object { $_.callId -eq $ralphCall.callId } | Select-Object -Last 1
$checks['ralph tool_result succeeded'] = ($null -ne $ralphResult) -and ("$($ralphResult.status)" -ne 'error') -and ($null -eq $ralphResult.error)
# Child-session tool calls are not on the parent's --json stream; the parent's
# ralph result text is the evidence that both rounds ran and reported.
$checks['two rounds reported and committed'] = ($null -ne $ralphResult) -and ("$($ralphResult.result)" -match 'reported completion after 2 rounds')
$checks['final text present'] = ($null -ne $final) -and ("$($final.text)" -match 'Ralph run finished')
if ($run.code -ne 0) { Write-Output ("--- stderr ---`n" + $run.err.Substring(0, [Math]::Min(2500, $run.err.Length))) }

if (Test-Path -LiteralPath $logPath) {
  # Auxiliary calls (session title generation) carry no tools and do not consume the script.
  $allCalls = @(Get-Content -LiteralPath $logPath | ForEach-Object { $_ | ConvertFrom-Json })
  $calls = @($allCalls | Where-Object { -not $_.aux })
  $checks['stub saw 4 non-auxiliary model calls'] = ($calls.Count -eq 4)
  if ($calls.Count -ge 4) {
    $parentTools = @($calls[0].toolNames); $worker1Tools = @($calls[1].toolNames); $worker2Tools = @($calls[2].toolNames); $finalTools = @($calls[3].toolNames)
    $checks['parent request offers ralph'] = ($parentTools -contains 'ralph')
    $checks['worker requests carry the round prompt'] = ($calls[1].hasRalphPrompt -eq $true) -and ($calls[2].hasRalphPrompt -eq $true)
    $checks['worker 1 request offers ralph_report'] = ($worker1Tools -contains 'ralph_report')
    $checks['worker 2 request offers ralph_report'] = ($worker2Tools -contains 'ralph_report')
    $checks['workers do not see ralph'] = (-not ($worker1Tools -contains 'ralph')) -and (-not ($worker2Tools -contains 'ralph'))
    $denied = @('subagent', 'subagent_fork', 'ask_user_question', 'session_send_message', 'enter_worktree', 'cua_run_code', 'cordis_inspect', 'team_task_create', 'session_search', 'send_message')
    $leaked = @($denied | Where-Object { ($worker1Tools -contains $_) -or ($worker2Tools -contains $_) })
    $checks['workers do not see denied tools'] = ($leaked.Count -eq 0)
    $checks['parent final request still offers ralph'] = ($finalTools -contains 'ralph')
    if ($leaked.Count -gt 0) { Write-Output ("leaked denied tools: " + ($leaked -join ', ')) }
    # Exact set check against the plugin's own default deny list (one name per line).
    $denyOut = (& node --input-type=module -e "import('./lib/config.js').then(m => console.log(m.defaultWorkerDeny('ralph').join('\n')))")
    $denyAll = @($denyOut | ForEach-Object { "$_".Trim() } | Where-Object { $_ -ne '' })
    $expectedWorker = @(($parentTools | Where-Object { $denyAll -notcontains $_ }) + 'ralph_report' | Sort-Object -Unique)
    $actualWorker = @($worker1Tools | Sort-Object -Unique)
    $extraWorker = @($actualWorker | Where-Object { $expectedWorker -notcontains $_ })
    $missingWorker = @($expectedWorker | Where-Object { $actualWorker -notcontains $_ })
    $checks['worker 1 tool list equals parent minus workerDeny plus ralph_report'] = ($extraWorker.Count -eq 0) -and ($missingWorker.Count -eq 0)
    if ($extraWorker.Count -gt 0) { Write-Output ("unexpected worker tools: " + ($extraWorker -join ', ')) }
    if ($missingWorker.Count -gt 0) { Write-Output ("missing worker tools: " + ($missingWorker -join ', ')) }
  }
} else { $checks['stub call log written'] = $false }

$failed = 0
foreach ($k in $checks.Keys) {
  Write-Output ("[{0}] {1}" -f $(if ($checks[$k]) { 'PASS' } else { 'FAIL' }), $k)
  if (-not $checks[$k]) { $failed += 1 }
}
if ($failed -gt 0) {
  Write-Output "--- stdout tail ---"; Write-Output ($run.out.Substring([Math]::Max(0, $run.out.Length - 3000)))
  Write-Output "--- stderr tail ---"; Write-Output ($run.err.Substring([Math]::Max(0, $run.err.Length - 2000)))
  exit 1
}
Write-Output "E2E PASS"
