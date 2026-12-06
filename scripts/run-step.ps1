<#
.SYNOPSIS
  Runs the five-move loop of AGENT-WORKFLOW.md unattended: brief, build, review, fix, result.

.DESCRIPTION
  .\scripts\run-step.ps1 -Step B1
  .\scripts\run-step.ps1 -From B1 -Until B3
  .\scripts\run-step.ps1 -Step B1 -DryRun        (preconditions and gates only, nothing is changed)
  .\scripts\run-step.ps1 -Step B2 -BriefOnly     (write and commit briefs\B2.md, then stop so you can read it)

  -From without -Until runs that one step. Steps already marked [~] or [x] are skipped in a range.
  Never pushes. Never touches the live Supabase. Stops (exit code 1) on the first problem and says why.

  "Earlier steps are ticked": a step needs every earlier step of its own phase, plus every step of the
  phases it depends on (B needs A; C needs A,B; D needs A; E needs A,B; F needs A; G needs all).
  This follows section 4 of REWORK-PLAN.md (D and F can run beside C) and the E rule "B first".

  Stages and logs (logs\ is git-ignored):
    logs\<step>-brief.log  -build.log  -review.log  -fix1.log  -review1.log  ...  -status.log
    Each has a .json (raw output of claude -p) or .err (stderr) next to it.
#>
[CmdletBinding()]
param(
    [string]$Step,
    [string]$From,
    [string]$Until,
    [int]$MaxFixRounds = 2,
    [int]$StageTimeoutMinutes = 40,
    [switch]$DryRun,
    [switch]$BriefOnly,
    [switch]$ManualReview
)

$ErrorActionPreference = 'Continue'
Set-StrictMode -Version 2.0
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$Repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $Repo
$PlanPath    = Join-Path $Repo 'REWORK-PLAN.md'
$StatusPath  = Join-Path $Repo 'STATUS.md'
$LogDir      = Join-Path $Repo 'logs'
$BriefDir    = Join-Path $Repo 'briefs'
$ReviewDir   = Join-Path $Repo 'reviews'
$Branch      = 'feat/project-hours'
$AgyModel    = 'gemini-4-hydrogen-high'
$TimeoutMs   = $StageTimeoutMinutes * 60 * 1000

$PhaseNeeds = @{
    'A' = @(); 'B' = @('A'); 'C' = @('A', 'B'); 'D' = @('A')
    'E' = @('A', 'B'); 'F' = @('A'); 'G' = @('A', 'B', 'C', 'D', 'E', 'F')
}
$OpusBriefSteps = @('C2', 'E2', 'G1')
$NoReviewSteps  = @('A3')
$StrictSteps    = @('C2')
$ManualSteps = @{
    'A2'  = 'A2 is the owner buying the DHTMLX PRO licence; there is nothing to build.'
    'C1b' = 'C1b is the PM applying MSPROJECT-CONVENTIONS.md in MS Project; there is nothing to build.'
    'F1'  = 'F1 is the storyboard chat with the owner (scenes are approved by the owner). Run it by hand with Sonnet, then tick it [x] when approved.'
}
$GateSteps = @{
    'G1' = 'G1 runs migrations on the live Supabase. Approval gate (AGENT-WORKFLOW.md): the owner approves each live run.'
    'G2' = 'G2 pushes and merges to main and needs the DHTMLX PRO licence key. Approval gate: the owner does it or says "go".'
}

# Tools the builder (and fixer) may use. Anything else is denied and fails the stage with a clear message.
$BuildAllowed = @(
    'Read', 'Edit', 'Write', 'Glob', 'Grep',
    'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(git add:*)',
    'Bash(git commit:*)', 'Bash(git branch:*)', 'Bash(git switch:*)', 'Bash(git rev-parse:*)',
    'Bash(git ls-files:*)', 'Bash(git merge-base:*)',
    'Bash(npm test:*)', 'Bash(npm run:*)', 'Bash(npx vitest:*)', 'Bash(npx tsc:*)',
    'Bash(pnpm test:*)', 'Bash(pnpm run:*)',
    'Bash(bash scripts/test-ph-sql.sh:*)', 'Bash(docker ps:*)', 'Bash(docker logs:*)', 'Bash(docker exec:*)',
    'Bash(docker info:*)', 'Bash(docker version:*)',
    'Bash(ls:*)', 'Bash(mkdir:*)', 'Bash(cd:*)', 'Bash(pwd:*)', 'Bash(cat:*)', 'Bash(head:*)', 'Bash(tail:*)',
    'Bash(echo:*)', 'Bash(wc:*)', 'Bash(sort:*)', 'Bash(diff:*)'
)
$BuildDenied = @(
    'Bash(git push:*)', 'Bash(git rm:*)', 'Bash(git reset:*)', 'Bash(git clean:*)', 'Bash(rm:*)',
    'Bash(supabase:*)', 'Bash(psql:*)', 'Bash(curl:*)', 'Bash(wget:*)',
    'WebFetch', 'WebSearch',
    'Read(env.local)', 'Read(.env*)', 'Edit(env.local)', 'Edit(.env*)', 'Write(env.local)', 'Write(.env*)'
)

# ---------------------------------------------------------------- helpers

function Say([string]$Text, [string]$Color = 'Gray') { Write-Host $Text -ForegroundColor $Color }

