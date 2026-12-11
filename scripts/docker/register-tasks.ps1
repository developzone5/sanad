# register-tasks.ps1 - make the Docker tasks this machine needs, for this user. Safe to run again.
#   "Sanad Docker Idle Stop": runs idle-stop.ps1 every 5 minutes while the user is signed in. Made only when the
#                             machine has ~\.claude\docker-idle.json, the file idle-stop.ps1 reads (no file = no task).
#   "Sanad Docker Desktop":   no schedule; `schtasks /run` opens the Docker app in the user's
#                             desktop, which a remote session cannot do by itself. Made only when the app exists.
# scripts/setup.mjs reads both conditions from this file (taskNames): keep each one as `if (Test-Path $name) {`
# with its closing `}` alone at the start of a line.
$ErrorActionPreference = 'Stop'
$me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 4)
$made = @()

# The same file idle-stop.ps1 reads, found the same way.
$home_ = if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.claude' } else { Join-Path $HOME '.claude' }
$config = Join-Path $home_ 'docker-idle.json'
if (Test-Path $config -PathType Leaf) {
  $script = Join-Path $PSScriptRoot 'idle-stop.ps1'
  $run = New-ScheduledTaskAction -Execute 'conhost.exe' `
    -Argument "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$script`""
  $every5 = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)
  Register-ScheduledTask -TaskName 'Sanad Docker Idle Stop' -Action $run -Trigger $every5 `
    -Principal $principal -Settings $settings -Force | Out-Null
  $made += 'Sanad Docker Idle Stop'
}

$app = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
if (Test-Path $app) {
  $open = New-ScheduledTaskAction -Execute $app
  Register-ScheduledTask -TaskName 'Sanad Docker Desktop' -Action $open `
    -Principal $principal -Settings $settings -Force | Out-Null
  $made += 'Sanad Docker Desktop'
}
if ($made.Count) { Write-Host ('  tasks      ' + ($made -join ', ')) } else { Write-Host '  tasks      none (no docker-idle.json, no Docker Desktop)' }
