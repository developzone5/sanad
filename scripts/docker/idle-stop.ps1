# idle-stop.ps1 - stop this machine's containers when nothing has used them for a while.
# Runs every 5 minutes from the "Sanad Docker Idle Stop" task, so no session has to remember.
# Settings, per machine, in ~\.claude\docker-idle.json (no file = do nothing):
#   { "idleMinutes": 30,
#     "watch": [ { "container": "app", "request": "HTTP (GET|POST) ", "ignore": "/health" } ] }
# Busy means: a test run is alive, a container started less than idleMinutes ago, or a watched
# container logged a request in that time. Containers are stopped, never removed.
param([int]$IdleMinutes = -1)
$ErrorActionPreference = 'Continue'

# 2026-12-10 (plugin PR): the user's own ~\.claude by name. This script now lives in the plugin, so the folder two
# levels above it is the plugin root, not the place docker-idle.json and docker-hold.txt (remote-preflight.sh) are kept.
$home_ = if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.claude' } else { Join-Path $HOME '.claude' }
$config = Join-Path $home_ 'docker-idle.json'
$log = Join-Path $home_ 'docker-idle.log'
function Note([string]$text) { Add-Content -Path $log -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm') + ' ' + $text) }

if (-not (Test-Path $config)) { exit 0 }
$settings = Get-Content $config -Raw | ConvertFrom-Json
if ($IdleMinutes -lt 0) { $IdleMinutes = [int]$settings.idleMinutes }
if ($IdleMinutes -lt 0) { exit 0 }

$running = @(docker ps -q 2>$null)
if ($LASTEXITCODE -ne 0 -or $running.Count -eq 0) { exit 0 }

if (@(Get-Process testhost -ErrorAction SilentlyContinue).Count -gt 0) { exit 0 }

# A task holds the containers between its test runs (remote-preflight.sh --db writes the UTC end time).
# 2026-11-09 (TUW-238): MySQL was stopped twice while the code between two test runs was written.
$holdFile = Join-Path $home_ 'docker-hold.txt'
if (Test-Path $holdFile) {
  $until = [DateTimeOffset]::MinValue
  if ([DateTimeOffset]::TryParse((Get-Content $holdFile -Raw).Trim(), [ref]$until) -and $until.UtcDateTime -gt (Get-Date).ToUniversalTime()) { exit 0 }
}

$cutoff = (Get-Date).ToUniversalTime().AddMinutes(-$IdleMinutes)
foreach ($id in $running) {
  $started = [DateTimeOffset]::Parse((docker inspect -f '{{.State.StartedAt}}' $id)).UtcDateTime
  if ($started -gt $cutoff) { exit 0 }
}

foreach ($watch in @($settings.watch)) {
  $lines = docker logs --since "$($IdleMinutes)m" $watch.container 2>&1 | ForEach-Object { "$_" }
  $used = @($lines | Where-Object { $_ -match $watch.request -and $_ -notmatch $watch.ignore })
  if ($used.Count -gt 0) { exit 0 }
}

docker stop $running | Out-Null
Note ("stopped " + $running.Count + " idle containers")
