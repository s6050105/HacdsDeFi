<#
.SYNOPSIS
  Build the "full-local" PC wallet.

.DESCRIPTION
  Extends the standard wallet package with:
    - fullnode.exe        Hacash full node (mainnet)
    - python runtime      runs indexer / build service / keeper
    - 3 python services

  The installer roughly doubles in size (node 5.5MB + python ~15MB),
  in exchange for "works with zero remote services".

  Chain data is NOT bundled: mainnet data grows to tens of GB.
  It syncs in the background after first launch, stored under
  %APPDATA%\HacdsDeFiConsole\node-data\

.PARAMETER SkipPython
  Skip bundling the python runtime; rely on the system python instead.
  Smaller installer, but requires Python 3.8+ on the target machine.

.EXAMPLE
  .\build-fullnode-local.ps1
  .\build-fullnode-local.ps1 -SkipPython
#>
param(
  [switch]$SkipPython
)

$ErrorActionPreference = 'Stop'
$HERE = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "`n=== Build full-local PC wallet ===" -ForegroundColor Cyan
Write-Host "  wallet-app : $HERE"

# ---- 1. Prepare extraResources ----
$extra = Join-Path $HERE 'build\extra'
if (Test-Path $extra) { Remove-Item $extra -Recurse -Force }
New-Item -ItemType Directory -Path $extra -Force | Out-Null

$binDir = Join-Path $extra 'bin'
$svcDir = Join-Path $extra 'services'
New-Item -ItemType Directory -Path $binDir, $svcDir -Force | Out-Null

# ---- 2. Full node ----
#
# Ship v1.4.0 (latest official). It provides the hacd_*_batch gene views the
# contract needs, and is what node-manifest.json advertises.
#
# NOTE: v1.4.0 changed the database backend from sled to leveldb-sys, so chain
# data is NOT compatible with v1.3.x. Users upgrading must clear node-data.
$NODE_EXE_NAME = 'hacash_fullnode_windows.exe'
$nodeCandidates = @(
  (Join-Path $HERE "bin\$NODE_EXE_NAME"),
  (Join-Path $HERE 'bin\fullnode.exe'),
  "$env:TEMP\nodecheck\ext\$NODE_EXE_NAME",
  'D:\hacash_v130_build\fullnode.exe'
)
$nodeSrc = $nodeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $nodeSrc) {
  throw "full node not found. Download hacash_fullnode_windows64.zip from https://github.com/hacash/fullnode/releases and extract $NODE_EXE_NAME into wallet-app\bin\"
}
Copy-Item $nodeSrc (Join-Path $binDir $NODE_EXE_NAME) -Force
$nodeMb = [math]::Round((Get-Item $nodeSrc).Length / 1MB, 1)
Write-Host "  [OK] $NODE_EXE_NAME ($nodeMb MB)" -ForegroundColor Green