function Stop-Run([string]$Reason, [string]$Hint = '') {
    Write-Host ''
    Write-Host ('STOP: ' + $Reason) -ForegroundColor Red
    if ($Hint) { Write-Host $Hint -ForegroundColor Yellow }
    try { Stop-Transcript | Out-Null } catch { }
    exit 1
}

function Write-Utf8([string]$Path, [string]$Text) {
    [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

function Invoke-Git {
    # Named Invoke-Git, not Git: a function called Git would shadow git.exe and call itself.
    $out = & git.exe @args
    $script:GitExit = $LASTEXITCODE
    return @($out)
}

function Get-Refs { return ((Invoke-Git for-each-ref refs/remotes '--format=%(refname) %(objectname)') -join "`n") }

function Get-Head { return @(Invoke-Git rev-parse HEAD)[0] }
function Get-CurrentBranch { return @(Invoke-Git rev-parse --abbrev-ref HEAD)[0] }

function Get-Dirty {
    # Ignored files (logs\, env.local, ms-projects\) are not listed.
    return ,@(Invoke-Git status --porcelain --untracked-files=all | Where-Object { $_ -ne '' })
}

function Commit-Staged([string]$Message) {
    Invoke-Git diff --cached --quiet | Out-Null
    if ($script:GitExit -eq 0) { return $false }
    $msgFile = Join-Path $LogDir 'commit-msg.tmp'
    Write-Utf8 $msgFile $Message
    Invoke-Git commit -q -F $msgFile | Out-Null
    $ok = ($script:GitExit -eq 0)
    Remove-Item -LiteralPath $msgFile -Force -ErrorAction SilentlyContinue
    if (-not $ok) { Stop-Run 'git commit failed (see the message above).' }
    return $true
}

function Quote-Arg([string]$Arg) {
    if ($Arg -ne '' -and $Arg -notmatch '[\s"]') { return $Arg }
    $s = $Arg -replace '(\\*)"', '$1$1\"'
    $s = $s -replace '(\\+)$', '$1$1'
    return '"' + $s + '"'
}

function Get-Exe([string]$Name) {
    $cmd = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { return $cmd.Source }
    return $null
}

# ---------------------------------------------------------------- safeguard: live Supabase keys

function ConvertFrom-JwtPayload([string]$Part) {
    $p = $Part.Replace('-', '+').Replace('_', '/')
    switch ($p.Length % 4) { 2 { $p += '==' } 3 { $p += '=' } }
    try { return ([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p)) | ConvertFrom-Json) } catch { return $null }
}

function Test-LiveKey([string]$Name, [string]$Value) {
    $v = $Value.Trim().Trim('"').Trim("'")
    if ($v -eq '') { return $false }
    if ($v -match '^sb_secret_') { return $true }
    $isDemo = $false; $isServiceJwt = $false
    foreach ($m in [regex]::Matches($v, 'eyJ[\w-]+\.(eyJ[\w-]+)\.[\w-]+')) {
        $payload = ConvertFrom-JwtPayload $m.Groups[1].Value
        if ($payload) {
            $iss = ''; $role = ''
            if ($payload.PSObject.Properties['iss'])  { $iss  = [string]$payload.iss }
            if ($payload.PSObject.Properties['role']) { $role = [string]$payload.role }
            if ($iss -eq 'supabase-demo') { $isDemo = $true }
            elseif ($role -eq 'service_role') { $isServiceJwt = $true }
        }
    }
    if ($isServiceJwt) { return $true }
    if ($isDemo) { return $false }
    if ($Name -match 'SERVICE_ROLE|SERVICE_KEY|SUPABASE_SECRET|SB_SECRET') { return $true }
    return $false
}

function Test-NoLiveKeys {
    $hits = @()
    foreach ($f in @('.env', '.env.local', 'env.local', '.env.development.local', '.env.production.local', '.env.production')) {
        $path = Join-Path $Repo $f
        if (-not (Test-Path -LiteralPath $path)) { continue }
        foreach ($line in (Get-Content -LiteralPath $path)) {
            if ($line -match '^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
                if (Test-LiveKey $Matches[1] $Matches[2]) { $hits += ($f + ': ' + $Matches[1]) }
            }
        }
    }
    foreach ($e in (Get-ChildItem Env:)) {
        if (Test-LiveKey $e.Name $e.Value) { $hits += ('environment variable: ' + $e.Name) }
    }
    if ($hits.Count -gt 0) {
        Stop-Run ('a live Supabase service-role key is present (' + ($hits -join '; ') + ').') `
            'Remove it from that file or variable (the pipeline must never be able to reach the live database), then run again. The value is not printed.'
    }
}

# ---------------------------------------------------------------- the plan

function Get-PlanSteps {
    $steps = @()
    $lines = Get-Content -LiteralPath $PlanPath -Encoding UTF8
    foreach ($line in $lines) {
        if ($line -match '^- \[( |x|~)\] ([A-G]\d+[a-z]?)(?=\s)') {
            $steps += [pscustomobject]@{ Id = $Matches[2]; Mark = $Matches[1]; Phase = $Matches[2].Substring(0, 1) }
        }
    }
    return $steps
}

function Set-PlanMark([string]$Id, [string]$NewMark) {
    $raw = [System.IO.File]::ReadAllText($PlanPath)
    $pattern = '(?m)^- \[[ x~]\] ' + [regex]::Escape($Id) + '(?=\s)'
    if (-not [regex]::IsMatch($raw, $pattern)) { Stop-Run ('cannot find step ' + $Id + ' in REWORK-PLAN.md to mark it.') }
    $new = [regex]::Replace($raw, $pattern, ('- [' + $NewMark + '] ' + $Id), 1)
    Write-Utf8 $PlanPath $new
}

function Get-XmlReady {
    $dir = Join-Path $Repo 'ms-projects'
    if (-not (Test-Path -LiteralPath $dir)) { return $false }
    foreach ($f in (Get-ChildItem -LiteralPath $dir -Filter '*.xml' -File -ErrorAction SilentlyContinue)) {
        if (Select-String -LiteralPath $f.FullName -SimpleMatch '<Title>Automation Master Schedule</Title>' -Quiet) { return $true }
    }
    return $false
}

# Returns $null when the step may run, otherwise the reason it may not. $Marks maps step id to ' ', '~' or 'x'.
function Get-Blocker([string]$Id, $Steps, $Marks) {
    if ($ManualSteps.ContainsKey($Id)) { return $ManualSteps[$Id] }
    if ($GateSteps.ContainsKey($Id))   { return $GateSteps[$Id] }
    $target = $Steps | Where-Object { $_.Id -eq $Id } | Select-Object -First 1
    $idx = [array]::IndexOf(@($Steps | ForEach-Object { $_.Id }), $Id)
    for ($k = 0; $k -lt $idx; $k++) {
        $e = $Steps[$k]
        $needed = ($e.Phase -eq $target.Phase) -or ($PhaseNeeds[$target.Phase] -contains $e.Phase)
        if ($needed -and $Marks[$e.Id] -eq ' ') {
            return ('earlier step ' + $e.Id + ' is not ticked ([ ]). It must be [~] or [x] before ' + $Id + '.')
        }
    }
    if ($Id -eq 'C2') {
        if ($Marks['C1b'] -eq ' ') { return 'C2 waits for C1b (the PM applies the MS Project rules).' }
        if (-not (Get-XmlReady)) {
            return 'C2 needs the corrected MS Project XML in ms-projects\ (a .xml with the title "Automation Master Schedule", rule 11). It is not there yet.'
        }
    }
    if ($Id -match '^F[2-5]$' -and $Marks['F1'] -ne 'x') {
        return ($Id + ' waits until the F1 storyboard is approved: F1 must be ticked [x] in REWORK-PLAN.md.')
    }
    if ($Id -match '^E') {
        foreach ($b in ($Steps | Where-Object { $_.Phase -eq 'B' })) {
            if ($Marks[$b.Id] -eq ' ') { return ('E steps wait until the B steps are [~] or [x]; ' + $b.Id + ' is still [ ].') }
        }
    }
    return $null
}

function Get-MarksTable($Steps) {
    $m = @{}
    foreach ($s in $Steps) { $m[$s.Id] = $s.Mark }
    return $m
}

# ---------------------------------------------------------------- running a stage

function Invoke-Stage {
    param(
        [string]$StepId, [string]$Stage, [string]$Exe, [string[]]$ArgList,
        [string]$StdinText = $null
    )
    if (-not (Test-Path -LiteralPath $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }
    $base    = Join-Path $LogDir ($StepId + '-' + $Stage)
    $outFile = $base + '.out.tmp'
    $errFile = $base + '.err'
    $argString = ($ArgList | ForEach-Object { Quote-Arg $_ }) -join ' '
    $sp = @{
        FilePath = $Exe; ArgumentList = $argString; WorkingDirectory = $Repo
        RedirectStandardOutput = $outFile; RedirectStandardError = $errFile
        PassThru = $true; NoNewWindow = $true
    }
    $inFile = $null
    if ($null -ne $StdinText) {
        $inFile = $base + '.in'
        Write-Utf8 $inFile $StdinText
        $sp['RedirectStandardInput'] = $inFile
    }
    Say ('  [' + (Get-Date -Format 'HH:mm:ss') + '] ' + $StepId + ' ' + $Stage + ' ... (limit ' + $StageTimeoutMinutes + ' min, log: logs\' + $StepId + '-' + $Stage + '.log)') 'Cyan'
    $started = Get-Date
    $p = Start-Process @sp
    $null = $p.Handle
    if (-not $p.WaitForExit($TimeoutMs)) {
        & taskkill.exe /PID $p.Id /T /F | Out-Null
        Move-Item -LiteralPath $outFile -Destination ($base + '.log') -Force -ErrorAction SilentlyContinue
        Stop-Run ($StepId + ' ' + $Stage + ' ran longer than ' + $StageTimeoutMinutes + ' minutes and was killed.') `
            ('Partial output: logs\' + $StepId + '-' + $Stage + '.log. Check git status and git log before running again.')
    }
    $p.WaitForExit()
    $exit = $p.ExitCode
    $raw = ''
    if (Test-Path -LiteralPath $outFile) { $raw = [System.IO.File]::ReadAllText($outFile) }
    Remove-Item -LiteralPath $outFile -Force -ErrorAction SilentlyContinue
    $secs = [int]((Get-Date) - $started).TotalSeconds
    return [pscustomobject]@{ Exit = $exit; Raw = $raw; Base = $base; Seconds = $secs; ErrFile = $errFile }
}

# claude -p with JSON output; fails the run on a non-zero exit, an error result, or any denied tool.
function Invoke-Claude {
    param([string]$StepId, [string]$Stage, [string]$Model, [string]$Prompt, [string[]]$Allowed, [string[]]$Denied = @(), [switch]$Soft)
    function Fail([string]$Reason, [string]$Hint = '') {
        if ($Soft) { Say ('  warning: ' + $Reason) 'Yellow'; return }
        Stop-Run $Reason $Hint
    }
    $claude = Get-Exe 'claude'
    if (-not $claude) { Stop-Run 'claude was not found on PATH.' }
    $cliArgs = @('-p', '--model', $Model, '--output-format', 'json', '--allowedTools', ($Allowed -join ','))
    if ($Denied.Count -gt 0) { $cliArgs += @('--disallowedTools', ($Denied -join ',')) }
    $r = Invoke-Stage -StepId $StepId -Stage $Stage -Exe $claude -ArgList $cliArgs -StdinText $Prompt
    Write-Utf8 ($r.Base + '.json') $r.Raw
    $j = $null
    try { $j = $r.Raw | ConvertFrom-Json } catch { }
    if ($null -eq $j) {
        Write-Utf8 ($r.Base + '.log') ('claude exit code ' + $r.Exit + ', no JSON result. See ' + $r.Base + '.err' + [Environment]::NewLine + $r.Raw)
        Fail ($StepId + ' ' + $Stage + ': claude returned no readable result (exit code ' + $r.Exit + ').') ('See logs\' + $StepId + '-' + $Stage + '.err and .log')
        return $null
    }
    $result = ''
    if ($j.PSObject.Properties['result']) { $result = [string]$j.result }
    $denials = @()
    if ($j.PSObject.Properties['permission_denials']) { $denials = @($j.permission_denials) }
    $lines = @()
    foreach ($d in $denials) {
        $what = ''
        if ($d.tool_input.PSObject.Properties['command'])   { $what = [string]$d.tool_input.command }
        elseif ($d.tool_input.PSObject.Properties['file_path']) { $what = [string]$d.tool_input.file_path }
        $lines += ('  ' + $d.tool_name + ': ' + $what)
    }
    $cost = ''
    if ($j.PSObject.Properties['total_cost_usd']) { $cost = ('{0:N2} USD' -f [double]$j.total_cost_usd) }
    $turns = ''
    if ($j.PSObject.Properties['num_turns']) { $turns = [string]$j.num_turns }
    $log = '# ' + $StepId + ' ' + $Stage + ' (' + $Model + ', ' + $r.Seconds + ' s, ' + $turns + ' turns, ' + $cost + ', exit ' + $r.Exit + ')' + [Environment]::NewLine + [Environment]::NewLine + $result
    if ($lines.Count -gt 0) { $log += [Environment]::NewLine + [Environment]::NewLine + '## Denied tool calls' + [Environment]::NewLine + ($lines -join [Environment]::NewLine) }
    Write-Utf8 ($r.Base + '.log') $log
    Say ('  done in ' + $r.Seconds + ' s, ' + $turns + ' turns, ' + $cost) 'DarkGray'
    if ($denials.Count -gt 0) {
        Fail ($StepId + ' ' + $Stage + ' needed a tool that is not on the allowed list:') `
            (($lines -join [Environment]::NewLine) + [Environment]::NewLine + 'Add it to $BuildAllowed in scripts\run-step.ps1 if it is safe, or do this part by hand. Check git status: the stage may have left work half done.')
        if ($Soft) { return $null }
    }
    $isError = $false
    if ($j.PSObject.Properties['is_error']) { $isError = [bool]$j.is_error }
    if ($r.Exit -ne 0 -or $isError) {
        Fail ($StepId + ' ' + $Stage + ' failed (exit code ' + $r.Exit + ', is_error=' + $isError + ').') ('See logs\' + $StepId + '-' + $Stage + '.log and .err')
        return $null
    }
    return $result
}

# ---------------------------------------------------------------- brief

function Ensure-Brief([string]$Id) {
    $path = Join-Path $BriefDir ($Id + '.md')
    if (Test-Path -LiteralPath $path) { Say ('  brief exists: briefs\' + $Id + '.md') 'DarkGray'; return }
    $model = 'sonnet'
    if ($OpusBriefSteps -contains $Id) { $model = 'opus' }
    $prompt = 'Read REWORK-PLAN.md and AGENT-WORKFLOW.md. Write briefs/' + $Id + '.md for step ' + $Id + '. ' +
        'Use the brief format from AGENT-WORKFLOW.md (goal in one sentence, scope, out of scope, numbered acceptance checks that can be seen as pass or fail, tests to run, open questions for the builder, reviewer focus). ' +
        'briefs/B1.md is an example of the style. Read the repo first so the scope names real files and tables. ' +
        'Write only briefs/' + $Id + '.md. Do not edit any other file and do not change code.'
    $allowed = @('Read', 'Glob', 'Grep', ('Write(briefs/' + $Id + '.md)'), 'Bash(git log:*)', 'Bash(git status:*)', 'Bash(git ls-files:*)')
    $null = Invoke-Claude -StepId $Id -Stage 'brief' -Model $model -Prompt $prompt -Allowed $allowed -Denied $BuildDenied
    if (-not (Test-Path -LiteralPath $path)) { Stop-Run ('the brief stage did not create briefs\' + $Id + '.md.') }
    $dirty = Get-Dirty
    $other = @($dirty | Where-Object { $_ -notmatch ('briefs/' + [regex]::Escape($Id) + '\.md$') })
    if ($other.Count -gt 0) { Stop-Run ('the brief stage changed other files: ' + ($other -join ' | ')) 'Look at git status; nothing was committed.' }
    Invoke-Git add -- ('briefs/' + $Id + '.md') | Out-Null
    $msg = 'Brief ' + $Id + ' (written by ' + $model + ', not yet read by the owner)' + [Environment]::NewLine + [Environment]::NewLine +
        'Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>'
    $null = Commit-Staged $msg
    Say ('  brief written and committed: briefs\' + $Id + '.md') 'Green'
}

# ---------------------------------------------------------------- review

function Get-FindingLines([string]$ReviewPath, [string]$Word) {
    $rx = '^\s*(?:[-*+]|\d+[.)])?\s*[*_`]*\[?' + $Word + '\]?[*_`]*(?![A-Za-z])(?!\s+count)'
    $found = @()
    foreach ($line in (Get-Content -LiteralPath $ReviewPath -Encoding UTF8)) {
        if ($line -match $rx -and $line -notmatch '(?i)\bcount\s*:') { $found += $line.Trim() }
    }
    return $found
}

function Get-DeclaredMustCount([string]$ReviewPath) {
    foreach ($line in (Get-Content -LiteralPath $ReviewPath -Encoding UTF8)) {
        if ($line -match '(?i)^\s*[*_`]*MUST count[*_`]*\s*:\s*[*_`]*(\d+)') { return [int]$Matches[1] }
    }
    return -1
}

function Normalize-Finding([string]$Line) {
    $t = $Line.ToLowerInvariant()
    $t = $t -replace '[0-9]+', '' -replace '[^a-z ]', ' ' -replace '\s+', ' '
    return $t.Trim()
}

function Restore-AfterReview([string]$Id, [string]$HeadBefore) {
    $allowed = 'reviews/' + $Id + '.md'
    $bad = @()
    foreach ($line in (Get-Dirty)) {
        $path = $line.Substring(3).Trim('"')
        if ($path -ne $allowed) { $bad += $line }
    }
    $headNow = Get-Head
    if ($headNow -ne $HeadBefore) {
        Stop-Run ('the reviewer created a commit (HEAD moved from ' + $HeadBefore.Substring(0, 7) + ' to ' + $headNow.Substring(0, 7) + ').') `
            'The reviewer must only write the review file. Nothing was undone automatically: inspect git log, then reset by hand if needed.'
    }
    if ($bad.Count -gt 0) {
        foreach ($line in $bad) {
            $code = $line.Substring(0, 2)
            $path = $line.Substring(3).Trim('"')
            if ($code -eq '??') { Remove-Item -LiteralPath (Join-Path $Repo $path) -Recurse -Force -ErrorAction SilentlyContinue }
            else { Invoke-Git restore --source=HEAD --staged --worktree -- $path | Out-Null }
        }
        Stop-Run ('the reviewer changed files other than reviews\' + $Id + '.md. They were restored:') ($bad -join [Environment]::NewLine)
    }
}

function Invoke-Review([string]$Id, [string]$BaseSha, [int]$Round) {
    $reviewPath = Join-Path $ReviewDir ($Id + '.md')
    $stage = 'review'
    if ($Round -gt 0) { $stage = 'review' + $Round }
    $strict = ''
    if ($StrictSteps -contains $Id) { $strict = ' This step is reviewed strictly: when in doubt, mark it MUST.' }
    $again = ''
    if ($Round -gt 0) { $again = ' This is review round ' + ($Round + 1) + '. The builder tried to fix the MUST findings of the earlier review: say for each earlier MUST whether it is now fixed.' }
    $prompt = 'Read briefs/' + $Id + '.md and run `git diff ' + $BaseSha + '..HEAD`. Follow the review rules in AGENT-WORKFLOW.md. Write reviews/' + $Id + '.md.' +
        ' Findings only: do not edit any file except reviews/' + $Id + '.md, and do not run git add, git commit, git checkout, git reset or git push.' +
        ' Write each finding that blocks the step on its own line starting with the word MUST followed by a colon, and each note-only finding on its own line starting with SHOULD followed by a colon (a list marker before the word is fine).' +
        ' Do not start any other line with those two words. End the file with one line: MUST count: N.' + $strict + $again
    $headBefore = Get-Head
    $started = Get-Date
    $agy = $null
    if (-not $ManualReview) { $agy = Get-Exe 'agy.exe' }
    if ($agy) {
        $settings = '{"permissions":{"allow":["command(*)"]}}'
        $argList = @('--model', $AgyModel, '--effort', 'high', '--mode', 'accept-edits', '--settings', $settings, '--print', $prompt)
        $r = Invoke-Stage -StepId $Id -Stage $stage -Exe $agy -ArgList $argList
        Write-Utf8 ($r.Base + '.log') ('# ' + $Id + ' ' + $stage + ' (agy ' + $AgyModel + ', ' + $r.Seconds + ' s, exit ' + $r.Exit + ')' + [Environment]::NewLine + [Environment]::NewLine + $r.Raw)
        if ($r.Exit -ne 0) { Stop-Run ($Id + ' ' + $stage + ': agy.exe exited with code ' + $r.Exit + '.') ('See logs\' + $Id + '-' + $stage + '.log and .err') }
        if ($r.Raw -match 'headless mode cannot prompt for') {
            Stop-Run ($Id + ' ' + $stage + ': agy.exe was denied a permission it cannot ask for.') ('See logs\' + $Id + '-' + $stage + '.log')
        }
    }
    else {
        Say '  agy.exe is not used (manual review). Paste this into agy.exe opened on the repo:' 'Yellow'
        Say ('  agy.exe --model ' + $AgyModel + ' --effort high') 'Yellow'
        Say ('  PROMPT: ' + $prompt) 'White'
        $deadline = $started.AddMinutes($StageTimeoutMinutes)
        while ($true) {
            if ((Test-Path -LiteralPath $reviewPath) -and ((Get-Item -LiteralPath $reviewPath).LastWriteTime -gt $started)) { break }
            if ((Get-Date) -gt $deadline) { Stop-Run ('waited ' + $StageTimeoutMinutes + ' minutes and reviews\' + $Id + '.md was not written.') }
            Start-Sleep -Seconds 10
        }
        Start-Sleep -Seconds 3
    }
    if (-not (Test-Path -LiteralPath $reviewPath)) { Stop-Run ('the review did not write reviews\' + $Id + '.md.') ('See logs\' + $Id + '-' + $stage + '.log') }
    if ((Get-Item -LiteralPath $reviewPath).LastWriteTime -le $started) {
        Stop-Run ('reviews\' + $Id + '.md was not updated by this review round.') ('See logs\' + $Id + '-' + $stage + '.log')
    }
    Restore-AfterReview $Id $headBefore
    Copy-Item -LiteralPath $reviewPath -Destination ((Join-Path $LogDir ($Id + '-' + $stage)) + '.review.md') -Force
    $musts   = @(Get-FindingLines $reviewPath 'MUST')
    $shoulds = @(Get-FindingLines $reviewPath 'SHOULD')
    $declared = Get-DeclaredMustCount $reviewPath
    if ($declared -ge 0 -and $declared -ne $musts.Count) {
        Say ('  warning: the review says "MUST count: ' + $declared + '" but ' + $musts.Count + ' MUST lines were found; using the larger number.') 'Yellow'
    }
    $n = [Math]::Max($musts.Count, [Math]::Max($declared, 0))
    Invoke-Git add -- ('reviews/' + $Id + '.md') | Out-Null
    $null = Commit-Staged ('Review ' + $Id + ', round ' + ($Round + 1) + ': ' + $n + ' MUST, ' + $shoulds.Count + ' SHOULD' + [Environment]::NewLine + [Environment]::NewLine + 'Written by agy.exe (' + $AgyModel + ').')
    Say ('  review round ' + ($Round + 1) + ': ' + $n + ' MUST, ' + $shoulds.Count + ' SHOULD') 'White'
    return [pscustomobject]@{ MustCount = $n; Musts = $musts; ShouldCount = $shoulds.Count }
}

# ---------------------------------------------------------------- build checks

function Test-AfterBuild([string]$Id, [string]$BaseSha, [string]$Stage, $RefsBefore) {
    if ((Get-CurrentBranch) -ne $Branch) { Stop-Run ($Stage + ' left the repo on branch ' + (Get-CurrentBranch) + ', not ' + $Branch + '.') 'Switch back by hand and check git log.' }
    $refsNow = Get-Refs
    if ($refsNow -ne $RefsBefore) { Stop-Run ($Stage + ' changed a remote-tracking ref, which means something was pushed or fetched.') 'Check git reflog and git branch -r.' }
    $dirty = Get-Dirty
    if ($dirty.Count -gt 0) { Stop-Run ($Stage + ' left uncommitted changes:') (($dirty -join [Environment]::NewLine) + [Environment]::NewLine + 'Nothing was undone. Look at them, then commit or discard by hand.') }
    $deleted = @(Invoke-Git diff --diff-filter=D --name-only ($BaseSha + '..HEAD') | Where-Object { $_ -ne '' })
    if ($deleted.Count -gt 0) {
        $briefText = ''
        $bp = Join-Path $BriefDir ($Id + '.md')
        if (Test-Path -LiteralPath $bp) { $briefText = (Select-String -LiteralPath $bp -Pattern '^\s*(?:[-*]\s*)?Approved deletions?\s*:' | ForEach-Object { $_.Line }) -join "`n" }
        $unapproved = @($deleted | Where-Object { $briefText -notlike ('*' + $_ + '*') })
        if ($unapproved.Count -gt 0) {
            Stop-Run ($Stage + ' deleted files that are not approved:') (($unapproved -join [Environment]::NewLine) + [Environment]::NewLine + 'Deleting files is an owner gate. Approve by adding a line "Approved deletions: <path>, <path>" to the brief, or undo the commit by hand.')
        }
    }
}

# ---------------------------------------------------------------- result

function Complete-Step([string]$Id, [string]$BaseSha, [int]$FixRounds, $LastReview) {
    $commits = @(Invoke-Git log --reverse '--format=%h %s' ($BaseSha + '..HEAD') | Where-Object { $_ -ne '' })
    $shas = @(Invoke-Git log --reverse '--format=%h' ($BaseSha + '..HEAD') | Where-Object { $_ -ne '' })
    $range = 'none'
    if ($shas.Count -gt 0) { $range = $shas[0] + '..' + $shas[$shas.Count - 1] + ' (' + $shas.Count + ')' }
    $tests = 'not reported'; $check = 'see briefs\' + $Id + '.md (summary stage failed)'; $notes = ''
    try {
        $prompt = 'Read briefs/' + $Id + '.md, every file logs/' + $Id + '-build.log and logs/' + $Id + '-fix*.log that exists, and reviews/' + $Id + '.md. ' +
            'The commits of this step are:' + [Environment]::NewLine + ($commits -join [Environment]::NewLine) + [Environment]::NewLine +
            'Reply with exactly three lines and nothing else.' + [Environment]::NewLine +
            'TESTS: the test results exactly as the logs report them (for example "vitest 300 passed; sql 250 passed, 0 failed"). If the logs do not show numbers, write "not reported". Never guess numbers.' + [Environment]::NewLine +
            'OWNER CHECK: what the owner must look at in the real app or on the TV before ticking the step, in one or two short sentences, taken from the brief and the commits.' + [Environment]::NewLine +
            'NOTES: any MUST the builder skipped and why, or "none".'
        $out = Invoke-Claude -StepId $Id -Stage 'status' -Model 'sonnet' -Prompt $prompt -Allowed @('Read', 'Glob', 'Grep') -Denied $BuildDenied -Soft
        if ($null -eq $out) { $out = '' }
        foreach ($l in ($out -split "`r?`n")) {
            if ($l -match '^\s*TESTS:\s*(.+)$') { $tests = $Matches[1].Trim() }
            elseif ($l -match '^\s*OWNER CHECK:\s*(.+)$') { $check = $Matches[1].Trim() }
            elseif ($l -match '^\s*NOTES:\s*(.+)$') { $notes = $Matches[1].Trim() }
        }
    } catch { }
    $review = $LastReview.MustCount.ToString() + ' MUST / ' + $LastReview.ShouldCount + ' SHOULD, ' + $FixRounds + ' fix round(s)'
    if ($notes -and $notes -ne 'none') { $review += '; ' + $notes }
    function Cell([string]$t) { return (($t -replace '\|', '/') -replace '\s+', ' ').Trim() }
    $row = '| ' + $Id + ' | ' + (Get-Date -Format 'yyyy-MM-dd HH:mm') + ' | ' + (Cell $range) + ' | ' + (Cell $tests) + ' | ' + (Cell $review) + ' | ' + (Cell $check) + ' |'
    if (-not (Test-Path -LiteralPath $StatusPath)) {
        $head = '# Status of the rework steps' + "`n`n" +
            'One line per step, added by `scripts/run-step.ps1` when a step is built and reviewed (`[~]` in `REWORK-PLAN.md`). Only the owner ticks `[x]`, after checking the real app or the TV.' + "`n`n" +
            '| Step | When | Commits | Tests | Review | Owner must check |' + "`n" + '|---|---|---|---|---|---|' + "`n"
        Write-Utf8 $StatusPath $head
    }
    $existing = [System.IO.File]::ReadAllText($StatusPath)
    if (-not $existing.EndsWith("`n")) { $existing += "`n" }
    Write-Utf8 $StatusPath ($existing + $row + "`n")
    Set-PlanMark $Id '~'
    Invoke-Git add -- 'REWORK-PLAN.md' 'STATUS.md' | Out-Null
    $null = Commit-Staged ('Step ' + $Id + ': built and reviewed, waiting for the owner''s check' + [Environment]::NewLine + [Environment]::NewLine + 'Marked [~] in REWORK-PLAN.md and added to STATUS.md by scripts/run-step.ps1.')
    Say ('  ' + $Id + ' marked [~]; STATUS.md updated.') 'Green'
    Say ('  Owner must check: ' + $check) 'White'
}

# ---------------------------------------------------------------- one step

function Invoke-OneStep([string]$Id) {
    Say ('')
    Say ('=== Step ' + $Id + ' ===') 'Magenta'
    $steps = Get-PlanSteps
    $marks = Get-MarksTable $steps
    if (-not $marks.ContainsKey($Id)) { Stop-Run ('step ' + $Id + ' is not in REWORK-PLAN.md.') }
    if ($marks[$Id] -ne ' ') { Say ('  already [' + $marks[$Id] + ']; skipped.') 'DarkGray'; return }
    # 1. preconditions
    if ((Get-CurrentBranch) -ne $Branch) { Stop-Run ('the current branch is ' + (Get-CurrentBranch) + ', not ' + $Branch + '.') ('git switch ' + $Branch) }
    $dirty = Get-Dirty
    if ($dirty.Count -gt 0) { Stop-Run 'the working tree is not clean:' (($dirty -join [Environment]::NewLine) + [Environment]::NewLine + 'Commit or discard these first.') }
    $why = Get-Blocker $Id $steps $marks
    if ($why) { Stop-Run $why }
    Test-NoLiveKeys
    if ($DryRun) { Say '  dry run: all preconditions and gates pass.' 'Green'; return }
    # 2. brief
    Ensure-Brief $Id
    if ($BriefOnly) { Say ('  -BriefOnly: stopping after the brief. Read briefs\' + $Id + '.md, then run the step.') 'Yellow'; exit 0 }
    $base = Get-Head
    $refsBefore = Get-Refs
    # 3. build
    $suffix = ' Do not change any step checkbox in REWORK-PLAN.md and do not edit STATUS.md: the runner does that. Leave no uncommitted changes. You are already in the repo root; do not cd elsewhere. Do not edit briefs/ or reviews/. If nothing needs to change, make no commit and say so in your answer.'
    $buildPrompt = 'Read REWORK-PLAN.md, AGENT-WORKFLOW.md and briefs/' + $Id + '.md. Do the step. Run the tests. Commit on this branch. Do not push. Do not run anything on the live Supabase.' + $suffix
    $null = Invoke-Claude -StepId $Id -Stage 'build' -Model 'opus' -Prompt $buildPrompt -Allowed $BuildAllowed -Denied $BuildDenied
    Test-AfterBuild $Id $base 'the build' $refsBefore
    Say ('  build commits: ' + (@(Invoke-Git rev-list --count ($base + '..HEAD'))[0])) 'White'
    # 4 and 5. review and fix loop
    $review = $null; $round = 0
    if ($NoReviewSteps -contains $Id) {
        $review = [pscustomobject]@{ MustCount = 0; Musts = @(); ShouldCount = 0 }
        Say '  no review for this step (AGENT-WORKFLOW.md).' 'DarkGray'
    }
    else {
        $seen = @{}
        $review = Invoke-Review $Id $base 0
        foreach ($m in $review.Musts) { $seen[(Normalize-Finding $m)] = $true }
        while ($review.MustCount -gt 0) {
            if ($round -ge $MaxFixRounds) {
                Stop-Run ($Id + ': ' + $review.MustCount + ' MUST finding(s) remain after ' + $MaxFixRounds + ' fix round(s). Bring it to the owner.') ('Read reviews\' + $Id + '.md. Not marked [~].')
            }
            $round++
            $fixPrompt = 'Read reviews/' + $Id + '.md. Fix every MUST. Say why for any you skip. Run the tests. Commit on this branch. Do not push. Do not run anything on the live Supabase.' + $suffix
            $null = Invoke-Claude -StepId $Id -Stage ('fix' + $round) -Model 'opus' -Prompt $fixPrompt -Allowed $BuildAllowed -Denied $BuildDenied
            Test-AfterBuild $Id $base ('fix round ' + $round) $refsBefore
            $review = Invoke-Review $Id $base $round
            $repeat = @()
            foreach ($m in $review.Musts) { if ($seen.ContainsKey((Normalize-Finding $m))) { $repeat += $m } }
            foreach ($m in $review.Musts) { $seen[(Normalize-Finding $m)] = $true }
            if ($review.MustCount -gt 0 -and $repeat.Count -gt 0) {
                Stop-Run ($Id + ': the same MUST appears again after a fix round, so another round will not help.') (($repeat -join [Environment]::NewLine) + [Environment]::NewLine + 'Not marked [~]. Bring it to the owner.')
            }
        }
    }
    # 6. result
    Complete-Step $Id $base $round $review
}

# ---------------------------------------------------------------- main

if (-not (Test-Path -LiteralPath $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }
try { Start-Transcript -LiteralPath (Join-Path $LogDir ('run-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')) | Out-Null } catch { }

if (-not (Get-Exe 'git.exe')) { Stop-Run 'git was not found on PATH.' }
if ($Step -and ($From -or $Until)) { Stop-Run 'use either -Step or -From/-Until, not both.' }
if (-not $Step -and -not $From) { Stop-Run 'say which step: -Step B1, or -From B1 -Until B3.' }
if ($MaxFixRounds -lt 0) { Stop-Run '-MaxFixRounds cannot be negative.' }
if ($Step) { $From = $Step; $Until = $Step }
if (-not $Until) { $Until = $From }

$allSteps = Get-PlanSteps
$ids = @($allSteps | ForEach-Object { $_.Id })
$i1 = [array]::IndexOf($ids, $From); $i2 = [array]::IndexOf($ids, $Until)
if ($i1 -lt 0) { Stop-Run ('step ' + $From + ' is not in REWORK-PLAN.md.') }
if ($i2 -lt 0) { Stop-Run ('step ' + $Until + ' is not in REWORK-PLAN.md.') }
if ($i2 -lt $i1) { Stop-Run ('-Until ' + $Until + ' comes before -From ' + $From + ' in the plan.') }
$selected = @($ids[$i1..$i2])

Say ('Steps: ' + ($selected -join ', ') + '   (max fix rounds ' + $MaxFixRounds + ', stage limit ' + $StageTimeoutMinutes + ' min)') 'White'
Test-NoLiveKeys
if ((Get-CurrentBranch) -ne $Branch) { Stop-Run ('the current branch is ' + (Get-CurrentBranch) + ', not ' + $Branch + '.') ('git switch ' + $Branch) }
$dirty0 = Get-Dirty
if ($dirty0.Count -gt 0) { Stop-Run 'the working tree is not clean:' (($dirty0 -join [Environment]::NewLine) + [Environment]::NewLine + 'Commit or discard these first.') }
if (-not (Get-Exe 'claude')) { Stop-Run 'claude was not found on PATH.' }
if (-not $ManualReview -and -not (Get-Exe 'agy.exe')) { Say 'agy.exe not found: reviews will be manual (the script prints the line to paste).' 'Yellow' }

# Pre-flight: every selected step must pass its gates, assuming the earlier selected steps finish as [~].
$sim = Get-MarksTable $allSteps
foreach ($id in $selected) {
    if ($sim[$id] -ne ' ') { continue }
    $why = Get-Blocker $id $allSteps $sim
    if ($why) { Stop-Run ($id + ' cannot run: ' + $why) 'Nothing was started.' }
    $sim[$id] = '~'
}

foreach ($id in $selected) { Invoke-OneStep $id }

Say ''
Say ('Done: ' + ($selected -join ', ') + '. Steps run are marked [~]; open the app or the TV, check, and tick [x] yourself.') 'Green'
try { Stop-Transcript | Out-Null } catch { }
exit 0