# Version gate: must be v1.3.0+
#
# NOTE: the node treats argv[1] as a CONFIG FILE PATH, not a CLI flag.
# Passing --version makes it error out with "cannot find config file".
# Its startup banner does print the version though, so we run it with a
# throwaway config and read the banner. We swallow the non-zero exit.
$verOut = ''
try {
  $tmpIni = Join-Path $env:TEMP ('hacds-vercheck-' + [guid]::NewGuid() + '.ini')
  @"
[engine]
data_dir = $($env:TEMP -replace '\\','/')/hacds-vercheck-data
[mint]
chain_id = 0
diamond_form = true
[server]
enable = false
[miner]
enable = false
[diamond_miner]
enable = false
"@ | Set-Content -Path $tmpIni -Encoding ASCII
  # Start briefly and capture the banner, then kill it.
  $p = Start-Process -FilePath (Join-Path $binDir $NODE_EXE_NAME) `
        -ArgumentList "`"$tmpIni`"" -PassThru -NoNewWindow -RedirectStandardOutput `
        (Join-Path $env:TEMP 'hacds-vercheck.out') -RedirectStandardError `
        (Join-Path $env:TEMP 'hacds-vercheck.err') -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 1500
  if ($p -and -not $p.HasExited) { $p.Kill() }
  $verOut = (Get-Content (Join-Path $env:TEMP 'hacds-vercheck.out') -Raw -ErrorAction SilentlyContinue)
  if (-not $verOut) {
    $verOut = (Get-Content (Join-Path $env:TEMP 'hacds-vercheck.err') -Raw -ErrorAction SilentlyContinue)
  }
  Remove-Item $tmpIni, (Join-Path $env:TEMP 'hacds-vercheck.out'), `
    (Join-Path $env:TEMP 'hacds-vercheck.err'), `
    (Join-Path $env:TEMP 'hacds-vercheck-data') -Recurse -Force -ErrorAction SilentlyContinue
} catch {
  Write-Warning "Version check skipped: $($_.Exception.Message)"
}
if ($verOut -match 'v(\d+\.\d+\.\d+)') {
  $verNum = $Matches[1]
  Write-Host "  [OK] node version v$verNum" -ForegroundColor Green
  if ($verNum -notmatch '^1\.(3|[4-9])') {
    Write-Warning "Node is older than v1.3.0 - hacd_*_batch views will be unavailable!"
  }
} else {
  Write-Warning "Could not detect node version (continuing anyway)"
}

# ---- 3. Transaction engine ----
$txSrc = Join-Path $HERE 'bin\hacds_txbuild.exe'
if (-not (Test-Path $txSrc)) { throw "hacds_txbuild.exe not found: $txSrc" }
Copy-Item $txSrc (Join-Path $binDir 'hacds_txbuild.exe') -Force
Write-Host "  [OK] hacds_txbuild.exe" -ForegroundColor Green

# ---- 4. Python runtime ----
if (-not $SkipPython) {
  $pyCandidates = @(
    'C:\Program Files\Python312\python.exe',
    'C:\Python312\python.exe'
  )
  $pySrc = $pyCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $pySrc) {
    throw "Python not found. Use -SkipPython, or install Python 3.8+"
  }
  $pyDir = Split-Path -Parent $pySrc
  $embed = Join-Path $binDir 'python-embed'
  New-Item -ItemType Directory -Path $embed -Force | Out-Null

  # Copy the interpreter and its runtime DLLs.
  Copy-Item $pySrc (Join-Path $embed 'python.exe') -Force
  foreach ($f in @('python312.dll', 'vcruntime140.dll', 'vcruntime140_1.dll')) {
    $p = Join-Path $pyDir $f
    if (Test-Path $p) { Copy-Item $p (Join-Path $embed $f) -Force }
  }

  # Standard library.
  #
  # Copy the WHOLE Lib/ but drop the big optional pieces.
  #
  # Earlier I hand-picked a module list and it kept failing at runtime with
  #   ModuleNotFoundError: No module named '_socket'  /  'html'
  # because transitive imports (http.server -> email.utils -> socket ->
  # _socket; http.server -> html) are deep and easy to miss.
  # Shipping the full stdlib minus tests/IDLE/docs costs ~10 MB more and
  # removes this entire class of failure.
  $libDst = Join-Path $embed 'Lib'
  New-Item -ItemType Directory -Path $libDst -Force | Out-Null
  $libSrc = Join-Path $pyDir 'Lib'

  $excludeDirs = @(
    'test', 'tests', 'idlelib', 'tkinter', 'turtledemo', 'turtle.py',
    'lib2to3', 'ensurepip', 'distutils', 'unittest', 'pydoc_data',
    'site-packages', '__pycache__', 'curses', 'asyncio', 'venv'
  )
  $copied = 0
  Get-ChildItem $libSrc -Force | ForEach-Object {
    if ($excludeDirs -contains $_.Name) { return }
    if ($_.Name -eq 'site-packages') { return }
    Copy-Item $_.FullName (Join-Path $libDst $_.Name) -Recurse -Force
    $copied++
  }
  Write-Host "  [OK] stdlib: $copied top-level entries" -ForegroundColor Green

  # C extension modules live in DLLs/ (_socket, _ssl, _hashlib, select...).
  # Without them `import socket` fails at runtime with
  #   ModuleNotFoundError: No module named '_socket'
  # which only shows up when a service actually starts, not at package time.
  $dllSrc = Join-Path $pyDir 'DLLs'
  $dllDst = Join-Path $embed 'DLLs'
  if (Test-Path $dllSrc) {
    New-Item -ItemType Directory -Path $dllDst -Force | Out-Null
    # _sqlite3.pyd + sqlite3.dll are REQUIRED (2026-12-12).
    # hacds_txindex.py line 63 does `import sqlite3` -- a hard dependency.
    # Without it the indexer dies on the user's machine with
    #     ModuleNotFoundError: No module named '_sqlite3'
    # Windows Python ships BOTH files under DLLs\; copying only the .pyd
    # still fails with "DLL load failed".
    $needDlls = @(
      '_socket.pyd', '_ssl.pyd', '_hashlib.pyd', 'select.pyd',
      'unicodedata.pyd', '_ctypes.pyd', '_json.pyd', '_datetime.pyd',
      '_struct.pyd', '_bz2.pyd', '_lzma.pyd', '_decimal.pyd',
      '_random.pyd', '_multibytecodec.pyd', '_elementtree.pyd',
      '_sqlite3.pyd', 'sqlite3.dll'
    )
    $dllCopied = 0
    foreach ($d in $needDlls) {
      $p = Join-Path $dllSrc $d
      if (Test-Path $p) { Copy-Item $p $dllDst -Force; $dllCopied++ }
    }
    # OpenSSL runtime DLLs. Python 3.12 ships them as `libssl-3.dll` /
    # `libcrypto-3.dll` (no -x64 suffix) INSIDE DLLs/, next to _ssl.pyd.
    # Missing them makes `import ssl` fail with
    #   ImportError: DLL load failed while importing _ssl
    foreach ($d in @('libssl-3.dll', 'libcrypto-3.dll',
                     'libssl-3-x64.dll', 'libcrypto-3-x64.dll')) {
      $p = Join-Path $dllSrc $d
      if (Test-Path $p) { Copy-Item $p $dllDst -Force; $dllCopied++ }
      $p2 = Join-Path $pyDir $d
      if (Test-Path $p2) { Copy-Item $p2 (Join-Path $embed $d) -Force; $dllCopied++ }
    }
    Write-Host "  [OK] $dllCopied C extension modules" -ForegroundColor Green
  } else {
    Write-Warning "DLLs/ not found - services may fail with ModuleNotFoundError"
  }

  $pySize = [math]::Round((Get-ChildItem $embed -Recurse -File |
    Measure-Object -Property Length -Sum).Sum / 1MB, 1)
  Write-Host "  [OK] Python runtime ($pySize MB, $copied module dirs)" -ForegroundColor Green
} else {
  Write-Host "  [SKIP] Python runtime (will rely on system python)" -ForegroundColor Yellow
}

# ---- 5. Service scripts ----
#
# hacds_txindex.py MUST be included (fixed 2026-12-12).
# Originally only 3 files were copied, missing it -- but hacds_indexer.py
# line 42 imports it:
#     from hacds_txindex import TxIndex, TXINDEX_DB
# So the packaged indexer crashed on startup with ImportError, and the
# built-in indexer never actually ran on any user machine (it silently fell
# back to local chain scanning).
$svcSrc = Join-Path (Split-Path -Parent $HERE) 'hacds_exchange\indexer'
$svcFiles = @(
  'hacds_indexer.py',
  'hacds_txindex.py',       # hard dependency of the indexer -- omit and it crashes
  'hacds_keeper.py',
  'hacds_build_server.py'
)
foreach ($s in $svcFiles) {
  $p = Join-Path $svcSrc $s
  if (-not (Test-Path $p)) { throw "Service script not found: $p" }
  Copy-Item $p $svcDir -Force
}
Write-Host "  [OK] $($svcFiles.Count) service scripts" -ForegroundColor Green

# ---- 6. Hand off to electron-builder ----
Write-Host "`n=== Invoking electron-builder ===" -ForegroundColor Cyan

$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
Push-Location $HERE
try {
  # electron-builder cannot override array indices on the CLI
  # ("unknown property extraResources[1]"). Merge into a temp config file instead.
  # Use node (not ConvertFrom-Json, which chokes on the package.json BOM/newlines).
  node -e @"
const fs = require('fs');
const pkg = JSON.parse(fs.readFileSync('package.json','utf8'));
const b = pkg.build;
// NOTE: build/extra/bin ALREADY contains hacds_txbuild.exe (copied in step 3).
// Listing it twice makes electron-builder copy the same file to the same
// destination twice, which intermittently fails with EBUSY.
b.extraResources = [
  { from: 'build/extra/bin',      to: 'bin' },
  { from: 'build/extra/services', to: 'services' }
];
// Distinct artifact names. Without this the full-local build overwrites the
// standard 0.4.4 installer, and users can't tell which one they downloaded.
b.win.artifactName = 'HacdsDeFi-$' + '{version}-$' + '{arch}-fullnode.$' + '{ext}';
if (b.nsis) b.nsis.artifactName = 'HacdsDeFi-Setup-$' + '{version}-$' + '{arch}-fullnode.$' + '{ext}';
fs.writeFileSync('build/extra/eb-config.json', JSON.stringify(b, null, 2));
console.log('[OK] eb-config.json written, extraResources =', b.extraResources.length);
console.log('[OK] artifactName =', b.win.artifactName);
"@

  # Reuse the local Electron distribution (2026-12-12).
  # By default electron-builder re-downloads the electron zip from
  # github.com, which fails with RequestError / internalConnectMultiple on
  # restricted networks. node_modules\electron\dist already has it unpacked.
  $electronDist = Join-Path $HERE 'node_modules\electron\dist'
  $ebArgs = @('--win', '--x64',
              '--config', (Join-Path $HERE 'build\extra\eb-config.json'))
  if (Test-Path $electronDist) {
    $ebArgs += @('-c.electronDist', $electronDist)
    Write-Host "  [OK] reusing local electron: $electronDist" -ForegroundColor Green
  } else {
    Write-Host "  [WARN] node_modules\electron\dist missing, will download" -ForegroundColor Yellow
  }
  npx electron-builder @ebArgs
} finally {
  Pop-Location
}

# ---- 7. Summary ----
Write-Host "`n=== Artifacts ===" -ForegroundColor Cyan
Get-ChildItem (Join-Path $HERE 'dist') -Filter '*.exe' -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match '0\.\d+\.\d+' } |
  ForEach-Object {
    Write-Host ("  {0,-46} {1,8:N1} MB" -f $_.Name, ($_.Length / 1MB))
  }

Write-Host "`nNote: chain data is NOT bundled; it syncs in background on first start." -ForegroundColor Yellow
Write-Host "      Data dir: %APPDATA%\HacdsDeFiConsole\node-data\" -ForegroundColor Yellow
